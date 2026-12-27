import { BufferAttribute, LatheGeometry, Vector2, Vector3 } from 'three';
import type { Collider } from './collision';
import { createRng } from './rng';

/**
 * 哈利路亞山剖面：底部尖、上段粗、頂部平台。
 * [yNorm, 半徑比例]，yNorm 0 = 底部尖端、1 = 山頂平台。
 */
export const PROFILE: readonly [number, number][] = [
  [0.0, 0.03],
  [0.1, 0.2],
  [0.25, 0.45],
  [0.45, 0.7],
  [0.65, 0.88],
  [0.82, 0.97],
  [0.94, 1.0],
  [0.985, 0.94],
  [1.0, 0.62],
  [1.0, 0.0],
];

/** 碰撞圓柱的分段（以 yNorm 表示的區間）；每段半徑取該區間內所有岩環的最大半徑。 */
const BANDS: readonly [number, number][] = [
  [0.0, 0.25],
  [0.25, 0.45],
  [0.45, 0.65],
  [0.65, 0.82],
  [0.82, 1.0],
];

export function radialSegmentsFor(radius: number): number {
  return radius > 35 ? 18 : 13;
}

/**
 * 產生一座浮空山的岩體幾何（索引幾何，原點在山頂中心）。
 * 位移只改變頂點的水平位置，不改變高度，所以每一圈頂點仍落在剖面高度上。
 */
export function createIslandShape(radius: number, height: number, seed: number, radialSegments: number): LatheGeometry {
  const rng = createRng(seed + 17);
  const pts = PROFILE.map(([y, r]) => new Vector2(Math.max(0.001, r * radius), (y - 1) * height));
  const lathe = new LatheGeometry(pts, radialSegments);
  const phaseA = rng() * Math.PI * 2;
  const phaseB = rng() * Math.PI * 2;
  const lobes = 3 + Math.floor(rng() * 3);
  const pos = lathe.attributes.position as BufferAttribute;
  const v = new Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const yNorm = 1 + v.y / height;
    const r = Math.hypot(v.x, v.z);
    if (r < 0.01) continue;
    const theta = Math.atan2(v.z, v.x);
    // 不規則岩體：低頻凹凸 + 垂直稜線（柱狀節理感）
    const bulge =
      0.065 * Math.sin(theta * lobes + phaseA + yNorm * 2.2) +
      0.04 * Math.sin(theta * 9 + phaseB + yNorm * 6) +
      0.03 * Math.sin(yNorm * 17 + theta * 2 + phaseA);
    const topLock = yNorm > 0.995 ? 0.3 : 1; // 頂部邊緣保持平整
    const k = 1 + bulge * topLock;
    let x = v.x * k;
    let z = v.z * k;
    // 下段扭轉一點，避免像轉盤
    if (yNorm < 0.6) {
      const twist = (0.6 - yNorm) * 0.5 * Math.sin(phaseB);
      const c = Math.cos(twist);
      const s = Math.sin(twist);
      const tx = x * c - z * s;
      z = x * s + z * c;
      x = tx;
    }
    pos.setXYZ(i, x, v.y, z);
  }
  return lathe;
}

/**
 * 由實際岩體網格推導碰撞圓柱：每段的半徑 = 該段上下邊界與其中所有岩環頂點的最大水平半徑。
 * 任何三角面上的點，水平半徑不會超過它三個頂點的最大值，所以可見岩面必定在圓柱內。
 */
export function collidersFromShape(
  shape: LatheGeometry,
  x: number,
  z: number,
  yTop: number,
  height: number,
): Collider[] {
  const pos = shape.attributes.position as BufferAttribute;
  const ringMax = new Map<number, number>();
  for (let i = 0; i < pos.count; i++) {
    const yNorm = Math.round((1 + pos.getY(i) / height) * 1e4) / 1e4;
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    ringMax.set(yNorm, Math.max(ringMax.get(yNorm) ?? 0, r));
  }
  return BANDS.map(([lo, hi]) => {
    let radius = 0;
    for (const [y, r] of ringMax) if (y >= lo - 1e-6 && y <= hi + 1e-6) radius = Math.max(radius, r);
    return { x, z, y0: yTop - (1 - lo) * height, y1: yTop - (1 - hi) * height, radius };
  });
}

export function islandColliders(x: number, z: number, yTop: number, radius: number, height: number, seed: number): Collider[] {
  const shape = createIslandShape(radius, height, seed, radialSegmentsFor(radius));
  const colliders = collidersFromShape(shape, x, z, yTop, height);
  shape.dispose();
  return colliders;
}
