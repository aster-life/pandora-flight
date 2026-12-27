import { BufferAttribute, BufferGeometry, CatmullRomCurve3, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createRng, range } from '../game/rng';
import { ATLAS } from './atlas';

/** 樹高（公尺）：樹根到最高的枝梢，與改版前相同 */
export const TREE_HEIGHT = 66;
/** 整棵樹繞垂直軸轉這個角度，開場環繞與玩家起飛時都看得到兩個負空間 */
const TURN = 0.55;
const TAU = Math.PI * 2;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 以樹高為單位的座標 → 樹根為原點的公尺座標 */
const at = (x: number, y: number, z: number): Vector3 =>
  new Vector3((x * Math.cos(TURN) + z * Math.sin(TURN)) * TREE_HEIGHT, y * TREE_HEIGHT, (-x * Math.sin(TURN) + z * Math.cos(TURN)) * TREE_HEIGHT);

interface Wood {
  path: Vector3[];
  /** 沿路徑的粗細（半徑，公尺） */
  radius: (u: number) => number;
  rings: number;
  sides: number;
  /** 表面有幾道木脊、起伏多深 */
  ridges: number;
  depth: number;
  /** 木脊沿路徑扭轉幾圈 */
  twist: number;
  /** 根縫裡青脈的亮度 0～1 */
  vein?: number;
  /** 板根：橫切面立起來，高是寬的幾倍（沿路徑變化） */
  plank?: (u: number) => number;
}

/** 一段木頭：帶木脊的漸細管子。aWood = [木脊高低, 青脈, 高度比例] */
function carveWood(w: Wood): BufferGeometry {
  const curve = new CatmullRomCurve3(w.path, false, 'centripetal');
  const length = curve.getLength();
  const frames = w.plank ? null : curve.computeFrenetFrames(w.rings, false);
  const position: number[] = [];
  const uv: number[] = [];
  const wood: number[] = [];
  const index: number[] = [];
  const p = new Vector3();
  const t = new Vector3();
  const side = new Vector3();
  const up = new Vector3();
  for (let i = 0; i <= w.rings; i++) {
    const u = i / w.rings;
    curve.getPointAt(u, p);
    if (frames) {
      side.copy(frames.normals[i]);
      up.copy(frames.binormals[i]);
    } else {
      curve.getTangentAt(u, t);
      side.set(-t.z, 0, t.x).normalize();
      up.crossVectors(side, t).normalize();
      if (up.y < 0) up.negate();
    }
    const tall = w.plank?.(u) ?? 1;
    for (let j = 0; j <= w.sides; j++) {
      const a = (j / w.sides) * TAU;
      const ridge = 0.5 + 0.5 * Math.cos(a * w.ridges + u * w.twist * TAU);
      const r = w.radius(u) * (1 - w.depth + w.depth * 1.6 * ridge ** 1.4);
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r * tall;
      position.push(p.x + side.x * x + up.x * y, p.y + side.y * x + up.y * y, p.z + side.z * x + up.z * y);
      uv.push((j / w.sides) * Math.max(1, Math.round((w.radius(0) * TAU) / 9)), (u * length) / 11);
      wood.push(ridge, w.vein ?? 0, Math.max(0, (p.y + up.y * y) / TREE_HEIGHT));
      if (i < w.rings && j < w.sides) {
        const v = i * (w.sides + 1) + j;
        index.push(v, v + 1, v + w.sides + 1, v + 1, v + w.sides + 2, v + w.sides + 1);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aWood', new BufferAttribute(new Float32Array(wood), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  // 繞一圈的頭尾兩排共用同一個法線，樹皮上才沒有一條直接縫；青脈的走向也要朝外，所以確認法線方向
  const n = g.attributes.normal as BufferAttribute;
  const a = new Vector3();
  const b = new Vector3();
  curve.getPointAt(0.5, p);
  const probe = Math.round(w.rings / 2) * (w.sides + 1);
  const flip = a.fromBufferAttribute(g.attributes.position as BufferAttribute, probe).sub(p).dot(b.fromBufferAttribute(n, probe)) < 0;
  if (flip) {
    for (let k = 0; k < index.length; k += 3) [index[k + 1], index[k + 2]] = [index[k + 2], index[k + 1]];
    g.setIndex(index);
    g.computeVertexNormals();
  }
  const m = g.attributes.normal as BufferAttribute;
  for (let i = 0; i <= w.rings; i++) {
    const first = i * (w.sides + 1);
    a.fromBufferAttribute(m, first).add(b.fromBufferAttribute(m, first + w.sides)).normalize();
    m.setXYZ(first, a.x, a.y, a.z);
    m.setXYZ(first + w.sides, a.x, a.y, a.z);
  }
  return g;
}

/** 一片樹冠：扁的蓬鬆圓頂 */
export interface Canopy {
  center: Vector3;
  /** 水平半徑與厚度（公尺） */
  spread: number;
  rise: number;
}

/** 一條垂下的花序 */
export interface Strand {
  top: Vector3;
  /** 往外撇的水平方向 */
  out: Vector3;
  length: number;
  /** 第幾簇：同一簇一起擺動 */
  cluster: number;
}

export interface TreeSkeleton {
  bark: BufferGeometry;
  leaves: BufferGeometry;
  canopies: Canopy[];
  strands: Strand[];
  /** 板根末端，給蕨類與苔點找位置 */
  roots: Vector3[];
}

/** 三片不對稱的樹冠：一高兩低 */
const CANOPIES: Canopy[] = [
  { center: at(0.03, 0.8, 0), spread: 27, rise: 11 },
  { center: at(-0.37, 0.565, 0.05), spread: 17.5, rise: 7 },
  { center: at(0.36, 0.52, -0.14), spread: 13, rise: 5.6 },
];

/** 樹冠葉團：由許多交錯的葉片卡組成，法線由冠心往外彎，整片受光像一團體積 */
function createLeaves(rng: () => number): BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  /** [在冠裡的高低 0～1, 隨機值] */
  const leaf: number[] = [];
  const index: number[] = [];
  const v = new Vector3();
  const n = new Vector3();
  for (const c of CANOPIES) {
    const puffs = Math.round(c.spread * 2.7);
    const lobe = rng() * TAU;
    for (let i = 0; i < puffs; i++) {
      const r = Math.sqrt((i + 0.5) / puffs);
      const a = i * 2.39996 + range(rng, -0.25, 0.25);
      // 外緣有四、五個凸出的葉團，中間凹下去，輪廓不是一把完整的傘
      const bulge = 0.5 + 0.5 * Math.cos(a * 4 + lobe) * Math.cos(a * 1.5 + lobe * 2);
      const lift = (1 - r * r) * c.rise * range(rng, 0.62, 1) * (0.72 + 0.4 * bulge) - r * r * c.rise * 0.34;
      const size = mix(11, 6.6, r) * range(rng, 0.8, 1.15) * Math.min(1, c.spread / 20 + 0.2);
      const reach = (c.spread - size * 0.42) * (1 - r * 0.24 * (1 - bulge));
      const center = new Vector3(c.center.x + Math.cos(a) * r * reach, c.center.y + lift, c.center.z + Math.sin(a) * r * reach);
      const rect = ATLAS.crown[Math.floor(rng() * 4)];
      const seed = rng();
      const spin = rng() * TAU;
      // 三片交錯的立面 + 一片水平面；外圈往外往下傾，像垂著花的枝梢
      for (let k = 0; k < 4; k++) {
        const flat = k === 3;
        const turn = spin + (k * Math.PI) / 3;
        const [cs, sn] = [Math.cos(turn), Math.sin(turn)];
        const first = position.length / 3;
        for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const) {
          if (flat) v.set(cs * x - sn * y, -0.1 * r, sn * x + cs * y).multiplyScalar(size);
          else v.set(cs * x, y * 0.72, sn * x).multiplyScalar(size);
          v.y -= r * 0.2 * (v.x * Math.cos(a) + v.z * Math.sin(a));
          v.add(center);
          position.push(v.x, v.y, v.z);
          n.subVectors(v, c.center).setY((v.y - c.center.y) * 1.7 + 3).normalize();
          normal.push(n.x, n.y, n.z);
          uv.push(rect[0] + (x + 0.5) * rect[2], 1 - (rect[1] + (0.5 - y) * rect[3]));
          leaf.push(Math.max(0, Math.min(1, (v.y - c.center.y + c.rise * 0.75) / (c.rise * 1.75))), seed);
        }
        index.push(first, first + 1, first + 2, first, first + 2, first + 3);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aLeaf', new BufferAttribute(new Float32Array(leaf), 2));
  g.setIndex(index);
  return g;
}

/**
 * 靈魂聖樹的骨架（樹根為原點，公尺）：
 * 三股粗細不同的紫褐木脊互相纏繞，兩處分叉錯開，中間留一大一小兩個看得穿天空的空隙；
 * 八道板根接進岩面，七條承重枝托住一高兩低三片樹冠，樹冠下垂著一簇簇花序。
 */
export function buildTreeSkeleton(): TreeSkeleton {
  const rng = createRng(2026);
  const parts: BufferGeometry[] = [];
  const strand = (path: Vector3[], r0: number, r1: number, twist: number, vein: number, ridges = 4) =>
    parts.push(carveWood({ path, radius: (u) => mix(r0, r1, Math.min(1, u * 1.25) ** 0.62) * (1 + 0.5 * Math.max(0, 0.14 - u) * 5), rings: 44, sides: 16, ridges, depth: 0.2, twist, vein }));

  // --- 主幹：三股纏繞，底寬約 0.25H、腰部約 0.10H ---
  strand([at(0.05, -0.075, 0.045), at(0.055, 0.08, 0.02), at(-0.02, 0.2, -0.026), at(0.0, 0.31, -0.034), at(0.082, 0.42, -0.012), at(0.1, 0.52, 0.02), at(0.05, 0.64, 0.03)], 5, 3.3, 0.8, 0.5, 5);
  strand([at(-0.06, -0.075, 0.01), at(-0.052, 0.09, 0.034), at(0.012, 0.19, 0.035), at(0.0, 0.285, 0.036), at(-0.08, 0.36, 0.03), at(-0.18, 0.405, 0.03), at(-0.28, 0.465, 0.045), at(-0.36, 0.53, 0.05)], 4.4, 1.5, -0.7, 0.7);
  strand([at(0.02, -0.075, -0.062), at(0.042, 0.08, -0.05), at(0.024, 0.18, -0.01), at(0.055, 0.25, -0.012), at(0.13, 0.3, -0.04), at(0.23, 0.355, -0.08), at(0.31, 0.42, -0.12), at(0.355, 0.49, -0.14)], 3.7, 1.25, 0.9, 0);

  // --- 承重枝與兩道橫連：橫連和主幹圍出一大一小兩個負空間 ---
  const limb = (path: Vector3[], r0: number, r1: number) => parts.push(carveWood({ path, radius: (u) => mix(r0, r1, u ** 0.8), rings: 18, sides: 9, ridges: 3, depth: 0.16, twist: 0.6 }));
  limb([at(-0.14, 0.385, 0.03), at(-0.165, 0.48, 0.012), at(-0.08, 0.585, 0.006), at(0.05, 0.635, 0.02)], 2.3, 1.9);
  limb([at(0.2, 0.335, -0.07), at(0.212, 0.42, -0.045), at(0.11, 0.5, -0.006)], 1.6, 1.35);
  limb([at(0.05, 0.63, 0.026), at(-0.04, 0.7, 0.055), at(-0.15, 0.74, 0.08), at(-0.28, 0.77, 0.08)], 2.5, 0.6);
  limb([at(0.05, 0.63, 0.026), at(0.125, 0.7, 0.01), at(0.23, 0.74, -0.02), at(0.34, 0.765, -0.05)], 2.5, 0.6);
  limb([at(0.045, 0.61, 0.026), at(0.03, 0.72, -0.05), at(-0.02, 0.79, -0.15), at(-0.05, 0.8, -0.24)], 1.8, 0.45);
  limb([at(0.05, 0.62, 0.03), at(0.075, 0.74, 0.07), at(0.09, 0.8, 0.16), at(0.08, 0.79, 0.25)], 1.6, 0.4);
  limb([at(-0.17, 0.43, 0.03), at(-0.22, 0.51, 0.11), at(-0.28, 0.56, 0.18)], 1.3, 0.35);

  // --- 細枝：伸進樹冠裡，近看不會只有葉子浮在空中 ---
  for (const c of CANOPIES) {
    const count = Math.round(c.spread * 0.7);
    const hub = c.center.clone().setY(c.center.y - c.rise * 0.5);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU + range(rng, -0.2, 0.2);
      const r = c.spread * range(rng, 0.62, 0.9);
      const tip = new Vector3(c.center.x + Math.cos(a) * r, c.center.y - c.rise * range(rng, 0.28, 0.44), c.center.z + Math.sin(a) * r);
      // 拱起的高度壓在葉團底面以下，不會從樹冠頂端戳出來
      const knee = hub.clone().lerp(tip, 0.5).setY(c.center.y - c.rise * range(rng, 0.02, 0.2));
      parts.push(carveWood({ path: [hub.clone().lerp(tip, range(rng, 0.05, 0.2)), knee, tip], radius: (u) => mix(0.55, 0.12, u), rings: 7, sides: 5, ridges: 2, depth: 0.1, twist: 0.3 }));
    }
  }

  // --- 板根：寬窄不一，貼著地表蜿蜒，末端鑽進岩縫 ---
  const roots: Vector3[] = [];
  const ROOTS = 8;
  for (let i = 0; i < ROOTS; i++) {
    const a = (i / ROOTS) * TAU + range(rng, -0.2, 0.2);
    const reach = range(rng, 22, 34) * (i % 3 === 0 ? 1.1 : 0.94);
    const bend = range(rng, 0.16, 0.42) * (rng() < 0.5 ? -1 : 1);
    const rise = range(rng, 7.5, 12.5);
    const step = (f: number, y: number, turn: number) => new Vector3(Math.cos(a + bend * turn) * reach * f, y, Math.sin(a + bend * turn) * reach * f);
    const wide = range(rng, 1.5, 2.4);
    parts.push(
      carveWood({
        path: [step(0.1, rise, -0.6), step(0.22, rise * 0.42, -0.35), step(0.42, 1.9, 0), step(0.62, 1, 0.42), step(0.82, 0.7, 0.5), step(1, -2, 1.05)],
        radius: (u) => mix(wide, wide * 0.32, u ** 0.8),
        rings: 24,
        sides: 10,
        ridges: 3,
        depth: 0.18,
        twist: 0.4,
        vein: i % 2 === 0 ? 1 : 0.25,
        plank: (u) => 1 + 1.5 * Math.sin(Math.min(1, u * 1.7) * Math.PI) ** 2,
      }),
    );
    roots.push(step(0.9, 0, 0.8));
  }

  // --- 花序：每片樹冠下緣分成幾簇，簇與簇之間留開口，看得到主幹 ---
  const strands: Strand[] = [];
  let cluster = 0;
  [7, 5, 4].forEach((clusters, k) => {
    const c = CANOPIES[k];
    for (let i = 0; i < clusters; i++, cluster++) {
      const mid = (i / clusters) * TAU + range(rng, -0.12, 0.12) + k;
      const half = (0.31 * TAU) / clusters;
      const longest = TREE_HEIGHT * range(rng, 0.26, 0.36) * (k === 0 ? 1 : 0.86);
      const count = 24 + Math.floor(rng() * 5);
      for (let j = 0; j < count; j++) {
        const f = (j / (count - 1)) * 2 - 1;
        const a = mid + f * half + range(rng, -0.05, 0.05);
        const r = c.spread * range(rng, 0.62, 1.0);
        const out = new Vector3(Math.cos(a), 0, Math.sin(a));
        const top = new Vector3(c.center.x + out.x * r, c.center.y - c.rise * range(rng, 0.02, 0.34), c.center.z + out.z * r);
        // 一簇中間長、兩側短；不垂到地面
        const length = Math.min(Math.max(TREE_HEIGHT * 0.12, longest * (1 - 0.45 * f * f) * range(rng, 0.62, 1)), top.y - 4);
        strands.push({ top, out, length, cluster });
      }
    }
  });

  const bark = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  return { bark, leaves: createLeaves(rng), canopies: CANOPIES, strands, roots };
}
