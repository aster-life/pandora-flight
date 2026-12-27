import { CatmullRomCurve3, Vector3 } from 'three';
import { FLIGHT, SUPPLY, TREE, WORLD } from './config';
import { colliderGap, signedDistance, type Collider } from './collision';
import { islandColliders } from './islandShape';
import { yawFromDirection, type StartPose } from './flight';
import { createRng, range } from './rng';
import { buildTailwinds, type TailwindStream } from './tailwind';

export interface IslandSpec {
  x: number;
  z: number;
  /** 山頂平台高度 */
  yTop: number;
  /** 基準水平半徑（岩面另有約 ±13.5% 的不規則起伏；碰撞體依實際網格推導） */
  radius: number;
  /** 山體總高（頂到底部尖端） */
  height: number;
  seed: number;
  landmark: boolean;
  waterfall: boolean;
  /** 聖樹所在的主島：頂部只留矮小發光植物，不長樹 */
  sacred: boolean;
  colliders: Collider[];
}

export interface TreeSpec {
  /** 樹根（主島頂部中心） */
  base: Vector3;
  /** 護盾光罩球心，也是敵機雷射瞄準的位置 */
  crown: Vector3;
  shieldRadius: number;
  /** 樹幹碰撞體（已包含在 level.colliders 內） */
  trunk: Collider;
}

export interface Level {
  start: StartPose;
  tree: TreeSpec;
  /** 環繞聖樹的封閉巡航路線：預覽滑翔、聖樹種子與雲層淨空用 */
  route: CatmullRomCurve3;
  /** 補給光點位置 */
  supplies: Vector3[];
  /** 順風氣流帶 */
  tailwinds: TailwindStream[];
  /** 第 1 波偵察機：就在起點正前方，開局立刻能鎖定 */
  scoutSpawns: Vector3[];
  /** 後續波次的進場點：到盤旋區的直線上沒有山 */
  spawnPoints: Vector3[];
  islands: IslandSpec[];
  colliders: Collider[];
}

/** 聖樹周圍的空戰空域：其他浮空山的岩面離樹軸至少這麼遠 */
export const ARENA_RADIUS = 132;
/** 起點通往聖樹的走廊與巡航路線兩側淨空 */
export const ROUTE_CLEARANCE = 24;
/** 浮空山彼此最小間距：玩家一定擠得過去，不會被夾死 */
export const ISLAND_GAP = FLIGHT.playerRadius * 2 + 6;
/** 敵機進場直線的淨空（大於最大敵機半徑） */
export const SPAWN_CLEARANCE = 18;

const START: readonly [number, number, number] = [20, 118, 330];
const SPAWN_DISTANCE = 270;

export function clearance(p: Vector3, colliders: readonly Collider[]): number {
  let d = Infinity;
  for (const c of colliders) d = Math.min(d, signedDistance(c, p));
  return d;
}

function makeIsland(x: number, z: number, yTop: number, radius: number, height: number, seed: number, kind: 'landmark' | 'sacred' | 'normal'): IslandSpec {
  return {
    x,
    z,
    yTop,
    radius,
    height,
    seed,
    landmark: kind === 'landmark',
    sacred: kind === 'sacred',
    waterfall: false,
    colliders: islandColliders(x, z, yTop, radius, height, seed),
  };
}

export function buildLevel(seed = 20261225): Level {
  const rng = createRng(seed);
  const cx = WORLD.centerX;
  const cz = WORLD.centerZ;
  const ring = (angle: number, radius: number, y: number) => new Vector3(cx + Math.cos(angle) * radius, y, cz + Math.sin(angle) * radius);

  // --- 靈魂聖樹與主島 ---
  const base = new Vector3(cx, TREE.islandTop, cz);
  const trunk: Collider = { x: cx, z: cz, y0: TREE.islandTop - 2, y1: TREE.islandTop + TREE.trunkHeight, radius: TREE.trunkRadius };
  const tree: TreeSpec = {
    base,
    crown: base.clone().add(new Vector3(0, TREE.shieldCenterHeight, 0)),
    shieldRadius: TREE.shieldRadius,
    trunk,
  };
  const islands: IslandSpec[] = [makeIsland(cx, cz, TREE.islandTop, TREE.islandRadius, TREE.islandHeight, 7, 'sacred')];

  // --- 起點：正對聖樹 ---
  const startPos = new Vector3(...START);
  const start: StartPose = { position: startPos, yaw: yawFromDirection(cx - startPos.x, cz - startPos.z) };
  const corridor: Vector3[] = [];
  for (let i = 0; i <= 40; i++) corridor.push(startPos.clone().lerp(ring(Math.PI / 2, 70, TREE.islandTop + 30), i / 40));

  // --- 環繞聖樹的巡航路線 ---
  const loop: Vector3[] = [];
  for (let i = 0; i < 10; i++) {
    loop.push(ring((i / 10) * Math.PI * 2, 92 + 10 * Math.sin(i * 2.1), 118 + 26 * Math.sin(i * 1.3)));
  }
  const route = new CatmullRomCurve3(loop, true, 'centripetal');
  const keepClear = [...route.getSpacedPoints(200), ...corridor];

  // --- 浮空山 ---
  const fits = (spec: IslandSpec): boolean => {
    for (const c of spec.colliders) {
      if (Math.hypot(c.x - cx, c.z - cz) - c.radius < ARENA_RADIUS) return false;
      for (const p of keepClear) if (signedDistance(c, p) < ROUTE_CLEARANCE) return false;
      if (signedDistance(c, startPos) < ROUTE_CLEARANCE + 10) return false;
      for (const other of islands) for (const oc of other.colliders) if (colliderGap(c, oc) < ISLAND_GAP) return false;
    }
    return true;
  };

  // 1) 地標山：圍在空戰空域外緣，讓戰場像一座被浮空山環抱的競技場
  const LANDMARKS = 10;
  for (let i = 0; i < LANDMARKS; i++) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const r = range(rng, 19, 32);
      const angle = ((i + range(rng, 0.15, 0.85)) / LANDMARKS) * Math.PI * 2;
      const at = ring(angle, ARENA_RADIUS + r * 1.16 + range(rng, 2, 26) + attempt * 5, range(rng, 92, 168));
      const spec = makeIsland(at.x, at.z, at.y, r, range(rng, 2.6, 3.6) * r, i * 10 + 3, 'landmark');
      if (fits(spec)) {
        islands.push(spec);
        break;
      }
    }
  }

  // 2) 外圍浮空山群：先放幾座巨岩，再補中小型岩
  const place = (count: number, rMin: number, rMax: number, yMin: number, yMax: number, hMin: number, hMax: number) => {
    let placed = 0;
    for (let attempt = 0; attempt < count * 40 && placed < count; attempt++) {
      const r = range(rng, rMin, rMax);
      const x = range(rng, -380, 440);
      const z = range(rng, -440, 440);
      const yTop = range(rng, yMin, yMax);
      const h = range(rng, hMin, hMax) * r;
      const spec = makeIsland(x, z, yTop, r, h, Math.floor(rng() * 1e6), 'normal');
      if (fits(spec)) {
        islands.push(spec);
        placed++;
      }
    }
  };
  place(5, 42, 58, 150, 240, 2.2, 3.2);
  place(20, 12, 32, 50, 210, 1.9, 3.4);

  // 主島與最大的幾座山附瀑布
  islands
    .filter((s) => s.radius >= 22)
    .sort((a, b) => Number(b.sacred) - Number(a.sacred) || b.radius - a.radius)
    .slice(0, 8)
    .forEach((s) => (s.waterfall = true));

  const colliders = [...islands.flatMap((s) => s.colliders), trunk];

  // --- 敵機進場點：每 15 度找一個，到盤旋區的直線必須淨空 ---
  const spawnPoints: Vector3[] = [];
  const p = new Vector3();
  for (let k = 0; k < 24; k++) {
    const angle = (k / 24) * Math.PI * 2;
    for (const y of [140, 165, 190, 120, 215, 240]) {
      const from = ring(angle, SPAWN_DISTANCE, y);
      const to = ring(angle, 96, TREE.islandTop + 36);
      let open = true;
      for (let i = 0; i <= 60 && open; i++) open = clearance(p.lerpVectors(from, to, i / 60), colliders) >= SPAWN_CLEARANCE;
      if (open) {
        spawnPoints.push(from);
        break;
      }
    }
  }

  // --- 第 1 波偵察機：起點前方 130／165 公尺，幾乎就在準心上 ---
  const toTree = new Vector3().subVectors(corridor[corridor.length - 1], startPos).normalize();
  const side = new Vector3(0, 1, 0).cross(toTree).normalize();
  const scoutSpawns = [
    startPos.clone().addScaledVector(toTree, 130).addScaledVector(side, 12).add(new Vector3(0, 4, 0)),
    startPos.clone().addScaledVector(toTree, 165).addScaledVector(side, -24).add(new Vector3(0, 10, 0)),
  ];

  // --- 補給光點：內圈在空戰空域裡，外圈散在浮空山之間 ---
  const supplies: Vector3[] = [];
  const inner = SUPPLY.count / 2;
  for (let i = 0; i < inner; i++) supplies.push(ring(((i + 0.5) / inner) * Math.PI * 2, 112, TREE.islandTop + (i % 2 ? 46 : 14)));
  for (let i = 0; i < SUPPLY.count - inner; i++) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const angle = ((i + range(rng, 0.1, 0.9)) / (SUPPLY.count - inner)) * Math.PI * 2;
      const at = ring(angle, range(rng, 165, 235), range(rng, 85, 175));
      if (clearance(at, colliders) < FLIGHT.playerRadius + 10) continue;
      supplies.push(at);
      break;
    }
  }

  return { start, tree, route, supplies, tailwinds: buildTailwinds(colliders), scoutSpawns, spawnPoints, islands, colliders };
}
