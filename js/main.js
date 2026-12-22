import { SCENARIOS, STRATEGIES, STATIONS, BLOCKS, DELAY_METRICS, LONG_SHARE, baseline, runAll, conclude } from './engine.js';
import { drawDiagram } from './diagram.js';

const $ = id => document.getElementById(id);
const options = (el, obj) => el.innerHTML = Object.entries(obj).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('');
options($('scenario'), SCENARIOS); options($('strategy'), STRATEGIES); options($('metric'), DELAY_METRICS);
options($('peakAt'), Object.fromEntries(STATIONS.slice(0, -1).map((name, s) => [s, { name }])));
$('scenario').value = 'delay'; $('strategy').value = 'planned';

let schedule, results, time = 0, playing = true, prev = performance.now(), draw3d = null;

// 3D 載入失敗（例如無 WebGL）時，數據與運行圖仍可使用
import('./view3d.js').then(m => draw3d = m.createView($('stage')))
  .catch(e => { console.error(e); $('clock').insertAdjacentHTML('afterend', '<p style="padding:48px 12px">3D 畫面無法載入，下方數據仍可使用。</p>'); });

const current = () => results[$('strategy').value];

function table() {
  const best = results.pax.metrics.paxMinutes;
  const cols = [m => m.trainDelay, m => m.holdMinutes, m => m.paxMinutes / 60, m => (m.paxMinutes - best) / 60, m => m.avgWait];
  const digits = [0, 0, 0, 1, 1];
  const mins = cols.map(f => Math.min(...Object.values(results).map(r => f(r.metrics))));
  $('result').innerHTML = Object.entries(results).map(([k, r]) =>
    `<tr data-k="${k}" class="${k === $('strategy').value ? 'sel' : ''}"><td>${STRATEGIES[k].name}</td>${cols.map((f, i) =>
      `<td class="${f(r.metrics) - mins[i] < 0.05 ? 'best' : ''}">${i === 3 ? '+' : ''}${f(r.metrics).toFixed(digits[i])}</td>`).join('')}</tr>`).join('');
}

const describe = ({ closure: c, infoLag, runFactor, demandFactor, peak, blocks }) => [
  peak && `${STATIONS[peak.station].slice(0, 2)} 第 ${peak.from}～${peak.to} 分進出旅客 ${peak.factor} 倍，上下車越多停越久`,
  c && `${STATIONS[c.section].slice(0, 2)}→${STATIONS[c.section + 1].slice(0, 2)} 第 ${c.from}～${c.to} 分封閉，已在區間內的車照常走完`,
  infoLag && `調度端看到的是 ${infoLag} 分鐘前的位置，只影響即時規則`,
  runFactor !== 1 && `行駛時間 ${runFactor} 倍`,
  blocks !== BLOCKS && `原班表是以每站間 ${BLOCKS} 個閉塞區間設計，減少後連平日都可能誤點`,
  demandFactor !== 1 && `客流 ${demandFactor} 倍`,
].filter(Boolean).join('；');

function recompute() {
  const params = { ...SCENARIOS[$('scenario').value], delayMin: +$('delay').value, delayMetric: $('metric').value,
    longShare: LONG_SHARE + (+$('long').value) / 100 };
  params.blocks = +$('blocks').value;
  if (params.peak) params.peak = { ...params.peak, station: +$('peakAt').value, factor: +$('peakBy').value };
  document.querySelectorAll('.peak').forEach(e => e.hidden = !params.peak);
  $('peakOut').textContent = `${$('peakBy').value} 倍`;
  schedule = baseline(params);
  results = runAll(params);
  $('note').textContent = describe(params);
  $('conclusion').textContent = conclude(results, params);
  $('longOut').textContent = `${Math.round(params.longShare * 100)}%`;
  $('delayOut').textContent = `${$('delay').value} 分`;
  $('time').max = Math.ceil(current().end) + 2;
  time = 0; table();
}

$('scenario').onchange = () => { $('delay').value = SCENARIOS[$('scenario').value].delayMin; recompute(); };
// 拖拉時每個畫面更新最多重算一次
let queued = false;
$('metric').onchange = $('blocks').onchange = $('peakAt').onchange = recompute;
$('peakAt').value = SCENARIOS.rush.peak.station; $('peakBy').value = SCENARIOS.rush.peak.factor;
$('delay').oninput = $('long').oninput = $('peakBy').oninput = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; recompute(); });
};
$('strategy').onchange = () => { $('time').max = Math.ceil(current().end) + 2; table(); };
$('result').onclick = e => { const tr = e.target.closest('tr'); if (tr) { $('strategy').value = tr.dataset.k; time = 0; $('strategy').onchange(); } };
$('play').onclick = () => { playing = !playing; $('play').textContent = playing ? '暫停' : '播放'; };
$('time').oninput = () => { time = +$('time').value; };

$('delay').value = SCENARIOS.delay.delayMin;
recompute();

function frame(now) {
  const dt = Math.min(0.1, (now - prev) / 1000); prev = now;
  if (playing) time += dt * $('speed').value;
  if (time > +$('time').max) time = 0;
  $('time').value = time;
  $('clock').textContent = `第 ${Math.floor(time)} 分鐘`;
  draw3d?.(current(), schedule, time, now);
  drawDiagram($('diagram'), current(), schedule, time);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__sim = { seek: t => { time = t; playing = false; } };
