/* 改善日記：手機使用紀錄分析（規格見 SPEC-phone-usage.md 第 3 節）
 * 全部是純函式，不碰 DOM、不讀時鐘；瀏覽器裡是 window.PhoneUsage，Node 測試用 require()。
 *
 * 時間一律用「台灣時間當成 UTC 的秒數」（台灣沒有日光節約，日期與時刻直接相減就對）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhoneUsage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LAUNCHER = 'com.sec.android.app.launcher';
  const DAY = 86400;
  const LONG_SEGMENT = 3 * 3600;     // 3.4：超過 3 小時可能有漏記
  const FEW_EVENTS = 5;              // 3.4：少於 5 筆可能不完整
  const MERGE_GAP = 60;              // 3.3：同 App 間隔 < 60 秒合併
  const FIRST_USE_FROM = 4 * 3600;   // 3.3：04:00 之後第一個時段
  const CHECK_MIN = 10;              // 3.5：≥ 10 分鐘才對帳
  const CHECK_RATIO = 0.2;           // 3.5：差距 > 20%
  const CHECK_DIFF = 10;             //       且 > 10 分鐘

  const TS_RE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/;
  const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  /** 'YYYY-MM-DD' → 那天 00:00 的秒數；格式或日期不對回 null。 */
  function dayStart(date) {
    const m = DATE_RE.exec(String(date));
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return new Date(ms).toISOString().slice(0, 10) === date ? ms / 1000 : null;
  }

  /** 'YYYY-MM-DD HH:mm:ss' → 秒數；格式或時間不合理回 null。 */
  function parseTimestamp(s) {
    const m = TS_RE.exec(s);
    if (!m) return null;
    const base = dayStart(m[1] + '-' + m[2] + '-' + m[3]);
    const h = +m[4], mi = +m[5], se = +m[6];
    if (base === null || h > 23 || mi > 59 || se > 59) return null;
    return base + h * 3600 + mi * 60 + se;
  }

  /** 秒數 → 'HH:mm'（以 dayStartSec 為 00:00；剛好隔天 00:00 顯示 24:00）。 */
  function clock(sec, dayStartSec) {
    const s = Math.round(sec - dayStartSec);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  const minutes = (sec) => Math.round(sec / 60);
  const lines = (text) => String(text).replace(/^﻿/, '').split(/\r?\n/);

  /**
   * 1.1 事件檔 → { events: [{t, type, value, order}], bad }
   * 空行也算壞行（規格 1.1），但檔案最後一個換行後面的空字串不算。
   */
  function parseEvents(text) {
    const out = { events: [], bad: 0 };
    if (text == null) return out;
    const ls = lines(text);
    if (ls.length && ls[ls.length - 1] === '') ls.pop();
    ls.forEach((raw, i) => {
      const parts = raw.trim().split(',').map((x) => x.trim());
      const t = parts.length === 3 ? parseTimestamp(parts[0]) : null;
      const type = parts[1], value = parts[2];
      const ok = t !== null && value !== '' &&
        ((type === 'app' && /^[A-Za-z0-9_.]+$/.test(value)) || (type === 'screen' && (value === 'on' || value === 'off')));
      if (ok) out.events.push({ t: t, type: type, value: value, order: i });
      else out.bad++;
    });
    return out;
  }

  /**
   * 1.2 每日總數檔 → { apps: {package: minutes}, bad }；依標題列找欄位。
   * 標題列找不到 package / minutes 時回 null（當作沒有這個檔案）。
   */
  function parseTotals(text) {
    if (text == null) return null;
    const ls = lines(text).map((l) => l.trim()).filter((l) => l !== '');
    if (!ls.length) return null;
    const head = ls[0].split(',').map((x) => x.trim().toLowerCase());
    const pi = head.indexOf('package'), mi = head.indexOf('minutes');
    if (pi < 0 || mi < 0) return null;
    const out = { apps: {}, bad: 0 };
    ls.slice(1).forEach((l) => {
      const c = l.split(',').map((x) => x.trim());
      const pkg = c[pi], n = Number(c[mi]);
      if (!pkg || c[mi] === '' || !isFinite(n) || n < 0) { out.bad++; return; }
      out.apps[pkg] = (out.apps[pkg] || 0) + Math.round(n);
    });
    return out;
  }

  /** 依時間排序，時間相同保持原順序（sort 在現代 JS 是穩定的，order 只是保險）。 */
  const byTime = (a, b) => a.t - b.t || a.order - b.order;

  /**
   * 3.2 事件 → 時段。
   * prevEvents：前一天事件檔的事件（null = 沒有檔案），只拿來決定 00:00 的狀態。
   * dayEvents：D 的事件檔的事件；時間不在 D 的那幾筆不計時，回傳 outside 筆數。
   */
  function buildSegments(date, dayEvents, prevEvents) {
    const t0 = dayStart(date), t1 = t0 + DAY;
    const prior = (prevEvents || []).filter((e) => e.t < t0).slice().sort(byTime);
    const inDay = [], outside = [];
    // 前一天的檔案若有 00:00 之後才寫進去的事件，也算 D 的
    (prevEvents || []).forEach((e) => { if (e.t >= t0 && e.t < t1) inDay.push({ t: e.t, type: e.type, value: e.value, order: e.order - 1e9 }); });
    (dayEvents || []).forEach((e) => { if (e.t >= t0 && e.t < t1) inDay.push(e); else outside.push(e); });
    inDay.sort(byTime);

    let screenOn = 'unknown', currentApp = null;
    prior.forEach((e) => {
      if (e.type === 'screen') screenOn = e.value === 'on';
      else currentApp = e.value;
    });

    const segments = [];
    let open = null;
    const close = (t) => {
      if (open && t - open.start >= 1) segments.push({ start: open.start, end: t, package: open.package, seconds: t - open.start });
      open = null;
    };
    if (screenOn === true && currentApp !== null) open = { start: t0, package: currentApp };

    inDay.forEach((e) => {
      if (e.type === 'app') {
        if (e.value === currentApp) return;
        close(e.t);
        currentApp = e.value;
        if (screenOn !== false) { open = { start: e.t, package: currentApp }; screenOn = true; }
      } else if (e.value === 'off') {
        close(e.t);
        screenOn = false;
      } else {
        // screen on：已經開著的時段（重複的 on）就讓它繼續
        screenOn = true;
        if (currentApp !== null && !open) open = { start: e.t, package: currentApp };
      }
    });

    const truncated = !!open;
    close(t1);
    return { segments: segments, truncated: truncated, outside: outside.length, eventCount: inDay.length };
  }

  /** 3.3 每小時分布：24 個桶，每桶 {seconds, apps:{package: seconds}}；跨小時切開。 */
  function hourly(segments, t0) {
    const hours = [];
    for (let h = 0; h < 24; h++) hours.push({ seconds: 0, apps: {} });
    segments.forEach((s) => {
      let a = s.start;
      while (a < s.end) {
        const h = Math.floor((a - t0) / 3600);
        const b = Math.min(s.end, t0 + (h + 1) * 3600);
        if (h >= 0 && h < 24) {
          hours[h].seconds += b - a;
          hours[h].apps[s.package] = (hours[h].apps[s.package] || 0) + (b - a);
        }
        a = b;
      }
    });
    return hours;
  }

  /** 3.3 時段清單：拿掉桌面，同一 App 間隔 < 60 秒合併。 */
  function mergeTimeline(segments) {
    const out = [];
    segments.forEach((s) => {
      if (s.package === LAUNCHER) return;
      const last = out[out.length - 1];
      if (last && last.package === s.package && s.start - last.end < MERGE_GAP) {
        last.end = s.end;
        last.seconds += s.seconds;
        last.span = last.end - last.start;
      } else {
        out.push({ start: s.start, end: s.end, package: s.package, seconds: s.seconds, span: s.end - s.start });
      }
    });
    return out;
  }

  /** 3.5 對帳：回傳要顯示「系統統計 N 分」的 N，不用顯示回 null。 */
  function reconcile(eventMin, sysMin) {
    if (sysMin == null) return null;
    if (Math.max(eventMin, sysMin) < CHECK_MIN) return null;
    const diff = Math.abs(eventMin - sysMin);
    if (diff <= CHECK_DIFF) return null;
    if (sysMin > 0 && diff / sysMin <= CHECK_RATIO) return null;
    return sysMin;
  }

  /**
   * 一天的完整分析。
   * input: { date, events: string|null, prevEvents: string|null, totals: string|null }
   * 回傳 mode：'full'（有事件檔）| 'totals'（只有總數檔）| 'none'
   */
  function analyzeDay(input) {
    const date = input.date;
    const t0 = dayStart(date);
    if (t0 === null) throw new Error('日期格式要是 YYYY-MM-DD：' + date);
    const totals = parseTotals(input.totals);
    const base = { date: date, mode: 'none', totals: totals, screenSeconds: 0, apps: [], hours: null, timeline: [], segments: [],
      firstUse: null, lastUse: null, lastCrossesMidnight: false, flags: { badLines: 0, outside: 0, incomplete: false, longSegments: [] } };

    if (input.events == null) {
      if (!totals) return base;
      const apps = Object.keys(totals.apps).filter((p) => p !== LAUNCHER)
        .map((p) => ({ package: p, seconds: totals.apps[p] * 60, minutes: totals.apps[p], sysMinutes: null }))
        .sort((a, b) => b.minutes - a.minutes || (a.package < b.package ? -1 : 1));
      const all = Object.keys(totals.apps).reduce((s, p) => s + totals.apps[p], 0);
      return Object.assign(base, { mode: 'totals', apps: apps, screenSeconds: all * 60, flags: Object.assign(base.flags, { badLines: totals.bad }) });
    }

    const day = parseEvents(input.events);
    const prev = input.prevEvents == null ? null : parseEvents(input.prevEvents).events;
    const built = buildSegments(date, day.events, prev);
    const segs = built.segments;

    const per = {};
    let screen = 0;
    segs.forEach((s) => {
      screen += s.seconds;
      if (s.package !== LAUNCHER) per[s.package] = (per[s.package] || 0) + s.seconds;
    });
    const pkgs = Object.keys(per);
    if (totals) Object.keys(totals.apps).forEach((p) => { if (p !== LAUNCHER && !(p in per)) pkgs.push(p); });
    const apps = pkgs.map((p) => {
      const sec = per[p] || 0;
      const sys = totals ? (totals.apps[p] || 0) : null;
      return { package: p, seconds: sec, minutes: minutes(sec), sysMinutes: reconcile(minutes(sec), sys) };
    }).filter((a) => a.minutes > 0 || a.sysMinutes !== null)
      .sort((a, b) => b.seconds - a.seconds || (b.sysMinutes || 0) - (a.sysMinutes || 0) || (a.package < b.package ? -1 : 1));

    const first = segs.find((s) => s.start >= t0 + FIRST_USE_FROM);
    const last = segs[segs.length - 1];

    return Object.assign(base, {
      mode: 'full',
      screenSeconds: screen,
      apps: apps,
      hours: hourly(segs, t0),
      segments: segs,
      timeline: mergeTimeline(segs),
      firstUse: first ? clock(first.start, t0) : null,
      lastUse: last ? clock(last.end, t0) : null,
      lastCrossesMidnight: built.truncated,
      flags: {
        badLines: day.bad,
        outside: built.outside,
        incomplete: day.events.length < FEW_EVENTS,
        longSegments: segs.filter((s) => s.seconds > LONG_SEGMENT)
          .map((s) => ({ package: s.package, from: clock(s.start, t0), to: clock(s.end, t0), minutes: minutes(s.seconds) })),
      },
    });
  }

  /**
   * 3.6 都沒有檔案時要顯示的字。today / nowTime 由呼叫的人給（台灣時間 'YYYY-MM-DD'、'HH:mm'）。
   */
  function missingMessage(date, today, nowTime) {
    if (date > today) return '';
    if (date === today) return '今天的紀錄明天 10:00 後上傳';
    const y = new Date((dayStart(today) - DAY) * 1000).toISOString().slice(0, 10);
    if (date === y && nowTime < '10:30') return '每天 10:00 後上傳';
    return '這天沒有手機紀錄';
  }

  return {
    LAUNCHER: LAUNCHER,
    parseTimestamp: parseTimestamp,
    parseEvents: parseEvents,
    parseTotals: parseTotals,
    buildSegments: buildSegments,
    hourly: hourly,
    mergeTimeline: mergeTimeline,
    reconcile: reconcile,
    analyzeDay: analyzeDay,
    missingMessage: missingMessage,
    dayStart: dayStart,
  };
});
