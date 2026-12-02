# 改善日記（diary-app）

這是一個個人日記 PWA：靜態網頁放在 GitHub Pages，資料由使用者自己部署的 Google Apps Script 讀寫自己的 Google 試算表與 Google Drive。規格見 [SPEC.md](SPEC.md)。

```
手機瀏覽器（GitHub Pages 靜態網頁，PWA）
   │  POST text/plain JSON {token, action, ...}
   ▼
Google Apps Script Web App（以部署者身分執行）
   │  SpreadsheetApp / DriveApp
   ▼
Google 試算表 + Google Drive 照片資料夾
```

- `web/`：前端（純 HTML / CSS / JS，沒有 build step）、`manifest.webmanifest`、`sw.js`（只快取靜態檔）、`privacy.html`、`terms.html`
- `gas/`：Apps Script 後端（`clasp` 推上去）
- `scripts/check-privacy.sh`：隱私檢查（pre-commit 與 CI 都會跑）
- `tests/`：手機使用紀錄分析的單元測試（`node --test tests/*.test.js`，資料全是編的）
- `.github/workflows/pages.yml`：隱私檢查 → 部署 `web/` 到 GitHub Pages

## 登入

兩種方式，結果都是一個存在手機 `localStorage` 的 token，放在每個 POST 的 body 裡：

1. **Google 登入**（建議）：前端用 Google Identity Services 拿到 ID token → API 的 `login` 動作向 Google 驗證（`aud` 是自己的 OAuth 用戶端 ID、email 是 `ALLOWED_EMAIL`）→ 發一個 365 天的 session token。伺服器只存 token 的 SHA-256（Script Property `SESSION_<hash>`），刪掉那個 property 就等於把那支手機登出。
2. **通行碼**：Script Property `API_TOKEN`（給 curl 測試，或 Google 登入不能用的時候）。

API 網址和 OAuth 用戶端 ID 都不寫在 repo 裡：網址在手機「設定」畫面輸入，用戶端 ID 存在 Script Properties，由 `hello` 動作提供給前端。

## API

`doPost` 收 `{action, token, ...}`，回 `{ok:true,data}` 或 `{ok:false,error:{code,message}}`。

| action | 需要登入 | 說明 |
|---|---|---|
| `hello` | 否 | 健康檢查＋Google 登入用的 OAuth 用戶端 ID |
| `login` | 否 | `idToken` → `{session}` |
| `logout` | 是 | 讓目前的 session 失效 |
| `config` | 是 | 試算表、常去餐廳分頁、照片資料夾的網址 |
| `read` | 是 | `keys`（白名單）→ 各分頁的 `string[][]` |
| `appendBody` / `updateBody` | 是 | 新增／修改「身體數據」（只能改最後一筆） |
| `appendSleep` / `updateSleep` | 是 | 新增／修改「睡眠」（一天一筆，日期是起床那天；任何一筆都能改，要帶 `expectDate` 確認是同一列） |
| `listPhotos` / `getPhoto` | 是 | 照片清單／單張照片（只限照片資料夾） |
| `phoneUsage` | 是 | `dates`（最多 10 天）→ 「手機使用紀錄」資料夾裡每天的事件檔、每日總數檔原始文字＋`app-names.json`。解析在前端 `web/phone-usage.js`，規格見 [SPEC-phone-usage.md](SPEC-phone-usage.md) |

## 部署

### 1. Google Cloud：OAuth 同意畫面與用戶端 ID

1. Google Cloud Console → **Google Auth Platform → 品牌塑造**
   - 應用程式首頁：`https://<github 帳號>.github.io/diary-app/`
   - 隱私權政策：`https://<github 帳號>.github.io/diary-app/privacy.html`
   - 服務條款：`https://<github 帳號>.github.io/diary-app/terms.html`
   - 授權網域：`<github 帳號>.github.io`
2. **目標對象**：發布狀態「測試中」，把自己的 Google 帳號加進測試使用者（只用 openid / email / profile，不需要驗證）。
3. **用戶端 → 建立用戶端 → 網頁應用程式**
   - 已授權的 JavaScript 來源：`https://<github 帳號>.github.io`（本機測試可以再加 `http://localhost:8000`）
   - 不需要重新導向 URI
4. 把用戶端 ID 填進 Apps Script 的 Script Property `GOOGLE_CLIENT_ID`。

### 2. Apps Script

```sh
npm i -g @google/clasp
clasp login
clasp create --type standalone --title "改善日記 API" --parentId <資料夾ID> --rootDir gas
clasp push
```

到 Apps Script 編輯器 → 專案設定 → 指令碼屬性，填入 `SPREADSHEET_ID`、`PHOTO_FOLDER_ID`、`PHONE_USAGE_FOLDER_ID`、`API_TOKEN`、`GOOGLE_CLIENT_ID`（`ALLOWED_EMAIL` 可省略，預設是部署者本人），格式見 `gas/setup.example.js`。執行任一函式完成授權後部署：

```sh
clasp deploy --description "v1"            # 第一次
clasp deploy -i <deploymentId> --description "v2"   # 之後更新，網址不變
```

### 3. GitHub Pages

repo 的 Settings → Pages → Source 選 **GitHub Actions**。push 到 `main` 就會自動跑隱私檢查並部署。

### 4. 手機

打開 `https://<github 帳號>.github.io/diary-app/` → 設定：貼上 API 網址 → 連線 → 用 Google 登入。
加到主畫面：iPhone Safari「分享 → 加入主畫面」；Android Chrome「⋮ → 安裝應用程式」。

## 隱私

repo 是公開的。試算表 / Drive / Apps Script 的 ID、Web App 網址、token、email、任何真實資料都不能 commit。

```sh
scripts/install-hooks.sh            # 安裝 pre-commit hook
scripts/check-privacy.sh --history  # push 前檢查整個歷史
```
