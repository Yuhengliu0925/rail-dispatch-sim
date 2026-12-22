import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STATIONS, SIDING, TRAINS } from './engine.js';

const LAST = STATIONS.length - 1, GAP = 29, X = s => (s - 2) * GAP, CX = X(SIDING);
const TUNNEL = X(LAST) + 9;                        // 兩端隧道口，列車由此進出畫面
const CARS = [2.05, 0, -2.05], CAR_LEN = 1.9, NOSE = 3; // 各車廂中心、車頭相對於列車中心的距離
const PLAT = 4.1;                                  // 站內＝月台前後各 4.1；其餘（含 C 站道岔區）屬於閉塞區間

// 前後各 p 比例加減速、中間等速的 0→1 曲線
const ramp = (k, p) => { const v = 1 / (1 - p); return k < p ? v * k * k / (2 * p) : k > 1 - p ? 1 - v * (1 - k) ** 2 / (2 * p) : v * (k - p / 2); };

// ── 股道幾何：C 站 0=正線、1=待避一股（+z）、2=待避二股（-z），兩股待避線對稱 ──
const SIDE_Z = 4, FORK = 16, FLAT = 3.6;           // 道岔起點、平行段起點（距 C 站中心）
const SIGN = [0, 1, -1];
const offset = x => SIDE_Z * ramp(Math.min(1, Math.max(0, (FORK - Math.abs(x - CX)) / (FORK - FLAT))), 0.3);
// 待避線的弧長表，讓車廂間距沿曲線量測
const ARC_N = 400, arcX = i => CX - FORK + i * 2 * FORK / ARC_N, arc = [CX - FORK];
for (let i = 1; i <= ARC_N; i++) arc[i] = arc[i - 1] + Math.hypot(arcX(i) - arcX(i - 1), offset(arcX(i)) - offset(arcX(i - 1)));
const toArc = x => {
  const f = (x - arcX(0)) / (2 * FORK) * ARC_N, i = Math.floor(f);
  return f <= 0 ? x : f >= ARC_N ? x - arcX(ARC_N) + arc[ARC_N] : arc[i] + (arc[i + 1] - arc[i]) * (f - i);
};
const fromArc = a => {
  if (a <= arc[0]) return a;
  if (a >= arc[ARC_N]) return a - arc[ARC_N] + arcX(ARC_N);
  let lo = 0, hi = ARC_N;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (arc[m] <= a) lo = m; else hi = m; }
  return arcX(lo + (a - arc[lo]) / (arc[hi] - arc[lo]));
};
/** 列車中心在 u、走 track 股時，各車廂的位置與方向 */
export function carPoses(u, track) {
  return CARS.map(d => {
    const x = track ? fromArc(toArc(u) + d) : u + d;
    const slope = SIGN[track] * (offset(x + 0.01) - offset(x - 0.01)) / 0.02;
    return { x, z: SIGN[track] * offset(x), yaw: -Math.atan(slope) };
  });
}

// ── 列車運動：位置由引擎的到離站與進入閉塞區間時刻決定。一次算好整條軌跡，draw 只查表，因此時間可任意跳動 ──
const T0 = -3, DT = 0.05, SPACING = 6.4;
const STAND = 0.7;                                 // 停車時車頭與號誌機的距離
const PULL_IN = 1;                                 // 由進站號誌機前起步到停妥的時間
const blockX = (s, b, n) => X(s) + PLAT + b * (GAP - 2 * PLAT) / n; // 第 b 個閉塞區間起點；b=n 為進站號誌機

/** 需要待避的區間車才分配待避線；結果只由 arr/dep 決定。前後車間隔不足 1 分也視為重疊 */
export function assignTracks(r) {
  const a = id => r.arr[id][SIDING], d = id => r.dep[id][SIDING];
  const track = TRAINS.map(() => 0), freeAt = [0, -Infinity, -Infinity];
  for (const { id } of TRAINS.filter(t => t.type === 'local').sort((p, q) => a(p.id) - a(q.id))) {
    if (!TRAINS.some(o => o.id !== id && a(o.id) < d(id) + 1 && d(o.id) + 1 > a(id))) continue;
    const k = freeAt[1] < a(id) || freeAt[1] <= freeAt[2] ? 1 : 2;
    track[id] = k; freeAt[k] = Math.max(freeAt[k], d(id));
  }
  return track;
}

// 節點 [時刻, 位置] 之間以單調三次曲線相接：不倒退，停車處速度為 0
function evaluate(knots, time) {
  let i = knots.findIndex(k => k[0] > time) - 1;
  if (i === -2) return knots.at(-1)[1];
  if (i < 0) return knots[0][1];
  const rate = j => j < 0 || j > knots.length - 2 ? 0 : (knots[j + 1][1] - knots[j][1]) / (knots[j + 1][0] - knots[j][0]);
  const speed = j => { const a = rate(j - 1), b = rate(j); return a > 0 && b > 0 ? 2 * a * b / (a + b) : 0; };
  const h = knots[i + 1][0] - knots[i][0], k = (time - knots[i][0]) / h, k2 = k * k, k3 = k2 * k;
  return knots[i][1] + (knots[i + 1][1] - knots[i][1]) * (3 * k2 - 2 * k3) + h * ((k3 - 2 * k2 + k) * speed(i) + (k3 - k2) * speed(i + 1));
}

export function buildMotion(r) {
  const track = assignTracks(r), n = Math.ceil((r.end + 6 - T0) / DT);
  const entered = (id, s) => r.blocks?.[id][s] ?? [r.dep[id][s]], N = entered(0, 0).length;
  const leave = TRAINS.map(({ id }) => r.dep[id].map((d, s) => s < LAST ? d : d + (r.dwell?.[id][s] ?? 1)));
  const sameTrack = (i, j, s) => s !== SIDING || track[i] === track[j];

  const knots = TRAINS.map(({ id, run }) => {
    const out = [], add = (t, x) => { if (!out.length || t > out.at(-1)[0] + 1e-6) out.push([t, x]); };
    add(r.arr[id][0] - 2.5, X(0) - 20);
    for (let s = 0; s <= LAST; s++) {
      add(r.arr[id][s], X(s)); add(leave[id][s], X(s));
      if (s === LAST) break;
      const e = entered(id, s), arr = r.arr[id][s + 1];
      // 引擎沒有回傳限速倍率，以各閉塞區間實際耗時的最小值當作不受阻的行駛時間
      const free = Math.max(run[s] / N, Math.min(...[...e.slice(1), arr].map((t, b) => t - e[b])));
      for (let b = 1; b < N; b++) {
        const stand = blockX(s, b, N) - STAND - NOSE;
        if (e[b] - e[b - 1] > free + 0.3) add(e[b - 1] + free, stand);
        add(e[b], stand);
      }
      const reach = e[N - 1] + free * (1 - 0.4 / N);
      if (arr > e[N - 1] + free + 0.3 && arr - PULL_IN > reach + 0.2) {
        const stand = X(s + 1) - PLAT - STAND - NOSE;
        add(reach, stand); add(arr - PULL_IN, stand);
      }
    }
    out.push([leave[id][LAST] + 2.5, X(LAST) + 20]);
    return out;
  });
  // 前車還停在月台時，後車最多接近到前車車尾
  for (const { id: i } of TRAINS) for (let s = 0; s <= LAST; s++) {
    const gone = Math.max(...TRAINS.filter(t => sameTrack(i, t.id, s) && r.arr[t.id][s] < r.arr[i][s]).map(t => leave[t.id][s]));
    const near = X(s) - PLAT - STAND - NOSE;
    if (gone > -Infinity && evaluate(knots[i], gone) > near) knots[i].splice(knots[i].findIndex(k => k[0] > gone), 0, [gone, near]);
  }

  // 後車緊接進站時，前車提早加速，在後車停妥前讓出一個列車長度
  for (const { id: i } of TRAINS) for (let s = 0; s <= LAST; s++) {
    const next = Math.min(...TRAINS.filter(t => sameTrack(i, t.id, s) && r.arr[t.id][s] > r.arr[i][s]).map(t => r.arr[t.id][s]));
    for (const [t, x] of [[next - 0.4, SPACING * 0.6], [next, SPACING + 0.2]]) {
      if (t > leave[i][s] + 0.1 && t < Infinity && evaluate(knots[i], t) < X(s) + x) knots[i].splice(knots[i].findIndex(k => k[0] > t - 1e-6), 0, [t, X(s) + x]);
    }
  }

  // 放行前最遠可到的位置
  const cap = (id, s, time) => {
    if (time <= leave[id][s]) return X(s);
    const b = entered(id, s).findIndex(e => e > time);
    return b < 0 ? X(s + 1) : blockX(s, b, N) - STAND - NOSE;
  };
  const u = knots.map(k => { const v = new Float64Array(n); v[0] = k[0][1]; return v; });
  const leg = TRAINS.map(() => 0), order = TRAINS.map(t => t.id); // leg=下一個（或目前停靠）的車站
  for (let k = 1; k < n; k++) {
    const time = T0 + k * DT;
    for (const i of order) {
      u[i][k] = Math.max(u[i][k - 1], evaluate(knots[i], time));
      while (leg[i] < LAST && time > leave[i][leg[i]]) leg[i]++;
    }
    // 後車接近時前車先往前讓，但不超過放行位置；由後往前處理
    order.sort((a, b) => u[a][k] - u[b][k] || b - a);
    for (const i of order) {
      const s = leg[i];
      if (time > r.arr[i][s] + DT || time < knots[i][0][0]) continue;
      for (const j of order) {
        if (r.arr[j][s] >= r.arr[i][s] || !(sameTrack(i, j, s) || time < r.arr[j][s])) continue;
        const max = leg[j] === LAST && time > leave[j][LAST] ? Infinity : time <= r.arr[j][leg[j]] && leg[j] ? cap(j, leg[j] - 1, time) : X(leg[j]);
        u[j][k] = Math.max(u[j][k], Math.min(max, u[i][k] + SPACING));
      }
    }
  }
  const at = (id, time) => {
    const f = Math.min(n - 1, Math.max(0, (time - T0) / DT)), i = Math.min(n - 2, Math.floor(f));
    return u[id][i] + (u[id][i + 1] - u[id][i]) * (f - i);
  };

  // 號誌機：b<N 為閉塞區間入口（C 站出站處每股一支），b=N 為進站號誌機。red=顯示紅燈的時段
  const signals = [];
  for (let s = 0; s < LAST; s++) for (let b = 0; b <= N; b++) {
    const x = blockX(s, b, N), station = b === 0 ? s : b === N ? s + 1 : -1;
    for (const k of station === SIDING ? [0, 1, 2] : [-1]) {
      const pass = TRAINS.map(({ id }) => T0 + u[id].findIndex(v => v + NOSE >= x) * DT);
      const red = TRAINS.filter(t => b < N || k < 0 || track[t.id] === k).map(({ id }) => {
        if (b < N) return [pass[id], (entered(id, s)[b + 1] ?? r.arr[id][s + 1]) + 0.5];
        // 進站號誌：前車離站 1 分後放行；引擎排得更緊時，提早到後車通過前
        const next = Math.min(...TRAINS.filter(t => sameTrack(id, t.id, s + 1) && r.arr[t.id][s + 1] > r.arr[id][s + 1]).map(t => pass[t.id]));
        return [pass[id], Math.min(leave[id][s + 1] + 1, next - 0.2)];
      });
      if (!b && r.closure?.section === s) red.push([r.closure.from, r.closure.to]);
      signals.push({ s, b, x, z: k === 1 ? SIDE_Z + 1.2 : k === 2 ? -SIDE_Z - 1.2 : -(k < 0 ? offset(x) : 0) - 1.2, red });
    }
  }
  return { track, at, N, signals };
}
export const isRed = (signal, time) => signal.red.some(([from, to]) => time >= from && time < to);

// ── 乘客：位置都是模擬時間的函數 ──
const PER = 20, MAX = 60, PF_Z = 2, PF_W = 1.9, STAIR = 3.2, FOOT = 0.94, UNDER = -1.6;
const figures = n => Math.min(MAX, Math.ceil(n / PER));
const clamp01 = k => Math.min(1, Math.max(0, k));
const slot = (s, i) => [X(s) - 3.8 + (i % 15) * 0.42, FOOT, 1.35 + Math.floor(i / 15) * 0.42];
const stair = (s, side, y) => [X(s) + STAIR, y, side * PF_Z];
const doorAt = (s, track, i) => [X(s) + CARS[i % 3] + (i % 6 < 3 ? 0.5 : -0.5), FOOT, track ? SIGN[track] * (SIDE_Z - 0.8) : 0.8];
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
export function passengers(r, motion, s, time) {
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
  const track = next && s === SIDING ? motion.track[next.train] : 0;
  const open = next ? Math.min(next.t - 0.45, Math.max(r.arr[next.train][s], next.t - (track === 2 ? 4 : Math.max(1.5, dwell(next))))) : 0;
  for (let i = 0; i < shown; i++) {
    let pos = slot(s, i), kind = 0;
    if (time - birth[i] < 1.5) pos = along([stair(s, 1, UNDER), stair(s, 1, FOOT), pos], (time - birth[i]) / 1.5);
    else if (gone) pos = mix(slot(s, Math.min(MAX - 1, i + gone)), pos, clamp01(time - past.t)); // 前排上車後往前遞補
    if (i < nb && time > open) {
      const span = next.t - open, k = (time - Math.max(birth[i], open + span * 0.35 * i / nb)) / (span * 0.6);
      if (k >= 1) continue;
      if (k > 0) {
        const x = pos[0] - X(s), door = doorAt(s, track, [0, 1, 2, 3, 4, 5].reduce((b, j) =>
          Math.abs(doorAt(s, track, j)[0] - X(s) - x) < Math.abs(doorAt(s, track, b)[0] - X(s) - x) ? j : b));
        // 待避二股在另一座月台，經地下道過去
        pos = along(track === 2 ? [pos, stair(s, 1, FOOT), stair(s, 1, UNDER), stair(s, -1, UNDER), stair(s, -1, FOOT), door] : [pos, door], k);
        kind = 1;
      }
    }
    out.push([...pos, kind]);
  }
  for (const f of flows) {
    const from = r.arr[f.train][s], spread = Math.max(0.2, dwell(f) * 0.6), n = Math.min(MAX, Math.ceil(f.alighted / PER));
    if (time < from || time > from + spread + 1.8) continue;
    const tr = s === SIDING ? motion.track[f.train] : 0, side = tr === 2 ? -1 : 1;
    for (let i = 0; i < n; i++) {
      const k = (time - from - spread * i / n) / 1.8;
      if (k > 0 && k < 1) out.push([...along([doorAt(s, tr, i), [X(s) + STAIR - 0.8, FOOT, side * (PF_Z + (i % 3 - 1) * 0.4)], stair(s, side, FOOT), stair(s, side, UNDER)], k), 2]);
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

  // 鋼軌：沿中心線法向左右偏移取點，相鄰點以短軌相接
  const rails = [], RAIL = new THREE.Color(0xa9b7c6), CLOSED = new THREE.Color(0xff3b3b);
  for (const track of [0, 1, 2]) {
    const x0 = track ? CX - FORK : -TUNNEL - 2, x1 = track ? CX + FORK : TUNNEL + 2, n = Math.round((x1 - x0) / 0.65);
    const point = (i, dz) => {
      const x = x0 + (x1 - x0) * i / n, z = SIGN[track] * offset(x), a = Math.atan(SIGN[track] * (offset(x + 0.01) - offset(x - 0.01)) / 0.02);
      return track ? [x - Math.sin(a) * dz, z + Math.cos(a) * dz] : [x, dz];
    };
    for (const dz of [-0.6, 0.6]) for (let i = 0; i < n; i++) {
      const [ax, az] = point(i, dz), [bx, bz] = point(i + 1, dz);
      rails.push([Math.hypot(bx - ax, bz - az) + 0.03, (ax + bx) / 2, track ? -0.01 * track : 0, (az + bz) / 2, -Math.atan2(bz - az, bx - ax)]);
    }
  }
  const railMesh = instanced(cube, new THREE.MeshStandardMaterial({ roughness: 0.5 }), rails.length);
  rails.forEach(([l, x, y, z, yaw], i) => { setBox(railMesh, i, l, 0.16, 0.14, x, y, z, yaw); railMesh.setColorAt(i, RAIL); });

  // 枕木：道岔處用加長枕木橫跨各股
  const ties = [];
  for (let x = -TUNNEL; x <= TUNNEL; x += 0.9) {
    const z = offset(x);
    if (z < 2) ties.push([2 + 2 * z, x, 0, 0]);
    else for (const track of [0, 1, 2]) ties.push([2, x, SIGN[track] * z, track ? carPoses(x, track)[1].yaw : 0]);
  }
  const tieMesh = instanced(cube, mat(0x4a4038), ties.length);
  ties.forEach(([w, x, z, yaw], i) => setBox(tieMesh, i, 0.32, 0.12, w, x, -0.14, z, yaw));

  box(2 * TUNNEL + 14, 0.4, 24, 0x25384a, 0, -0.5, 0);
  for (const side of [-1, 1]) {
    box(6, 3.6, 4.4, 0x34475a, side * (TUNNEL + 3), 1.5, 0);
    box(0.1, 2.8, 2.8, 0x05080c, side * (TUNNEL - 0.05), 1.1, 0);
  }
  // 號誌機與閉塞分界，依閉塞區間數重新排列
  const MASTS = 24, masts = instanced(cube, mat(0x8fa0b3), MASTS), joints = instanced(cube, new THREE.MeshBasicMaterial({ color: 0xf2f6fa }), MASTS);
  const lamps = instanced(new THREE.SphereGeometry(0.42, 12, 8), new THREE.MeshBasicMaterial(), MASTS);
  const beds = instanced(cube, new THREE.MeshStandardMaterial({ roughness: 1 }), STATIONS.length * 3);
  const GREEN = new THREE.Color(0x2ee68a), RED = new THREE.Color(0xff3b3b), BED = [0x3d4f63, 0x2f3f50].map(c => new THREE.Color(c));
  let laidOut = 0;
  function layout({ N, signals }, small) {
    if (laidOut === (laidOut = N * 2 + small)) return;
    let j = 0;
    signals.forEach(({ s, b, x, z }, i) => {
      setBox(masts, i, 0.14, 2.6, 0.14, x, 1, z);
      setBox(lamps, i, small + 1, small + 1, small + 1, x, 2.5, z);
      if (z > -1.2 - SIDE_Z && z < 0) setBox(joints, j++, 0.22, 0.05, 2.4 + 2 * offset(x) * (offset(x) < SIDE_Z - 0.1), x, 0.06, 0);
      if (b < N && z < 0 && z > -1.2 - SIDE_Z) { const w = (GAP - 2 * PLAT) / N; setBox(beds, s * N + b, w, 0.1, 3, x + w / 2, -0.26, 0); beds.setColorAt(s * N + b, BED[b % 2]); }
    });
    masts.count = lamps.count = signals.length; joints.count = j; beds.count = LAST * N;
    for (const m of [masts, lamps, joints, beds]) m.instanceMatrix.needsUpdate = true;
    beds.instanceColor.needsUpdate = true;
  }

  const tag = () => { const d = document.createElement('div'); d.className = 'tag'; el.append(d); return d; };
  const glass = new THREE.MeshStandardMaterial({ color: 0x9db4cb, transparent: true, opacity: 0.28, depthWrite: false });
  const platform = (s, side) => {
    const z = side * PF_Z;
    box(2 * PLAT, 0.8, PF_W, 0x55697e, X(s), 0.1, z);
    for (const e of [-1, 1]) box(2 * PLAT, 0.03, 0.12, 0xf5d76e, X(s), 0.51, z + e * (PF_W / 2 - 0.1));
    box(1.2, 0.03, 1, 0x0b1017, X(s) + STAIR, 0.52, z);               // 地下道出入口
    for (const e of [-1, 1]) box(1.2, 0.5, 0.08, 0xb7c4d2, X(s) + STAIR, 0.75, z + e * 0.55);
    for (const dx of [-3, 1.6]) box(0.16, 2.8, 0.16, 0xb7c4d2, X(s) + dx, 1.9, z);
    box(5.4, 0.12, PF_W, 0x9db4cb, X(s) - 0.7, 3.3, z).material = glass;
  };
  const stationTags = STATIONS.map((_, s) => { platform(s, 1); return tag(); });
  platform(SIDING, -1);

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

  // 區間封閉的柵欄；C 站側每股各一座
  const barriers = Array.from({ length: 4 }, () => {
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
    // 直式畫面：列車標籤靠右、車站標籤靠左，不蓋住路線
    const px = Math.min(W - w / 2 - 2, Math.max(w / 2 + 2, (v.x + 1) / 2 * W + (W < 600 ? -dir * w / 2 : 0)));
    let py = (1 - v.y) / 2 * H;
    for (let i = 0; i < 12; i++) {
      const hit = placed.find(b => Math.abs(b.x - px) < (b.w + w) / 2 && Math.abs(b.y - py) < h);
      if (!hit) break;
      py = hit.y + dir * h;
    }
    placed.push({ x: px, y: py, w });
    div.textContent = text; div.style.display = '';
    div.style.left = `${px}px`; div.style.top = `${py}px`;
  };

  // 取景：寬螢幕側看，直式螢幕改由 A 站在左上往下斜看，避開右上圖例，再調整距離讓整條線入鏡
  let touched = false;
  controls.addEventListener('start', () => touched = true);
  function resize() {
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (touched) return;
    const tall = clamp01((1.8 - camera.aspect) / 0.8), dir = new THREE.Vector3(-0.16 + 1.07 * tall, 0.72 + 0.35 * tall, 0.8 - 0.3 * tall).normalize();
    const half = Math.tan(camera.fov * Math.PI / 360), right = new THREE.Vector3(), up = new THREE.Vector3();
    let dist = 150;
    controls.target.set(0, 0, 0);
    for (let i = 0; i < 12; i++) {
      camera.position.copy(controls.target).addScaledVector(dir, dist); camera.lookAt(controls.target); camera.updateMatrixWorld();
      const b = new THREE.Box2().setFromPoints([-1, 1].flatMap(e => [[0, -4], [0, 7], [4, 0]].map(([y, z]) => { v.set(e * (TUNNEL + 1), y, z).project(camera); return new THREE.Vector2(v.x, v.y); })));
      camera.matrixWorld.extractBasis(right, up, v);
      // 上方保留時鐘與圖例的空間
      controls.target.addScaledVector(right, (b.min.x + b.max.x) / 2 * dist * half * camera.aspect).addScaledVector(up, ((b.min.y + b.max.y) / 2 + 0.1) * dist * half);
      dist *= Math.max((b.max.x - b.min.x) / 1.9, (b.max.y - b.min.y) / 1.5);
    }
  }
  addEventListener('resize', resize); resize();

  const cache = new WeakMap();
  let closedSection = -1;

  return function draw(r, schedule, time, now) {
    controls.update(); camera.updateMatrixWorld();
    if (!cache.has(r)) cache.set(r, buildMotion(r));
    const motion = cache.get(r), poses = TRAINS.map(t => carPoses(motion.at(t.id, time), motion.track[t.id]));
    placed = [];

    STATIONS.forEach((name, s) => {
      const busy = r.peak?.station === s && time >= r.peak.from && time < r.peak.to;
      stationTags[s].style.background = busy ? '#8a5200' : '';
      place(stationTags[s], `${name}${busy ? '・尖峰' : ''}${s < LAST ? `　候車 ${countAt(r.platform[s], time)}` : ''}`, X(s), 0, el.clientWidth < 600 ? 5 : 8, 1);
    });

    const c = r.closure, closed = c && time >= c.from && time < c.to ? c.section : -1;
    if (closed !== closedSection) {
      rails.forEach(([, x], i) => railMesh.setColorAt(i, closed >= 0 && x > X(closed) + PLAT && x < X(closed + 1) - PLAT ? CLOSED : RAIL));
      railMesh.instanceColor.needsUpdate = true; closedSection = closed;
    }
    const spots = closed < 0 ? [] : [[closed, PLAT + 0.8], [closed + 1, -PLAT - 1.2]].flatMap(([s, dx]) =>
      (s === SIDING ? [0, 1, 2] : [0]).map(k => ({ x: X(s) + dx, z: SIGN[k] * offset(X(s) + dx) })));
    barriers.forEach(({ g, arm }, i) => {
      const p = spots[i]; g.visible = !!p;
      if (!p) return;
      g.position.set(p.x, 0, p.z);
      // 封閉前已駛入的列車通過時，柵欄升起
      const near = Math.min(...poses.flat().filter(q => Math.abs(q.z - p.z) < 1.5).map(q => Math.abs(q.x - p.x)), 9);
      arm.rotation.x = clamp01((2.4 - near) / 0.8) * Math.PI / 2;
    });
    if (closed >= 0) place(closureTag, `區間封閉 至第 ${Math.round(c.to)} 分`, (X(closed) + X(closed + 1)) / 2, 0, -3, -1);
    else closureTag.style.display = 'none';

    layout(motion, el.clientWidth < 600 ? 1 : 0);
    motion.signals.forEach((g, i) => lamps.setColorAt(i, isRed(g, time) ? RED : GREEN));
    lamps.instanceColor.needsUpdate = true;

    for (const t of TRAINS) {
      const { cars, tag } = trains[t.id], pose = poses[t.id];
      cars.forEach((g, i) => {
        g.visible = Math.abs(pose[i].x) < TUNNEL + 2;
        g.position.set(pose[i].x, 0, pose[i].z); g.rotation.y = pose[i].yaw;
      });
      if (Math.abs(pose[1].x) > TUNNEL) { tag.style.display = 'none'; continue; }
      let late = 0;
      for (const s of t.stops) if (s && r.arr[t.id][s] <= time + 3) late = Math.max(0, r.arr[t.id][s] - schedule.arr[t.id][s]);
      const at = r.dep[t.id].reduce((acc, d, s) => (d <= time ? s : acc), 0);
      tag.style.color = late >= 1 ? '#ff7b7b' : '#e8eef5';
      place(tag, `${t.label}・${Math.round(r.load[t.id][at])}人${late >= 1 ? `・晚${Math.round(late)}分` : ''}`, pose[1].x, el.clientWidth < 600 ? 1 : 3, pose[1].z - (el.clientWidth < 600 ? 2 : 0), -1);
    }

    let i = 0;
    dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1);
    STATIONS.forEach((_, s) => {
      for (const [x, y, z, kind] of passengers(r, motion, s, time)) {
        if (i >= people.instanceMatrix.count) break;
        dummy.position.set(x, y, z); dummy.updateMatrix();
        people.setMatrixAt(i, dummy.matrix); people.setColorAt(i++, KIND[kind]);
      }
    });
    people.count = i;
    people.instanceMatrix.needsUpdate = people.instanceColor.needsUpdate = true;
    renderer.render(scene, camera);
  };
}
