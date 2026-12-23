// 模擬核心：不依賴任何畫面程式，可在 Node 批次執行。時間單位：分鐘，0 為 START。
// 班表、里程與各站每日進出站人數為真實資料；每分鐘人數與起迄、行駛時間下限、股道、閉塞與容量為假設值。
import { STATIONS, STATION_KM, TIMETABLE } from './timetable.js';
export { STATIONS, STATION_KM };

export const START = 410;         // 06:50
export const clock = t => { const m = Math.floor(START + t); return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const LAST = STATIONS.length - 1;
export const OVERTAKE = [2, 4];   // 南港、汐止可待避（依班表先後對調推定）
export const TRACKS = [2, 1, 2, 1, 3, 1, 1, 3]; // 假設：北上可用股道數；待避站 0 為正線，其餘為待避線
const HEADWAY = 3;                // 假設：同方向兩車最小間隔（班表上最小為 4 分）
const END_HEADWAY = 1;            // 七堵股道多，班表上兩車最小到站間隔為 1 分
const arriveGap = s => s === LAST ? END_HEADWAY : HEADWAY;
const TRACK_CLEAR = 0.5;          // 假設：前車離站後，股道淨空時間
export const BLOCKS = 3;          // 假設：每個站間的閉塞區間數，一個閉塞區間同時只准一班車
const BLOCK_CLEAR = 0.3;          // 假設：前車離開閉塞區間後，號誌才放行後車的時間
const DOOR_TIME = 0.2;            // 假設：開關門等固定作業時間
const MIN_DWELL = 0.4;            // 假設：最短停站時間
const END_DEMAND = 148;           // 乘客在 06:50～09:18 之間進站，早於末班區間車，避免晚開反而多載人的假象
const UNSERVED_PENALTY = 60;      // 沒坐到車的人，在末班車離站後再加計的時間
const PASS_KM = 1.25;             // 快車與通過列車每分鐘行駛公里數，由班表松山→七堵不停車 13 分推得

// flow=假設每分鐘能上下車的人數，自強號車門較少
const TYPES = {
  local:   { cap: 1200, flow: 640 },
  express: { cap: 700, flow: 300 },
};
const LOCAL_RUN = [6, 3, 5, 2, 2, 4, 5];  // 區間車站站停時，班表上各站間的行駛時間
const SLACK = 0.4;                        // 假設：班表行駛時間內含的餘裕

// 2026 年 11 月平日平均每日進站、出站人數（台鐵公開資料）。假設起迄按「起站進站 × 迄站出站」比例分配
const GATE_IN = [62937, 20398, 18839, 15171, 12006, 2960, 3062, 7098];
const GATE_OUT = [61070, 20683, 19789, 15213, 12760, 2274, 3069, 7228];
const PAX_RATE = 75;              // 假設：本區間北上每分鐘進站總人數
const DEMAND = (() => {
  const raw = STATIONS.map((_, o) => STATIONS.map((_, d) => d > o ? GATE_IN[o] * GATE_OUT[d] : 0));
  const sum = raw.flat().reduce((a, b) => a + b, 0);
  return raw.map(row => row.map(v => v / sum * PAX_RATE));
})();
export const THROUGH = 300;       // 假設：每班自強號車上只是路過本區間的旅客

/** cum[s][d][m]：第 m 分鐘前累計進站人數。peak：該站（null 為全部）進出旅客在 [from,to) 內乘上 factor；擁擠時上下車速度降為 flow 倍 */
function arrivals({ demandFactor = 1, peak = null }) {
  return DEMAND.map((row, s) => row.map((rate, d) => {
    const cum = new Float64Array(END_DEMAND + 1);
    for (let m = 0; m < END_DEMAND; m++) {
      const busy = peak && (peak.station === null || s === peak.station || d === peak.station) && m >= peak.from && m < peak.to;
      cum[m + 1] = cum[m] + rate * demandFactor * (busy ? peak.factor : 1);
    }
    return cum;
  }));
}
// 每分鐘的旅客視為在該分鐘的中點到達
const arrivedBy = t => Math.min(END_DEMAND, Math.max(0, Math.floor(t + 0.5)));

// 「列車總誤點」怎麼算，會決定營運方偏好哪一種調度
export const DELAY_METRICS = {
  // 不停七堵的車也以通過時刻計入，否則看不到 408、410 後段的誤點
  stops:    { name: '各停靠站＋七堵', at: t => [...new Set([...t.stops.slice(1), LAST])], weight: () => 1 },
  terminal: { name: '只算到（過）七堵', at: () => [LAST], weight: () => 1 },
  weighted: { name: '到（過）七堵，自強號 3 倍', at: () => [LAST], weight: t => t.type === 'express' ? 3 : 1 },
};

/** run=各站間最短行駛時間：前後都停的區間車取班表值扣餘裕，其餘依里程換算 */
export const TRAINS = TIMETABLE.map((t, id) => {
  const planArr = Array(STATIONS.length).fill(null), planDep = planArr.slice();
  t.stops.forEach((s, i) => { planArr[s] = t.arr[i] - START; planDep[s] = t.dep[i] - START; });
  const run = LOCAL_RUN.map((min, s) => {
    const km = STATION_KM[s + 1] - STATION_KM[s], both = t.stops.includes(s) && t.stops.includes(s + 1);
    return both || s === 0 ? min - SLACK : km / PASS_KM + (t.stops.includes(s) || t.stops.includes(s + 1) ? 0.4 : 0);
  });
  return { id, no: t.no, type: t.type, label: `${t.name}${/\d$/.test(t.name) ? ' ' : ''}${t.no}`, route: t.route, stops: t.stops, planArr, planDep, run, start: planArr[0], ...TYPES[t.type] };
});
export const LOCALS = TRAINS.filter(t => t.type === 'local').map(t => t.id);
export const EXPRESSES = TRAINS.filter(t => t.type === 'express').map(t => t.id);

const waitKey = (id, s) => `${id}@${s}`;
/** 原班表的待避：區間車停在待避站期間，被哪些自強號超越。通過時刻以前後停靠站依行駛時間內插 */
export const PLANNED_WAITS = (() => {
  const waits = {}, passAt = (e, s) => {
    if (e.planDep[s] !== null) return e.planDep[s];
    let p = s; while (e.planDep[p] === null) p--;
    return e.planDep[p] + e.run.slice(p, s).reduce((a, b) => a + b, 0);
  };
  for (const id of LOCALS) for (const s of OVERTAKE) {
    const a = TRAINS[id];
    if (a.planArr[s] === null) continue;
    // 前一站還在後面，到本站開車前已經超前
    const n = EXPRESSES.filter(e => passAt(TRAINS[e], s - 1) > a.planDep[s - 1] && passAt(TRAINS[e], s) < a.planDep[s]).length;
    if (n) waits[waitKey(id, s)] = n;
  }
  return waits;
})();

const byNo = no => TRAINS.find(t => t.no === no).id;
export const SCENARIOS = {
  normal:  { name: '正常', delayMin: 0, runFactor: 1, demandFactor: 1 },
  delay:   { name: '自強號誤點', delayMin: 10, runFactor: 1, demandFactor: 1 },
  typhoon: { name: '颱風（全線限速、人潮減少）', delayMin: 10, runFactor: 1.35, demandFactor: 0.7 },
  rush:    { name: '都會尖峰', delayMin: 0, runFactor: 1, demandFactor: 1, peak: { station: null, from: 55, to: 95, factor: 2.5, flow: 0.3 } },
  closure: { name: '區間封閉', delayMin: 0, runFactor: 1, demandFactor: 1, closure: { section: 2, from: 60, to: 80 } },
  signal:  { name: '訊號延遲', delayMin: 15, runFactor: 1, demandFactor: 1, infoLag: 12 },
};
export const DELAY_TRAIN = byNo('472');

export const STRATEGIES = {
  planned: { name: '照原班表待避' },
  fcfs:    { name: '到點就開（不多等）' },
  rule:    { name: '即時規則' },
  train:   { name: '搜尋最佳：列車延誤最小', key: 'trainDelay' },
  pax:     { name: '搜尋最佳：乘客時間最小', key: 'paxMinutes' },
};

const fill = v => TRAINS.map(() => Array(STATIONS.length).fill(v));
const stopsAt = (t, s) => t.stops.includes(s);
const inPeak = (p, s, t) => !!p && (p.station === null || p.station === s) && t >= p.from && t < p.to;
const during = (c, s, t) => !!c && c.section === s && t >= c.from && t < c.to;
const isLocal = id => TRAINS[id].type === 'local';
const canPass = s => OVERTAKE.includes(s);

/**
 * 即時規則：區間車 id 在時刻 t 已可從待避站 S 開出，回傳是否再等下一班自強號。
 * 只能使用：原班表與原班表載客量、已公布的限速、本站自己上一班的到離站時間，
 * 以及時間戳記 <= t - infoLag 的到離站紀錄與封閉公告。
 */
function shouldHold(id, S, t, { arr, dep, lastArr, lastDep, schedule, runFactor, closure, infoLag }) {
  const horizon = t - infoLag;
  const known = closure && closure.from <= horizon ? closure : null;
  const enter = (s, x) => during(known, s, x) ? known.to : x;
  const run = (e, s) => TRAINS[e].run[s] * runFactor;
  const minDep = (i, s, a) => stopsAt(TRAINS[i], s) ? Math.max(a + MIN_DWELL, schedule.dep[i][s]) : a;

  // 預估到達本站時間：從最後一筆看得到的紀錄往後推；看不到離站，就代表到 horizon 為止還沒離站
  const eta = e => {
    if (arr[e][S] <= horizon) return arr[e][S];
    let x = schedule.dep[e][0];
    for (let s = 0; s < S; s++) {
      const leave = dep[e][s] <= horizon ? dep[e][s] : enter(s, Math.max(s ? minDep(e, s, x) : x, horizon));
      x = leave + run(e, s);
    }
    return Math.max(x, horizon, lastArr + HEADWAY);
  };
  const next = EXPRESSES.filter(e => dep[e][S] === Infinity).map(e => ({ e, eta: eta(e) })).sort((a, b) => a.eta - b.eta)[0];
  if (!next) return { hold: false };
  const { e } = next;
  const eReady = Math.max(minDep(e, S, Math.max(t, next.eta)), lastDep + HEADWAY);

  // 只推算這兩班車由本站到終點，回傳各站到達時間
  const forecast = (first, t1, second, t2) => {
    const at = { [first]: [], [second]: [] };
    let d1 = enter(S, t1), d2 = enter(S, Math.max(t2, d1 + HEADWAY));
    for (let s = S; s < LAST; s++) {
      const a1 = d1 + run(first, s), a2 = Math.max(d2 + run(second, s), a1 + arriveGap(s + 1));
      at[first][s + 1] = a1; at[second][s + 1] = a2;
      d1 = enter(s + 1, minDep(first, s + 1, a1)); d2 = enter(s + 1, minDep(second, s + 1, a2));
      // 區間車在前時，自強號到下一個待避站還有機會超越
      if (isLocal(first) && canPass(s + 1) && d2 < d1 + HEADWAY) { d1 = Math.max(d1, d2 + HEADWAY); [first, second, d1, d2] = [second, first, d2, d1]; }
      else d2 = Math.max(d2, d1 + HEADWAY);
    }
    return at;
  };
  const go = forecast(id, t, e, eReady), wait = forecast(e, eReady, id, eReady);

  // 讓車的代價：區間車各站下車的人晚到，下游候車的人也多等。不讓的代價：自強號下車與過路的人被壓在後面
  const off = (i, s) => { const f = schedule.flows[s].find(f => f.train === i); return f ? f.alighted + f.boarded : 0; };
  const loss = (i, slow, quick) => TRAINS[i].stops.filter(s => s > S).reduce((a, s) => a + off(i, s) * (slow[i][s] - quick[i][s]), 0)
    + schedule.through[i] * (slow[i][LAST] - quick[i][LAST]);
  const holdLoss = loss(id, wait, go), goLoss = loss(e, go, wait);
  return { hold: holdLoss < goLoss - 1e-9, express: e, eta: next.eta, holdLoss, goLoss };
}

/**
 * 算出所有列車的到離站時間。全線依時間順序逐一處理到站、離站、進入閉塞區間與決策事件，
 * 因此決策當下，尚未發生的到離站時間都還是 Infinity。
 */
function move({ delayMin = 0, delayTrain = DELAY_TRAIN, runFactor = 1, closure = null, infoLag = 0, waits = PLANNED_WAITS, schedule = null, log = null, blocks = BLOCKS, through = THROUGH, peak = null, cum }) {
  const arr = fill(Infinity), dep = fill(Infinity), orders = STATIONS.map(() => []);
  const nominal = TRAINS.map(t => t.start + (t.id === delayTrain ? delayMin : 0)); // 不受前車影響時，下一個事件的時間
  const coming = STATIONS.map(() => []);  // 正要進該站的列車，依先後排列；coming[0] 為等著進臺北站的車
  const inside = STATIONS.map(() => []);  // 在站列車，依到站先後排列
  const lastArr = STATIONS.map(() => -Infinity), lastDep = STATIONS.map(() => -Infinity);
  const freeAt = TRACKS.map(n => Array(n).fill(-Infinity)), track = fill(0);
  const passed = {}, recheck = {};
  // 閉塞：blockAt=列車所在的閉塞區間；blockFree=各閉塞區間可再放行的時刻，占用中為 Infinity
  const blockAt = {}, entered = TRAINS.map(() => STATIONS.map(() => []));
  const blockFree = STATIONS.map(() => Array(blocks).fill(-Infinity));
  // 上下車：on=車上各迄站人數；taken=各站各迄站已上車人數；dwell=依當下人潮算出的最短停站時間
  const on = fill(0), taken = STATIONS.map(() => Array(STATIONS.length).fill(0)), dwell = fill(0);
  const waiting = (id, s, t) => TRAINS[id].stops.filter(d => d > s).map(d => [d, cum[s][d][arrivedBy(t)] - taken[s][d]]);
  const room = id => TRAINS[id].cap - (isLocal(id) ? 0 : through) - on[id].reduce((a, b) => a + b, 0);
  coming[0] = TRAINS.map(t => t.id).sort((a, b) => nominal[a] - nominal[b] || a - b);

  // 待避站：自強號走正線，區間車走待避線；其他站任一空股道
  const tracksFor = (id, s) => !canPass(s) ? freeAt[s].map((_, k) => k) : isLocal(id) ? freeAt[s].map((_, k) => k).slice(1) : [0];
  const freeTime = (id, s) => Math.min(...tracksFor(id, s).map(k => freeAt[s][k])); // 使用中的股道為 Infinity
  const enter = (s, t) => during(closure, s, t) ? closure.to : t;
  const ready = (id, s) => stopsAt(TRAINS[id], s) ? Math.max(arr[id][s] + dwell[id][s], TRAINS[id].planDep[s]) : arr[id][s];

  let now = -Infinity, left = TRAINS.length;
  while (left) {
    let ev = { t: Infinity };
    // 同一時刻先處理到站，再讓自強號先走
    const offer = e => { if (e.t < ev.t || (e.t === ev.t && e.rank < ev.rank)) ev = e; };

    for (let s = 0; s <= LAST; s++) {
      const head = coming[s][0];
      if (head !== undefined && (!s || blockAt[head] === blocks - 1)) {
        offer({ t: Math.max(now, nominal[head], s ? lastArr[s] + arriveGap(s) : -Infinity, freeTime(head, s) + TRACK_CLEAR), rank: 0, id: head, s, arrive: true });
      }
      if (s) for (const id of coming[s]) {
        const b = blockAt[id] + 1;
        if (b < blocks) offer({ t: Math.max(now, nominal[id], blockFree[s - 1][b] + BLOCK_CLEAR), rank: 0, id, s: s - 1, advance: b });
      }
      if (s === LAST) continue;

      inside[s].forEach((id, k) => {
        if (!canPass(s) ? k : inside[s].slice(0, k).some(o => isLocal(o) === isLocal(id))) return; // 同車種不互相超越
        let hold = 0, giveUp = -Infinity;
        if (canPass(s) && isLocal(id)) {
          // 待避線全滿、站外又有區間車等著進站時，最前面的區間車不能再等，否則後面的自強號永遠進不來
          const full = head !== undefined && isLocal(head) && freeTime(id, s) === Infinity;
          giveUp = full ? nominal[head] + (blocks - 1 - blockAt[head]) * TRAINS[head].run[s - 1] * runFactor / blocks : Infinity;
          if (giveUp > now) {
            const more = EXPRESSES.some(e => dep[e][s] === Infinity && !inside[s].slice(0, k).includes(e));
            hold = waits === 'rule' ? recheck[waitKey(id, s)] ?? 0 : passed[id] < (waits[waitKey(id, s)] ?? 0) && more ? Infinity : 0;
          }
        }
        const t = enter(s, Math.max(now, ready(id, s), lastDep[s] + HEADWAY, blockFree[s][0] + BLOCK_CLEAR, Math.min(hold, giveUp)));
        if (t < Infinity) offer({ t, rank: isLocal(id) ? 2 : 1, id, s, k, canHold: waits === 'rule' && t < giveUp });
      });
    }
    if (ev.t === Infinity) throw new Error('列車互相卡住，無法繼續');

    const { id, s } = ev;
    now = ev.t;
    const legTime = q => TRAINS[id].run[q] * runFactor / blocks;
    if (ev.advance) {
      blockFree[s][ev.advance - 1] = now; blockFree[s][ev.advance] = Infinity;
      blockAt[id] = ev.advance; entered[id][s].push(now);
      nominal[id] = now + legTime(s);
      continue;
    }
    if (ev.arrive) {
      const k = tracksFor(id, s).reduce((a, b) => freeAt[s][b] < freeAt[s][a] ? b : a);
      track[id][s] = k;
      coming[s].shift(); arr[id][s] = lastArr[s] = now; passed[id] = 0;
      if (s) blockFree[s - 1][blocks - 1] = now;
      if (stopsAt(TRAINS[id], s)) {
        const off = on[id][s];
        on[id][s] = 0;
        const board = Math.min(waiting(id, s, now).reduce((a, [, n]) => a + n, 0), room(id));
        dwell[id][s] = Math.max(MIN_DWELL, DOOR_TIME + (off + board) / (TRAINS[id].flow * (inPeak(peak, s, now) ? peak.flow ?? 1 : 1)));
      }
      if (s === LAST) { dep[id][s] = now; freeAt[s][k] = now + dwell[id][s]; orders[s].push(id); left--; }
      else { freeAt[s][k] = Infinity; inside[s].push(id); }
      continue;
    }
    if (ev.canHold) {
      const d = shouldHold(id, s, now, { arr, dep, lastArr: lastArr[s], lastDep: lastDep[s], schedule, runFactor, closure, infoLag });
      log?.push({ train: id, station: s, t: now, ...d });
      if (d.hold) { recheck[waitKey(id, s)] = now + 1; continue; }
    }
    dep[id][s] = lastDep[s] = now;
    freeAt[s][track[id][s]] = now;
    if (!isLocal(id)) for (const o of inside[s].slice(0, ev.k)) passed[o]++;
    inside[s].splice(ev.k, 1); orders[s].push(id);
    if (stopsAt(TRAINS[id], s)) {
      let left = room(id);
      const want = waiting(id, s, now), take = (d, n) => { on[id][d] += n; taken[s][d] += n; left -= n; };
      if (want.reduce((a, [, n]) => a + n, 0) <= left) for (const [d, n] of want) take(d, n);
      // 客滿時先到先上；同一迄站的人一定依到達順序上車，所以只要記累計人數
      else for (let m = 1; m <= arrivedBy(now) && left > 0; m++) {
        for (const [d] of want) take(d, Math.min(left, Math.max(0, cum[s][d][m] - taken[s][d])));
      }
    }
    blockFree[s][0] = Infinity; blockAt[id] = 0; entered[id][s].push(now);
    nominal[id] = now + legTime(s);
    coming[s + 1].push(id);
  }

  // 沒有真的被超越、也沒有和別的車同時在站的區間車，畫面上走正線
  for (const s of OVERTAKE) for (const id of LOCALS) {
    if (!TRAINS.some(o => o.id !== id && arr[o.id][s] < dep[id][s] + 1 && dep[o.id][s] + 1 > arr[id][s])) track[id][s] = 0;
  }
  return { arr, dep, orders, entered, dwell, track };
}

/** 依到離站時間分派乘客並計算指標 */
function carry({ arr, dep, orders, entered, dwell, track }, { closure = null, schedule = null, runFactor = 1, peak = null, delayMetric = 'stops', through = THROUGH, cum }) {
  const metric = DELAY_METRICS[delayMetric];
  const load = fill(0), platform = STATIONS.map(() => []), flows = STATIONS.map(() => []);
  const onboard = fill(0); // 車上人數，依迄站分
  const pass = TRAINS.map(t => isLocal(t.id) ? 0 : through);
  let served = 0, servedMinutes = 0, waitMinutes = 0, leftBehind = 0, unserved = 0, unservedMinutes = 0;

  for (let s = 0; s <= LAST; s++) {
    const queue = [];
    for (let d = s + 1; d <= LAST; d++) {
      for (let m = 0; m < END_DEMAND; m++) if (cum[s][d][END_DEMAND]) queue.push({ t: m + 0.5, d, n: cum[s][d][m + 1] - cum[s][d][m] });
    }
    queue.sort((a, b) => a.t - b.t);
    const events = queue.map(q => [q.t, q.n]), lastTrain = {};
    for (const id of orders[s]) {
      const t = TRAINS[id], on = onboard[id];
      if (!stopsAt(t, s)) { load[id][s] = load[id][s - 1]; continue; }
      const alighted = on[s];
      servedMinutes += alighted * arr[id][s];
      on[s] = 0;
      let total = pass[id] + on.reduce((a, b) => a + b, 0), boarded = 0;
      for (const d of t.stops) lastTrain[d] = dep[id][s];
      for (const q of queue) {
        if (q.t > dep[id][s]) break;
        if (!q.n || !stopsAt(t, q.d)) continue;
        const k = Math.min(q.n, t.cap - total);
        q.n -= k; total += k; on[q.d] += k; boarded += k; leftBehind += q.n;
        waitMinutes += k * (dep[id][s] - q.t);
        servedMinutes -= k * q.t;
      }
      served += boarded; load[id][s] = total;
      flows[s].push({ train: id, t: dep[id][s], boarded, alighted });
      if (boarded) events.push([dep[id][s], -boarded]);
    }
    // 沒坐到車：等到末班車離站，再加計固定懲罰，因此不會比坐上末班車划算
    for (const q of queue) if (q.n > 1e-9) {
      unserved += q.n;
      unservedMinutes += q.n * (Math.max(0, (lastTrain[q.d] ?? q.t) - q.t) + UNSERVED_PENALTY);
    }
    events.sort((a, b) => a[0] - b[0]);
    let c = 0;
    platform[s] = events.map(([t, d]) => [t, Math.max(0, Math.round(c += d))]);
  }

  let trainDelay = 0, holdMinutes = 0, extraDwell = 0, blocked = 0, throughMinutes = 0;
  for (const t of TRAINS) {
    if (schedule) for (const s of metric.at(t)) trainDelay += metric.weight(t) * Math.max(0, arr[t.id][s] - schedule.arr[t.id][s]);
    if (isLocal(t.id)) for (const s of OVERTAKE) if (stopsAt(t, s)) holdMinutes += dep[t.id][s] - arr[t.id][s] - dwell[t.id][s];
    for (const s of t.stops) if (s < LAST) extraDwell += Math.max(0, dwell[t.id][s] - Math.max(MIN_DWELL, t.planDep[s] - t.planArr[s] + SLACK));
    for (let s = 0; s < LAST; s++) blocked += arr[t.id][s + 1] - dep[t.id][s] - t.run[s] * runFactor;
    throughMinutes += pass[t.id] * (arr[t.id][LAST] - t.start); // 過路旅客從表定到臺北起算
  }
  return { arr, dep, load, platform, flows, closure, peak, runFactor, track, through: pass, blocks: entered, dwell, end: Math.max(...arr.map(a => a[LAST])),
    metrics: { trainDelay, holdMinutes, extraDwell, blocked, paxMinutes: servedMinutes + unservedMinutes + throughMinutes, throughMinutes,
      avgTrip: servedMinutes / served, avgWait: waitMinutes / served, leftBehind, unserved, riders: served + unserved } };
}

/**
 * waits['車id@站'] = 該區間車在該待避站最多等幾班自強號；'rule' 為即時規則（需要 schedule）。
 * schedule 為 null 代表正在產生原班表。log 可傳入陣列以取得即時規則的每次決策。
 * 指標：paxMinutes 含過路旅客與沒坐到車者的懲罰；avgTrip、avgWait 只算在本區間上車的人；
 * extraDwell 為上下車人潮多花的停站時間；blocked 為在站間被前車或號誌擋住的時間。
 */
export const simulate = (params = {}) => {
  const p = { ...params, cum: params.cum ?? arrivals(params) };
  return carry(move(p), p);
};
export const baseline = ({ through } = {}) => simulate({ through });

/** 三種可直接算出的策略，以及供搜尋共用的執行環境 */
export function runBasic(params) {
  const schedule = baseline(params), p = { ...params, schedule, cum: arrivals(params) };
  const cache = new Map(), seen = new Map();
  const run = waits => {
    const key = waits === 'rule' ? waits : Object.keys(waits).filter(k => waits[k]).sort().map(k => k + waits[k]).join();
    if (!cache.has(key)) {
      const m = move({ ...p, waits }), same = m.dep.join(); // 行車結果相同時，只需算一次乘客
      if (!seen.has(same)) seen.set(same, carry(m, p));
      cache.set(key, seen.get(same));
    }
    return cache.get(key);
  };
  return { schedule, run, seen, results: { planned: run(PLANNED_WAITS), fcfs: run({}), rule: run('rule') } };
}

const CHOICES = LOCALS.flatMap(id => OVERTAKE.filter(s => stopsAt(TRAINS[id], s)).map(s => waitKey(id, s)));
/** 逐一嘗試改變每個待避決策，直到兩個目標都無法再改善。每算一次就 yield，讓畫面不會卡住 */
export function* search({ run, seen, results }) {
  const pick = (key, other) => [...seen.values()].reduce((a, b) => {
    const diff = b.metrics[key] - a.metrics[key];
    return diff < -1e-6 || (diff < 1e-6 && b.metrics[other] < a.metrics[other] - 1e-6) ? b : a; // 主要指標相同時，再比另一方
  });
  for (const key of ['trainDelay', 'paxMinutes']) for (const start of [PLANNED_WAITS, {}]) {
    let best = { ...start }, value = run(best).metrics[key];
    for (let improved = true; improved;) {
      improved = false;
      for (const c of CHOICES) for (const n of [0, 1, 2]) {
        if ((best[c] ?? 0) === n) continue;
        const trial = { ...best, [c]: n }, v = run(trial).metrics[key];
        yield;
        if (v < value - 1e-6) { best = trial; value = v; improved = true; }
      }
    }
  }
  return { ...results, train: pick('trainDelay', 'paxMinutes'), pax: pick('paxMinutes', 'trainDelay') };
}
/** 一次算完所有策略，供測試與批次實驗使用 */
export function runAll(params) {
  const it = search(runBasic(params));
  for (;;) { const { done, value } = it.next(); if (done) return value; }
}

/** 依當次結果產生結論文字 */
export function conclude(all, params) {
  const pax = k => all[k].metrics.paxMinutes / 60, late = k => all[k].metrics.trainDelay;
  const num = v => Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0);
  const share = (v, base) => `${num(v)} 人時（${(Math.abs(v) / base * 100).toFixed(1)}%）`;
  const same = (a, b) => Math.abs(pax(a) - pax(b)) < 0.05 && Math.abs(late(a) - late(b)) < 0.5;
  if (!all.pax) return '正在搜尋較好的待避組合…';
  const out = [];

  if (Object.keys(all).every(k => same(k, 'planned'))) out.push('各策略結果相同，這組條件看不出調度上的差異。');
  else {
    const metric = DELAY_METRICS[params.delayMetric ?? 'stops'].name;
    const clash = pax('train') - pax('pax');
    out.push(same('train', 'pax')
      ? `誤點用「${metric}」計算時，顧列車和顧乘客的最佳結果相同，換一種算法可能就不同。`
      : `誤點用「${metric}」計算時，兩個目標${clash / pax('train') < 0.005 ? '只有些微衝突' : '有衝突'}：顧乘客比顧列車少花 ${share(pax('train') - pax('pax'), pax('train'))}，但列車總誤點多 ${num(late('pax') - late('train'))} ${params.delayMetric === 'weighted' ? '加權分' : '分'}。`);
    const gain = pax('fcfs') - pax('rule'), gap = pax('rule') - pax('pax');
    out.push(Math.abs(gain) < 0.05 ? '即時規則和單純「到點就開」的乘客時間相同，看不出額外好處，'
      : `即時規則比單純「到點就開」${gain > 0 ? '少' : '多'}花 ${share(gain, pax('fcfs'))}，`);
    out.push(gap < 0.05 ? '已和搜尋到的最佳結果相同。' : `離搜尋到的最佳結果還差 ${share(gap, pax('pax'))}。`);
  }
  if (params.peak) {
    const m = all.fcfs.metrics, extra = m.extraDwell - simulate({ ...params, peak: null, waits: {}, schedule: baseline(params) }).metrics.extraDwell;
    out.push(extra < 0.5 ? '這個倍率的人潮，班表的停站時間大致吸收得掉。'
      : `尖峰人潮讓各站停車合計多花 ${num(extra)} 分，列車總誤點 ${num(m.trainDelay)} 分，最久一站停 ${num(Math.max(...all.fcfs.dwell.flat()))} 分${m.leftBehind >= 1 ? `，並有 ${m.leftBehind.toFixed(0)} 人次因客滿要等下一班（同一人可能重複計算）` : ''}。`);
  }
  if (params.infoLag) {
    const live = simulate({ ...params, infoLag: 0, waits: 'rule', schedule: baseline(params) }).metrics.paxMinutes / 60;
    const cost = pax('rule') - live;
    out.push(Math.abs(cost) < 0.05 ? `資訊晚 ${params.infoLag} 分，對即時規則沒有影響。`
      : `資訊晚 ${params.infoLag} 分，讓即時規則${cost > 0 ? '多' : '少'}花 ${share(cost, live)}。這反映的是目前規則在看不到車時估得太樂觀，不等於資訊延遲本身的代價。`);
  }
  return out.join('');
}
