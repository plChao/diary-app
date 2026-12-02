/* 改善日記：Apps Script API 包裝
 * 設定（API 網址、登入後的 token）只存在這支手機的 localStorage，
 * token 放在 POST body，不放網址、不寫 cookie、不印 log。
 */
const API = (() => {
  const KEY = 'kaishan.settings.v1';

  const load = () => {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      return s && typeof s.url === 'string' ? s : null;
    } catch (_) {
      return null;
    }
  };
  let settings = load();

  const MESSAGES = {
    bad_token: '登入已失效或通行碼不對，請到設定重新登入。',
    not_allowed: '沒有權限讀取這個項目。',
    bad_request: '送出的資料格式不對。',
    conflict: '只能修改最新一筆；可能有新的紀錄，請重新整理後再試。',
    server_error: 'Google 暫時沒有回應，等一下再試。',
    server_unavailable: 'Google 暫時沒有回應，等一下再試。',
    network: '連不上，請檢查網路。',
    bad_url: 'API 網址好像不對，請到設定檢查。',
    no_settings: '還沒有設定，請先到設定登入。',
  };

  class ApiError extends Error {
    constructor(code, message) {
      super(message || MESSAGES[code] || '發生錯誤');
      this.code = code;
    }
  }

  const validUrl = (u) => /^https:\/\/script\.google(usercontent)?\.com\/.+/.test(String(u || '').trim());

  async function post(url, body, timeoutMs = 30000) {
    if (!validUrl(url)) throw new ApiError('bad_url');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        redirect: 'follow',
        cache: 'no-store',
        credentials: 'omit',
        signal: ctl.signal,
      });
    } catch (e) {
      throw new ApiError(e && e.name === 'AbortError' ? 'server_unavailable' : 'network');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new ApiError(res.status === 404 ? 'bad_url' : 'server_unavailable');
    let out;
    try {
      out = await res.json();
    } catch (_) {
      // 回傳 HTML（例如 Google 的登入頁）通常是網址或部署的存取權設定不對
      throw new ApiError('bad_url');
    }
    if (!out || typeof out !== 'object') throw new ApiError('server_unavailable');
    if (!out.ok) {
      const code = (out.error && out.error.code) || 'server_error';
      // 伺服器的 message 只給開發用；畫面上用固定文案
      const msg = out.error && out.error.message;
      throw new ApiError(code, code === 'bad_request' && msg ? MESSAGES.bad_request + '（' + msg + '）' : code === 'conflict' && msg ? msg : undefined);
    }
    return out.data;
  }

  return {
    ApiError,
    MESSAGES,
    validUrl,
    get settings() {
      return settings;
    },
    save(next) {
      settings = next;
      localStorage.setItem(KEY, JSON.stringify(next));
    },
    clear() {
      settings = null;
      localStorage.removeItem(KEY);
    },
    /** 不需要登入的呼叫（hello、login），網址可以是還沒存的 */
    open(url, action, params = {}) {
      return post(url, { action, ...params });
    },
    /** 需要登入的呼叫；opt 可以帶還沒存的 {url, token} 來測試 */
    call(action, params = {}, opt) {
      const s = opt || settings;
      if (!s || !s.url || !s.token) return Promise.reject(new ApiError('no_settings'));
      return post(s.url, { ...params, token: s.token, action }, action === 'getPhoto' ? 60000 : 30000);
    },
  };
})();
