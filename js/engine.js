// 模擬核心：不依賴任何畫面程式，可在 Node 批次執行。時間單位：分鐘。所有數值皆為假設值。
export const STATIONS = ['A站', 'B站', 'C站（待避）', 'D站', 'E站'];
export const SIDING = 2;          // 只有 C 站可以讓後車超越
const SIDING_TRACKS = 2;          // C 站有正線一股（自強號用）、待避線兩股（區間車用），其他站只有正線一股
const HEADWAY = 3;                // 同方向兩車最小間隔
const TRACK_CLEAR = 1;            // 假設：前車離站後，股道淨空 1 分鐘才能讓後車進站
export const BLOCKS = 3;          // 假設：每個站間分成 3 個閉塞區間，一個閉塞區間同時只准一班車
const BLOCK_CLEAR = 0.5;          // 假設：前車車尾離開閉塞區間 0.5 分後，號誌才放行後車
const DOOR_TIME = 0.5;            // 假設：開關門等固定作業時間
const END_DEMAND = 90;            // 乘客在 0~90 分鐘之間進站
const UNSERVED_PENALTY = 60;      // 沒坐到車的人，在末班車離站後再加計的時間

// dwell=班表停站時間；flow=假設每分鐘能上下車的人數，自強號車門較少
const TYPES = {
  local:   { name: '區間車', stops: [0, 1, 2, 3, 4], run: [9, 9, 9, 9], dwell: 1, cap: 1200, flow: 640 },
  express: { name: '自強號', stops: [0, 2, 4],       run: [6, 6, 6, 6], dwell: 1, cap: 400, flow: 380 },
};

// 每分鐘進站人數 [起站][迄站]
const DEMAND = [
  [0, 4, 6, 3, 5],
  [0, 0, 5, 3, 3],
  [0, 0, 0, 4, 6],
  [0, 0, 0, 0, 4],
  [0, 0, 0, 0, 0],
];

// 長途客：A→C、A→E、C→E，自強號也能搭；longShare 只改變占比，總人數不變
const LONG = [[0, 2], [0, 4], [2, 4]];
const TOTAL = DEMAND.flat().reduce((a, b) => a + b, 0);
export const LONG_SHARE = LONG.reduce((a, [o, d]) => a + DEMAND[o][d], 0) / TOTAL;
const demandOf = (longShare = LONG_SHARE) => DEMAND.map((row, o) => row.map((n, d) =>
  n * (LONG.some(([a, b]) => a === o && b === d) ? longShare / LONG_SHARE : (1 - longShare) / (1 - LONG_SHARE))));

/** cum[s][d][m]：第 m 分鐘前累計進站人數。peak 為都會車站尖峰：該站進出旅客在 [from,to) 內乘上 factor */
function arrivals({ longShare, demandFactor = 1, peak = null }) {
  return demandOf(longShare).map((row, s) => row.map((rate, d) => {
    const cum = new Float64Array(END_DEMAND + 1);
    for (let m = 0; m < END_DEMAND; m++) {
      const busy = peak && (s === peak.station || d === peak.station) && m >= peak.from && m < peak.to;
      cum[m + 1] = cum[m] + rate * demandFactor * (busy ? peak.factor : 1);
    }
    return cum;
  }));
}
// 每分鐘的旅客視為在該分鐘的中點到達
const arrivedBy = t => Math.min(END_DEMAND, Math.max(0, Math.floor(t + 0.5)));

// 「列車總誤點」怎麼算，會決定營運方偏好哪一種調度
export const DELAY_METRICS = {
  stops:    { name: '各停靠站加總', at: t => t.stops.slice(1), weight: () => 1 },
  terminal: { name: '只算終點站', at: () => [STATIONS.length - 1], weight: () => 1 },
  weighted: { name: '終點站，自強號 3 倍', at: () => [STATIONS.length - 1], weight: t => t.type === 'express' ? 3 : 1 },
};

export const TRAINS = [
  ['local', 0], ['express', 7], ['local', 20], ['express', 27], ['local', 40], ['express', 47],
  ['local', 60], ['express', 67], ['local', 80], ['express', 87], ['local', 100], ['express', 107],
].map(([type, start], i) => ({ id: i, type, start, label: `${TYPES[type].name}${Math.floor(i / 2) + 1}`, ...TYPES[type] }));

export const LOCALS = TRAINS.filter(t => t.type === 'local').map(t => t.id);
export const PLANNED_WAITS = Object.fromEntries(LOCALS.map(id => [id, 1])); // 原班表：每班區間車在 C 站待避 1 班

export const SCENARIOS = {
  normal:  { name: '正常', delayMin: 0,  runFactor: 1,    demandFactor: 1 },
  delay:   { name: '自強號誤點', delayMin: 12, runFactor: 1, demandFactor: 1 },
  typhoon: { name: '颱風（全線限速、人潮減少）', delayMin: 15, runFactor: 1.35, demandFactor: 0.7 },
  rush:    { name: '都會尖峰', delayMin: 0, runFactor: 1, demandFactor: 1.3, peak: { station: 2, from: 20, to: 60, factor: 4 } },
  closure: { name: '區間封閉', delayMin: 0, runFactor: 1, demandFactor: 1, closure: { section: 1, from: 30, to: 60 } },
  // 12 分是這組班表開始看得出影響的延遲量，再短則即時規則的決策不變
  signal:  { name: '訊號延遲', delayMin: 12, runFactor: 1, demandFactor: 1, infoLag: 12 },
};

export const STRATEGIES = {
  planned: { name: '照原班表待避' },
  fcfs:    { name: '到點就開（不多等）' },
  rule:    { name: '即時規則' },
  train:   { name: '事後最佳：列車延誤最小', key: 'trainDelay' },
  pax:     { name: '事後最佳：乘客時間最小', key: 'paxMinutes' },
};

const fill = v => TRAINS.map(() => Array(STATIONS.length).fill(v));
const stopsAt = (t, s) => t.stops.includes(s);
const during = (c, s, t) => !!c && c.section === s && t >= c.from && t < c.to;
const isLocal = id => TRAINS[id].type === 'local';
const LAST = STATIONS.length - 1;

/**
 * 即時規則：區間車 id 在時刻 t 已可從 C 站開出，回傳是否再等下一班自強號。
 * 只能使用：原班表與原班表載客量、已公布的限速、C 站自己上一班的到站與離站時間，
 * 以及時間戳記 <= t - infoLag 的到離站紀錄與封閉公告。
 */
function shouldHold(id, t, { arr, dep, lastArr, lastDep, schedule, runFactor, closure, infoLag, demand }) {
  const horizon = t - infoLag;
  const known = closure && closure.from <= horizon ? closure : null;
  const enter = (s, x) => during(known, s, x) ? known.to : x;
  const run = (e, s) => TRAINS[e].run[s] * runFactor;

  // 預估到達 C 站時間：從最後一筆看得到的紀錄往後推；看不到離站，就代表到 horizon 為止還沒離站
  const eta = e => {
    if (arr[e][SIDING] <= horizon) return arr[e][SIDING];
    let x = schedule.dep[e][0];
    for (let s = 0; s < SIDING; s++) {
      x = (dep[e][s] <= horizon ? dep[e][s] : enter(s, Math.max(x, horizon))) + run(e, s);
    }
    return Math.max(x, schedule.arr[e][SIDING], horizon, lastArr + HEADWAY);
  };
  const next = TRAINS.filter(e => e.type === 'express' && dep[e.id][SIDING] === Infinity)
    .map(e => ({ e: e.id, eta: eta(e.id) })).sort((a, b) => a.eta - b.eta)[0];
  if (!next) return { hold: false };
  const { e } = next;
  const eReady = Math.max(t, next.eta + TRAINS[e].dwell, schedule.dep[e][SIDING], lastDep + HEADWAY);

  // 只推算這兩班車由 C 站到終點，回傳各站到達時間
  const forecast = (first, t1, second, t2) => {
    const at = { [first]: [], [second]: [] };
    let d = [t1, t2];
    for (let s = SIDING; s < LAST; s++) {
      const d1 = enter(s, d[0]), d2 = enter(s, Math.max(d[1], d1 + HEADWAY));
      const leave = (i, a) => stopsAt(TRAINS[i], s + 1) && s + 1 < LAST ? Math.max(a + TRAINS[i].dwell, schedule.dep[i][s + 1]) : a;
      const a1 = d1 + run(first, s), a2 = Math.max(d2 + run(second, s), a1 + HEADWAY);
      at[first].push(a1); at[second].push(a2);
      d = [leave(first, a1), leave(second, a2)];
    }
    return at;
  };
  const go = forecast(id, t, e, Math.max(eReady, t + HEADWAY));
  const wait = forecast(e, eReady, id, eReady + HEADWAY);

  // 讓車的代價：車上與 D 站候車的人晚到，扣掉因為車晚開而趕上、不必等下一班區間車的人
  const D = SIDING + 1, lateD = wait[id][0] - go[id][0], lateE = wait[id][1] - go[id][1];
  const toD = schedule.flows[D].find(f => f.train === id).alighted;
  const nextLocal = LOCALS[LOCALS.indexOf(id) + 1];
  const gap = nextLocal === undefined ? 0 : schedule.dep[nextLocal][SIDING] - schedule.dep[id][SIDING];
  const caught = (s, from, late) => Math.max(0, Math.min(from + late, END_DEMAND) - from)
    * demand[s].reduce((a, b) => a + b, 0) * Math.max(0, gap - late);
  const holdLoss = toD * lateD + schedule.load[id][D] * lateE
    - caught(SIDING, t, eReady + HEADWAY - t) - caught(D, go[id][0], lateD);
  // 自強號車上原有的人被壓在後面；在 C 站等著去終點的人則會搭先開的那班
  const boardAtC = schedule.flows[SIDING].find(f => f.train === e).boarded;
  const goLoss = (schedule.load[e][SIDING] - boardAtC) * (go[e][1] - wait[e][1]) + boardAtC * (go[id][1] - wait[e][1]);
  return { hold: holdLoss < goLoss - 1e-9, express: e, eta: next.eta, holdLoss, goLoss };
}

/**
 * 算出所有列車的到離站時間。全線依時間順序逐一處理到站、離站與決策事件，
 * 因此決策當下，尚未發生的到離站時間都還是 Infinity。
 */
function move({ delayMin = 0, delayTrain = 3, runFactor = 1, closure = null, infoLag = 0, waits = PLANNED_WAITS, schedule = null, log = null, longShare, blocks = BLOCKS, cum }) {
  const demand = demandOf(longShare);
  const arr = fill(Infinity), dep = fill(Infinity), orders = STATIONS.map(() => []);
  const nominal = TRAINS.map(t => t.start + (t.id === delayTrain ? delayMin : 0)); // 不受前車影響時，到下一站的時間
  const coming = STATIONS.map(() => []);  // 正要進該站的列車，依先後排列；coming[0] 為等著進 A 站月台的車
  const inside = STATIONS.map(() => []);  // 在站列車，依到站先後排列
  const lastArr = STATIONS.map(() => -Infinity), lastDep = STATIONS.map(() => -Infinity);
  const freeAt = STATIONS.map((_, s) => ({ express: [-Infinity], local: s === SIDING ? Array(SIDING_TRACKS).fill(-Infinity) : null }));
  const track = {}, passed = {}, recheck = {};
  // 閉塞：blockAt=列車所在的閉塞區間；blockFree=各閉塞區間可再放行的時刻，占用中為 Infinity
  const blockAt = {}, entered = TRAINS.map(() => STATIONS.map(() => []));
  const blockFree = STATIONS.map(() => Array(blocks).fill(-Infinity));
  // 上下車：on=車上各迄站人數；taken=各站各迄站已上車人數；dwell=依當下人潮算出的最短停站時間
  const on = fill(0), taken = STATIONS.map(() => Array(STATIONS.length).fill(0)), dwell = fill(0);
  const waiting = (id, s, t) => TRAINS[id].stops.filter(d => d > s).map(d => [d, cum[s][d][arrivedBy(t)] - taken[s][d]]);
  const total = id => on[id].reduce((a, b) => a + b, 0);
  coming[0] = TRAINS.map(t => t.id).sort((a, b) => nominal[a] - nominal[b] || a - b);

  const type = id => TRAINS[id].type;
  const tracksFor = (id, s) => freeAt[s][type(id)] ?? freeAt[s].express;
  const enter = (s, t) => during(closure, s, t) ? closure.to : t;
  const ready = (id, s) => stopsAt(TRAINS[id], s) ? Math.max(arr[id][s] + dwell[id][s], schedule ? schedule.dep[id][s] : 0) : arr[id][s];

  let now = -Infinity, left = TRAINS.length;
  while (left) {
    let ev = { t: Infinity };
    // 同一時刻先處理到站，再讓自強號先走
    const offer = e => { if (e.t < ev.t || (e.t === ev.t && e.rank < ev.rank)) ev = e; };

    for (let s = 0; s <= LAST; s++) {
      const head = coming[s][0];
      if (head !== undefined) {
        const free = Math.min(...tracksFor(head, s)); // 使用中的股道為 Infinity
        if (!s || blockAt[head] === blocks - 1) {
          offer({ t: Math.max(now, nominal[head], lastArr[s] + HEADWAY, free + TRACK_CLEAR), rank: 0, id: head, s, arrive: true });
        }
      }
      if (s) for (const id of coming[s]) {
        const b = blockAt[id] + 1;
        if (b < blocks) offer({ t: Math.max(now, nominal[id], blockFree[s - 1][b] + BLOCK_CLEAR), rank: 0, id, s: s - 1, advance: b });
      }
      if (s === LAST) continue;

      inside[s].forEach((id, k) => {
        if (s !== SIDING ? k : inside[s].slice(0, k).some(o => type(o) === type(id))) return; // 同車種不互相超越
        // 待避線全滿、站外又有區間車等著進站時，最前面的區間車不能再等，否則後面的自強號永遠進不來
        const full = isLocal(id) && head !== undefined && isLocal(head) && Math.min(...tracksFor(id, s)) === Infinity;
        const giveUp = s !== SIDING || !isLocal(id) ? -Infinity : full ? nominal[head] + (blocks - 1 - blockAt[head]) * TRAINS[head].run[s - 1] * runFactor / blocks : Infinity;
        let hold = 0;
        if (giveUp > now) {
          const moreExpress = TRAINS.some(e => !isLocal(e.id) && dep[e.id][s] === Infinity && !inside[s].slice(0, k).includes(e.id));
          hold = waits === 'rule' ? recheck[id] ?? 0 : passed[id] < (waits[id] ?? 0) && moreExpress ? Infinity : 0;
        }
        const t = enter(s, Math.max(now, ready(id, s), lastDep[s] + HEADWAY, blockFree[s][0] + BLOCK_CLEAR, Math.min(hold, giveUp)));
        if (t === Infinity) return;
        offer({ t, rank: isLocal(id) ? 2 : 1, id, s, k, canHold: waits === 'rule' && t < giveUp });
      });
    }

    const { id, s } = ev;
    now = ev.t;
    if (ev.advance) {
      blockFree[s][ev.advance - 1] = now; blockFree[s][ev.advance] = Infinity;
      blockAt[id] = ev.advance; entered[id][s].push(now);
      nominal[id] = now + TRAINS[id].run[s] * runFactor / blocks;
      continue;
    }
    if (ev.arrive) {
      const free = tracksFor(id, s);
      track[id] = free.indexOf(Math.min(...free));
      coming[s].shift(); arr[id][s] = lastArr[s] = now; passed[id] = 0;
      if (s) blockFree[s - 1][blocks - 1] = now;
      if (stopsAt(TRAINS[id], s)) {
        const off = on[id][s];
        on[id][s] = 0;
        const board = Math.min(waiting(id, s, now).reduce((a, [, n]) => a + n, 0), TRAINS[id].cap - total(id));
        dwell[id][s] = Math.max(TRAINS[id].dwell, DOOR_TIME + (off + board) / TRAINS[id].flow);
      }
      if (s === LAST) { dep[id][s] = now; free[0] = now + dwell[id][s]; orders[s].push(id); left--; }
      else { free[track[id]] = Infinity; inside[s].push(id); }
      continue;
    }
    if (ev.canHold) {
      const d = shouldHold(id, now, { arr, dep, lastArr: lastArr[s], lastDep: lastDep[s], schedule, runFactor, closure, infoLag, demand });
      log?.push({ train: id, t: now, ...d });
      if (d.hold) { recheck[id] = now + 1; continue; }
    }
    dep[id][s] = lastDep[s] = now;
    tracksFor(id, s)[track[id]] = now;
    if (!isLocal(id)) for (const o of inside[s].slice(0, ev.k)) passed[o]++;
    inside[s].splice(ev.k, 1); orders[s].push(id);
    if (stopsAt(TRAINS[id], s)) {
      let room = TRAINS[id].cap - total(id);
      const want = waiting(id, s, now), take = (d, n) => { on[id][d] += n; taken[s][d] += n; room -= n; };
      if (want.reduce((a, [, n]) => a + n, 0) <= room) for (const [d, n] of want) take(d, n);
      // 客滿時先到先上；同一迄站的人一定依到達順序上車，所以只要記累計人數
      else for (let m = 1; m <= arrivedBy(now) && room > 0; m++) {
        for (const [d] of want) take(d, Math.min(room, Math.max(0, cum[s][d][m] - taken[s][d])));
      }
    }
    blockFree[s][0] = Infinity; blockAt[id] = 0; entered[id][s].push(now);
    nominal[id] = now + TRAINS[id].run[s] * runFactor / blocks;
    coming[s + 1].push(id);
  }
  return { arr, dep, orders, entered, dwell };
}

/** 依到離站時間分派乘客並計算指標 */
function carry({ arr, dep, orders, entered, dwell }, { closure = null, schedule = null, runFactor = 1, peak = null, delayMetric = 'stops', cum }) {
  const metric = DELAY_METRICS[delayMetric];
  const load = fill(0), platform = STATIONS.map(() => []), flows = STATIONS.map(() => []);
  const onboard = TRAINS.map(() => Array(STATIONS.length).fill(0)); // 車上人數，依迄站分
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
      let total = on.reduce((a, b) => a + b, 0), boarded = 0;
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
      unservedMinutes += q.n * (Math.max(0, lastTrain[q.d] - q.t) + UNSERVED_PENALTY);
    }
    events.sort((a, b) => a[0] - b[0]);
    let c = 0;
    platform[s] = events.map(([t, d]) => [t, Math.max(0, Math.round(c += d))]);
  }

  let trainDelay = 0, holdMinutes = 0, extraDwell = 0, blocked = 0;
  for (const t of TRAINS) {
    if (schedule) for (const s of metric.at(t)) trainDelay += metric.weight(t) * Math.max(0, arr[t.id][s] - schedule.arr[t.id][s]);
    if (isLocal(t.id)) holdMinutes += Math.max(0, dep[t.id][SIDING] - arr[t.id][SIDING] - t.dwell);
    for (const s of t.stops) extraDwell += dwell[t.id][s] - t.dwell;
    for (let s = 0; s < LAST; s++) blocked += arr[t.id][s + 1] - dep[t.id][s] - t.run[s] * runFactor;
  }
  return { arr, dep, load, platform, flows, closure, peak, runFactor, blocks: entered, dwell, end: Math.max(...arr.map(a => a[LAST])),
    metrics: { trainDelay, holdMinutes, extraDwell, blocked, paxMinutes: servedMinutes + unservedMinutes, avgTrip: servedMinutes / served,
      avgWait: waitMinutes / served, leftBehind, unserved, riders: served + unserved } };
}

/**
 * waits[localId] = 該區間車在 C 站最多等幾班自強號；waits 為 'rule' 時改用即時規則（需要 schedule）。
 * schedule 為 null 代表正在產生原班表。log 可傳入陣列以取得即時規則的每次決策。
 * 指標：paxMinutes 含沒坐到車者的懲罰；avgTrip、avgWait 只算有坐到車的人；leftBehind 為因客滿被留下的人次；
 * extraDwell 為上下車人潮多花的停站時間；blocked 為在站間被前車或號誌擋住的時間。
 */
export const simulate = (params = {}) => {
  const p = { ...params, cum: params.cum ?? arrivals(params) };
  return carry(move(p), p);
};

export const baseline = ({ longShare } = {}) => simulate({ longShare });

/** 事後最佳：每班區間車等 0/1/2 班的所有組合（3^6=729），加上即時規則的結果一起比 */
export function runAll(params) {
  const schedule = baseline(params), p = { ...params, schedule, cum: arrivals(params) };
  const seen = new Map();
  // 很多組合的行車結果相同，只需算一次乘客
  const run = waits => {
    const m = move({ ...p, waits }), key = m.dep.join();
    if (!seen.has(key)) seen.set(key, carry(m, p));
    return seen.get(key);
  };
  const fixed = k => Object.fromEntries(LOCALS.map(id => [id, k]));
  const out = { planned: run(PLANNED_WAITS), fcfs: run(fixed(0)), rule: run('rule') };
  for (let c = 0; c < 3 ** LOCALS.length; c++) run(Object.fromEntries(LOCALS.map((id, i) => [id, Math.floor(c / 3 ** i) % 3])));

  // 主要指標相同時，再比另一方的指標
  const best = (key, other) => [...seen.values()].reduce((a, b) => {
    const diff = b.metrics[key] - a.metrics[key];
    return diff < -1e-6 || (diff < 1e-6 && b.metrics[other] < a.metrics[other] - 1e-6) ? b : a;
  });
  return { ...out, train: best('trainDelay', 'paxMinutes'), pax: best('paxMinutes', 'trainDelay') };
}

/** 依當次結果產生結論文字 */
export function conclude(all, params) {
  const pax = k => all[k].metrics.paxMinutes / 60, late = k => all[k].metrics.trainDelay;
  const num = v => Math.abs(v).toFixed(Math.abs(v) < 10 ? 1 : 0);
  const share = (v, base) => `${num(v)} 人時（${(Math.abs(v) / base * 100).toFixed(1)}%）`;
  const same = (a, b) => Math.abs(pax(a) - pax(b)) < 0.05 && Math.abs(late(a) - late(b)) < 0.5;
  const out = [];

  if (Object.keys(all).every(k => same(k, 'planned'))) out.push('各策略結果相同，這組條件看不出調度上的差異。');
  else {
    const metric = DELAY_METRICS[params.delayMetric ?? 'stops'].name;
    out.push(same('train', 'pax')
      ? `誤點用「${metric}」計算時，顧列車和顧乘客的最佳結果相同，換一種算法可能就不同。`
      : `誤點用「${metric}」計算時，兩個目標有衝突：顧乘客比顧列車少花 ${share(pax('train') - pax('pax'), pax('train'))}，但列車總誤點多 ${num(late('pax') - late('train'))} ${params.delayMetric === 'weighted' ? '加權分' : '分'}。`);
    const gain = pax('fcfs') - pax('rule'), gap = pax('rule') - pax('pax');
    out.push(Math.abs(gain) < 0.05 ? '即時規則和單純「到點就開」的乘客時間相同，看不出額外好處，'
      : `即時規則比單純「到點就開」${gain > 0 ? '少' : '多'}花 ${share(gain, pax('fcfs'))}，`);
    out.push(gap < 0.05 ? '已達事後最佳。' : `離事後最佳還差 ${share(gap, pax('pax'))}。`);
  }
  if (params.peak) {
    const m = all.fcfs.metrics;
    out.push(m.extraDwell < 0.05 ? '這個倍率的人潮，班表停站時間還夠用。'
      : `尖峰人潮讓各站停車合計多花 ${num(m.extraDwell)} 分，最久一站停 ${num(Math.max(...all.fcfs.dwell.flat()))} 分${m.leftBehind >= 1 ? `，並有 ${m.leftBehind.toFixed(0)} 人次因客滿要等下一班` : ''}。`);
  }
  if (params.infoLag) {
    const live = simulate({ ...params, infoLag: 0, waits: 'rule', schedule: baseline(params) }).metrics.paxMinutes / 60;
    const cost = pax('rule') - live;
    out.push(Math.abs(cost) < 0.05 ? `資訊晚 ${params.infoLag} 分，對即時規則沒有影響。`
      : `資訊晚 ${params.infoLag} 分，讓即時規則${cost > 0 ? '多' : '少'}花 ${share(cost, live)}。這反映的是目前規則在看不到車時估得太樂觀，不等於資訊延遲本身的代價。`);
  }
  return out.join('');
}
