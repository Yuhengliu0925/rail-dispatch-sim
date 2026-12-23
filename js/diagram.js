import { STATIONS, STATION_KM, TRAINS, clock } from './engine.js';

export function drawDiagram(canvas, r, schedule, time) {
  const w = canvas.clientWidth, h = canvas.clientHeight, k = devicePixelRatio;
  if (canvas.width !== Math.round(w * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(h * k); }
  const g = canvas.getContext('2d');
  g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, w, h);
  const end = Math.ceil(Math.max(r.end, schedule.end) / 20) * 20;
  const x = t => 64 + t / end * (w - 74), km = s => { const i = Math.min(STATIONS.length - 2, Math.floor(s)); return STATION_KM[i] + (STATION_KM[i + 1] - STATION_KM[i]) * (s - i); },
    y = s => h - 24 - km(s) / STATION_KM.at(-1) * (h - 36);
  g.font = '11px system-ui'; g.fillStyle = '#8fa0b3'; g.strokeStyle = '#2a3849';
  STATIONS.forEach((n, s) => { g.fillText(n.slice(0, 2), 8, y(s) + 4); g.beginPath(); g.moveTo(64, y(s)); g.lineTo(w - 10, y(s)); g.stroke(); });
  for (let t = 0; t <= end; t += 10) if ((t + 50) % 30 === 0) g.fillText(clock(t), x(t) - 14, h - 6);
  if (r.closure) {
    const { section, from, to } = r.closure;
    const x0 = x(from), x1 = x(to), y0 = y(section + 1), y1 = y(section);
    g.fillStyle = '#ff6b6b'; g.globalAlpha = 0.25; g.fillRect(x0, y0, x1 - x0, y1 - y0);
    g.globalAlpha = 1; g.strokeStyle = '#ff6b6b'; g.strokeRect(x0, y0, x1 - x0, y1 - y0);
    g.fillStyle = '#ffb3b3'; g.fillText('封閉', x0 + 4, y0 + 13);
  }
  if (r.peak) {
    g.fillStyle = '#ffd84d'; g.globalAlpha = 0.25;
    const all = r.peak.station === null, top = all ? y(STATIONS.length - 1) : y(r.peak.station) - 6;
    if (all) g.globalAlpha = 0.1;
    g.fillRect(x(r.peak.from), top, x(r.peak.to) - x(r.peak.from), all ? y(0) - top : 12);
    g.globalAlpha = 1; g.fillText('尖峰', x(r.peak.from) + 4, all ? top + 12 : top + 10);
  }
  for (const [res, dash, alpha] of [[schedule, [3, 4], 0.45], [r, [], 1]]) {
    g.setLineDash(dash); g.globalAlpha = alpha;
    for (const t of TRAINS) {
      g.strokeStyle = t.type === 'local' ? '#4ea1ff' : '#ff9f43';
      g.beginPath(); g.moveTo(x(res.arr[t.id][0]), y(0));
      STATIONS.forEach((_, s) => { if (s) g.lineTo(x(res.arr[t.id][s]), y(s)); if (s === STATIONS.length - 1) return;
        // 依進入各閉塞區間的時刻畫，才看得出在哪裡被擋下
        res.blocks[t.id][s].forEach((at, b, all) => {
          g.lineTo(x(at), y(s + b / all.length));
          g.lineTo(x(at + t.run[s] * res.runFactor / all.length), y(s + (b + 1) / all.length)); // 走完這段後，水平線代表停在號誌前
        }); });
      g.stroke();
    }
  }
  g.setLineDash([]); g.globalAlpha = 1; g.strokeStyle = '#3ddc97';
  g.beginPath(); g.moveTo(x(Math.min(time, end)), 8); g.lineTo(x(Math.min(time, end)), h - 20); g.stroke();
}
