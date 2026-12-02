// 手機使用紀錄分析的單元測試：node --test tests/
// 測試資料（tests/fixtures/）全部是編的，不是真實紀錄。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../web/phone-usage.js');

const fx = (name) => {
  const p = path.join(__dirname, 'fixtures', name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};
const day = (date, prevDate) => P.analyzeDay({
  date,
  events: fx('events-' + date + '.csv'),
  prevEvents: prevDate ? fx('events-' + prevDate + '.csv') : null,
  totals: fx(date + '.csv'),
});
const app = (r, pkg) => r.apps.find((a) => a.package === pkg);
const LINE = 'jp.naver.line.android';
const YT = 'com.google.android.youtube';

test('同 App 連續重複事件合併成一段', () => {
  const r = day('2026-01-10', '2026-01-09');
  const first = r.segments[0];
  assert.equal(first.package, LINE);
  assert.equal(first.seconds, 300); // 08:00:05–08:05:05，中間兩筆重複的 LINE 不切段
});

test('螢幕關再開：中間不計時，開了以後接回最後的 App', () => {
  const r = day('2026-01-10', '2026-01-09');
  assert.deepEqual(r.segments.map((s) => [s.package, s.seconds]), [
    [LINE, 300],             // 08:00:05–08:05:05
    [LINE, 600],             // 09:00:00 開螢幕接回 LINE，到 09:10:00
    [P.LAUNCHER, 30],
    [YT, 600],
  ]);
  assert.equal(app(r, LINE).minutes, 15);
  assert.equal(r.screenSeconds, 1530);                  // 含桌面
  assert.equal(r.apps.some((a) => a.package === P.LAUNCHER), false); // App 排行不含桌面
  assert.equal(r.firstUse, '08:00');
  assert.equal(r.lastUse, '09:20');
});

test('前一天檔案不存在：從第一筆事件開始算', () => {
  const r = day('2026-01-11', '2026-01-10x');
  assert.equal(r.segments[0].start - P.dayStart('2026-01-11'), 21 * 3600 + 2);
});

test('跨夜使用：兩天各分到正確秒數', () => {
  const a = day('2026-01-11', null);
  const ytA = a.segments.filter((s) => s.package === YT);
  assert.equal(ytA.length, 1);
  assert.equal(ytA[0].seconds, 598);          // 23:50:02–24:00:00
  assert.equal(a.lastCrossesMidnight, true);
  assert.equal(a.lastUse, '24:00');

  const b = day('2026-01-12', '2026-01-11');  // \r\n 換行
  assert.equal(b.flags.badLines, 0);
  assert.deepEqual([b.segments[0].package, b.segments[0].seconds], [YT, 1200]); // 00:00–00:20
  assert.equal(b.firstUse, '08:00');           // 04:00 之後的第一段，不是 00:00
  assert.equal(b.lastCrossesMidnight, true);  // 08:30 開螢幕後停在桌面，沒有關
  assert.equal(b.hours[0].apps[YT], 1200);
});

test('壞行跳過並計數，其他照算', () => {
  const r = day('2026-01-13', null);
  assert.equal(r.flags.badLines, 6);
  assert.equal(r.flags.incomplete, false);
  assert.equal(app(r, YT).seconds, 1200);
});

test('超過 3 小時的時段被標示', () => {
  const r = day('2026-01-13', null);
  assert.deepEqual(r.flags.longSegments, [{ package: LINE, from: '11:10', to: '15:00', minutes: 230 }]);
});

test('跨小時的時段在每小時分布切開', () => {
  const r = day('2026-01-13', null);
  assert.equal(r.hours[10].apps[YT], 600);   // 10:50–11:00
  assert.equal(r.hours[11].apps[YT], 600);   // 11:00–11:10
  assert.equal(r.hours[11].apps[LINE], 3000);
  assert.equal(r.hours[12].seconds, 3600);
  const sum = r.hours.reduce((s, h) => s + h.seconds, 0);
  assert.equal(sum, r.screenSeconds);
});

test('總數檔依標題列找欄位；對帳只在差很多時顯示', () => {
  const t = P.parseTotals(fx('2026-01-13.csv'));
  assert.deepEqual(t.apps, { [LINE]: 230, [YT]: 21 });
  assert.equal(t.bad, 1);

  const r = day('2026-01-10', null);
  assert.equal(app(r, YT).sysMinutes, 40);    // 事件 10 分 vs 系統 40 分
  assert.equal(app(r, LINE).sysMinutes, null); // 一樣
  const r13 = day('2026-01-13', null);
  assert.equal(app(r13, YT).sysMinutes, null); // 20 vs 21：差不到 10 分
});

test('reconcile 的門檻', () => {
  assert.equal(P.reconcile(5, 8), null);    // 都 < 10 分
  assert.equal(P.reconcile(50, 58), null);  // 差 8 分
  assert.equal(P.reconcile(100, 115), null); // 差 15 分但只有 13%
  assert.equal(P.reconcile(100, 130), 130);
  assert.equal(P.reconcile(0, 25), 25);     // 事件完全沒抓到
  assert.equal(P.reconcile(30, null), null);
});

test('只有總數檔：退回顯示每日總數', () => {
  const r = P.analyzeDay({ date: '2026-01-14', events: null, prevEvents: null, totals: fx('2026-01-10.csv') });
  assert.equal(r.mode, 'totals');
  assert.deepEqual(r.apps.map((a) => [a.package, a.minutes]), [[YT, 40], [LINE, 15]]);
  assert.equal(r.hours, null);
});

test('都沒有檔案', () => {
  const r = P.analyzeDay({ date: '2026-01-14', events: null, prevEvents: null, totals: null });
  assert.equal(r.mode, 'none');
  assert.equal(P.missingMessage('2026-01-14', '2026-01-15', '09:00'), '每天 10:00 後上傳');
  assert.equal(P.missingMessage('2026-01-14', '2026-01-15', '11:00'), '這天沒有手機紀錄');
  assert.equal(P.missingMessage('2026-01-13', '2026-01-15', '09:00'), '這天沒有手機紀錄');
  assert.equal(P.missingMessage('2026-01-15', '2026-01-15', '09:00'), '今天的紀錄明天 10:00 後上傳');
  assert.equal(P.missingMessage('2026-01-16', '2026-01-15', '09:00'), '');
});

test('事件很少標示不完整；不是這一天的事件不計時', () => {
  const text = '2026-01-21 23:00:00,screen,on\n2026-01-21 23:00:01,app,jp.naver.line.android\n';
  const r = P.analyzeDay({ date: '2026-01-20', events: text, prevEvents: null, totals: null });
  assert.equal(r.flags.incomplete, true);
  assert.equal(r.flags.outside, 2);
  assert.equal(r.screenSeconds, 0);
});

test('時段清單：拿掉桌面、同 App 間隔 < 60 秒合併', () => {
  const t0 = P.dayStart('2026-01-30');
  const seg = (a, b, p) => ({ start: t0 + a, end: t0 + b, package: p, seconds: b - a });
  const out = P.mergeTimeline([seg(0, 100, LINE), seg(100, 110, P.LAUNCHER), seg(110, 200, LINE), seg(300, 400, LINE), seg(400, 500, YT)]);
  assert.deepEqual(out.map((s) => [s.package, s.end - s.start, s.seconds]), [[LINE, 200, 190], [LINE, 100, 100], [YT, 100, 100]]);
});
