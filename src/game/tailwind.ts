import { CatmullRomCurve3, Vector3 } from 'three';
import { TAILWIND, TREE, WORLD } from './config';
import { segmentPointDistance, signedDistance, type Collider } from './collision';

export interface TailwindStream {
  /** 氣流中心線；流動方向由頭到尾，都是朝聖樹流 */
  curve: CatmullRomCurve3;
  /** 沿中心線等距取樣的點，判定用 */
  samples: Vector3[];
}

/** 取樣間距（公尺）：遠小於氣流半徑，判定範圍才會是平滑的管子 */
const SAMPLE_GAP = 5;

/** 從外圍浮空山之間往內旋、最後貼著聖樹空域繞行的弧線。角度以航域中心起算（弧度）。 */
function spiral(bearing: number, sweep: number, outer: number, yOuter: number): CatmullRomCurve3 {
  const inner = 108;
  const yInner = TREE.islandTop + 34;
  const points = Array.from({ length: 6 }, (_, i) => {
    const t = i / 5;
    // 前段主要往內飛，後段主要繞著聖樹飛
    const r = outer + (inner - outer) * (1 - (1 - t) ** 1.7);
    const a = bearing + sweep * t ** 1.5;
    return new Vector3(WORLD.centerX + Math.cos(a) * r, yOuter + (yInner - yOuter) * t, WORLD.centerZ + Math.sin(a) * r);
  });
  return new CatmullRomCurve3(points, false, 'centripetal');
}

/** 三條氣流帶的理想位置，同方向繞著聖樹旋進，彼此不重疊；實際走法由 buildTailwinds 往旁邊微調，直到整條管子都不碰岩石 */
const SLOTS = [
  // 起點右前方，開局就看得到；順著飛會繞到聖樹右側
  { bearing: 80, sweep: -85, outer: 215, y: 122 },
  { bearing: 212, sweep: -85, outer: 265, y: 150 },
  { bearing: 322, sweep: -85, outer: 265, y: 140 },
] as const;

/** 佈置 3 條氣流帶，分布在聖樹的三個方位。結果固定，每次開局都一樣。 */
export function buildTailwinds(colliders: readonly Collider[]): TailwindStream[] {
  const deg = Math.PI / 180;
  const need = TAILWIND.radius + TAILWIND.clearance;
  return SLOTS.map((slot) => {
    for (const lift of [0, 15, -15, 30]) {
      for (const turn of [0, 5, -5, 10, -10, 15, -15, 20, -20, 25, -25]) {
        const curve = spiral((slot.bearing + turn) * deg, slot.sweep * deg, slot.outer, slot.y + lift);
        const samples = curve.getSpacedPoints(Math.ceil(curve.getLength() / SAMPLE_GAP));
        if (samples.every((p) => colliders.every((c) => signedDistance(c, p) >= need))) return { curve, samples };
      }
    }
    throw new Error(`方位 ${slot.bearing} 度附近找不到不碰岩石的氣流帶路線`);
  });
}

/** 玩家與氣流帶的互動：在不在裡面、這次進入要不要回補能量。 */
export class TailwindField {
  /** 目前在第幾條氣流裡；-1 = 不在 */
  inside = -1;
  private readonly cooldown: number[];

  constructor(readonly streams: readonly TailwindStream[]) {
    this.cooldown = streams.map(() => 0);
  }

  reset(): void {
    this.inside = -1;
    this.cooldown.fill(0);
  }

  /** 以這一步的移動線段判定。剛飛進某一條、而且冷卻已過時回傳它的索引，否則回傳 -1。 */
  step(dt: number, prev: Vector3, curr: Vector3): number {
    for (let i = 0; i < this.cooldown.length; i++) if (i !== this.inside) this.cooldown[i] = Math.max(0, this.cooldown[i] - dt);
    const now = this.streams.findIndex((s) => s.samples.some((p) => segmentPointDistance(prev, curr, p) <= TAILWIND.radius));
    const entered = now >= 0 && now !== this.inside && this.cooldown[now] === 0;
    this.inside = now;
    if (!entered) return -1;
    this.cooldown[now] = TAILWIND.cooldown;
    return now;
  }
}
