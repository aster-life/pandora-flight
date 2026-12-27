import { BufferAttribute, BufferGeometry, type LatheGeometry } from 'three';
import type { Collider } from '../game/collision';
import { createIslandShape, PROFILE, radialSegmentsFor } from '../game/islandShape';
import type { IslandSpec } from '../game/level';
import { createRng, range } from '../game/rng';

/** 寬台斷崖：一側是厚實直崖、另一側收斜，底部偏心；斜裂雙峰：兩塊岩體夾著一道斜的深裂隙 */
export type IslandKind = 'terrace' | 'cleft';

export const islandKind = (index: number, s: IslandSpec): IslandKind => (s.sacred || index % 2 === 1 ? 'terrace' : 'cleft');

/** 新岩面最多比原本的岩面內縮這麼多（公尺）：凹處不加深，玩家不會撞上看不見的牆 */
export const MAX_RECESS = 0.45;

const TAU = Math.PI * 2;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 原本岩體（第 2 階段的低面數網格）在某高度、某方位的半徑：沿水平切面找射線與輪廓的交點 */
export class OldSurface {
  private readonly rings: { y: number; pts: [number, number][] }[] = [];

  constructor(shape: LatheGeometry, private readonly height: number) {
    const pos = shape.attributes.position as BufferAttribute;
    const perColumn = PROFILE.length;
    const columns = pos.count / perColumn - 1;
    for (let j = 0; j < perColumn - 1; j++) {
      const pts: [number, number][] = [];
      for (let i = 0; i < columns; i++) pts.push([pos.getX(i * perColumn + j), pos.getZ(i * perColumn + j)]);
      this.rings.push({ y: PROFILE[j][0], pts });
    }
  }

  /** h：0 = 底部尖端、1 = 山頂；山頂平台上回傳平台邊緣的半徑 */
  radiusAt(theta: number, h: number): number {
    const last = this.rings.length - 1;
    let j = 0;
    while (j < last - 1 && h > this.rings[j + 1].y) j++;
    const a = this.rings[j];
    const b = this.rings[j + 1];
    const f = b.y > a.y ? Math.max(0, Math.min(1, (h - a.y) / (b.y - a.y))) : 1;
    const n = a.pts.length;
    // 水平切面的輪廓：每個四邊形依對角線切成兩段（與 LatheGeometry 的三角形切法相同）
    const at = (i: number): [number, number] => {
      const k = (i >> 1) % n;
      const from = i % 2 === 0 ? k : (k + 1) % n;
      return [mix(a.pts[from][0], b.pts[k][0], f), mix(a.pts[from][1], b.pts[k][1], f)];
    };
    const dx = Math.cos(theta);
    const dz = Math.sin(theta);
    let best = 0;
    let [px, pz] = at(0);
    for (let i = 1; i <= n * 2; i++) {
      const [qx, qz] = at(i % (n * 2));
      const ex = qx - px;
      const ez = qz - pz;
      const det = dx * ez - dz * ex;
      if (Math.abs(det) > 1e-9) {
        const t = (px * ez - pz * ex) / det;
        const u = (px * dz - pz * dx) / det;
        if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) best = Math.max(best, t);
      }
      px = qx;
      pz = qz;
    }
    return best;
  }

  /** 山頂附近的岩面高度（相對山頂，負值往下）：離中心 r 公尺處 */
  topAt(theta: number, r: number): number {
    const steps = [1, 0.985, 0.94];
    let inner = 0;
    let yIn = 1;
    for (const y of steps) {
      const outer = this.radiusAt(theta, y);
      if (r <= outer) return (mix(yIn, y, outer > inner ? (r - inner) / (outer - inner) : 0) - 1) * this.height * (r <= inner ? 0 : 1);
      inner = outer;
      yIn = y;
    }
    return (0.94 - 1) * this.height;
  }
}

/** 可見岩面不得超出的半徑：碰撞圓柱在這個高度的半徑，分段交界取較小的一段 */
export function envelopeRadius(colliders: readonly Collider[], y: number): number {
  let r = Infinity;
  for (const c of colliders) if (y >= c.y0 - 1e-4 && y <= c.y1 + 1e-4) r = Math.min(r, c.radius);
  return r === Infinity ? 0 : r;
}

export interface IslandMesh {
  geometry: BufferGeometry;
  /** 近看與遠看各用哪一段索引；頂點共用，切換時不必換幾何 */
  detail: { near: [number, number]; far: [number, number] };
  /** 岩面在某方位、某高度（0～1）的半徑，給垂根、瀑布與蕨類找落點 */
  radiusAt(theta: number, h: number): number;
  /** 裂隙所在的方位（只有斜裂雙峰有） */
  clefts: number[];
  /** 直崖那一側的方位 */
  face: number;
}

/**
 * 可達浮空山的新岩面。只在「原岩面往內 0.45 公尺」到「碰撞圓柱」之間重新雕塑：
 * 填滿原本岩面與碰撞圓柱之間看得見的落差，做出一層層外挑的斷崖、錯開的岩塊與偏心的底部，
 * 碰撞體完全不動，所以新岩面不會擋住原本飛得過的地方，也不會讓鳥身飛進岩石。
 */
export function createIslandMesh(s: IslandSpec, kind: IslandKind, wetAt: readonly number[] = []): IslandMesh {
  const { radius: R, height: H } = s;
  const rng = createRng(s.seed * 7 + 91);
  const shape = createIslandShape(R, H, s.seed, radialSegmentsFor(R));
  const old = new OldSurface(shape, H);
  shape.dispose();
  const local = s.colliders.map((c) => ({ ...c, y0: c.y0 - s.yTop, y1: c.y1 - s.yTop }));
  const envelope = (h: number) => envelopeRadius(local, (h - 1) * H);
  const bands = [...new Set(local.flatMap((c) => [1 + c.y0 / H, 1 + c.y1 / H]).map((v) => Math.round(v * 1e4) / 1e4))].sort((a, b) => a - b);

  const face = range(rng, 0, TAU);
  const tilt = range(rng, 0.14, 0.26) * (rng() < 0.5 ? -1 : 1);
  const lean = range(rng, 0, TAU);
  const phases = Array.from({ length: 6 }, () => rng() * TAU);
  const clefts = kind === 'cleft' ? [face + range(rng, 1.1, 1.7), face + range(rng, 3.9, 4.6)] : [];
  const cleftLean = range(rng, 0.25, 0.5) * (rng() < 0.5 ? -1 : 1);
  /** 一塊一塊的岩體：同一塊外推的程度相同，相鄰的塊錯開 */
  const blocks = Array.from({ length: 64 }, () => rng());
  const block = (theta: number, layer: number, count: number) => {
    const u = (((theta / TAU) % 1) + 1) % 1;
    const x = u * count + blocks[(layer * 7 + 3) & 63] * 3;
    const i = Math.floor(x);
    const at = (k: number) => blocks[(((k % count) + count) * 5 + layer * 11) & 63];
    return mix(at(i), at(i + 1), smooth(0.78, 1, x - i));
  };
  const away = (a: number, b: number) => Math.abs(((((a - b) % TAU) + TAU + Math.PI) % TAU) - Math.PI);

  /** 裂隙深淺 0～1 */
  const cleft = (theta: number, h: number) => {
    let c = 0;
    for (const [i, t] of clefts.entries()) {
      const center = t + cleftLean * (h - 0.6) * (i ? -1 : 1) + 0.06 * Math.sin(h * 21 + phases[i]);
      c = Math.max(c, smooth(0.3, 0.07, away(theta, center) * (0.75 + 0.5 * h)));
    }
    return c;
  };

  const carve = (theta: number, h: number): number => {
    const from = old.radiusAt(theta, h);
    const limit = envelope(h) * 0.997;
    const gap = Math.max(0, limit - from);
    // 斜的層理：同一層岩在山的一側較高、另一側較低
    const slope = (Math.cos(theta - lean) * R * tilt) / H;
    const solid = kind === 'terrace' ? smooth(-0.75, 0.35, Math.cos(theta - face)) : 0.55 + 0.45 * smooth(-0.2, 0.5, Math.cos(theta - face) * Math.cos(phases[5]) + 0.3);
    let k = 0;
    for (let i = 0; i + 1 < bands.length; i++) {
      const lo = bands[i];
      const hi = bands[i + 1];
      if (h < lo - 1e-6 || h > hi + 1e-6) continue;
      // 每一段的下緣往內收成懸挑的崖簷，收的位置隨岩塊與斜層理錯落
      // 最底下那一段：厚實側的岩塊幾乎一路垂到底，另一側早早收掉，底部才會偏心而不是一個尖錐
      const from0 = i === 0 ? -0.12 + 0.5 * block(theta, 0, 7) + (1 - solid) * 0.75 : 0.12 + 0.42 * block(theta, i, 9) + slope * 2.4 + (1 - solid) * 0.3;
      const notch = lo + (hi - lo) * Math.max(i === 0 ? -0.1 : 0, Math.min(0.86, from0));
      const step = smooth(notch, notch + (i === 0 ? 0.05 : 0.03), h);
      k = Math.max(k, step * (0.66 + 0.34 * block(theta, i + 5, 13)));
    }
    // 岩層之間的細溝：約 8～14 公尺一組
    const bed = (h - slope) * (H / 10.5) + 0.35 * Math.sin(theta * 3 + phases[2]);
    const groove = smooth(0.16, 0.02, Math.abs(bed - Math.round(bed)));
    k *= mix(0.42, 1, solid) * (1 - 0.3 * groove);
    const crack = cleft(theta, h);
    k *= 1 - crack;
    const rough = 0.5 + 0.5 * Math.sin(theta * 11 + phases[3] + h * 23) * Math.sin(h * 37 + phases[4] + theta * 2);
    const r = from + gap * Math.min(0.985, k * (0.9 + 0.1 * rough)) - MAX_RECESS * Math.min(1, crack + 0.8 * groove + 0.25 * rough);
    return Math.max(0.02, Math.max(from - MAX_RECESS, Math.min(limit, r)));
  };

  // --- 網格：側面由下往上一圈一圈，分段交界上下各補一圈，外挑的崖簷才切得乾淨 ---
  const columns = R > 35 ? 80 : 56;
  const count = Math.max(30, Math.min(58, Math.round(H / 2.1)));
  const rows = Array.from({ length: count + 1 }, (_, j) => (j / count) * 0.985);
  for (const b of bands.slice(1, -1)) rows.push(b, b + 0.005);
  rows.sort((a, b) => a - b);
  const heights = rows.filter((h, i) => i === 0 || h - rows[i - 1] > 0.002);
  const inner = [0.955, 0.88, 0.76, 0.6, 0.42, 0.22];
  const total = heights.length + inner.length;
  const position = new Float32Array((total * columns + 2) * 3);
  const rock = new Float32Array((total * columns + 2) * 4);
  const radii = new Float32Array(heights.length * columns);
  const seed = (s.seed % 97) / 97;

  heights.forEach((h, j) => {
    for (let i = 0; i < columns; i++) radii[j * columns + i] = carve((i / columns) * TAU, h);
  });
  const put = (v: number, x: number, y: number, z: number, h: number, ao: number, wet: number) => {
    position.set([x, y, z], v * 3);
    rock.set([h, ao, wet, seed], v * 4);
  };
  const wetness = (theta: number) => wetAt.reduce((w, t) => Math.max(w, smooth(0.42, 0.14, away(theta, t))), 0);
  for (let j = 0; j < heights.length; j++) {
    const h = heights[j];
    for (let i = 0; i < columns; i++) {
      const theta = (i / columns) * TAU;
      const r = radii[j * columns + i];
      // 遮蔽：上方有外挑的岩層、左右有比較凸的岩塊，這裡就暗下來
      let shade = 0;
      for (let up = 1; up <= 7 && j + up < heights.length; up++) {
        const over = radii[(j + up) * columns + i] - r;
        shade = Math.max(shade, over / ((heights[j + up] - h) * H * 1.1 + 1.6));
      }
      const beside = (radii[j * columns + ((i + 2) % columns)] + radii[j * columns + ((i + columns - 2) % columns)]) / 2 - r;
      const ao = 1 - Math.min(0.85, Math.max(0, shade) * 0.55 + Math.max(0, beside) * 0.16 + cleft(theta, h) * 0.45);
      put(j * columns + i, Math.cos(theta) * r, (h - 1) * H, Math.sin(theta) * r, h, ao, wetness(theta));
    }
  }
  // --- 山頂：邊緣往中心收，保留一點起伏，不高過碰撞體的平頂 ---
  inner.forEach((f, k) => {
    const j = heights.length + k;
    for (let i = 0; i < columns; i++) {
      const theta = (i / columns) * TAU;
      const r = radii[(heights.length - 1) * columns + i] * f;
      const bump = 0.5 + 0.5 * Math.sin(theta * 3 + phases[0] + r * 0.31) * Math.sin(r * 0.47 + phases[1]);
      // 邊緣一圈順著岩面收下去，不會在台緣內側留下一道溝
      const y = Math.min(0, Math.max(old.topAt(theta, r) * 0.6, -0.015 * H * smooth(0.74, 1, f)) - bump * 0.4);
      put(j * columns + i, Math.cos(theta) * r, y, Math.sin(theta) * r, 1, 1, wetness(theta) * 0.8 * f);
    }
  });
  const top = total * columns;
  put(top, 0, -0.15, 0, 1, 1, 0);
  put(top + 1, 0, -H, 0, 0, 0.5, 0);

  // --- 索引：近看用全部的圈與欄，遠看每隔一圈一欄 ---
  const index: number[] = [];
  const weave = (step: number) => {
    const start = index.length;
    const list = Array.from({ length: total }, (_, j) => j).filter((j) => j % step === 0 || j === total - 1);
    for (let a = 0; a + 1 < list.length; a++) {
      const p = list[a] * columns;
      const q = list[a + 1] * columns;
      for (let i = 0; i < columns; i += step) {
        const n = (i + step) % columns;
        index.push(p + i, q + i, p + n, q + i, q + n, p + n);
      }
    }
    const rim = (total - 1) * columns;
    for (let i = 0; i < columns; i += step) index.push(rim + i, top, rim + ((i + step) % columns), top + 1, i, (i + step) % columns);
    return [start, index.length - start] as [number, number];
  };
  const near = weave(1);
  const far = weave(2);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aRock', new BufferAttribute(rock, 4));
  // 法線只由細網格算一次，遠近兩種共用
  geometry.setIndex(index.slice(near[0], near[1]));
  geometry.computeVertexNormals();
  geometry.setIndex(index);
  geometry.computeBoundingSphere();

  return {
    geometry,
    detail: { near, far },
    clefts,
    face,
    radiusAt(theta, h) {
      const u = ((((theta / TAU) % 1) + 1) % 1) * columns;
      const i = Math.floor(u) % columns;
      let j = 0;
      while (j < heights.length - 2 && heights[j + 1] < h) j++;
      const f = Math.max(0, Math.min(1, (h - heights[j]) / (heights[j + 1] - heights[j])));
      const at = (jj: number) => mix(radii[jj * columns + i], radii[jj * columns + ((i + 1) % columns)], u - Math.floor(u));
      return mix(at(j), at(j + 1), f);
    },
  };
}
