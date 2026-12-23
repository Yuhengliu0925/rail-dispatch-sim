# 真實資料說明

> **2026-12-22 更新：TDX 資料目錄中有分時與起迄（OD）資料。** 下方「乘客資料能多真實」一節原本寫「沒有分時、沒有 OD」只適用於政府資料開放平臺，已改正。以下項目名稱、期間與計價讀自 [TDX 資料目錄](https://tdx.transportdata.tw/data-service/general?keyword=臺鐵)與[收費頁](https://tdx.transportdata.tw/pricing)，實際欄位要取得資料後才能確認。

## 目前使用的真實資料（2026-12-23 取得）
| 檔案 | 內容 | 來源 |
|---|---|---|
| `data/tdx-2026-12-23-taipei-qidu.csv` | 臺北→七堵 31 班列車的到離站時刻 | TDX `/v3/Rail/TRA/DailyTrainTimetable/TrainDate/2026-12-23`，以瀏覽器免金鑰查詢，擷取部分區間 |
| `js/timetable.js` 的 `STATION_KM` | 各站里程 | TDX `/v3/Rail/TRA/StationOfLine` 的 `CumulativeDistance` |
| `js/engine.js` 的 `GATE_IN`、`GATE_OUT` | 2026 年 11 月 21 個平日的平均每日進站、出站人數 | [資料集 8792](https://data.gov.tw/dataset/8792) |

同日全線 905 班中，臺北→七堵方向的區間車在汐止約有 15 次被快車超越，七堵 8 次，南港 1 次（由時刻先後對調推算；快車不停的站以區間車停最久的站推定）。
汐止有北上待避月台（[維基百科](https://zh.wikipedia.org/wiki/汐止車站)，第三方）；南港未找到待避依據。七堵－南港第三軌的完工與否，維基百科各頁說法不一。

## 要用哪些 TDX 資料
| 優先 | 資料（目錄名稱） | 用途 | 類別 | 計價 |
|---|---|---|---|---|
| 1 | 指定[日期]之臺鐵所有車次時刻表資料 v3 | 真實班表 | 基礎 | 1,500 次 1 點 |
| 1 | 臺鐵路線車站基本資料 v3、臺鐵車站基本資料 v3 | 站序與站名 | 基礎 | 1,500 次 1 點 |
| 2 | 臺鐵列車即時延誤時間歷史資料 v2（2025-01-21 起） | 真實誤點分布 | 歷史，需申請 | 10 次 1 點，20 MB 1 點 |
| 2 | 臺鐵列車到離站電子看板歷史資料 v2（2025-01-21 起） | 各站誤點怎麼往後傳 | 歷史，需申請 | 同上 |
| 3 | 臺鐵每日各站分時OD資料(O) v1（2018 起） | 尖峰人潮與起迄 | 票證，需申請 | **1 次 500 點** |
| 3 | 臺鐵分時進出量資料 v1（2018 起） | 各站分時進出 | 票證，需申請 | **1 次 500 點** |

OD 可加總出進出量，所以只買一項時選 OD。以上不含閉塞區間位置與長度：目錄中沒有查到，模型仍用假設值。

## 會員方案
基礎會員 0 元、每月 3 點、每分鐘 5 次；銅級每月 200～800 元對應 200～800 點。要用一次票證資料至少需 600 點級距（600 元），在校學生可申請五折（需審核，約 1 個月）。點數當月有效。

查證日期：2026-12-22。自動抓取腳本尚未用真實金鑰對 TDX 執行過。

標記：**[官方]** 官方頁面或 API 文件；**[第三方]** 維基百科等；**[未證實]** 本次找不到或讀不到依據。

## TDX 端點
主機 `https://tdx.transportdata.tw/api/basic`，以下皆為 v3。**[官方]** [Swagger 規格檔](https://tdx.transportdata.tw/webapi/File/Swagger/V3/5fa88b0c-120b-43f1-b188-c379ddb2593d)

| 用途 | 路徑 | 腳本使用 |
|---|---|---|
| 指定日期時刻表 | `/v3/Rail/TRA/DailyTrainTimetable/TrainDate/{TrainDate}` | 是 |
| 可查詢的日期 | `/v3/Rail/TRA/DailyTrainTimetable/TrainDates` | 否 |
| 車站 | `/v3/Rail/TRA/Station` | 否 |
| 路線站序 | `/v3/Rail/TRA/StationOfLine` | 否 |
| 列車即時位置與誤點 | `/v3/Rail/TRA/TrainLiveBoard` | 否 |
| 車站即時到離站 | `/v3/Rail/TRA/StationLiveBoard` | 否 |

- 取得 token：POST `https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token`，參數 `grant_type=client_credentials`、`client_id`、`client_secret`。**[官方]** [TDX SampleCode](https://github.com/tdxmotc/SampleCode)
- 時刻表欄位：`TrainTimetables[]` 內有 `TrainInfo`（`TrainNo`、`TrainTypeCode`、`TrainTypeName`、`SuspendedFlag` 等）與 `StopTimes[]`（`StopSequence`、`StationID`、`StationName`、`ArrivalTime`、`DepartureTime`、`SuspendedFlag`）。**[官方]** 同上 Swagger
- 即時欄位：`TrainLiveBoards[]` 的 `StationID`、`TrainStationStatus`（0 進站中、1 在站、2 離站）、`DelayTime`（分鐘）。**[官方]** 同上 Swagger
- **[未證實]** `Station`、`StationOfLine` 的欄位名稱（含站間里程）沒有讀到，因此腳本不使用；站名的 `Zh_tw` 子欄位、`StopTimes` 是否完全不列通過站，也要等第一次實際抓取確認。

## 頻率與費用
- Token 端點：每個 IP 每分鐘最多 20 次；token 效期 1 天；每位會員最多 3 組金鑰。**[官方]** [SampleCode](https://github.com/tdxmotc/SampleCode)
- 計點：1,500 次呼叫 1 點、150 MB 1 點；未登入只能用瀏覽器試用，每個 IP 每天 20 次。**[官方]** [Swagger 說明](https://tdx.transportdata.tw/webapi/File/Swagger/V3/5fa88b0c-120b-43f1-b188-c379ddb2593d)
- 腳本正常每次執行只發 2 個請求（token 與時刻表），遇 429 會依 `Retry-After` 等待後重試。

## 授權與標示
- 政府資料開放平臺將 TDX 的台鐵**定期**時刻表列為免費、「政府資料開放授權條款－第1版」。**[官方]** [資料集 161155](https://data.gov.tw/en/datasets/161155)
- **[未證實]** 腳本用的是**每日**時刻表（[資料集 161162](https://data.gov.tw/en/datasets/161162)），授權推定相同，但該頁沒有逐項核對；TDX 會員條款有沒有額外的再散布限制也未讀到。公開 JSON 前請確認這兩點與[授權條款全文](https://data.gov.tw/license)。

建議在網頁顯示（文字為本專案草擬，非官方範本）：

> 班表資料來源：交通部 TDX 運輸資料流通服務（國營臺灣鐵路股份有限公司），乘車日 YYYY-MM-DD，依「政府資料開放授權條款－第1版」使用。本站擷取部分區間並推估通過時間，非官方資訊，請勿作為搭車依據。

## 乘客資料能多真實
「臺鐵每日各站點進出站人數」確實存在。**[官方]** [資料集 8792](https://data.gov.tw/dataset/8792)
- 欄位只有乘車日 `trnOpDate`、車站代碼 `staCode`、進站 `gateInComingCnt`、出站 `gateOutGoingCnt`；每月更新，2005 年起，授權同上。
- 粒度是「每站每日」，免費。分時與 OD 要用上方 TDX 票證類資料。
- 可以做到：用真實的日進出站量設定各站相對大小。仍須假設：尖離峰分布、起迄分配、方向、車種選擇、列車容量。

## 候選區間
| 區間 | 待避依據 | 評估 |
|---|---|---|
| **彰化→田中**（推薦）：彰化、花壇、大村、員林、永靖、社頭、田中 | 員林為兩座島式月台、四條軌道，月台表列有「逆行待避」（1A）與「順行待避」（2B）。**[第三方]** [維基百科](https://zh.wikipedia.org/wiki/員林車站) | 中間站的兩個方向都有待避記載；7 站，比現行模型多 2 站 |
| 新富→竹北：新富、北湖、湖口、新豐、竹北 | 湖口月台表列有「逆行待避」。**[第三方]** [維基百科](https://zh.wikipedia.org/wiki/湖口車站)（讀到的是 2025-04 的存檔，表格不完整） | 剛好 5 站；但對號列車在區間內停幾站未證實，停靠少於兩站的車會被排除 |
| 善化→臺南：善化、南科、新市、永康、大橋、臺南 | **[未證實]** 沒有查到待避設施出處 | 不建議，腳本未收錄 |

**[未證實]** 兩個可用區間都沒有找到官方配線圖或「副正線」出處。站序除大村、員林、永靖外也未逐一附出處；腳本要求至少一班車依序停靠全部車站，否則報錯，藉此驗證。

與模型假設的落差：
- 單向：只取一個方向，不處理折返與對向列車。雙線與平日實際運轉方式未逐段查證。
- 只有一站可待避：起訖站或其他中間站也可能有待避線，未證實。輸出的 `overtakes` 會列出班表中先後順序對調的列車與發生範圍，可用來檢查待避是否真的在員林。
- 股道不限：員林實際上股道有限，模型目前沒有限制。
- 車種：實際還有莒光、普悠瑪、區間快等，停站與速度各異，歸成兩類是簡化。

## 輸出格式：`data/timetable.json`
| 欄位 | 對應 engine.js |
|---|---|
| `stations[].name` | `STATIONS` |
| `siding` | `SIDING`（推薦區間為 3，不是現在的 2） |
| `trains[].id, type, label, start, stops` | `TRAINS` 同名欄位；`type` 為 `local`／`express` |
| `trains[].run[s]` | `TRAINS[].run`；通過站的分段是推估，`runEstimated[s]` 為 `true`；未知為 `null` |
| `trains[].dwell[s]` | 引擎目前是單一數字，這裡是各站陣列 |
| `trains[].arr[s]`、`dep[s]` | 可當 `schedule.arr`、`schedule.dep`；不停靠為 `null` |
| `source` | 來源、授權、乘車日 `trainDate`、擷取時間 `fetchedAt` |
| `excluded` | 被排除的車次與原因 |

- 時間為乘車日 00:00 起的分鐘數，跨午夜大於 1440。前一日發車、凌晨才進入區間的列車不包含。
- 列車容量 `cap` 不在時刻表內，仍須用假設值。
- 引擎對接前要處理：`run` 為 `null`、區間內起訖的列車、7 站與全日班次（現行窮舉 3 的 n 次方不可行，需先選時段）。
- `entersEarlier`／`continuesLater` 表示列車在區間內還有行駛，但沒有停靠時刻可用。

## 你要做的事
1. 到 [TDX 註冊](https://tdx.transportdata.tw/register)，確認方案與條款，再到[會員中心](https://tdx.transportdata.tw/user/dataservice/key)建立 API 金鑰。
2. 把 `docs/update-data.yml.txt` 移到 `.github/workflows/update-data.yml`，啟用每週自動更新。再到 GitHub repository → Settings → Secrets and variables → Actions，新增 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`。不要把金鑰貼進程式、issue 或對話。
3. Actions →「更新台鐵班表」→ Run workflow，檢查產生的班次、`excluded` 與 `overtakes`。
4. 若推送被拒，檢查 Actions 的寫入權限與分支保護。確認 Pages 有跟著更新；由 Actions 推送的 commit 是否會觸發重建，**[未證實]**。

每週三凌晨（台灣時間）自動執行。只有日期不同、班表內容相同時會保留舊檔，因此 `trainDate` 可能較舊。

本機測試（假資料、免金鑰）：`node --test scripts/fetch-tdx.test.mjs`
