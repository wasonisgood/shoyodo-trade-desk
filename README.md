# 蕉葉堂 商賣台帳（SHOYODO TRADE DESK）

由「蕉葉堂 巡回台帳」v1.0.8 複製而來的獨立 Windows 程式。沿用同一套爬蟲（日本の古本屋、Yahoo! オークション、メルカリ），專門負責**估價、選品、上架、接單後採購**，採無庫存（接單後才進貨）的 to C 模式。資料夾、安裝位置與更新來源都與巡回台帳分開，兩者可同時安裝。

## 流程

```
巡行 → 收載（去重・只處理變動）→ 估價 → 選品・定價 → 草稿／上架 → 商店
                                   ↑                              ↓
                          成交相場・AI 鑑定               訂單付款 → 確認來源在庫 → 人工採購
```

| 階段 | 作法 | 程式 |
|---|---|---|
| 巡行 | 依新着順走查，整頁都已收載時提早結束；古本屋另每次往較早上架的方向補走兩頁 | `electron/browserCrawlerEngine.cjs` |
| 戰前判定 | ヤフオク、メルカリ沒有出版年篩選，須有戰前證據（年份、用語）才收；談戰前的戰後書、復刻、DVD 剔除 | `electron/trade/era.cjs` |
| 估價 | 三種估計在對數價格上依變異數倒數加權，輸出八成區間與信心 | `electron/trade/valuation.cjs` |
| ・相場比對 | 以題名相似度與年代找相近的成交與開價 | |
| ・統計迴歸 | 可逐筆更新的 ridge 迴歸，31 個特徵 | `electron/trade/features.cjs` |
| ・AI 鑑定 | Claude 結構化輸出；同一件只鑑定一次，有每日上限 | `electron/trade/aiAppraiser.cjs` |
| 選品・定價 | 利潤、利潤率、信心、年代、除外語、敏感品等條件 | `electron/trade/policy.cjs` |
| 上架 | 發佈匣：只送出內容有變的商品；網站已售出者不覆寫 | `electron/trade/pipeline.cjs`、`src/lib/shopSync.ts` |
| 庫存 | 定期查看來源頁面，售出或無法確認即自動下架 | `electron/trade/service.cjs` |
| 採購 | 只列出已付款訂單；購買由人在來源頁面完成 | 「訂單採購」頁 |

## 運作方式

在「商賣規則」頁選擇：

- **只估價**：不建立草稿。
- **自動選品，人工上架**（預設）：合格者自動成為草稿，由你按下上架。
- **全自動上架**：在每日上限內自動寫入商店公開販售。

寫入商店需以商店管理者的 Firebase 帳號登入（`admins` 名冊內）。未登入時仍可巡行、估價、建立草稿。

- 電子郵件登入：直接使用。
- Google 登入：須先在 Firebase Console → Authentication → 設定 → 授權網域加入 `localhost`。

AI 鑑定的憑證二擇一：在終端機執行 `ant auth login`，或在「商賣規則」頁儲存 API 金鑰（以 Windows 加密保存）。送往 Anthropic 的只有題名、書誌與相似行情，不含採購價與訂單。已啟用伺服器端 fallback：主要模型拒答時會改由備援模型回答。

## 資料

- `%APPDATA%\shoyodo-trade-desk\trade.db`：SQLite，收載、相場、估價、上架、採購。
- 候補與新見出的戰前品：登入商店期間共享到 Firestore `prospects`（僅管理者可讀寫），網站帳房與遠端 MCP 都讀得到；離線時的動作先排隊，登入後補送。
- 訂單只存採購所需欄位，買家姓名、地址、電話不存入本機。
- 藏書沿用共享檔；「尋找中」的許願登入後自雲端取得（只取書名與預算），存於 `shoyodo-shared-data.json`。

## 開發與增量編譯

```powershell
npm test
```

```powershell
npm run build:app
```

```powershell
npm run build:inc
```

`build:app` 做到可執行的 `release/win-unpacked`；`build:inc` 另產生安裝程式。各段比對輸入雜湊，未變動者略過：

| 段落 | 何時重做 |
|---|---|
| web | `src`、設定或套件變動 |
| shell | 版本、套件、圖示變動 |
| app | `dist`、`electron` 變動；只重打 `app.asar` |
| payload | 只替換壓縮檔內有變動的檔案 |
| installer | 封包、版本或安裝程式原始碼變動 |

加上 `--force` 可全部重做，例如 `node scripts/build-incremental.mjs --force`。

實機檢查（使用隔離資料夾，不碰正式資料）：

```powershell
node scripts/probe/app-live.cjs probe-out --crawl
```

```powershell
node scripts/probe/catalogue-persist.cjs probe-out/persist
```

檢查年代判定在實際搜尋結果上的表現：

```powershell
node scripts/probe/era-live.cjs 教科書 台湾
```

## 發版

1. 修改 `package.json` 的 `version` 與 `installer/release.json` 的 `notes`。
2. `npm run build:inc`
3. `installer/publish_release.ps1`（發佈到 GitHub Release；程式內的更新檢查讀取該處的 `latest.json`）

## 注意

- 上架對象只限自己的商店。請勿轉刊於 Mercari 或 Yahoo，兩者的規約對無庫存轉賣有限制，使用前請自行確認最新條文。
- 賣家照片預設不使用；取得授權後才在規則頁開啟。
- 在日本以轉售為目的收購二手品，可能需要古物商許可。
