import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STATIONS, STATION_KM, TRACKS, TRAINS, clock } from './engine.js';

const LAST = STATIONS.length - 1;
// 站距依里程比例（每公里 8 單位），但短站間至少 29，才放得下 3 個閉塞區間各停一班車
const POS = [0];
for (let s = 0; s < LAST; s++) POS.push(POS[s] + Math.max(29, (STATION_KM[s + 1] - STATION_KM[s]) * 8));
const X = s => POS[s], GAP = s => POS[s + 1] - POS[s];
const HEAD = X(0) - 9, TAIL = X(LAST) + 9;         // 兩端隧道口，列車由此進出畫面
const CARS = [2.05, 0, -2.05], CAR_LEN = 1.9, NOSE = 3; // 各車廂中心、車頭相對於列車中心的距離
const PLAT = 4.1;                                  // 站內＝月台前後各 4.1；其餘（含道岔區）屬於閉塞區間

// 前後各 p 比例加減速、中間等速的 0→1 曲線
const ramp = (k, p) => { const v = 1 / (1 - p); return k < p ? v * k * k / (2 * p) : k > 1 - p ? 1 - v * (1 - k) ** 2 / (2 * p) : v * (k - p / 2); };
const clamp01 = k => Math.min(1, Math.max(0, k));

// ── 路線：沿線里程 x 與橫向偏移 z，對應到彎曲路線上的座標。各站方位角為示意，只為了讓整條線放得進畫面 ──
const HEADING = [-10, 52, 30, -14, -38, -60, -68, -50].map(d => d * Math.PI / 180);
const straight = s => TRACKS[s] > 1 ? 10 : 5;      // 車站前後維持直線的長度
const nearest = x => { let s = 0; while (s < LAST && x > (X(s) + X(s + 1)) / 2) s++; return s; };
function heading(x) {
  let s = 0; while (s < LAST - 1 && x > X(s + 1)) s++;
  const a = X(s) + straight(s), b = X(s + 1) - straight(s + 1), k = clamp01((x - a) / (b - a));
  return HEADING[s] + (HEADING[s + 1] - HEADING[s]) * k * k * (3 - 2 * k);
}
const STEP = 0.25, X0 = HEAD - 15, line = [[0, 0]];
for (let x = X0; x < TAIL + 15; x += STEP) { const h = heading(x + STEP / 2), [a, b] = line.at(-1); line.push([a + Math.cos(h) * STEP, b - Math.sin(h) * STEP]); }
const world = (x, z = 0) => {
  const f = Math.min(line.length - 1.001, Math.max(0, (x - X0) / STEP)), i = Math.floor(f), h = heading(x), [a, b] = line[i], [c, d] = line[i + 1];
  return { x: a + (c - a) * (f - i) + Math.sin(h) * z, z: b + (d - b) * (f - i) + Math.cos(h) * z, h };
};

// ── 股道：0=正線、1=+z 側、2=-z 側；以道岔由正線分岔再接回。臺北以西、七堵以東維持多股進隧道 ──
const SIDE_Z = 4, FORK = 16, FLAT = 3.6;           // 道岔起點、平行段起點（距車站中心）
const SIGN = [0, 1, -1];
const tracksAt = s => [0, 1, 2].slice(0, TRACKS[s]);
const offset = x => {
  const s = nearest(x);
  if (TRACKS[s] === 1) return 0;
  if ((!s && x < X(0)) || (s === LAST && x > X(LAST))) return SIDE_Z;
  return SIDE_Z * ramp(clamp01((FORK - Math.abs(x - X(s))) / (FORK - FLAT)), 0.3);
};
const slopeAt = x => (offset(x + 0.01) - offset(x - 0.01)) / 0.02;
/** 列車中心在 u、各站走 tracks[s] 股時，各車廂的里程、座標與方向；車廂間距以實際直線距離計 */
export function carPoses(u, tracks) {
  const at = x => { const sign = SIGN[tracks[nearest(x)]]; return { sign, ...world(x, sign * offset(x)) }; };
  const mid = at(u);
  return CARS.map(d => {
    let x = u + d, p = at(x);
    for (let i = 0; d && i < 3; i++) { x = u + (x - u) * Math.abs(d) / Math.hypot(p.x - mid.x, p.z - mid.z); p = at(x); }
    return { u: x, x: p.x, z: p.z, yaw: p.h - Math.atan(p.sign * slopeAt(x)) };
  });
}

// ── 列車運動：位置由引擎的到離站與進入閉塞區間時刻決定。一次算好整條軌跡，draw 只查表，因此時間可任意跳動 ──
const DT = 0.05, SPACING = 6.4;
const STAND = 0.7;                                 // 停車時車頭與號誌機的距離
const PULL_IN = 1;                                 // 由進站號誌機前起步到停妥的時間
const BLOCK_CLEAR = 0.3, TRACK_CLEAR = 0.5;        // 與引擎相同：閉塞區間、股道淨空後放行的時間
const blockX = (s, b, n) => X(s) + PLAT + b * (GAP(s) - 2 * PLAT) / n; // 第 b 個閉塞區間起點；b=n 為進站號誌機

// 節點 [時刻, 位置] 之間以單調三次曲線相接：不倒退，停車處速度為 0
function hermite(knots, i, time) {
  if (i < 0) return knots[0][1];
  if (i > knots.length - 2) return knots.at(-1)[1];
  const rate = j => j < 0 || j > knots.length - 2 ? 0 : (knots[j + 1][1] - knots[j][1]) / (knots[j + 1][0] - knots[j][0]);
  const speed = j => { const a = rate(j - 1), b = rate(j); return a > 0 && b > 0 ? 2 * a * b / (a + b) : 0; };
  const h = knots[i + 1][0] - knots[i][0], k = (time - knots[i][0]) / h, k2 = k * k, k3 = k2 * k;
  return knots[i][1] + (knots[i + 1][1] - knots[i][1]) * (3 * k2 - 2 * k3) + h * ((k3 - 2 * k2 + k) * speed(i) + (k3 - k2) * speed(i + 1));
}
const evaluate = (knots, time) => hermite(knots, knots.findLastIndex(k => k[0] <= time), time);

export function buildMotion(r) {
  const T0 = Math.min(...r.arr.map(a => a[0])) - 3, n = Math.ceil((r.end + 6 - T0) / DT);
  const N = r.blocks[0][0].length;
  const leave = TRAINS.map(({ id }) => r.dep[id].map((d, s) => s < LAST ? d : d + r.dwell[id][s]));
  const sameTrack = (i, j, s) => r.track[i][s] === r.track[j][s];

  // 引擎在臺北允許後車於前車離站的同一刻到站；畫面上晚 1 分進站，不影響離站時刻
  const arr = r.arr.map(a => a.slice());
  for (const { id } of TRAINS) for (const { id: j } of TRAINS) {
    if (sameTrack(id, j, 0) && r.arr[j][0] < r.arr[id][0]) arr[id][0] = Math.max(arr[id][0], leave[j][0] + 1);
  }

  const knots = TRAINS.map(({ id, run }) => {
    const out = [], add = (t, x) => { if (!out.length || t > out.at(-1)[0] + 1e-6) out.push([t, x]); };
    add(arr[id][0] - 2.5, X(0) - 20);
    for (let s = 0; s <= LAST; s++) {
      add(arr[id][s], X(s)); add(leave[id][s], X(s));
      if (s === LAST) break;
      const e = r.blocks[id][s], due = arr[id][s + 1], free = run[s] * r.runFactor / N;
      for (let b = 1; b < N; b++) if (e[b] - e[b - 1] > free + 0.3) {
        const stand = blockX(s, b, N) - STAND - NOSE;
        add(e[b - 1] + free, stand); add(e[b], stand);
      }
      const from = N > 1 ? blockX(s, N - 1, N) - STAND - NOSE : X(s), stand = X(s + 1) - PLAT - STAND - NOSE;
      const reach = e[N - 1] + free * (stand - from) / (X(s + 1) - from);
      if (due > e[N - 1] + free + 0.3 && due - PULL_IN > reach + 0.2) { add(reach, stand); add(due - PULL_IN, stand); }
    }
    out.push([leave[id][LAST] + 2.5, X(LAST) + 20]);
    return out;
  });
  const insert = (id, t, x) => knots[id].splice(knots[id].findIndex(k => k[0] > t - 1e-6), 0, [t, x]);
  // 前車還停在月台時，後車最多接近到前車車尾
  for (const { id: i } of TRAINS) for (let s = 0; s <= LAST; s++) {
    const gone = Math.max(...TRAINS.filter(t => sameTrack(i, t.id, s) && arr[t.id][s] < arr[i][s]).map(t => leave[t.id][s]));
    const near = X(s) - PLAT - STAND - NOSE;
    if (gone > -Infinity && evaluate(knots[i], gone) > near) insert(i, gone, near);
  }

  // 後車緊接進站時，前車提早加速，在後車停妥前讓出一個列車長度
  for (const { id: i } of TRAINS) for (let s = 0; s <= LAST; s++) {
    const next = Math.min(...TRAINS.filter(t => sameTrack(i, t.id, s) && arr[t.id][s] > arr[i][s]).map(t => arr[t.id][s]));
    for (const [t, x] of [[next - 0.4, SPACING * 0.6], [next, SPACING + 0.2]]) {
      if (t > leave[i][s] + 0.1 && t < Infinity && evaluate(knots[i], t) < X(s) + x) insert(i, t, X(s) + x);
    }
  }

  // 沒被擋的車等速通過；只有會搶在前車淨空前進入閉塞區間時，才對齊引擎的進入時刻
  // 插入節點會改變鄰近區段的速度，所以再檢查一輪
  for (let round = 0; round < 3; round++) for (const { id } of TRAINS) for (let s = 0; s < LAST; s++) {
    const ahead = TRAINS.filter(t => r.dep[t.id][s] < r.dep[id][s]).sort((a, b) => r.dep[b.id][s] - r.dep[a.id][s])[0]?.id;
    for (let b = 1; b < N && ahead !== undefined; b++) {
      const clear = (r.blocks[ahead][s][b + 1] ?? arr[ahead][s + 1]) + BLOCK_CLEAR, stand = blockX(s, b, N) - STAND - NOSE;
      if (evaluate(knots[id], clear + DT) > stand + 0.01) insert(id, r.blocks[id][s][b], stand);
    }
  }

  // 放行前最遠可到的位置
  const cap = (id, s, time) => {
    if (time <= leave[id][s]) return X(s);
    const b = r.blocks[id][s].findIndex(e => e > time);
    return b < 0 ? X(s + 1) : blockX(s, b, N) - STAND - NOSE;
  };
  const u = knots.map(k => new Float32Array(n).fill(k[0][1]));
  const leg = TRAINS.map(() => 0), seg = TRAINS.map(() => 0);  // leg=下一個（或目前停靠）的車站；seg=目前所在的節點區段
  const queue = TRAINS.map(t => t.id).sort((a, b) => knots[a][0][0] - knots[b][0][0]);
  let active = [];
  for (let k = 1; k < n; k++) {
    const time = T0 + k * DT;
    while (queue.length && knots[queue[0]][0][0] <= time) active.push(queue.shift());
    active = active.filter(i => time <= knots[i].at(-1)[0] + DT || u[i].fill(u[i][k - 1], k) && false);
    for (const i of active) {
      while (seg[i] < knots[i].length - 1 && knots[i][seg[i] + 1][0] <= time) seg[i]++;
      u[i][k] = Math.max(u[i][k - 1], hermite(knots[i], seg[i], time));
      while (leg[i] < LAST && time > leave[i][leg[i]]) leg[i]++;
    }
    // 後車接近時前車先往前讓，但不超過放行位置；由後往前處理
    active.sort((a, b) => u[a][k] - u[b][k] || b - a);
    for (const i of active) {
      const s = leg[i];
      if (time > arr[i][s] + DT) continue;
      for (const j of active) {
        if (u[j][k] >= u[i][k] + SPACING || arr[j][s] >= arr[i][s] || !(sameTrack(i, j, s) || (s && time < arr[j][s]))) continue;
        const max = leg[j] === LAST && time > leave[j][LAST] ? Infinity : time <= arr[j][leg[j]] && leg[j] ? cap(j, leg[j] - 1, time) : X(leg[j]);
        u[j][k] = Math.max(u[j][k], Math.min(max, u[i][k] + SPACING));
      }
    }
  }
  const at = (id, time) => {
    const f = Math.min(n - 1, Math.max(0, (time - T0) / DT)), i = Math.min(n - 2, Math.floor(f));
    return u[id][i] + (u[id][i + 1] - u[id][i]) * (f - i);
  };
  // 車頭通過 x 的時刻；u 遞增，可用二分搜尋
  const passing = (id, x) => {
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (u[id][m] + NOSE >= x) hi = m; else lo = m; }
    return T0 + hi * DT;
  };

  // 號誌機：b<N 為閉塞區間入口（多股車站出站處每股一支），b=N 為進站號誌機。red=顯示紅燈的時段
  const signals = [];
  for (let s = 0; s < LAST; s++) for (let b = 0; b <= N; b++) {
    const x = blockX(s, b, N), station = b === 0 ? s : b === N ? s + 1 : -1, pass = TRAINS.map(({ id }) => passing(id, x));
    for (const k of station >= 0 ? tracksAt(station) : [-1]) {
      const red = TRAINS.filter(t => b < N || r.track[t.id][s + 1] === k).map(({ id }) => {
        if (b < N) return [pass[id], (r.blocks[id][s][b + 1] ?? arr[id][s + 1]) + BLOCK_CLEAR];
        // 進站號誌：引擎排得很緊時，提早到後車通過前放行
        const next = Math.min(...TRAINS.filter(t => sameTrack(id, t.id, s + 1) && arr[t.id][s + 1] > arr[id][s + 1]).map(t => pass[t.id]));
        return [pass[id], Math.min(leave[id][s + 1] + TRACK_CLEAR, next - 0.2)];
      });
      if (!b && r.closure?.section === s) red.push([r.closure.from, r.closure.to]);
      signals.push({ s, b, k, x, red });
    }
  }
  return { at, N, signals };
}
export const isRed = (signal, time) => signal.red.some(([from, to]) => time >= from && time < to);

// ── 乘客：位置都是模擬時間的函數，以車站中心為原點 ──
const PER = 20, MAX = 60, PF_Z = 2, PF_W = 1.9, STAIR = 3.2, FOOT = 0.94, UNDER = -1.6;
const figures = n => Math.min(MAX, Math.ceil(n / PER));
const slot = i => [-3.8 + (i % 15) * 0.42, FOOT, 1.35 + Math.floor(i / 15) * 0.42];
const stair = (side, y) => [STAIR, y, side * PF_Z];
const doorAt = (track, i) => [CARS[i % 3] + (i % 6 < 3 ? 0.5 : -0.5), FOOT, track ? SIGN[track] * (SIDE_Z - 0.8) : 0.8];
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
function along(pts, k) {
  const len = pts.slice(1).map((p, i) => Math.hypot(...p.map((v, j) => v - pts[i][j])));
  let d = k * len.reduce((a, b) => a + b, 0), i = 0;
  while (i < len.length - 1 && d > len[i]) d -= len[i++];
  return mix(pts[i], pts[i + 1], len[i] ? Math.min(1, d / len[i]) : 1);
}
const countAt = (series, time) => {
  let c = 0;
  for (const [t, n] of series) { if (t > time) break; c = n; }
  return c;
};

/** 回傳某站當下所有小人 [x,y,z,種類]；種類 0=候車 1=上車 2=下車 */
export function passengers(r, s, time) {
  const out = [], series = r.platform[s], flows = r.flows?.[s] ?? [];
  const dwell = f => r.dwell?.[f.train][s] ?? 1;
  const shown = figures(countAt(series, time));
  // 第 i 個小人最近一次出現的時刻
  const birth = Array(shown).fill(-Infinity);
  let prev = 0;
  for (const [t, n] of series) {
    if (t > time) break;
    const c = figures(n);
    for (let i = prev; i < Math.min(c, shown); i++) birth[i] = t;
    prev = c;
  }
  const leaving = f => Math.max(0, figures(countAt(series, f.t - 1e-6)) - figures(countAt(series, f.t + 1e-6)));
  const next = flows.find(f => f.t > time), past = flows.findLast(f => f.t <= time);
  const nb = next ? leaving(next) : 0, gone = past && time - past.t < 1 ? leaving(past) : 0;
  const track = next ? r.track[next.train][s] : 0;
  const open = next ? Math.min(next.t - 0.45, Math.max(r.arr[next.train][s], next.t - (track === 2 ? 4 : Math.max(1.5, dwell(next))))) : 0;
  for (let i = 0; i < shown; i++) {
    let pos = slot(i), kind = 0;
    if (time - birth[i] < 1.5) pos = along([stair(1, UNDER), stair(1, FOOT), pos], (time - birth[i]) / 1.5);
    else if (gone) pos = mix(slot(Math.min(MAX - 1, i + gone)), pos, clamp01(time - past.t)); // 前排上車後往前遞補
    if (i < nb && time > open) {
      const span = next.t - open, k = (time - Math.max(birth[i], open + span * 0.35 * i / nb)) / (span * 0.6);
      if (k >= 1) continue;
      if (k > 0) {
        const x = pos[0], door = doorAt(track, [0, 1, 2, 3, 4, 5].reduce((b, j) =>
          Math.abs(doorAt(track, j)[0] - x) < Math.abs(doorAt(track, b)[0] - x) ? j : b));
        // -z 側股道在另一座月台，經地下道過去
        pos = along(track === 2 ? [pos, stair(1, FOOT), stair(1, UNDER), stair(-1, UNDER), stair(-1, FOOT), door] : [pos, door], k);
        kind = 1;
      }
    }
    out.push([...pos, kind]);
  }
  for (const f of flows) {
    const from = r.arr[f.train][s], spread = Math.max(0.2, dwell(f) * 0.6), n = Math.min(MAX, Math.ceil(f.alighted / PER));
    if (time < from || time > from + spread + 1.8) continue;
    const tr = r.track[f.train][s], side = tr === 2 ? -1 : 1;
    for (let i = 0; i < n; i++) {
      const k = (time - from - spread * i / n) / 1.8;
      if (k > 0 && k < 1) out.push([...along([doorAt(tr, i), [STAIR - 0.8, FOOT, side * (PF_Z + (i % 3 - 1) * 0.4)], stair(side, FOOT), stair(side, UNDER)], k), 2]);
    }
  }
  return out;
}

export function createView(el) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  el.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x16202c);
  const camera = new THREE.PerspectiveCamera(32, 1, 1, 900);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI / 2.1;
  scene.add(new THREE.HemisphereLight(0xdfefff, 0x223044, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(20, 50, 30); scene.add(sun);

  const mats = {}, mat = c => mats[c] ??= new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 });
  const cube = new THREE.BoxGeometry(1, 1, 1), dummy = new THREE.Object3D();
  const box = (w, h, d, c, x, y, z, parent = scene) => {
    const m = new THREE.Mesh(cube, mat(c));
    m.scale.set(w, h, d); m.position.set(x, y, z); parent.add(m); return m;
  };
  const instanced = (geometry, material, count) => {
    const m = new THREE.InstancedMesh(geometry, material, count);
    m.frustumCulled = false; scene.add(m); return m;
  };
  const setBox = (mesh, i, w, h, d, x, y, z, yaw = 0) => {
    dummy.position.set(x, y, z); dummy.rotation.set(0, yaw, 0); dummy.scale.set(w, h, d);
    dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
  };

  // 沿線擺放：里程 x、橫向 z，方向隨路線轉
  const along3d = (mesh, i, w, h, d, x, y, z, yaw = 0) => { const p = world(x, z); setBox(mesh, i, w, h, d, p.x, y, p.z, p.h + yaw); };

  // 鋼軌：沿中心線法向左右偏移取點，相鄰點以短軌相接
  const rails = [], RAIL = new THREE.Color(0xa9b7c6), CLOSED = new THREE.Color(0xff3b3b);
  const addRails = (x0, x1, k) => {
    const n = Math.round((x1 - x0) / 0.65), y = -0.01 * k;
    const point = (i, dz) => { const x = x0 + (x1 - x0) * i / n, a = Math.atan(SIGN[k] * slopeAt(x)); return world(x - Math.sin(a) * dz, SIGN[k] * offset(x) + Math.cos(a) * dz); };
    for (const dz of [-0.6, 0.6]) for (let i = 0; i < n; i++) {
      const a = point(i, dz), b = point(i + 1, dz);
      rails.push([x0 + (x1 - x0) * (i + 0.5) / n, Math.hypot(b.x - a.x, b.z - a.z) + 0.05, (a.x + b.x) / 2, y, (a.z + b.z) / 2, -Math.atan2(b.z - a.z, b.x - a.x)]);
    }
  };
  addRails(HEAD - 2, TAIL + 2, 0);
  STATIONS.forEach((_, s) => { for (const k of tracksAt(s).slice(1)) addRails(s ? X(s) - FORK : HEAD - 2, s < LAST ? X(s) + FORK : TAIL + 2, k); });
  const railMesh = instanced(cube, new THREE.MeshStandardMaterial({ roughness: 0.5 }), rails.length);
  rails.forEach(([, l, x, y, z, yaw], i) => { setBox(railMesh, i, l, 0.16, 0.14, x, y, z, yaw); railMesh.setColorAt(i, RAIL); });

  // 該里程各股道的橫向範圍
  const spread = x => { const n = TRACKS[nearest(x)], z = offset(x); return [n > 2 ? -z : 0, n > 1 ? z : 0]; };
  // 枕木：道岔處用加長枕木橫跨各股
  const ties = [];
  for (let x = HEAD; x <= TAIL; x += 0.9) {
    const [lo, hi] = spread(x);
    if (offset(x) < 2) ties.push([2 + hi - lo, x, (lo + hi) / 2, 0]);
    else for (const k of tracksAt(nearest(x))) ties.push([2, x, SIGN[k] * offset(x), -Math.atan(SIGN[k] * slopeAt(x))]);
  }
  const tieMesh = instanced(cube, mat(0x4a4038), ties.length);
  ties.forEach(([w, x, z, yaw], i) => along3d(tieMesh, i, 0.32, 0.12, w, x, -0.14, z, yaw));

  const bounds = new THREE.Box2().setFromPoints(line.map(([x, z]) => new THREE.Vector2(x, z))), center = bounds.getCenter(new THREE.Vector2()), size = bounds.getSize(new THREE.Vector2());
  box(size.x + 16, 0.4, size.y + 30, 0x25384a, center.x, -0.5, center.y);
  // 局部座標以某里程為原點的群組
  const groupAt = x => { const g = new THREE.Group(), p = world(x); g.position.set(p.x, 0, p.z); g.rotation.y = p.h; scene.add(g); return g; };
  for (const [x, side] of [[HEAD, -1], [TAIL, 1]]) {
    const g = groupAt(x), [lo, hi] = spread(x), w = hi - lo + 4.4;
    box(6, 3.6, w, 0x34475a, side * 3, 1.5, (lo + hi) / 2, g);
    box(0.1, 2.8, w - 1.6, 0x05080c, -side * 0.05, 1.1, (lo + hi) / 2, g);
  }
  // 號誌機與閉塞分界，依閉塞區間數重新排列
  const MASTS = 80, masts = instanced(cube, mat(0x8fa0b3), MASTS), joints = instanced(cube, new THREE.MeshBasicMaterial({ color: 0xf2f6fa }), MASTS);
  const lamps = instanced(new THREE.SphereGeometry(0.42, 12, 8), new THREE.MeshBasicMaterial(), MASTS);
  const beds = instanced(cube, new THREE.MeshStandardMaterial({ roughness: 1 }), Math.ceil(TAIL - HEAD));
  for (let i = 0; i < beds.count; i++) along3d(beds, i, 1.1, 0.1, 3, HEAD + i + 0.5, -0.26, 0);
  const GREEN = new THREE.Color(0x2ee68a), RED = new THREE.Color(0xff3b3b), BED = [0x3d4f63, 0x2f3f50].map(c => new THREE.Color(c));
  let laidOut = 0;
  function layout({ N, signals }, lampSize) {
    if (laidOut === (laidOut = N * 10 + lampSize)) return;
    signals.forEach(({ k, x }, i) => {
      const [lo, hi] = k < 0 ? spread(x) : [SIGN[k] * offset(x), SIGN[k] * offset(x)], z = k === 1 ? hi + 1.2 : lo - 1.2;
      along3d(masts, i, 0.14, 2.6, 0.14, x, 1, z);
      along3d(lamps, i, lampSize, lampSize, lampSize, x, 2.5, z);
      along3d(joints, i, 0.22, 0.05, hi - lo + 2.4, x, 0.06, (lo + hi) / 2);
    });
    masts.count = lamps.count = joints.count = signals.length;
    for (let i = 0; i < beds.count; i++) {
      const x = HEAD + i + 0.5, s = POS.findLastIndex(p => p <= x), f = s < 0 || s === LAST ? 0 : (x - X(s) - PLAT) / (GAP(s) - 2 * PLAT);
      beds.setColorAt(i, BED[f > 0 && f < 1 ? Math.floor(f * N) % 2 : 1]);
    }
    for (const m of [masts, lamps, joints]) m.instanceMatrix.needsUpdate = true;
    beds.instanceColor.needsUpdate = true;
  }

  const tag = () => { const d = document.createElement('div'); d.className = 'tag'; el.append(d); return d; };
  const glass = new THREE.MeshStandardMaterial({ color: 0x9db4cb, transparent: true, opacity: 0.28, depthWrite: false });
  const platform = (g, side) => {
    const z = side * PF_Z;
    box(2 * PLAT, 0.8, PF_W, 0x55697e, 0, 0.1, z, g);
    for (const e of [-1, 1]) box(2 * PLAT, 0.03, 0.12, 0xf5d76e, 0, 0.51, z + e * (PF_W / 2 - 0.1), g);
    box(1.2, 0.03, 1, 0x0b1017, STAIR, 0.52, z, g);                 // 地下道出入口
    for (const e of [-1, 1]) box(1.2, 0.5, 0.08, 0xb7c4d2, STAIR, 0.75, z + e * 0.55, g);
    for (const dx of [-3, 1.6]) box(0.16, 2.8, 0.16, 0xb7c4d2, dx, 1.9, z, g);
    box(5.4, 0.12, PF_W, 0x9db4cb, -0.7, 3.3, z, g).material = glass;
  };
  const stations = STATIONS.map((_, s) => {
    const group = groupAt(X(s)), div = tag();
    platform(group, 1); if (TRACKS[s] > 2) platform(group, -1);
    group.updateMatrixWorld();
    div.style.pointerEvents = 'auto'; div.style.cursor = 'pointer'; div.title = '點一下拉近／回全景';
    div.onclick = () => look(focus === s ? -1 : s);
    return { group, tag: div };
  });

  const trains = TRAINS.map(t => {
    const cars = CARS.map((_, c) => {
      const g = new THREE.Group();
      box(CAR_LEN, 1.6, 1.6, t.type === 'local' ? 0x4ea1ff : 0xff9f43, 0, 1.2, 0, g);
      for (const dx of [-0.5, 0.5]) box(0.4, 1.2, 1.64, 0xe3ebf3, dx, 1.05, 0, g); // 車門
      box(CAR_LEN - 0.25, 0.42, 1.66, 0x0f1620, 0, 1.5, 0, g);
      if (!c) box(0.06, 0.45, 1.2, 0xfff3c4, CAR_LEN / 2, 1.1, 0, g);  // 車頭燈
      scene.add(g); return g;
    });
    return { cars, tag: tag() };
  });

  // 區間封閉的柵欄；多股車站側每股各一座
  const barriers = Array.from({ length: 6 }, () => {
    const g = new THREE.Group(), arm = new THREE.Group();
    box(0.25, 1.8, 0.25, 0xe8eef5, 0, 0.6, 1.25, g);
    arm.position.set(0, 1.3, 1.25); g.add(arm);
    for (let i = 0; i < 5; i++) box(0.2, 0.35, 0.5, i % 2 ? 0xffffff : 0xff3b3b, 0, 0, -0.25 - i * 0.5, arm);
    g.visible = false; scene.add(g); return { g, arm };
  });
  const closureTag = tag(); closureTag.style.cssText = 'background:#b3261e;color:#fff;font-weight:700';

  const people = instanced(new THREE.CapsuleGeometry(0.19, 0.5, 2, 6), new THREE.MeshStandardMaterial({ roughness: 0.8 }), MAX * 3 * STATIONS.length);
  const KIND = [0xf2d7b6, 0xffd84d, 0x5fe0b0].map(c => new THREE.Color(c));
  people.setColorAt(0, KIND[0]);

  // 標籤：依序放置，重疊時往上（車站往下）推開，並限制在畫面內
  const v = new THREE.Vector3(), widths = new Map();
  let placed = [];
  const textWidth = text => {
    if (!widths.has(text)) { if (widths.size > 2000) widths.clear(); widths.set(text, [...text].reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 11 : 6.5), 12)); }
    return widths.get(text);
  };
  const place = (div, text, x, y, z, dir) => {
    const W = el.clientWidth, H = el.clientHeight, w = textWidth(text), h = 19;
    v.set(x, y, z).project(camera);
    if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) { div.style.display = 'none'; return; }
    // 直式全景：車站標籤在路線右側、列車標籤在左側；其他情況車站在下方、列車在上方
    const beside = W < 600 && focus < 0;
    const px = Math.min(W - w / 2 - 2, Math.max(w / 2 + 2, (v.x + 1) / 2 * W + (beside ? dir * (w / 2 + 14) : 0)));
    let py = (1 - v.y) / 2 * H + (beside ? 9 : dir > 0 ? 24 : 0);
    for (let i = 0; i < 12; i++) {
      const hit = placed.find(b => Math.abs(b.x - px) < (b.w + w) / 2 && Math.abs(b.y - py) < h);
      if (!hit) break;
      py = hit.y + dir * h;
    }
    placed.push({ x: px, y: py, w });
    div.textContent = text; div.style.display = '';
    div.style.left = `${px}px`; div.style.top = `${py}px`;
  };

  // 取景：全景讓整條線入鏡，或拉近某站；focus=-1 為全景。直式螢幕改由另一側看，讓路線避開右上圖例
  let focus = -1, touched = false, glide = null;
  controls.addEventListener('start', () => { touched = true; glide = null; });
  const back = document.createElement('button');
  back.style.cssText = 'position:absolute;left:12px;bottom:10px;padding:2px 10px;font-size:12px';
  back.onclick = () => look(-1);
  el.append(back);
  const outline = Array.from({ length: 30 }, (_, i) => world(HEAD - 3 + (TAIL - HEAD + 6) * i / 29)).flatMap(p => [new THREE.Vector3(p.x, 0, p.z), new THREE.Vector3(p.x, 4, p.z)]);

  function view(s) {
    const half = Math.tan(camera.fov * Math.PI / 360), tall = clamp01((1.8 - camera.aspect) / 0.8), target = new THREE.Vector3(), dir = new THREE.Vector3();
    if (s >= 0) {
      const p = world(X(s)), a = p.h + 0.25;           // 由 +z 側看，略偏向來車方向
      dir.set(Math.sin(a) - 0.2 * Math.cos(a), 0.75, Math.cos(a) + 0.2 * Math.sin(a)).normalize();
      return { target: target.set(p.x, 0, p.z), position: dir.clone().multiplyScalar((TRACKS[s] > 1 ? 17 : 13) / half / Math.min(camera.aspect, 1.9)).add(target) };
    }
    dir.set(-0.1 - 0.6 * tall, 0.8 + 0.5 * tall, 1 - 1.8 * tall).normalize();
    const cam = camera.clone(), right = new THREE.Vector3(), up = new THREE.Vector3(), b = new THREE.Box3();
    let dist = 200;
    for (let i = 0; i < 14; i++) {
      cam.position.copy(target).addScaledVector(dir, dist); cam.lookAt(target); cam.updateMatrixWorld();
      b.setFromPoints(outline.map(p => p.clone().project(cam)));
      cam.matrixWorld.extractBasis(right, up, v);
      // 上下保留時鐘、圖例與標籤的空間
      target.addScaledVector(right, (b.min.x + b.max.x) / 2 * dist * half * camera.aspect).addScaledVector(up, ((b.min.y + b.max.y) / 2 + 0.06) * dist * half);
      dist *= Math.max((b.max.x - b.min.x) / (1.84 - 0.2 * tall), (b.max.y - b.min.y) / 1.6);
    }
    return { target, position: dir.multiplyScalar(dist).add(target) };
  }
  function look(s, smooth = true) {
    focus = s; touched = false;
    back.textContent = s < 0 ? '點站名可拉近' : `回全景（目前：${STATIONS[s]}）`; back.disabled = s < 0;
    const to = view(s);
    if (smooth) glide = { from: { target: controls.target.clone(), position: camera.position.clone() }, to, start: null };
    else { controls.target.copy(to.target); camera.position.copy(to.position); }
  }
  function resize() {
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (!touched) { glide = null; look(focus, false); }
  }
  addEventListener('resize', resize); resize();

  const cache = new WeakMap();
  let closedSection = -1;

  return function draw(r, schedule, time, now) {
    if (glide) {
      const k = clamp01((now - (glide.start ??= now)) / 700), e = k * k * (3 - 2 * k);
      controls.target.lerpVectors(glide.from.target, glide.to.target, e); camera.position.lerpVectors(glide.from.position, glide.to.position, e);
      if (k === 1) glide = null;
    }
    controls.update(); camera.updateMatrixWorld();
    if (!cache.has(r)) cache.set(r, buildMotion(r));
    const motion = cache.get(r), small = el.clientWidth < 600;
    const running = TRAINS.filter(t => { const u = motion.at(t.id, time); return u > HEAD - 5 && u < TAIL + 5; });
    const poses = new Map(running.map(t => [t.id, carPoses(motion.at(t.id, time), r.track[t.id])]));
    placed = [];

    STATIONS.forEach((name, s) => {
      const busy = r.peak && (r.peak.station === null || r.peak.station === s) && time >= r.peak.from && time < r.peak.to, { tag } = stations[s], p = world(X(s), small && focus < 0 ? 0 : 5);
      tag.style.background = busy ? '#8a5200' : '';
      place(tag, `${name}${busy ? '・尖峰' : ''}${s < LAST ? ` 候車 ${countAt(r.platform[s], time)}` : ''}`, p.x, 0, p.z, 1);
    });

    const c = r.closure, closed = c && time >= c.from && time < c.to ? c.section : -1;
    if (closed !== closedSection) {
      rails.forEach(([x], i) => railMesh.setColorAt(i, closed >= 0 && x > X(closed) + PLAT && x < X(closed + 1) - PLAT ? CLOSED : RAIL));
      railMesh.instanceColor.needsUpdate = true; closedSection = closed;
    }
    const spots = closed < 0 ? [] : [[closed, PLAT + 0.8], [closed + 1, -PLAT - 1.2]].flatMap(([s, dx]) => tracksAt(s).map(k => world(X(s) + dx, SIGN[k] * offset(X(s) + dx))));
    barriers.forEach(({ g, arm }, i) => {
      const p = spots[i]; g.visible = !!p;
      if (!p) return;
      g.position.set(p.x, 0, p.z); g.rotation.y = p.h;
      // 封閉前已駛入的列車通過時，柵欄升起
      const near = Math.min(9, ...[...poses.values()].flat().map(q => Math.hypot(q.x - p.x, q.z - p.z)));
      arm.rotation.x = clamp01((2.4 - near) / 0.8) * Math.PI / 2;
    });
    if (closed >= 0) { const p = world((X(closed) + X(closed + 1)) / 2, -3); place(closureTag, `區間封閉 至 ${clock(c.to)}`, p.x, 0, p.z, -1); }
    else closureTag.style.display = 'none';

    layout(motion, focus >= 0 ? 1 : small ? 2.4 : 1.6);
    motion.signals.forEach((g, i) => lamps.setColorAt(i, isRed(g, time) ? RED : GREEN));
    lamps.instanceColor.needsUpdate = true;

    for (const t of TRAINS) {
      const { cars, tag } = trains[t.id], pose = poses.get(t.id);
      cars.forEach((g, i) => {
        g.visible = !!pose && pose[i].u > HEAD - 2 && pose[i].u < TAIL + 2;
        if (g.visible) { g.position.set(pose[i].x, 0, pose[i].z); g.rotation.y = pose[i].yaw; }
      });
      tag.style.display = 'none';
      if (!pose || pose[1].u < HEAD || pose[1].u > TAIL) continue;
      let late = 0;
      for (const s of t.stops) if (s && r.arr[t.id][s] <= time + 3) late = Math.max(0, r.arr[t.id][s] - schedule.arr[t.id][s]);
      const at = r.dep[t.id].reduce((acc, d, s) => (d <= time ? s : acc), 0);
      // 窄畫面只標示在站或誤點的列車，並省略人數
      if (small && focus < 0 && late < 1 && !STATIONS.some((_, s) => time >= r.arr[t.id][s] && time < r.dep[t.id][s])) continue;
      tag.style.color = late >= 1 ? '#ff7b7b' : '#e8eef5';
      place(tag, `${t.label.replace('自強3000', '自強3000 ')}${small ? '' : `・${Math.round(r.load[t.id][at])}人`}${late >= 1 ? `・晚${Math.round(late)}分` : ''}`, pose[1].x, small && focus < 0 ? 0 : 3, pose[1].z, -1);
    }

    let i = 0;
    dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1);
    STATIONS.forEach((_, s) => {
      for (const [x, y, z, kind] of passengers(r, s, time)) {
        if (i >= people.instanceMatrix.count) break;
        dummy.position.set(x, y, z).applyMatrix4(stations[s].group.matrixWorld); dummy.updateMatrix();
        people.setMatrixAt(i, dummy.matrix); people.setColorAt(i++, KIND[kind]);
      }
    });
    people.count = i;
    people.instanceMatrix.needsUpdate = people.instanceColor.needsUpdate = true;
    renderer.render(scene, camera);
  };
}
