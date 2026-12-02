/**
 * 改善日記 API（Google Apps Script Web App）
 *
 * 前端用 POST 送 text/plain 的 JSON：{ token, action, ...參數 }
 * 回應：{ ok:true, data } 或 { ok:false, error:{ code, message } }
 *
 * 登入方式有兩種，都換成同一個 token 放在 body：
 *   1. Google 登入：前端拿到 Google ID token → action "login" → 伺服器確認是本人 → 發一個長效 session token
 *   2. 通行碼：Script Property API_TOKEN（給 curl 測試或 Google 登入不能用的時候）
 *
 * Script Properties（專案設定 → 指令碼屬性）：
 *   SPREADSHEET_ID    試算表「改善日記資料」的 ID
 *   PHOTO_FOLDER_ID   「飲食紀錄/照片」資料夾 ID
 *   API_TOKEN         隨機通行碼，至少 40 字元
 *   GOOGLE_CLIENT_ID  OAuth 用戶端 ID（Google 登入用，不填就只能用通行碼）
 *   ALLOWED_EMAIL     允許登入的 Google 帳號（不填就用部署者本人的帳號）
 *   PHONE_USAGE_FOLDER_ID 「手機使用紀錄」資料夾 ID（Automate 上傳的事件檔、每日總數檔、app-names.json）
 *   SESSION_<hash>    登入後自動產生；刪掉就等於把那支手機登出
 */

const SHEETS = {
  body: ['身體數據', 5],
  rest: ['常去餐廳', 8],
  time: ['時間分配', 5],
  exercise: ['運動', 8],
  food: ['飲食', 3],
  screen: ['螢幕使用', 4],
  screenHours: ['螢幕時段', 4],
  daily: ['每日摘要', 5],
  weekly: ['每週觀察', 3],
  sleep: ['睡眠', 5],
};

const SESSION_PREFIX = 'SESSION_';
const SESSION_DAYS = 365;
const MAX_SESSIONS = 20;
const CACHE_SECONDS = 60;
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

class ApiError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/* ---------------- 入口 ---------------- */

function doGet() {
  return json_({ ok: true, data: { service: 'kaishan-api' } });
}

function doPost(e) {
  try {
    let req;
    try {
      req = JSON.parse((e && e.postData && e.postData.contents) || '');
    } catch (_) {
      throw new ApiError('bad_request', 'body 不是 JSON');
    }
    if (!req || typeof req !== 'object' || typeof req.action !== 'string') {
      throw new ApiError('bad_request', '缺少 action');
    }

    // 不需要登入的動作
    if (req.action === 'hello') return json_({ ok: true, data: hello_() });
    if (req.action === 'login') return json_({ ok: true, data: login_(req.idToken) });

    const session = authorize_(req.token);
    const data = route_(req, session);
    return json_({ ok: true, data: data });
  } catch (err) {
    if (err instanceof ApiError) {
      return json_({ ok: false, error: { code: err.code, message: err.message } });
    }
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: { code: 'server_error', message: '伺服器發生錯誤' } });
  }
}

function route_(req, session) {
  switch (req.action) {
    case 'config': return config_();
    case 'read': return read_(req.keys);
    case 'appendBody': return appendBody_(req.row);
    case 'updateBody': return updateBody_(req.rowNumber, req.row);
    case 'appendSleep': return appendSleep_(req.row);
    case 'updateSleep': return updateSleep_(req.rowNumber, req.row, req.expectDate);
    case 'listPhotos': return listPhotos_();
    case 'getPhoto': return getPhoto_(req.id);
    case 'phoneUsage': return phoneUsage_(req.dates);
    case 'logout': return logout_(session);
    default: throw new ApiError('bad_request', '不認得的 action');
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function props_() {
  return PropertiesService.getScriptProperties();
}

function requireProp_(name) {
  const v = props_().getProperty(name);
  if (!v) throw new ApiError('server_error', '伺服器還沒設定 ' + name);
  return v;
}

/* ---------------- 登入 ---------------- */

function hello_() {
  const clientId = props_().getProperty('GOOGLE_CLIENT_ID') || '';
  return { service: 'kaishan-api', googleClientId: clientId };
}

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); })
    .join('');
}

function safeEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 回傳 session 的 property key；通行碼登入回傳 null。錯了就丟 bad_token。 */
function authorize_(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) {
    throw new ApiError('bad_token', '通行碼不對');
  }
  const p = props_();
  const apiToken = p.getProperty('API_TOKEN');
  if (apiToken && apiToken.length >= 40 && safeEqual_(token, apiToken)) return null;

  const key = SESSION_PREFIX + sha256Hex_(token);
  const raw = p.getProperty(key);
  if (raw) {
    let s = null;
    try { s = JSON.parse(raw); } catch (_) { s = null; }
    if (s && s.exp > Date.now()) return key;
    p.deleteProperty(key);
  }
  throw new ApiError('bad_token', '通行碼不對');
}

function allowedEmail_() {
  const v = props_().getProperty('ALLOWED_EMAIL');
  if (v) return v.trim().toLowerCase();
  const me = Session.getEffectiveUser().getEmail();
  if (!me) throw new ApiError('server_error', '伺服器還沒設定 ALLOWED_EMAIL');
  return me.toLowerCase();
}

function login_(idToken) {
  const clientId = props_().getProperty('GOOGLE_CLIENT_ID');
  if (!clientId) throw new ApiError('not_allowed', '這個 API 沒有開啟 Google 登入');
  if (typeof idToken !== 'string' || idToken.length < 100 || idToken.length > 4096) {
    throw new ApiError('bad_request', '缺少 Google 登入資料');
  }

  // 交給 Google 驗證簽章與有效期限
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), {
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new ApiError('bad_token', 'Google 登入沒有通過驗證');
  const info = JSON.parse(res.getContentText());

  const issOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  const verified = info.email_verified === true || info.email_verified === 'true';
  const email = String(info.email || '').toLowerCase();
  if (!issOk || info.aud !== clientId || !verified || Number(info.exp) * 1000 < Date.now()) {
    throw new ApiError('bad_token', 'Google 登入沒有通過驗證');
  }
  if (email !== allowedEmail_()) {
    throw new ApiError('not_allowed', '這個 Google 帳號沒有權限');
  }

  const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = props_();
    pruneSessions_(p);
    p.setProperty(SESSION_PREFIX + sha256Hex_(token), JSON.stringify({
      created: Date.now(),
      exp: Date.now() + SESSION_DAYS * 864e5,
    }));
  } finally {
    lock.releaseLock();
  }
  return { session: token, days: SESSION_DAYS };
}

/** 清掉過期的 session，太多就刪最舊的，只留 MAX_SESSIONS - 1 個給新的用。 */
function pruneSessions_(p) {
  const all = p.getProperties();
  const list = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    let s = null;
    try { s = JSON.parse(all[k]); } catch (_) { s = null; }
    if (!s || !(s.exp > Date.now())) p.deleteProperty(k);
    else list.push({ k: k, created: s.created || 0 });
  });
  list.sort(function (a, b) { return a.created - b.created; });
  while (list.length >= MAX_SESSIONS) p.deleteProperty(list.shift().k);
}

function logout_(sessionKey) {
  if (sessionKey) props_().deleteProperty(sessionKey);
  return { loggedOut: true };
}

/* ---------------- 讀取 ---------------- */

function spreadsheet_() {
  return SpreadsheetApp.openById(requireProp_('SPREADSHEET_ID'));
}

function config_() {
  const ss = spreadsheet_();
  const rest = ss.getSheetByName(SHEETS.rest[0]);
  const folderId = props_().getProperty('PHOTO_FOLDER_ID');
  return {
    spreadsheetUrl: ss.getUrl(),
    restaurantsUrl: rest ? ss.getUrl() + '#gid=' + rest.getSheetId() : '',
    photoFolderUrl: folderId ? 'https://drive.google.com/drive/folders/' + folderId : '',
  };
}

function readSheet_(ss, key) {
  const def = SHEETS[key];
  const sheet = ss.getSheetByName(def[0]);
  if (!sheet) throw new ApiError('server_error', '找不到分頁「' + def[0] + '」');
  const last = sheet.getLastRow();
  if (last < 1) return [];
  const values = sheet.getRange(1, 1, last, def[1]).getDisplayValues();
  while (values.length && values[values.length - 1].every(function (v) { return v === ''; })) values.pop();
  return values;
}

function read_(keys) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 20) {
    throw new ApiError('bad_request', 'keys 要是陣列');
  }
  keys.forEach(function (k) {
    if (typeof k !== 'string' || !Object.prototype.hasOwnProperty.call(SHEETS, k)) {
      throw new ApiError('bad_request', '不允許的 key');
    }
  });

  const cache = CacheService.getScriptCache();
  const out = {};
  const hits = cache.getAll(keys.map(function (k) { return 'read:' + k; }));
  let ss = null;
  keys.forEach(function (k) {
    const hit = hits['read:' + k];
    if (hit) {
      out[k] = JSON.parse(hit);
      return;
    }
    if (!ss) ss = spreadsheet_();
    out[k] = readSheet_(ss, k);
    try {
      cache.put('read:' + k, JSON.stringify(out[k]), CACHE_SECONDS);
    } catch (_) {
      // 超過快取大小上限（100KB）就不快取
    }
  });
  return out;
}

/* ---------------- 寫入：身體數據 ---------------- */

function toNumberOrBlank_(v, lo, hi, label) {
  if (v === '' || v === null || v === undefined) return '';
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  if (!isFinite(n) || n < lo || n > hi) throw new ApiError('bad_request', label + '要在 ' + lo + '–' + hi + ' 之間');
  return Math.round(n * 10) / 10;
}

function validRealDate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

function cleanBodyRow_(row) {
  if (!row || typeof row !== 'object') throw new ApiError('bad_request', '缺少 row');
  const date = String(row.date || '');
  const time = String(row.time || '');
  if (!validRealDate_(date)) throw new ApiError('bad_request', '日期格式要是 YYYY-MM-DD');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ApiError('bad_request', '時間格式要是 HH:MM');
  const weight = toNumberOrBlank_(row.weight, 30, 200, '體重');
  const bodyFat = toNumberOrBlank_(row.bodyFat, 3, 70, '體脂');
  if (weight === '' && bodyFat === '') throw new ApiError('bad_request', '體重或體脂至少填一個');
  let note = String(row.note == null ? '' : row.note).trim();
  if (note.length > 200) throw new ApiError('bad_request', '備註最多 200 字');
  if (/^[=+\-@]/.test(note)) note = "'" + note; // 防公式注入
  return [date, time, weight, bodyFat, note];
}

/** 最後一個 A 欄有值的列號（1 是標題列）。 */
function lastDataRow_(sheet) {
  const last = sheet.getLastRow();
  if (last < 2) return 1;
  const col = sheet.getRange(1, 1, last, 1).getDisplayValues();
  for (let i = col.length - 1; i >= 1; i--) if (col[i][0] !== '') return i + 1;
  return 1;
}

function writeBodyRow_(sheet, rowNumber, values) {
  // 日期、時間存成文字，跟現有資料一致
  sheet.getRange(rowNumber, 1, 1, 2).setNumberFormat('@');
  sheet.getRange(rowNumber, 1, 1, 5).setValues([values]);
}

function withSheet_(key, fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new ApiError('server_error', '有其他寫入正在進行，等一下再試');
  try {
    const name = SHEETS[key][0];
    const sheet = spreadsheet_().getSheetByName(name);
    if (!sheet) throw new ApiError('server_error', '找不到分頁「' + name + '」');
    const result = fn(sheet);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove('read:' + key);
    return result;
  } finally {
    lock.releaseLock();
  }
}

function withBodySheet_(fn) {
  return withSheet_('body', fn);
}

function appendBody_(row) {
  const values = cleanBodyRow_(row);
  return withBodySheet_(function (sheet) {
    const rowNumber = lastDataRow_(sheet) + 1;
    writeBodyRow_(sheet, rowNumber, values);
    return { rowNumber: rowNumber };
  });
}

function updateBody_(rowNumber, row) {
  const values = cleanBodyRow_(row);
  if (!Number.isInteger(rowNumber) || rowNumber < 2) throw new ApiError('bad_request', 'rowNumber 不對');
  return withBodySheet_(function (sheet) {
    if (rowNumber !== lastDataRow_(sheet)) throw new ApiError('conflict', '只能修改最新一筆');
    writeBodyRow_(sheet, rowNumber, values);
    return { rowNumber: rowNumber };
  });
}

/* ---------------- 寫入：睡眠 ---------------- */
// 一天一筆：日期是起床那天，入睡通常是前一天晚上，所以時數跨午夜也照算。

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function cleanSleepRow_(row) {
  if (!row || typeof row !== 'object') throw new ApiError('bad_request', '缺少 row');
  const date = String(row.date || '');
  const start = String(row.start || '');
  const end = String(row.end || '');
  if (!validRealDate_(date)) throw new ApiError('bad_request', '日期格式要是 YYYY-MM-DD');
  if (!HHMM_RE.test(start) || !HHMM_RE.test(end)) throw new ApiError('bad_request', '時間格式要是 HH:MM');
  const toMin = function (t) { return Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); };
  const minutes = (toMin(end) - toMin(start) + 1440) % 1440;
  if (minutes < 10) throw new ApiError('bad_request', '入睡和起床時間太接近了');
  let note = String(row.note == null ? '' : row.note).trim();
  if (note.length > 200) throw new ApiError('bad_request', '備註最多 200 字');
  if (/^[=+\-@]/.test(note)) note = "'" + note;
  return [date, start, end, Math.round(minutes / 6) / 10, note];
}

function writeSleepRow_(sheet, rowNumber, values) {
  sheet.getRange(rowNumber, 1, 1, 3).setNumberFormat('@');
  sheet.getRange(rowNumber, 1, 1, 5).setValues([values]);
}

function sleepDates_(sheet) {
  const last = lastDataRow_(sheet);
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 1).getDisplayValues().map(function (r) { return r[0]; });
}

function appendSleep_(row) {
  const values = cleanSleepRow_(row);
  return withSheet_('sleep', function (sheet) {
    if (sleepDates_(sheet).indexOf(values[0]) >= 0) {
      throw new ApiError('conflict', values[0] + ' 已經記過了，要改請按表格裡的「改」');
    }
    const rowNumber = lastDataRow_(sheet) + 1;
    writeSleepRow_(sheet, rowNumber, values);
    return { rowNumber: rowNumber };
  });
}

/** 可以改任何一筆，但那一列的日期要跟前端看到的一樣（避免試算表被排序過後改錯列）。 */
function updateSleep_(rowNumber, row, expectDate) {
  const values = cleanSleepRow_(row);
  if (!Number.isInteger(rowNumber) || rowNumber < 2) throw new ApiError('bad_request', 'rowNumber 不對');
  return withSheet_('sleep', function (sheet) {
    const dates = sleepDates_(sheet);
    const current = dates[rowNumber - 2];
    if (current === undefined || current !== expectDate) {
      throw new ApiError('conflict', '試算表的資料變了，請重新整理後再改');
    }
    if (values[0] !== current && dates.indexOf(values[0]) >= 0) {
      throw new ApiError('conflict', values[0] + ' 已經有一筆了');
    }
    writeSleepRow_(sheet, rowNumber, values);
    return { rowNumber: rowNumber };
  });
}

/* ---------------- 照片 ---------------- */

function photoFolderId_() {
  return requireProp_('PHOTO_FOLDER_ID');
}

function listPhotos_() {
  const it = DriveApp.getFolderById(photoFolderId_()).getFiles();
  const out = [];
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    out.push({ id: f.getId(), name: f.getName(), mimeType: f.getMimeType(), url: f.getUrl() });
  }
  return out;
}

function getPhoto_(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new ApiError('bad_request', 'id 不對');
  let file;
  try {
    file = DriveApp.getFileById(id);
  } catch (_) {
    throw new ApiError('not_allowed', '不能讀這個檔案');
  }
  const folderId = photoFolderId_();
  let inFolder = false;
  const parents = file.getParents();
  while (parents.hasNext()) if (parents.next().getId() === folderId) inFolder = true;
  if (!inFolder || file.isTrashed()) throw new ApiError('not_allowed', '不能讀這個檔案');
  if (file.getSize() > MAX_PHOTO_BYTES) throw new ApiError('bad_request', '照片太大，請到 Google Drive 開啟');
  const blob = file.getBlob();
  return { mimeType: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/* ---------------- 手機使用紀錄 ---------------- */
// 只回傳原始文字，解析在前端（web/phone-usage.js）。規格見 SPEC-phone-usage.md。

const PHONE_MAX_DATES = 10;
const PHONE_RECENT_CACHE = 600;    // 前兩天（含昨天）：10 分鐘
const PHONE_OLD_CACHE = 6 * 3600;  // 更早的檔案不會再變
const PHONE_NULL = '__phone_file_missing__'; // 快取「找不到檔案」用的記號

function phoneFolder_() {
  return DriveApp.getFolderById(requireProp_('PHONE_USAGE_FOLDER_ID'));
}

/** 資料夾直屬、沒有丟到垃圾桶、名稱完全相同的檔案中，最後修改的那一個；沒有就 null。 */
function latestFileText_(folder, name) {
  const it = folder.getFilesByName(name);
  let best = null;
  while (it.hasNext()) {
    const f = it.next();
    if (f.isTrashed()) continue;
    if (!best || f.getLastUpdated().getTime() > best.getLastUpdated().getTime()) best = f;
  }
  return best ? best.getBlob().getDataAsString('UTF-8') : null;
}

function phoneUsage_(dates) {
  if (!Array.isArray(dates) || !dates.length || dates.length > PHONE_MAX_DATES) {
    throw new ApiError('bad_request', 'dates 要是 1–' + PHONE_MAX_DATES + ' 個日期');
  }
  dates.forEach(function (d) {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new ApiError('bad_request', '日期格式要是 YYYY-MM-DD');
  });

  const today = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM-dd');
  const recentFrom = Utilities.formatDate(new Date(Date.now() - 2 * 864e5), 'Asia/Taipei', 'yyyy-MM-dd');
  const cache = CacheService.getScriptCache();
  let folder = null;
  const getFolder = function () { return folder || (folder = phoneFolder_()); };

  const read = function (name, seconds) {
    const key = 'phone:' + name;
    const hit = cache.get(key);
    if (hit !== null) return hit === PHONE_NULL ? null : hit;
    const text = latestFileText_(getFolder(), name);
    try {
      cache.put(key, text === null ? PHONE_NULL : text, seconds);
    } catch (_) {
      // 超過快取大小上限（100KB）就不快取
    }
    return text;
  };

  const files = {};
  dates.forEach(function (d) {
    if (files[d]) return;
    if (d >= today) { // 當天（和之後）的檔案還沒上傳
      files[d] = { events: null, totals: null };
      return;
    }
    const ttl = d >= recentFrom ? PHONE_RECENT_CACHE : PHONE_OLD_CACHE;
    files[d] = { events: read('events-' + d + '.csv', ttl), totals: read(d + '.csv', ttl) };
  });

  let appNames = {};
  try {
    const raw = read('app-names.json', PHONE_RECENT_CACHE);
    const obj = raw === null ? null : JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      Object.keys(obj).forEach(function (k) { if (typeof obj[k] === 'string') appNames[k] = obj[k]; });
    }
  } catch (_) {
    appNames = {};
  }
  return { files: files, appNames: appNames };
}
