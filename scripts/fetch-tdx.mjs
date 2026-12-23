// 從 TDX 抓台鐵單日時刻表，轉成 data/timetable.json。需 Node 18 以上，無相依套件。
// 用法：TDX_CLIENT_ID=… TDX_CLIENT_SECRET=… node scripts/fetch-tdx.mjs [--date YYYY-MM-DD] [--section taipei-qidu] [--out data/timetable.json]
// 金鑰只從環境變數讀取，不寫入輸出檔，也不印出。端點與欄位依據見 docs/data.md。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
const API_BASE = 'https://tdx.transportdata.tw/api/basic';
const DAY = 1440;

// 站名依行車方向排列；siding 為模型採用的待避站。依據與未證實處見 docs/data.md。
export const SECTIONS = {
  'taipei-qidu': { name: '臺北→七堵', stations: ['臺北', '松山', '南港', '汐科', '汐止', '五堵', '百福', '七堵'], siding: '汐止' },
  'changhua-tianzhong': { name: '彰化→田中', stations: ['彰化', '花壇', '大村', '員林', '永靖', '社頭', '田中'], siding: '員林' },
  'xinfu-zhubei': { name: '新富→竹北', stations: ['新富', '北湖', '湖口', '新豐', '竹北'], siding: '湖口' },
};

// 代碼來自 TDX Swagger；local / express 兩類是為了對接 engine.js 所做的簡化。
const TYPE_BY_CODE = {
  1: 'express', 2: 'express', 3: 'express', 4: 'express', 5: 'express', 11: 'express', // 太魯閣、普悠瑪、自強、莒光、復興、EMU3000
  6: 'local', 7: 'local', 10: 'local', // 區間、普快、區間快
};

// ───────── 轉換（純函式，不碰網路） ─────────

export function parseTime(text) {
  if (text == null || text === '') return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (!m || +m[1] > 24 || +m[2] > 59) throw new Error(`無法解析時間：${text}`);
  return +m[1] * 60 + +m[2];
}

const nameOf = v => (typeof v === 'string' ? v : v?.Zh_tw) ?? '';
// 台鐵資料可能用「臺」或「台」，比對站名時視為相同
const normName = v => nameOf(v).replace(/台/g, '臺').trim();
const round1 = x => Math.round(x * 10) / 10;
const median = xs => {
  const a = [...xs].sort((x, y) => x - y), h = a.length >> 1;
  return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2;
};

/** 把整趟車的時刻改成「自乘車日 00:00 起的分鐘數」，跨午夜後大於 1440 */
export function unwrapStops(stopTimes) {
  let offset = 0, prev = -Infinity;
  const next = text => {
    const raw = parseTime(text);
    if (raw == null) return null;
    let t = raw + offset;
    if (t < prev) {
      if (prev - t < DAY / 2) throw new Error('時刻順序不合理'); // 小幅倒退視為資料錯誤，不當成跨日
      offset += DAY; t += DAY;
    }
    return (prev = t);
  };
  return [...stopTimes].sort((a, b) => a.StopSequence - b.StopSequence).map(s => {
    const arr = next(s.ArrivalTime), dep = next(s.DepartureTime);
    if (arr == null && dep == null) throw new Error('停靠站缺少到離時間');
    return { id: s.StationID, name: normName(s.StationName), suspended: s.SuspendedFlag === 1, arr: arr ?? dep, dep: dep ?? arr };
  });
}

/** 找出順序對調的列車組：兩車都停的站之間，先行車變成後行車 */
export function findOvertakes(trains) {
  const out = [];
  for (let x = 0; x < trains.length; x++) for (let y = x + 1; y < trains.length; y++) {
    const a = trains[x], b = trains[y];
    let sign = 0, last = null;
    for (const s of a.stops.filter(i => b.stops.includes(i))) {
      for (const key of ['arr', 'dep']) {
        const now = Math.sign(a[key][s] - b[key][s]);
        if (!now) continue;
        if (sign && now !== sign) {
          const [slow, fast] = now > 0 ? [a, b] : [b, a];
          out.push({ train: slow.trainNo, by: fast.trainNo, from: last, to: s });
        }
        sign = now; last = s;
      }
    }
  }
  return out;
}

export function convert(response, section, { trainDate, fetchedAt }) {
  if (!Array.isArray(response?.TrainTimetables)) throw new Error('回應缺少 TrainTimetables，TDX 格式可能已變更');
  if (response.TrainDate && response.TrainDate !== trainDate) throw new Error(`回應日期 ${response.TrainDate} 與要求的 ${trainDate} 不同`);
  if (response.Count != null && response.Count > response.TrainTimetables.length) throw new Error('回應筆數少於 Count，資料不完整');

  const names = section.stations.map(normName), S = names.length;
  const ids = Array(S).fill(null);
  const excluded = [];
  const trains = [];

  for (const { TrainInfo: info, StopTimes } of response.TrainTimetables) {
    const drop = reason => excluded.push({ trainNo: info.TrainNo, reason });
    if (!(StopTimes ?? []).some(s => names.includes(normName(s.StationName)))) continue;
    if (info.SuspendedFlag === 1) { drop('全程停駛'); continue; }
    let all;
    try { all = unwrapStops(StopTimes); } catch (e) { drop(e.message); continue; }
    const running = all.filter(s => !s.suspended);
    const hits = running.map((s, pos) => ({ ...s, pos, i: names.indexOf(s.name) })).filter(s => s.i >= 0);
    if (hits.length < 2) { drop('區間內停靠少於兩站，無法判斷方向或行駛時間'); continue; }
    if (hits.some((h, k) => k && h.i <= hits[k - 1].i)) continue; // 反方向

    const arr = Array(S).fill(null), dep = Array(S).fill(null);
    for (const h of hits) { arr[h.i] = h.arr; dep[h.i] = h.dep; ids[h.i] ??= h.id; }
    const first = hits[0], last = hits.at(-1);
    const type = TYPE_BY_CODE[info.TrainTypeCode];
    if (!type) { drop(`未知車種代碼 ${info.TrainTypeCode}`); continue; }
    const typeName = nameOf(info.TrainTypeName);
    trains.push({
      trainNo: info.TrainNo, type, typeCode: String(info.TrainTypeCode), typeName,
      label: `${typeName} ${info.TrainNo}`.trim(),
      start: arr[first.i], stops: hits.map(h => h.i), arr, dep,
      dwell: arr.map((a, i) => (a == null ? null : dep[i] - a)),
      // true 表示列車在區間內還有行駛，但沒有停靠站時刻可用；對應的 run 為 null
      entersEarlier: first.i > 0 && first.pos > 0,
      continuesLater: last.i < S - 1 && last.pos < running.length - 1,
      partlySuspended: info.SuspendedFlag === 2,
    });
  }
  if (!trains.length) throw new Error('區間內沒有符合方向的列車，請檢查日期與站名');
  if (!trains.some(t => t.stops.length === S)) throw new Error('沒有任何列車依序停靠全部車站，無法驗證站名與站序');

  // 站間行駛時間：相鄰兩站都停時直接相減；通過站以區間車中位數的比例分攤，屬推估值
  const direct = Array.from({ length: S - 1 }, (_, s) => trains
    .filter(t => t.type === 'local' && t.stops.includes(s) && t.stops.includes(s + 1)).map(t => t.arr[s + 1] - t.dep[s]));
  const weight = direct.map(xs => (xs.length ? median(xs) : null));
  for (const t of trains) {
    t.run = Array(S - 1).fill(null);
    t.runEstimated = Array(S - 1).fill(false);
    t.stops.slice(1).forEach((to, k) => {
      const from = t.stops[k], total = t.arr[to] - t.dep[from];
      if (to === from + 1) { t.run[from] = total; return; }
      const w = weight.slice(from, to), sum = w.reduce((a, b) => a + b, 0);
      if (w.includes(null) || !sum) return;
      let used = 0;
      w.forEach((x, n) => {
        const v = n === w.length - 1 ? total - used : round1(total * x / sum);
        used += v; t.run[from + n] = round1(v); t.runEstimated[from + n] = true;
      });
    });
  }
  trains.sort((a, b) => a.start - b.start || a.trainNo.localeCompare(b.trainNo));

  return {
    schemaVersion: 1,
    source: {
      name: '交通部 TDX 運輸資料流通服務',
      url: 'https://tdx.transportdata.tw',
      endpoint: `/v3/Rail/TRA/DailyTrainTimetable/TrainDate/${trainDate}`,
      license: '政府資料開放授權條款－第1版',
      licenseUrl: 'https://data.gov.tw/license',
      trainDate, fetchedAt,
      srcUpdateTime: response.SrcUpdateTime ?? null,
      modified: '擷取部分區間並換算時間；runEstimated 為 true 的行駛時間是推估值',
    },
    timeUnit: '分鐘，自乘車日 00:00 起算，跨午夜大於 1440',
    section: section.name,
    stations: section.stations.map((name, i) => ({ id: ids[i], name })),
    siding: names.indexOf(normName(section.siding)),
    trains: trains.map((t, id) => ({ id, ...t })),
    overtakes: findOvertakes(trains),
    excluded,
  };
}

/** 只比班表內容；日期與擷取時間不同不算變動 */
export function sameTimetable(a, b) {
  const key = d => JSON.stringify([d?.schemaVersion, d?.section, d?.stations, d?.siding, d?.trains, d?.overtakes, d?.excluded]);
  return key(a) === key(b);
}

// ───────── 網路 ─────────

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 429、5xx 與連線失敗會重試。錯誤訊息只含用途與狀態碼，不含標頭、請求或回應內容 */
export async function requestJson(label, url, init = {}, { fetchImpl = fetch, wait = sleep, retries = 4 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res = null, body, ok = false;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(60_000) });
      if (res.ok) { body = await res.json(); ok = true; }
    } catch { /* 原始錯誤可能帶有請求內容，不往外拋 */ }
    if (ok) return body;
    const status = res ? `HTTP ${res.status}` : '連線失敗或逾時';
    const retryable = !res || res.ok || res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= retries) {
      const hint = res && [400, 401, 403].includes(res.status) ? '，請檢查金鑰與會員權限' : '';
      throw new Error(`${label}失敗：${res?.ok ? '回應不是有效的 JSON' : status}${hint}`);
    }
    const header = res?.headers.get('retry-after');
    const seconds = header == null ? NaN : /^\d+$/.test(header) ? +header : (Date.parse(header) - Date.now()) / 1000;
    const ms = Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : 2000 * 2 ** attempt;
    if (ms > 300_000) throw new Error(`${label}失敗：${status}，伺服器要求等待超過 5 分鐘`);
    await wait(ms);
  }
}

export async function fetchTimetable({ clientId, clientSecret, trainDate }, options) {
  const token = await requestJson('取得 token', TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
  }, options);
  if (!token?.access_token) throw new Error('取得 token 失敗：回應缺少 access_token');
  return requestJson('抓取時刻表', `${API_BASE}/v3/Rail/TRA/DailyTrainTimetable/TrainDate/${trainDate}?$format=JSON`,
    { headers: { authorization: `Bearer ${token.access_token}` } }, options);
}

// ───────── 指令列 ─────────

const taipeiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function parseArgs(argv, env = {}) {
  const args = { date: env.TDX_TRAIN_DATE || taipeiToday(), section: 'taipei-qidu', out: 'data/timetable.json' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !Object.hasOwn(args, key) || !argv[i + 1]) throw new Error('參數錯誤，可用：--date、--section、--out');
    args[key] = argv[i + 1];
  }
  const d = new Date(`${args.date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date) || isNaN(d) || d.toISOString().slice(0, 10) !== args.date) throw new Error('日期格式須為 YYYY-MM-DD');
  if (!Object.hasOwn(SECTIONS, args.section)) throw new Error(`未知區間，可用：${Object.keys(SECTIONS).join('、')}`);
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), process.env);
  const { TDX_CLIENT_ID: clientId, TDX_CLIENT_SECRET: clientSecret } = process.env;
  if (!clientId || !clientSecret) throw new Error('請設定環境變數 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET');
  const response = await fetchTimetable({ clientId, clientSecret, trainDate: args.date });
  const data = convert(response, SECTIONS[args.section], { trainDate: args.date, fetchedAt: new Date().toISOString() });
  const old = await readFile(args.out, 'utf8').then(JSON.parse).catch(() => null);
  if (sameTimetable(old, data)) { console.log('班表內容沒有變動，保留原檔'); return; }
  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, JSON.stringify(data, null, 1) + '\n');
  console.log(`已寫入 ${args.out}：${data.trains.length} 班列車，排除 ${data.excluded.length} 班`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}
