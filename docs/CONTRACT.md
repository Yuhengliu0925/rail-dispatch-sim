# 模組介面約定（v2）
時間單位：分鐘。用語採台灣繁體中文。所有非 TDX 來源的數值都要標示為假設。

## engine.js 匯出（既有，不可改名或改形狀）
STATIONS, SIDING(=2), TRAINS, LOCALS, PLANNED_WAITS, SCENARIOS, STRATEGIES, simulate(), baseline(), runAll()
simulate() 回傳 { arr[t][s], dep[t][s], load[t][s], platform[s]=[[時間,人數]], end, metrics }

## v2 新增（引擎組實作；畫面組以 ?. 讀取，缺少時照舊運作）
- result.flows[s] = [{ train, t, boarded, alighted }]，依 t 排序。t 為該車在該站的離站時間（終點站用到站時間）
- result.closure = null 或 { section, from, to }：section=s 表示 s→s+1 區間在 [from,to) 不得有新列車駛入
- SCENARIOS 新增 closure（區間封閉）與 signal（訊號延遲：調度端看到的是 infoLag 分鐘前的位置）
- STRATEGIES 新增 rule：即時規則，每次決策只能使用當下（扣掉 infoLag）看得到的資訊

## 檔案歸屬
- 引擎組：js/engine.js, js/main.js, js/diagram.js, index.html, test/
- 畫面組：js/view3d.js
- 資料組：scripts/, data/, .github/, docs/data.md

## v3 新增（閉塞與停站）
- 每個站間分成 N 個閉塞區間（params.blocks，預設 BLOCKS=3，介面可選 1～3），一個閉塞區間同時只准一班車，前車離開 0.5 分後才放行
- result.blocks[t][s] = 長度 N 的陣列：列車 t 在站間 s 進入各閉塞區間的時刻；[0] 等於 dep[t][s]，離開最後一個的時刻等於 arr[t][s+1]
- result.dwell[t][s]：依上下車人數算出的最短停站時間
- result.peak = null 或 { station, from, to, factor }
