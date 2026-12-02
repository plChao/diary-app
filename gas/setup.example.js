/**
 * Script Properties 設定範本（這個檔案只有佔位字，可以 commit）。
 *
 * 方法一（建議）：Apps Script 編輯器 → 專案設定 → 指令碼屬性，手動新增下面這些 key。
 *
 * 方法二：把這個檔案複製成 gas/setup.local.js（.gitignore 會擋住 *.local.*），
 *   填好真實值 → clasp push → 在編輯器執行 setupProperties 一次
 *   → 刪掉 gas/setup.local.js → 再 clasp push 一次，把它從 Apps Script 專案移除。
 *
 * API_TOKEN 可以用 `openssl rand -base64 32` 產生。
 * ALLOWED_EMAIL 留空就會用部署者本人的 Google 帳號。
 */
function setupPropertiesExample() {
  const values = {
    SPREADSHEET_ID: '<SPREADSHEET_ID>',
    PHOTO_FOLDER_ID: '<PHOTO_FOLDER_ID>',
    PHONE_USAGE_FOLDER_ID: '<「手機使用紀錄」資料夾 ID>',
    API_TOKEN: '<至少 40 字元的隨機字串>',
    GOOGLE_CLIENT_ID: '<OAuth 用戶端 ID>.apps.googleusercontent.com',
    ALLOWED_EMAIL: '',
  };
  Object.keys(values).forEach(function (k) {
    if (/^<.*>/.test(values[k])) throw new Error('請先把 ' + k + ' 換成真實值');
  });
  const p = PropertiesService.getScriptProperties();
  Object.keys(values).forEach(function (k) {
    if (values[k]) p.setProperty(k, values[k]);
  });
  if (!values.ALLOWED_EMAIL) p.setProperty('ALLOWED_EMAIL', Session.getEffectiveUser().getEmail());
  console.log('Script Properties 設定完成：' + Object.keys(p.getProperties()).filter(function (k) {
    return k.indexOf('SESSION_') !== 0;
  }).join(', '));
}
