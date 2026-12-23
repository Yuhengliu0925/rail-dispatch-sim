# 模組介面約定（v4：臺北→七堵真實班表）
時間單位：分鐘，0 = 06:50（START），用 clock(t) 轉成 HH:MM。用語採台灣繁體中文。站序 s=0～7：臺北、松山、南港、汐科、汐止、五堵、百福、七堵。

## engine.js 匯出
STATIONS, STATION_KM（自臺北起算公里數）, TRACKS（各站股道數）, OVERTAKE（可待避的站序 [2,4]）, TRAINS, LOCALS, EXPRESSES, PLANNED_WAITS, SCENARIOS, STRATEGIES, BLOCKS, clock(),
simulate(), baseline(), runBasic(), search(), runAll(), conclude()

## 結果物件 r（t=車的 id，s=站序）
- arr[t][s], dep[t][s]：到離站時刻，通過不停的站也有值（arr 等於 dep 或因號誌稍晚）。終點 dep=arr
- track[t][s]：該車在該站使用的股道，0=正線，1、2=其他股道；數量見 TRACKS
- blocks[t][s]：長度 N 的陣列，進入站間 s→s+1 各閉塞區間的時刻；[0] 等於 dep[t][s]
- dwell[t][s]：依上下車人數算出的最短停站時間（終點站停留也用它）
- load[t][s]：離站時車上人數；through[t]：其中只是路過的人
- platform[s]=[[時間,候車人數]]；flows[s]=[{train,t,boarded,alighted}]
- closure=null 或 {section,from,to}；peak=null 或 {station（null 為全部）,from,to,factor,flow}；runFactor；end；metrics

## 規則
- 一個閉塞區間同時只准一班車；同股道前車離開後才進站；區間內不超車；只有 OVERTAKE 的站可超車，且限不同車種（自強號因人潮停太久時，區間車也可能先開）
- 自強號在待避站走 0 股；臺北 2 股、七堵 3 股，任一空股道都可用
