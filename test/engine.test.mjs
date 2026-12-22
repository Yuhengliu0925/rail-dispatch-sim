import assert from 'node:assert/strict';
import { TRAINS, STATIONS, SIDING, SCENARIOS, STRATEGIES, LOCALS, simulate, baseline, runAll, conclude } from '../js/engine.js';

const EPS = 1e-6, LAST = STATIONS.length - 1, schedule = baseline();
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-3, `${msg}: ${a} vs ${b}`);
const sum = a => a.reduce((x, y) => x + y, 0);

let seed = 20261222; // 固定種子，失敗時可重現
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
const randomClosure = () => { const from = int(0, 100); return { section: int(0, 3), from, to: from + int(1, 45) }; };
const randomParams = () => ({
  delayMin: int(0, 40), delayTrain: int(0, 11), infoLag: int(0, 20),
  runFactor: rand() < 0.5 ? 1 : 1 + rand() * 0.6,
  demandFactor: rand() < 0.5 ? 1 : 0.3 + rand() * 3,
  closure: rand() < 0.5 ? null : randomClosure(),
  blocks: int(1, 4),
  peak: rand() < 0.5 ? null : { station: int(0, 3), from: int(0, 40), to: int(41, 90), factor: 1 + rand() * 5 },
});

function check(r, p, tag) {
  for (let s = 0; s <= LAST; s++) {
    // 安全間隔
    for (const times of [r.arr, r.dep]) {
      const v = times.map(a => a[s]).sort((a, b) => a - b);
      v.forEach((t, i) => { assert.ok(Number.isFinite(t)); if (i) assert.ok(t - v[i - 1] >= 3 - EPS, `${tag} 站${s} 間隔不足`); });
    }
    // 股道占用：前車離站滿 1 分鐘後才能讓後車進同一股道；E 站以到站後停 1 分鐘計
    const span = TRAINS.map(t => ({ t, from: r.arr[t.id][s], to: s === LAST ? r.arr[t.id][s] + t.dwell : r.dep[t.id][s] }));
    const overlap = list => Math.max(0, ...list.map(a => list.filter(b => b !== a && b.from <= a.from && b.to + 1 > a.from + EPS).length + 1));
    if (s === SIDING) {
      assert.ok(overlap(span.filter(x => x.t.type === 'express')) <= 1, `${tag} C 站正線重複占用`);
      assert.ok(overlap(span.filter(x => x.t.type === 'local')) <= 2, `${tag} C 站待避線超過兩班`);
    } else assert.ok(overlap(span) <= 1, `${tag} 站${s} 股道重複占用`);
    // 閉塞：同一閉塞區間同時只有一班車，且前車離開 0.5 分後才放行
    if (s < LAST) for (let b = 0; b < (p.blocks ?? 3); b++) {
      const use = TRAINS.map(t => { const e = r.blocks[t.id][s]; return [e[b], e[b + 1] ?? r.arr[t.id][s + 1]]; }).sort((x, y) => x[0] - y[0]);
      use.forEach(([from, to], i) => { assert.ok(to > from); if (i) assert.ok(from >= use[i - 1][1] + 0.5 - EPS, `${tag} 閉塞區間 ${s}-${b} 重複占用`); });
    }
    for (const a of TRAINS) for (const b of TRAINS) if (a !== b) {
      if (s < LAST && r.dep[a.id][s] < r.dep[b.id][s]) assert.ok(r.arr[a.id][s + 1] < r.arr[b.id][s + 1], `${tag} 區間內超車`);
      if (s !== SIDING && s < LAST && r.arr[a.id][s] < r.arr[b.id][s]) assert.ok(r.dep[a.id][s] < r.dep[b.id][s], `${tag} 站${s} 不可超車`);
    }
  }
  for (const t of TRAINS) for (let s = 0; s < LAST; s++) {
    assert.ok(r.arr[t.id][s + 1] - r.dep[t.id][s] >= t.run[s] * (p.runFactor ?? 1) - EPS, `${tag} 行駛過快`);
    if (t.stops.includes(s)) assert.ok(r.dep[t.id][s] >= schedule.dep[t.id][s] - EPS, `${tag} 早於班表開車`);
    assert.ok(r.load[t.id][s] <= t.cap + EPS, `${tag} 超載`);
  }
  if (p.closure) {
    const { section, from, to } = p.closure;
    assert.deepEqual(r.closure, p.closure);
    for (const t of TRAINS) assert.ok(r.dep[t.id][section] < from || r.dep[t.id][section] >= to, `${tag} 封閉中駛入`);
  } else assert.equal(r.closure, null);

  // 停站時間隨下車人數變長（上車人數以到站當下估計，故只驗下限）
  r.flows.forEach((list, s) => list.forEach(f => {
    const need = Math.max(1, 0.5 + f.alighted / TRAINS[f.train].flow);
    if (s < LAST) assert.ok(r.dep[f.train][s] - r.arr[f.train][s] >= need - 1e-3, `${tag} 停站過短`);
  }));

  // 乘客守恆：總人數由客流設定獨立算出
  const D = [[0, 4, 6, 3, 5], [0, 0, 5, 3, 3], [0, 0, 0, 4, 6], [0, 0, 0, 0, 4]], k = p.peak;
  const people = (p.demandFactor ?? 1) * D.reduce((a, row, o) => a + row.reduce((b, n, d) =>
    b + n * (90 + (k && (o === k.station || d === k.station) ? (k.to - k.from) * (k.factor - 1) : 0)), 0), 0);
  const flows = r.flows.flat();
  near(sum(flows.map(f => f.boarded)) + r.metrics.unserved, people, `${tag} 進站＝上車＋未上車`);
  near(r.metrics.riders, people, `${tag} 總人數`);
  near(sum(flows.map(f => f.boarded)), sum(flows.map(f => f.alighted)), `${tag} 上車＝下車`);
  assert.ok(Math.abs(sum(r.platform.map(q => q.at(-1)?.[1] ?? 0)) - r.metrics.unserved) <= STATIONS.length, `${tag} 月台剩餘人數`);
  r.flows.forEach((list, s) => list.forEach((f, i) => {
    if (i) assert.ok(f.t >= list[i - 1].t);
    assert.equal(f.t, (s === LAST ? r.arr : r.dep)[f.train][s]);
    near(r.load[f.train][s], (s ? r.load[f.train][s - 1] : 0) + f.boarded - f.alighted, `${tag} 車上人數`);
  }));
}

function checkAll(p, tag) {
  const all = runAll(p);
  assert.deepEqual(Object.keys(all), Object.keys(STRATEGIES));
  for (const [k, r] of Object.entries(all)) {
    check(r, p, `${tag}/${k}`);
    assert.ok(all.train.metrics.trainDelay <= r.metrics.trainDelay + EPS, `${tag} 列車最佳劣於 ${k}`);
    assert.ok(all.pax.metrics.paxMinutes <= r.metrics.paxMinutes + EPS, `${tag} 乘客最佳劣於 ${k}`);
  }
  return all;
}

check(schedule, {}, '原班表');

// 內建情境
for (const [name, sc] of Object.entries(SCENARIOS)) {
  const all = checkAll(sc, name);
  console.log(`\n== ${sc.name}\n${conclude(all, sc)}`);
  console.table(Object.fromEntries(Object.entries(all).map(([k, r]) => [k,
    Object.fromEntries(Object.entries(r.metrics).map(([m, v]) => [m, Math.round(v * 10) / 10]))])));
}
const normal = runAll(SCENARIOS.normal);
for (const r of Object.values(normal)) assert.equal(r.metrics.trainDelay, 0);
assert.match(conclude(normal, SCENARIOS.normal), /結果相同/);

// 隨機參數
for (let i = 0; i < 400; i++) { const p = randomParams(); checkAll(p, `隨機${i} ${JSON.stringify(p)}`); }

// 事後最佳：合併重複行車結果後，仍須等於逐一計算的最小值
for (let i = 0; i < 5; i++) {
  const p = { ...randomParams(), schedule }, all = runAll(p);
  const each = [...Array(729).keys()].map(c => simulate({ ...p, waits: Object.fromEntries(LOCALS.map((id, j) => [id, Math.floor(c / 3 ** j) % 3])) }).metrics);
  each.push(all.rule.metrics);
  near(all.pax.metrics.paxMinutes, Math.min(...each.map(m => m.paxMinutes)), '乘客最佳');
  near(all.train.metrics.trainDelay, Math.min(...each.map(m => m.trainDelay)), '列車最佳');
}

// 無偷看：兩個世界到時刻 X 為止完全相同，則 X 之前（資訊延遲時為 X+lag 之前）的決策必須完全相同。
// 有延遲時只比到變化傳到 C 站為止，因為 C 站自己的狀況是即時得知的。
const decisions = p => { const log = []; simulate({ ...p, schedule, waits: 'rule', log }); return log; };
let compared = 0, changedLater = 0;
for (let i = 0; i < 600; i++) {
  const a = randomParams();
  let b, X, reach;
  if (i % 2) {
    b = { ...a, delayMin: a.delayMin + int(1, 25) };
    X = TRAINS[a.delayTrain].start + a.delayMin; reach = 12;
  } else {
    a.closure = randomClosure();
    b = { ...a, closure: rand() < 0.5 ? null : { ...a.closure, to: a.closure.to + int(1, 30) } };
    X = a.closure.from; reach = [12, 6, 0, 0][a.closure.section];
  }
  const until = X + Math.min(a.infoLag, reach);
  const [da, db] = [a, b].map(p => decisions(p));
  const early = d => d.filter(x => x.t < until);
  assert.deepEqual(early(da), early(db), `偷看未來 ${JSON.stringify([a, b])}`);
  compared += early(da).length;
  if (JSON.stringify(da) !== JSON.stringify(db)) changedLater++;
}
assert.ok(compared > 500 && changedLater > 100, '無偷看測試沒有比到足夠的決策');

// 資訊延遲只影響即時規則；延遲 0 等同自強號誤點情境
const { signal, delay } = SCENARIOS;
const metrics = p => Object.fromEntries(Object.entries(runAll(p)).map(([k, r]) => [k, r.metrics]));
assert.deepEqual(metrics({ ...signal, infoLag: 0 }), metrics({ ...delay, delayMin: signal.delayMin }));
for (const k of ['planned', 'fcfs']) assert.deepEqual(metrics(signal)[k], metrics({ ...signal, infoLag: 0 })[k]);
assert.notDeepEqual(metrics(signal).rule, metrics({ ...signal, infoLag: 0 }).rule);

console.log(`全部檢查通過（隨機 400 組、無偷看 600 對，比對 ${compared} 次決策）`);

// 誤點算法與長途客占比
{
  const { DELAY_METRICS, LONG_SHARE } = await import('../js/engine.js');
  for (const longShare of [LONG_SHARE - 0.2, LONG_SHARE, 0.6, 0.79]) for (const delayMetric of Object.keys(DELAY_METRICS))
    for (const sc of Object.values(SCENARIOS)) {
      const p = { ...sc, longShare, delayMetric }, all = runAll(p), base = baseline(p);
      for (const r of Object.values(all)) {
        const w = t => delayMetric === 'weighted' && t.type === 'express' ? 3 : 1;
        const want = TRAINS.reduce((a, t) => a + (delayMetric === 'stops' ? t.stops.slice(1) : [4])
          .reduce((b, s) => b + w(t) * Math.max(0, r.arr[t.id][s] - base.arr[t.id][s]), 0), 0);
        assert.ok(Math.abs(want - r.metrics.trainDelay) < 1e-6, '誤點算法不符');
        assert.ok(Math.abs(r.metrics.riders - all.fcfs.metrics.riders) < 1e-6, '改變占比不應改變總人數');
        assert.ok(all.train.metrics.trainDelay <= r.metrics.trainDelay + 1e-6 && all.pax.metrics.paxMinutes <= r.metrics.paxMinutes + 1e-6);
      }
      assert.ok(!/NaN|undefined/.test(conclude(all, p)));
    }
}
console.log('誤點算法與長途客占比檢查通過');

// 尖峰倍率越高，停站越久；原班表平日不需多停
{
  const at = factor => runAll({ ...SCENARIOS.rush, peak: { ...SCENARIOS.rush.peak, factor } }).fcfs.metrics;
  assert.ok(schedule.metrics.extraDwell === 0);
  assert.ok(at(1).extraDwell < at(3).extraDwell && at(3).extraDwell < at(6).extraDwell);
  assert.match(conclude(runAll(SCENARIOS.rush), SCENARIOS.rush), /尖峰人潮/);
}
console.log('尖峰與閉塞檢查通過');
