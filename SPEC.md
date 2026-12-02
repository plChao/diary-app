# 改善日記 app：搬到 GitHub Pages（Functional Spec）

> 給 Claude Code：這份是規格。請照「方案二：Google Apps Script 當中介 API」實作並部署。
> 本檔案**不含任何私人資料**，可以放進公開 repo。私人設定在 `private/`（見第 2 節），那個資料夾永遠不能進 git。

---

## 0. 目標

把目前放在 claude.ai artifact 裡的「改善日記」app（兩個分頁：記錄、週總整）搬到 **GitHub Pages**（公開 repo），資料改由 **Google Apps Script Web App** 讀寫使用者的 Google 試算表與 Google Drive 照片。

- 手機打開就能用，**不需要 Google 登入**
- 功能與畫面跟現在的 app 一致（參考檔見 2.2）
- 可以安裝到手機主畫面（PWA）
- **公開 repo 裡沒有任何私人資料**（第 6 節是硬性規定）

不在範圍內：改試算表結構、改每日／每週的自動排程（那些由 claude.ai 的排程任務維護，會繼續用同一份試算表）。

---

## 1. 架構

```
手機瀏覽器 (GitHub Pages 靜態網頁, PWA)
   │  fetch POST, body = text/plain JSON {token, action, ...}
   ▼
Google Apps Script Web App（以使用者本人身分執行，存取權：任何人）
   │  SpreadsheetApp / DriveApp
   ▼
試算表「改善日記資料」 + Drive「飲食紀錄/照片」資料夾
```

- 前端：純靜態 HTML / CSS / JS，**不需要 build step**（不要引入 React、打包工具）
- 後端：Apps Script（V8），用 `clasp` 從 repo 的 `gas/` 推上去
- 所有 ID、token 都存在 Apps Script 的 **Script Properties**，前端程式碼裡一個都沒有
- 前端的 API 網址與 token 由使用者第一次打開時在「設定」畫面輸入，存在手機瀏覽器的 `localStorage`

---

## 2. 輸入檔案（使用者提供，放在 repo 根目錄的 `private/`）

### 2.1 `private/ids.md`
裡面有：試算表 ID、「改善日記」根資料夾 ID、照片資料夾 ID。用來設定 Script Properties 和 `clasp create --parentId`，**不能**複製進任何會 commit 的檔案。

### 2.2 `private/reference-app.html`
目前 claude.ai 版 app 的完整程式碼（ID 已換成佔位字），是**畫面、文案、互動邏輯的參考**。新版要盡量保持一樣的外觀與行為，只把資料來源從 `window.claude` MCP 換成第 4 節的 API。

---

## 3. 「全部放在同一個資料夾」規定

- 所有相關的 Google 檔案都要在使用者 Google Drive 的 **「改善日記」資料夾**（ID 在 `private/ids.md`）裡：
  - 試算表「改善日記資料」：已經在裡面，**不要搬、不要複製、不要改名**
  - Apps Script 專案：用 **standalone** 專案建立在這個資料夾裡  
    `clasp create --type standalone --title "改善日記 API" --parentId <改善日記資料夾ID>`
  - 如果實作過程需要新的試算表或檔案（原則上不需要），一律建在這個資料夾裡
- 不要在 Drive 其他地方建立任何檔案

---

## 4. 後端：Apps Script API

### 4.1 Script Properties
| Key | 內容 |
|---|---|
| `SPREADSHEET_ID` | 試算表「改善日記資料」的 ID |
| `PHOTO_FOLDER_ID` | 「飲食紀錄/照片」資料夾 ID |
| `API_TOKEN` | 隨機 token，至少 40 字元（用 `openssl rand -base64 32` 之類產生），只給使用者本人 |

設定方式：寫一個 `gas/setup.example.js` 範本說明用法；實際值由使用者在 Apps Script 編輯器「專案設定 → 指令碼屬性」手動填，或在本機執行一次後刪除。**含真實值的檔案不能 commit。**

### 4.2 `appsscript.json`
- `timeZone`: `Asia/Taipei`
- `runtimeVersion`: `V8`
- `webapp`: `executeAs: USER_DEPLOYING`, `access: ANYONE_ANONYMOUS`
- `oauthScopes` 只要最少的：
  - `https://www.googleapis.com/auth/spreadsheets`
  - `https://www.googleapis.com/auth/drive.readonly`

### 4.3 呼叫方式
- 只用 `doPost(e)`；body 是 JSON 字串，前端用 `Content-Type: text/plain;charset=utf-8` 送出（避免 CORS preflight）
- token 放在 body，**不要放在網址 query**（避免出現在瀏覽紀錄或 log）
- 回應一律 `ContentService.createTextOutput(JSON.stringify(...)).setMimeType(JSON)`
  - 成功：`{ok:true, data:...}`
  - 失敗：`{ok:false, error:{code, message}}`，code 例如 `bad_token`、`bad_request`、`not_allowed`、`conflict`、`server_error`
- token 錯誤時回 `bad_token`，不要透露其他資訊
- `doGet` 只回 `{ok:true, data:{service:"kaishan-api"}}` 之類的健康檢查，不回任何資料

### 4.4 Actions

| action | 參數 | 行為 |
|---|---|---|
| `config` | — | 回傳 `{spreadsheetUrl, photoFolderUrl}`，讓前端頁尾的連結不用把 ID 寫在程式碼裡 |
| `read` | `keys: string[]` | 讀取指定分頁，回傳 `{[key]: string[][]}`（含標題列） |
| `appendBody` | `row: {date,time,weight,bodyFat,note}` | 在「身體數據」新增一列 |
| `updateBody` | `rowNumber, row` | 修改「身體數據」的某一列，**只允許最後一筆資料列**，否則回 `conflict` |
| `appendSleep` | `row: {date,start,end,note}` | 在「睡眠」新增一列；同一天已經有就回 `conflict`。時數由伺服器算（跨午夜） |
| `updateSleep` | `rowNumber, expectDate, row` | 修改「睡眠」任一列；那一列的日期不是 `expectDate` 就回 `conflict` |
| `listPhotos` | — | 列出照片資料夾裡未刪除的檔案：`[{id,name,mimeType,url}]` |
| `getPhoto` | `id` | 回傳 `{mimeType, base64}`；**先確認這個檔案的上層資料夾是照片資料夾**，否則回 `not_allowed` |

`read` 的 key 只能是白名單（前端不能傳任意 range）：

| key | 分頁名稱 | 範圍 |
|---|---|---|
| `body` | 身體數據 | A:E |
| `rest` | 常去餐廳 | A:H（H 是 Google 地圖連結） |
| `time` | 時間分配 | A:E |
| `exercise` | 運動 | A:H |
| `food` | 飲食 | A:C |
| `screen` | 螢幕使用 | A:D |
| `screenHours` | 螢幕時段 | A:D |
| `daily` | 每日摘要 | A:E |
| `weekly` | 每週觀察 | A:C |
| `sleep` | 睡眠 | A:E（日期, 入睡, 起床, 時數, 備註） |

讀取細節：
- 用 `getDisplayValues()`（回傳畫面上看到的字串，跟原本 Sheets API `get_values` 的結果一致；日期是 `YYYY-MM-DD` 字串）
- 去掉尾端全空的列
- 可以用 `CacheService` 快取 60 秒，但寫入後要清掉 `body` 的快取

寫入細節（appendBody / updateBody）：
- 伺服器端再驗證一次：日期 `YYYY-MM-DD`、時間 `HH:MM`、體重 30–200 或空白、體脂 3–70 或空白、兩者至少一個、備註 ≤ 200 字
- 日期、時間要**存成文字**（先把那兩欄設成純文字格式，或寫入時保持字串），跟現有資料一致
- 防公式注入：備註開頭是 `= + - @` 時前面加 `'`
- 用 `LockService` 避免同時寫入
- 欄位順序：日期, 時間, 體重kg, 體脂%, 備註

### 4.5 不能改的東西
試算表的分頁名稱、欄位名稱、欄位順序都**不能改**。claude.ai 的每日總結、每週總整排程會繼續寫進這些分頁。

---

## 5. 前端

### 5.1 檔案結構（建議）
```
web/
  index.html
  styles.css
  app.js
  api.js            # 包裝 fetch，統一錯誤處理
  manifest.webmanifest
  sw.js
  icons/            # 192、512、maskable、apple-touch-icon
```

### 5.2 設定畫面（新增）
- 第一次打開（localStorage 沒有設定）時顯示：輸入「API 網址」「通行碼（token）」→ 按「測試並儲存」→ 呼叫 `config` 成功才存
- 兩個分頁之外加一個不顯眼的「設定」入口（例如頁尾連結或右上角），可以修改或清除設定
- token 欄位用 `type=password`，可切換顯示
- 不要把設定放進網址、cookie 或任何 log

### 5.3 記錄分頁、週總整分頁
照 `private/reference-app.html` 的畫面與行為做，包含：
- 記錄：今天量了沒（沒量顯示輸入格、量了收起來並顯示「今天量好了」）、體重體脂輸入與驗證、只能改最新一筆、最近 14 筆、體重與體脂的 7 天平均趨勢圖、**現在吃什麼**（依台灣時間時段、營業時間、公休推薦，每分鐘更新）
- 週總整：週六到週五、上一週／下一週／回到本週、重點數字、每天 24 小時色條（點色塊看內容）、各類別時數、每日一句話、運動、Mac 使用（每天、App、時段）、飲食＋照片按鈕（點了才下載那一張）、本週觀察
- 所有時間計算都用 **Asia/Taipei**
- 顏色、字體、版面沿用參考檔

需要調整的地方：
- 把 `window.claude` / MCP 相關程式碼全部換成 `api.js`
- 錯誤訊息改成這個架構的情境（例如「通行碼不對，請到設定重新輸入」「連不上，請檢查網路」「Google 暫時沒有回應，等一下再試」）
- 寫入失敗而且不確定有沒有存進去時，保留原本的提示：「可能已經存進去了，請先看下面的最近紀錄再決定要不要重按」
- 頁尾的試算表、照片資料夾連結改成用 `config` 回傳的網址，拿不到就不顯示
- 文案更新：每日總結現在是**每天下午**自動更新前一天；週總整是**每週六下午**整理（參考檔裡寫「每天早上」「每週五下午」是舊的）

### 5.4 PWA
- `manifest.webmanifest`：name「改善日記」、`display: standalone`、`start_url` 與 `scope` 用相對路徑（GitHub Pages 會在子路徑 `/<repo>/` 底下）
- `sw.js` **只快取靜態檔案**（HTML/CSS/JS/icons），**絕不快取 API 回應**
- 更新策略：新版 sw 啟用後重新整理一次即可
- Google Fonts 可以照用；離線時退回系統字體即可

### 5.5 資料快取（前端）
- 記憶體內快取即可；可以用 `sessionStorage` 暫存上次讀到的資料讓畫面先出現，但不要存進 `localStorage` 長期保留（除了 API 網址與 token）

---

## 6. 隱私與公開 repo 規定（硬性）

repo 是公開的。以下東西**任何時候都不能出現在 repo（包含 commit 歷史、測試資料、README、截圖、issue、Actions log）**：

- 試算表 ID、任何 Drive 檔案／資料夾 ID、Apps Script 的 scriptId 與 deployment ID、Web App 網址（`script.google.com/macros/s/...`）
- `API_TOKEN` 或任何密碼、OAuth 憑證（`~/.clasprc.json` 絕不能複製進 repo）
- Email 地址
- 使用者的真實資料：體重、體脂、飲食、餐廳清單內容、時間分配、螢幕使用、日記內容、照片
- `private/` 資料夾裡的任何內容

具體做法：
1. **第一個 commit 之前**就建立 `.gitignore`，包含：
   ```
   private/
   .clasp.json
   .clasprc.json
   *.local.*
   .env*
   ```
   提供 `.clasp.json.example`（scriptId 留空）。
2. 寫 `scripts/check-privacy.sh`：
   - 讀取 `private/ids.md` 裡的每個 ID，`git grep` 確認沒有出現在任何追蹤中的檔案
   - 搜尋這些 pattern：`docs.google.com/spreadsheets/d/`、`drive.google.com/drive/folders/`、`script.google.com/macros/s/`、`@gmail.com`、看起來像 token 的長字串
   - 找到就 exit 1
3. 把它設成 git pre-commit hook（`scripts/install-hooks.sh`），也加進 GitHub Actions 部署流程最前面（CI 上沒有 `private/` 時只跑 pattern 檢查）。
4. 測試用資料一律用假的（例如體重 70.0、餐廳「測試餐廳」）。
5. **第一次 push 前**：跑一次 `check-privacy.sh`，再用 `git log -p --all` 檢查整個歷史；有裝 `gitleaks` 的話也跑一次。發現任何私人資料就重寫歷史，不要 push。
6. README 只寫這是個人日記 app 的技術架構與部署方法，**不寫任何個人目標、體重、飲食等內容**。
7. 完成時在回報裡列出：你檢查了哪些項目、結果是什麼。

---

## 7. 部署

### 7.1 Apps Script（用 clasp）
1. 確認已安裝 `@google/clasp`
2. **使用者手動**：到 https://script.google.com/home/usersettings 打開「Google Apps Script API」
3. **使用者手動**：`clasp login`（會開瀏覽器登入使用者的 Google 帳號）
4. `clasp create --type standalone --title "改善日記 API" --parentId <改善日記資料夾ID> --rootDir gas`
5. `clasp push`
6. **使用者手動**：在 Apps Script 編輯器填好 Script Properties（4.1），並執行一次任一函式完成授權（會出現「Google 尚未驗證這個應用程式」→ 進階 → 前往，這是自己的程式，可以放心）
7. `clasp deploy --description "v1"`，記下 deployment ID（存在 `private/`，不 commit）
8. 之後更新一律用 `clasp deploy -i <deploymentId>`，**網址才不會變**
9. 用 curl 測試：錯的 token 回 `bad_token`；對的 token 的 `config`、`read`(body) 正常（測試輸出不要貼進 repo）

### 7.2 GitHub Pages
1. 問使用者 GitHub 帳號，repo 名稱建議 `improvement-diary`（公開），用 `gh repo create` 建立
2. 用 GitHub Actions 部署 `web/` 資料夾（`actions/upload-pages-artifact` + `actions/deploy-pages`），流程第一步跑隱私檢查
3. 部署後確認網址可開、PWA manifest 正常

### 7.3 交給使用者
最後回報：
- GitHub Pages 網址
- 使用者要在手機「設定」畫面輸入的：API 網址、token（**直接在對話裡告訴使用者，不要寫進任何會 commit 的檔案**）
- 如何把網頁加到手機主畫面
- 以後要換 token 的步驟：改 Script Property `API_TOKEN` → 手機設定重新輸入

---

## 8. 驗收清單

- [ ] 手機打開 GitHub Pages 網址，輸入 API 網址與 token 後，記錄、週總整兩個分頁都正常顯示真實資料
- [ ] 新增一筆體重體脂會寫進「身體數據」；只能改最新一筆
- [ ] 現在吃什麼依台灣時間正確推薦
- [ ] 週總整可以切換週次，飲食照片點了會顯示
- [ ] token 錯誤時顯示清楚的訊息，不會顯示任何資料
- [ ] 可以加到手機主畫面，以 standalone 模式開啟
- [ ] Apps Script 專案在 Drive「改善日記」資料夾裡；試算表沒有被搬動或改結構
- [ ] `check-privacy.sh` 通過；整個 git 歷史沒有第 6 節列出的任何東西
- [ ] 原本 claude.ai 的 artifact 版 app **不要刪**，使用者確認新版沒問題後自己決定

---

## 9. 不確定時

遇到規格沒寫清楚、或需要做無法復原的動作（刪檔、改試算表結構、重寫 git 歷史、改 Drive 權限）時，**先問使用者，不要自己猜**。
