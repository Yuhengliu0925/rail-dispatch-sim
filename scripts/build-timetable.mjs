// 把 data/ 內的 TDX 班表摘錄轉成 js/timetable.js。用法：npm run timetable
// CSV 欄位：車次, 車種代碼, 區間外是否還有前後站, 全程起迄, 站序:到站-離站（自 00:00 起的分鐘數）
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'data/tdx-2026-12-23-taipei-qidu.csv';
const FROM = 415, TO = 570;   // 只取 06:55～09:30 由臺北發車的列車
const NAME = { 2: '普悠瑪', 3: '自強', 6: '區間', 10: '區間快', 11: '自強3000' };

const trains = readFileSync(new URL(`../${FILE}`, import.meta.url), 'utf8').trim().split('\n').map(line => {
  const [no, code, , route, times] = line.split(',');
  const stops = [], arr = [], dep = [];
  for (const item of times.split(' ')) {
    const [s, a, d] = item.match(/\d+/g).map(Number);
    stops.push(s); arr.push(a); dep.push(d);
  }
  if (!NAME[code]) throw new Error(`未知車種代碼 ${code}`);
  return { no, name: NAME[code], type: ['6', '10'].includes(code) ? 'local' : 'express', route, stops, arr, dep };
}).filter(t => t.stops[0] === 0 && t.dep[0] >= FROM && t.arr[0] <= TO);

writeFileSync(new URL('../js/timetable.js', import.meta.url), `// 由 scripts/build-timetable.mjs 產生，請勿直接修改。
// 來源：交通部 TDX 運輸資料流通服務，臺鐵每日時刻表 v3（乘車日 2026-12-23）與路線車站里程，擷取部分區間。
export const SOURCE = { date: '2026-12-23', name: '交通部 TDX 運輸資料流通服務' };
export const STATIONS = ['臺北', '松山', '南港', '汐科', '汐止', '五堵', '百福', '七堵'];
export const STATION_KM = [0, 6.4, 9.2, 13.9, 15.2, 16.6, 19.6, 22.3]; // 自臺北起算
// 時刻為自 00:00 起的分鐘數；stops 為停靠站序
export const TIMETABLE = [
${trains.map(t => `  ${JSON.stringify(t)},`).join('\n')}
];
`);
console.log(`已產生 js/timetable.js：${trains.length} 班`);
