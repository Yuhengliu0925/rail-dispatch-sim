import { SCENARIOS, STRATEGIES, STATIONS, TRAINS, EXPRESSES, DELAY_TRAIN, BLOCKS, THROUGH, DELAY_METRICS, clock, runBasic, search, conclude } from './engine.js';
import { drawDiagram } from './diagram.js';

const $ = id => document.getElementById(id);
const options = (el, obj) => el.innerHTML = Object.entries(obj).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('');
options($('scenario'), SCENARIOS); options($('strategy'), STRATEGIES); options($('metric'), DELAY_METRICS);
options($('peakAt'), { all: { name: '全部車站' }, ...Object.fromEntries(STATIONS.map((name, s) => [s, { name }])) });
options($('delayTrain'), Object.fromEntries(EXPRESSES.map(id => [id, { name: `${TRAINS[id].label}（${clock(TRAINS[id].planDep[0])} 臺北開）` }])));
$('delayTrain').value = DELAY_TRAIN; $('through').value = THROUGH;
$('scenario').value = 'delay'; $('strategy').value = 'planned';

let schedule, results, params, job = 0, time = 0, playing = true, prev = performance.now(), draw3d = null;

// 3D 載入失敗（例如無 WebGL）時，數據與運行圖仍可使用
import('./view3d.js').then(m => draw3d = m.createView($('stage')))
  .catch(e => { console.error(e); $('clock').insertAdjacentHTML('afterend', '<p style="padding:48px 12px">3D 畫面無法載入，下方數據仍可使用。</p>'); });

const current = () => results[$('strategy').value] ?? results.planned;

function table() {
  const best = results.pax?.metrics.paxMinutes ?? NaN;
  const cols = [m => m.trainDelay, m => m.holdMinutes, m => m.paxMinutes / 60, m => (m.paxMinutes - best) / 60, m => m.avgWait];
  const digits = [0, 0, 0, 1, 1];
  const mins = cols.map(f => Math.min(...Object.values(results).map(r => f(r.metrics))));
  $('result').innerHTML = Object.entries(STRATEGIES).map(([k]) => [k, results[k]]).map(([k, r]) => !r
    ? `<tr><td>${STRATEGIES[k].name}</td><td colspan="5">搜尋中…</td></tr>` :
    `<tr data-k="${k}" class="${k === $('strategy').value ? 'sel' : ''}"><td>${STRATEGIES[k].name}</td>${cols.map((f, i) =>
      `<td class="${f(r.metrics) - mins[i] < 0.05 ? 'best' : ''}">${i !== 3 ? f(r.metrics).toFixed(digits[i]) : results.pax ? '+' + f(r.metrics).toFixed(1) : '…'}</td>`).join('')}</tr>`).join('');
}

const describe = ({ closure: c, infoLag, runFactor, demandFactor, peak, blocks }) => [
  peak && `${STATIONS[peak.station] ?? '全部車站'} ${clock(peak.from)}～${clock(peak.to)} 進出旅客 ${peak.factor} 倍，上下車速度降為 ${Math.round(peak.flow * 100)}%`,
  c && `${STATIONS[c.section]}→${STATIONS[c.section + 1]} ${clock(c.from)}～${clock(c.to)} 封閉，已在區間內的車照常走完`,
  infoLag && `調度端看到的是 ${infoLag} 分鐘前的位置，只影響即時規則`,
  runFactor !== 1 && `行駛時間 ${runFactor} 倍`,
  blocks !== BLOCKS && `基準以每站間 ${BLOCKS} 個閉塞區間計算`,
  demandFactor !== 1 && `客流 ${demandFactor} 倍`,
].filter(Boolean).join('；');

function recompute() {
  params = { ...SCENARIOS[$('scenario').value], delayMin: +$('delay').value, delayTrain: +$('delayTrain').value,
    delayMetric: $('metric').value, through: +$('through').value };
  params.blocks = +$('blocks').value;
  if (params.peak) params.peak = { ...params.peak, station: $('peakAt').value === 'all' ? null : +$('peakAt').value, factor: +$('peakBy').value, flow: $('peakFlow').value / 100 };
  document.querySelectorAll('.peak').forEach(e => e.hidden = !params.peak);
  $('peakFlowOut').textContent = `${$('peakFlow').value}%`;
  $('peakOut').textContent = `${$('peakBy').value} 倍`;
  const basic = runBasic(params);
  ({ schedule, results } = basic);
  $('note').textContent = describe(params);
  $('conclusion').textContent = conclude(results, params);
  $('throughOut').textContent = `${params.through} 人`;
  $('delayOut').textContent = `${$('delay').value} 分`;
  $('time').max = Math.ceil(current().end) + 2;
  time = 0; table();
  // 搜尋較花時間：分段執行，條件一改就放棄舊的
  const mine = ++job, it = search(basic);
  const step = () => {
    if (mine !== job) return;
    for (const until = performance.now() + 12; performance.now() < until;) {
      const { done, value } = it.next();
      if (!done) continue;
      results = value; $('conclusion').textContent = conclude(results, params); $('strategy').onchange(); return;
    }
    setTimeout(step);
  };
  setTimeout(step, 150);
}

$('scenario').onchange = () => { $('delay').value = SCENARIOS[$('scenario').value].delayMin; recompute(); };
// 拖拉時每個畫面更新最多重算一次
let queued = false;
$('metric').onchange = $('delayTrain').onchange = $('blocks').onchange = $('peakAt').onchange = recompute;
$('peakAt').value = SCENARIOS.rush.peak.station ?? 'all'; $('peakFlow').value = SCENARIOS.rush.peak.flow * 100; $('peakBy').value = SCENARIOS.rush.peak.factor;
$('delay').oninput = $('through').oninput = $('peakBy').oninput = $('peakFlow').oninput = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; recompute(); });
};
$('strategy').onchange = () => { $('time').max = Math.ceil(current().end) + 2; table(); };
$('result').onclick = e => { const tr = e.target.closest('tr'); if (tr?.dataset.k) { $('strategy').value = tr.dataset.k; time = 0; $('strategy').onchange(); } };
$('play').onclick = () => { playing = !playing; $('play').textContent = playing ? '暫停' : '播放'; };
$('time').oninput = () => { time = +$('time').value; };

$('delay').value = SCENARIOS.delay.delayMin;
recompute();

function frame(now) {
  const dt = Math.min(0.1, (now - prev) / 1000); prev = now;
  if (playing) time += dt * $('speed').value;
  if (time > +$('time').max) time = 0;
  $('time').value = time;
  $('clock').textContent = clock(time);
  draw3d?.(current(), schedule, time, now);
  drawDiagram($('diagram'), current(), schedule, time);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__sim = { seek: t => { time = t; playing = false; } };
