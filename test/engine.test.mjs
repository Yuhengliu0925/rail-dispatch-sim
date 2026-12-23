import assert from 'node:assert/strict';
import { TRAINS, STATIONS, TRACKS, OVERTAKE, SCENARIOS, STRATEGIES, DELAY_METRICS, EXPRESSES, PLANNED_WAITS, simulate, baseline, runBasic, runAll, conclude } from '../js/engine.js';

const EPS = 1e-6, LAST = STATIONS.length - 1, schedule = baseline();
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-3, `${msg}: ${a} vs ${b}`);
const sum = a => a.reduce((x, y) => x + y, 0);
const local = t => t.type === 'local';

let seed = 20261223; // 固定種子，失敗時可重現
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const randomClosure = () => { const from = int(0, 150); return { section: int(0, LAST - 1), from, to: from + int(1, 40) }; };
const randomParams = () => ({
  delayMin: int(0, 40), delayTrain: int(0, TRAINS.length - 1), infoLag: int(0, 20),
  runFactor: rand() < 0.5 ? 1 : 1 + rand() * 0.6, demandFactor: rand() < 0.5 ? 1 : 0.3 + rand() * 3,
  closure: rand() < 0.5 ? null : randomClosure(), blocks: int(1, 4), through: int(0, 500),
  peak: rand() < 0.5 ? null : { station: rand() < 0.3 ? null : int(0, LAST), from: int(0, 60), to: int(61, 140), factor: 1 + rand() * 5, flow: 0.2 + rand() * 0.8 },
});

function check(r, p, tag) {
  for (let s = 0; s <= LAST; s++) {
    for (const [times, gap] of [[r.arr, s === 0 ? 0 : s === LAST ? 1 : 3], [r.dep, s === LAST ? 1 : 3]]) {
      const v = times.map(a => a[s]).sort((a, b) => a - b);
      v.forEach((t, i) => { assert.ok(Number.isFinite(t)); if (i) assert.ok(t - v[i - 1] >= gap - EPS, `${tag} ${STATIONS[s]} 間隔不足`); });
    }
    // 同一時刻在站車數不超過股道數；待避站正線只給自強號，待避線只給區間車
    const end = t => s === LAST ? r.arr[t.id][s] + r.dwell[t.id][s] : r.dep[t.id][s];
    const most = list => Math.max(0, ...list.map(a => list.filter(b => r.arr[b.id][s] <= r.arr[a.id][s] && end(b) > r.arr[a.id][s] + EPS || b === a).length));
    if (OVERTAKE.includes(s)) {
      assert.ok(most(TRAINS.filter(t => !local(t))) <= 1 && most(TRAINS.filter(local)) <= TRACKS[s] - 1, `${tag} ${STATIONS[s]} 股道不足`);
    } else assert.ok(most(TRAINS) <= TRACKS[s], `${tag} ${STATIONS[s]} 股道不足`);
    for (const a of TRAINS) for (const b of TRAINS) if (a.id < b.id && r.track[a.id][s] === r.track[b.id][s]) {
      assert.ok(r.arr[a.id][s] >= end(b) - EPS || r.arr[b.id][s] >= end(a) - EPS, `${tag} ${STATIONS[s]} 第 ${r.track[a.id][s]} 股重複占用 ${a.no} ${b.no}`);
    }
    if (s < LAST) for (let b = 0; b < (p.blocks ?? 3); b++) {
      const use = TRAINS.map(t => { const e = r.blocks[t.id][s]; return [e[b], e[b + 1] ?? r.arr[t.id][s + 1]]; }).sort((x, y) => x[0] - y[0]);
      use.forEach(([from, to], i) => { assert.ok(to > from); if (i) assert.ok(from >= use[i - 1][1] + 0.3 - EPS, `${tag} 閉塞區間 ${s}-${b} 重複占用`); });
    }
    for (const a of TRAINS) for (const b of TRAINS) if (a !== b && s < LAST) {
      if (r.dep[a.id][s] < r.dep[b.id][s]) assert.ok(r.arr[a.id][s + 1] < r.arr[b.id][s + 1], `${tag} 區間內超車`);
      if (r.arr[a.id][s] < r.arr[b.id][s] && r.dep[a.id][s] > r.dep[b.id][s]) assert.ok(OVERTAKE.includes(s) && local(a) !== local(b), `${tag} ${STATIONS[s]} 不可超車`);
    }
  }
  for (const t of TRAINS) for (let s = 0; s < LAST; s++) {
    assert.ok(r.arr[t.id][s + 1] - r.dep[t.id][s] >= t.run[s] * (p.runFactor ?? 1) - EPS, `${tag} 行駛過快`);
    if (t.stops.includes(s)) assert.ok(r.dep[t.id][s] >= t.planDep[s] - EPS, `${tag} 早於班表開車`);
    assert.ok(r.load[t.id][s] <= t.cap + EPS, `${tag} 超載`);
  }
  if (p.closure) for (const t of TRAINS) {
    const d = r.dep[t.id][p.closure.section];
    assert.ok(d < p.closure.from || d >= p.closure.to, `${tag} 封閉中駛入`);
  }
  // 乘客守恆
  const flows = r.flows.flat();
  near(sum(flows.map(f => f.boarded)) + r.metrics.unserved, r.metrics.riders, `${tag} 進站＝上車＋未上車`);
  if (!p.peak) near(r.metrics.riders, 75 * 148 * (p.demandFactor ?? 1), `${tag} 總人數`);
  near(sum(flows.map(f => f.boarded)), sum(flows.map(f => f.alighted)), `${tag} 上車＝下車`);
  r.flows.forEach((list, s) => list.forEach(f => {
    near(r.load[f.train][s], (s ? r.load[f.train][s - 1] : r.through[f.train]) + f.boarded - f.alighted, `${tag} 車上人數`);
    if (s < LAST) assert.ok(r.dep[f.train][s] - r.arr[f.train][s] >= Math.max(0.4, 0.2 + f.alighted / TRAINS[f.train].flow) - 1e-3, `${tag} 停站過短`);
  }));
}

// 原班表：模型重現 TDX 時刻，誤差以分計
check(schedule, {}, '原班表');
const off = TRAINS.flatMap(t => t.stops.map(s => ({ no: t.no, s, d: schedule.arr[t.id][s] - t.planArr[s] })));
const late = off.filter(x => x.d > 1.5);
console.log(`重現真實班表：${off.length} 個停靠點，${off.filter(x => Math.abs(x.d) <= 1.5).length} 個誤差在 1.5 分內，晚到最多 ${Math.max(...off.map(x => x.d)).toFixed(1)} 分（${late.map(x => x.no + STATIONS[x.s]).join('、')}）`);
assert.ok(late.length <= 1 && Math.max(...off.map(x => x.d)) < 4);
assert.deepEqual(Object.keys(PLANNED_WAITS).map(k => TRAINS[k.split('@')[0]].no + STATIONS[k.split('@')[1]]), ['1122汐止', '4152汐止', '1134汐止', '1138汐止', '4162南港']);

for (const [name, sc] of Object.entries(SCENARIOS)) for (const delayMetric of Object.keys(DELAY_METRICS)) {
  const p = { ...sc, delayMetric }, all = runAll(p), text = conclude(all, p);
  assert.deepEqual(Object.keys(all), Object.keys(STRATEGIES));
  for (const [k, r] of Object.entries(all)) {
    check(r, p, `${name}/${k}`);
    assert.ok(all.train.metrics.trainDelay <= r.metrics.trainDelay + EPS && all.pax.metrics.paxMinutes <= r.metrics.paxMinutes + EPS, `${name} 搜尋結果劣於 ${k}`);
  }
  assert.ok(!/NaN|undefined|Infinity/.test(text));
  if (delayMetric !== 'stops') continue;
  console.log(`\n== ${sc.name}\n${text}`);
  console.table(Object.fromEntries(Object.entries(all).map(([k, r]) => [k, Object.fromEntries(Object.entries(r.metrics).map(([m, v]) => [m, Math.round(v * 10) / 10]))])));
}
for (let i = 0; i < 400; i++) {
  const p = randomParams(), tag = `隨機${i} ${JSON.stringify(p)}`;
  for (const [k, r] of Object.entries(runBasic(p).results)) check(r, p, `${tag}/${k}`);
  const waits = Object.fromEntries(TRAINS.filter(local).flatMap(t => OVERTAKE.map(s => [`${t.id}@${s}`, int(0, 2)])));
  check(simulate({ ...p, waits, schedule }), p, `${tag}/任意待避`);
}

// 無偷看：兩個世界到時刻 X 為止完全相同，則 X 之前的決策必須相同
const decisions = p => { const log = []; simulate({ ...p, schedule: baseline(p), waits: 'rule', log }); return log; };
let compared = 0, changed = 0;
for (let i = 0; i < 400; i++) {
  const a = randomParams();
  let b, X;
  if (i % 2) { b = { ...a, delayMin: a.delayMin + int(1, 25) }; X = TRAINS[a.delayTrain].start + a.delayMin; }
  else { a.closure = randomClosure(); b = { ...a, closure: rand() < 0.5 ? null : { ...a.closure, to: a.closure.to + int(1, 30) } }; X = a.closure.from; }
  const [da, db] = [decisions(a), decisions(b)], early = d => d.filter(x => x.t < X);
  assert.deepEqual(early(da), early(db), `偷看未來 ${JSON.stringify([a, b])}`);
  compared += early(da).length; if (JSON.stringify(da) !== JSON.stringify(db)) changed++;
}
assert.ok(compared > 500 && changed > 80);
// 資訊延遲只影響即時規則
const { signal } = SCENARIOS, lag = runBasic(signal).results, live = runBasic({ ...signal, infoLag: 0 }).results;
for (const k of ['planned', 'fcfs']) assert.deepEqual(lag[k].metrics, live[k].metrics);
assert.equal(EXPRESSES.length, 6);
// 尖峰：人潮加上擁擠變慢才會造成誤點，速度越慢誤點越多
const rush = flow => runBasic({ ...SCENARIOS.rush, peak: { ...SCENARIOS.rush.peak, flow } }).results.fcfs.metrics.trainDelay;
assert.ok(rush(0.3) > 20 && rush(0.3) > rush(0.5) && rush(0.5) >= rush(1));
console.log(`全部檢查通過（隨機 400 組、無偷看 400 對，比對 ${compared} 次決策）`);
