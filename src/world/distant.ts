import { BufferAttribute, BufferGeometry, Mesh, MeshLambertMaterial, type Texture, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WORLD } from '../game/config';
import { createRng, range } from '../game/rng';
import { patchInAir, SEA_TOP } from './air';

/** 遠景離航域中心至少這麼遠（公尺）：在可飛範圍的硬邊界之外，永遠碰不到 */
export const DISTANT_FROM = 860;

const TAU = Math.PI * 2;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 沿著中心線掃出的岩體；radius 是每一圈的半徑，lump 決定岩面的稜角 */
function sweep(path: readonly Vector3[], radius: readonly number[], seed: number, lump: number, squash = 1): BufferGeometry {
  const rng = createRng(seed);
  const sides = 14;
  const position: number[] = [];
  const index: number[] = [];
  const angles = Array.from({ length: sides }, (_, i) => ((i + range(rng, -0.3, 0.3)) / sides) * TAU);
  const ribs = Array.from({ length: sides }, () => range(rng, 1 - lump, 1 + lump));
  const tangent = new Vector3();
  const side = new Vector3();
  const other = new Vector3();
  path.forEach((p, j) => {
    // 每一圈進退不一、偶爾突然縮進去，側面是錯落的岩階而不是平滑的管子
    const ledge = range(rng, 1 - lump * 0.55, 1 + lump * 0.4) * (rng() < 0.22 ? 0.86 : 1);
    tangent.subVectors(path[Math.min(path.length - 1, j + 1)], path[Math.max(0, j - 1)]).normalize();
    side.set(tangent.y, -tangent.x, 0).normalize();
    if (side.lengthSq() < 0.5) side.set(1, 0, 0);
    other.crossVectors(tangent, side).multiplyScalar(squash);
    for (let i = 0; i < sides; i++) {
      const r = radius[j] * ribs[i] * ledge * range(rng, 1 - lump * 0.3, 1 + lump * 0.3);
      const at = p.clone().addScaledVector(side, Math.cos(angles[i]) * r).addScaledVector(other, Math.sin(angles[i]) * r);
      position.push(at.x, at.y, at.z);
      if (j + 1 < path.length) {
        const a = j * sides + i;
        const b = j * sides + ((i + 1) % sides);
        index.push(a, b, a + sides, b, b + sides, a + sides);
      }
    }
  });
  for (const [ring, flip] of [[0, true], [path.length - 1, false]] as const) {
    const c = position.length / 3;
    position.push(path[ring].x, path[ring].y, path[ring].z);
    for (let i = 0; i < sides; i++) {
      const a = ring * sides + i;
      const b = ring * sides + ((i + 1) % sides);
      if (flip) index.push(c, b, a);
      else index.push(c, a, b);
    }
  }
  const indexed = new BufferGeometry();
  indexed.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  indexed.setIndex(index);
  // 每個面各自一個法線：遠看是一片片被光切開的岩面
  const g = indexed.toNonIndexed();
  indexed.dispose();
  g.computeVertexNormals();
  return g;
}

const column = (steps: number, at: (t: number) => Vector3) => Array.from({ length: steps + 1 }, (_, i) => at(i / steps));

/** 缺角的偏心石拱：一腳粗一腳細，拱頂靠近細腳處斷開，旁邊掉著一兩塊碎岩 */
function createArch(width: number, seed: number): BufferGeometry[] {
  const rng = createRng(seed);
  const high = width * range(rng, 0.62, 0.78);
  const peak = range(rng, 0.38, 0.46);
  // u：0 = 粗腳、1 = 細腳
  const line = (u: number) => {
    // 兩腳接近直立、拱頂略平：像被風化剩下的石門，不是一條彎管
    const s = u < peak ? (u / peak) * 0.5 : 0.5 + ((u - peak) / (1 - peak)) * 0.5;
    const x = -Math.cos(s * Math.PI);
    return new Vector3(Math.sign(x) * Math.abs(x) ** 0.72 * width * 0.5, Math.sin(s * Math.PI) ** 0.72 * high, Math.sin(u * 5 + seed) * width * 0.03);
  };
  const thick = (u: number) => width * (0.13 - 0.07 * u + 0.1 * Math.abs(u - peak) ** 2);
  const gap = [range(rng, 0.62, 0.66), range(rng, 0.72, 0.77)];
  const part = (from: number, to: number, n: number, broken: 'start' | 'end') => {
    const us = Array.from({ length: n + 1 }, (_, i) => mix(from, to, i / n));
    return sweep(us.map(line), us.map((u, i) => thick(u) * (broken === 'end' && i === n ? 0.42 : broken === 'start' && i === 0 ? 0.36 : 1)), seed + Math.round(from * 100), 0.24, 0.8);
  };
  const out = [part(0, gap[0], 20, 'end'), part(gap[1], 1, 10, 'start')];
  const chips = 1 + Math.floor(rng() * 3);
  for (let k = 0; k < chips; k++) {
    const r = width * range(rng, 0.04, 0.11);
    const c = line(mix(gap[0], gap[1], 0.5)).add(new Vector3(range(rng, -0.05, 0.3) * width, -high * range(rng, 0.12, 0.55), range(rng, -0.1, 0.1) * width));
    out.push(sweep(column(4, (t) => c.clone().add(new Vector3(0, (t - 0.6) * r * 2.6, 0))), [0.25, 0.7, 1, 0.95, 0.6].map((f) => f * r), seed + 50 + k, 0.3));
  }
  return out;
}

/** 一塊往上收或往上張的岩柱：profile 是由下往上的半徑比例，lean 是往一側傾斜的比例 */
const pillar = (at: Vector3, height: number, radius: number, profile: readonly number[], lean: number, seed: number, squash: number) =>
  sweep(
    column((profile.length - 1) * 3, (t) => at.clone().add(new Vector3(lean * height * t, height * t, 0))),
    Array.from({ length: (profile.length - 1) * 3 + 1 }, (_, i) => {
      const k = Math.min(profile.length - 2, Math.floor(i / 3));
      return mix(profile[k], profile[k + 1], i / 3 - k) * radius;
    }),
    seed,
    0.2,
    squash,
  );

/**
 * 到不了的遠景：殘拱、針岩、寬台與一高一低的雙峰，錯開高度與間距，合併成一個 draw call。
 * 腳都伸進雲海下面，畫面上只看得到被雲吃掉一截的剪影。
 */
export function createDistantRocks(noise: Texture): Mesh<BufferGeometry, MeshLambertMaterial> {
  const rng = createRng(1234);
  const parts: BufferGeometry[] = [];
  const base = SEA_TOP - 30;
  const place = (geos: BufferGeometry[], angle: number, distance: number, y: number, turn: number) => {
    for (const g of geos) {
      g.rotateY(turn);
      g.translate(WORLD.centerX + Math.cos(angle) * distance, y, WORLD.centerZ + Math.sin(angle) * distance);
      parts.push(g);
    }
  };
  /** 讓岩體的寬面朝向航域中心 */
  const facing = (angle: number) => Math.PI / 2 - angle;

  // 開場與三波追擊常看的幾個方向各有一座拱，彼此大小、轉角都不同
  const arches: [number, number, number][] = [
    [-1.98, 1010, 330],
    [-0.42, 1240, 420],
    [1.16, 1120, 300],
    [2.72, 1330, 460],
  ];
  arches.forEach(([a, d, w], i) => place(createArch(w, 71 + i * 13), a, d, base - w * 0.06, facing(a) + [0.5, -0.35, 0.28, -0.6][i]));

  for (let i = 0; i < 19; i++) {
    const a = (i / 19) * TAU + range(rng, -0.12, 0.12);
    // 正對石拱的方向讓開，剪影才不會疊成一團
    if (arches.some(([b]) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 0.17)) continue;
    const seed = 400 + i * 17;
    const d = range(rng, 1000, 1700);
    const size = d / 1000;
    const kind = i % 3;
    if (kind === 0) {
      // 針岩：兩三根細長、高低不齊
      const n = 2 + Math.floor(rng() * 2);
      const geos = Array.from({ length: n }, (_, k) => {
        const h = range(rng, 260, 430) * size * (k ? range(rng, 0.45, 0.75) : 1);
        return pillar(new Vector3((k - 0.5) * 62 * size, 0, range(rng, -30, 30)), h, range(rng, 24, 36) * size, [1.5, 1.15, 0.92, 1, 0.8, 0.68, 0.3], range(rng, -0.06, 0.06), seed + k, 0.9);
      });
      place(geos, a, d, base, facing(a));
    } else if (kind === 1) {
      // 寬台：上寬下窄、側邊直切，頂部兩個高低肩
      const h = range(rng, 190, 300) * size;
      const w = range(rng, 90, 130) * size;
      place([pillar(new Vector3(0, 0, 0), h, w, [0.5, 0.62, 0.86, 1.02, 1.1, 1.06], range(rng, -0.05, 0.05), seed, 0.7), pillar(new Vector3(w * 0.72, 0, 6), h * 0.72, w * 0.62, [0.6, 0.7, 0.9, 1.04, 1], 0.05, seed + 3, 0.8)], a, d, base, facing(a));
    } else {
      // 雙峰：高低 1：0.6，往同一側傾斜
      const h = range(rng, 280, 400) * size;
      const w = range(rng, 58, 84) * size;
      const lean = range(rng, 0.12, 0.2) * (rng() < 0.5 ? -1 : 1);
      place([pillar(new Vector3(0, 0, 0), h, w, [1.3, 1.1, 1, 1.05, 0.9, 0.62], lean, seed, 0.75), pillar(new Vector3(w * 1.7, 0, -10), h * 0.6, w * 0.8, [1.35, 1.1, 1.08, 0.95, 0.6], lean, seed + 3, 0.8)], a, d, base, facing(a));
    }
  }

  const merged = mergeGeometries(parts)!;
  parts.forEach((g) => g.dispose());
  const material = patchInAir(
    new MeshLambertMaterial({ color: '#2f2d42' }),
    {
      key: 'distant-rock',
      uniforms: { uNoise: { value: noise } },
      vertexPars: 'varying vec3 vAt;',
      vertex: [['begin_vertex', 'vAt = position;']],
      fragmentPars: 'uniform sampler2D uNoise;\nvarying vec3 vAt;',
      fragment: [
        [
          'color_fragment',
          /* glsl */ `
          // 只留寬層理與崖頂的樹色，遠看是霧裡的一塊剪影
          float bed = texture2D(uNoise, vec2((vAt.x + vAt.z) * 0.0011, vAt.y * 0.014)).g;
          diffuseColor.rgb *= 0.62 + 0.75 * bed;`,
        ],
      ],
    },
    0.8,
  );
  const mesh = new Mesh(merged, material);
  mesh.name = 'distant-rocks';
  mesh.renderOrder = 0.4;
  return mesh;
}

/** 遠景與航域硬邊界之間的距離，給測試確認「看得到、到不了」 */
export const distantClearance = (mesh: Mesh<BufferGeometry>): number => {
  const p = mesh.geometry.attributes.position as BufferAttribute;
  let nearest = Infinity;
  for (let i = 0; i < p.count; i++) nearest = Math.min(nearest, Math.hypot(p.getX(i) - WORLD.centerX, p.getZ(i) - WORLD.centerZ));
  return nearest - WORLD.hardRadius;
};
