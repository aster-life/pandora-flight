import { Vector3 } from 'three';

/**
 * 垂直圓柱碰撞體：中心軸 (x, z)，從 y0 到 y1，半徑 radius，上下為平面。
 * 每座浮空山由數段圓柱疊成，半徑直接取自實際岩體網格（見 islandShape.ts），
 * 保證看得到的岩面一定被碰撞體包住。
 */
export interface Collider {
  x: number;
  z: number;
  y0: number;
  y1: number;
  radius: number;
}

export interface CollisionHit {
  /** 推離方向（單位向量） */
  normal: Vector3;
  /** 推離前的穿入深度（含玩家半徑） */
  depth: number;
}

/** 點到圓柱表面的有號距離（負值代表在內部）。 */
export function signedDistance(c: Collider, p: Vector3): number {
  const dr = Math.hypot(p.x - c.x, p.z - c.z) - c.radius;
  const dy = Math.max(c.y0 - p.y, p.y - c.y1);
  if (dr <= 0 && dy <= 0) return Math.max(dr, dy);
  return Math.hypot(Math.max(dr, 0), Math.max(dy, 0));
}

/** 兩根垂直圓柱表面之間的最短距離（負值代表重疊）。 */
export function colliderGap(a: Collider, b: Collider): number {
  const h = Math.hypot(a.x - b.x, a.z - b.z) - a.radius - b.radius;
  const v = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1);
  if (v <= 0) return h; // 高度重疊：只看水平距離
  if (h <= 0) return v; // 上下錯開
  return Math.hypot(h, v);
}

function insideAny(colliders: readonly Collider[], x: number, y: number, z: number, except: Collider): boolean {
  for (const o of colliders) {
    if (o === except) continue;
    if (y >= o.y0 && y <= o.y1 && Math.hypot(x - o.x, z - o.z) < o.radius) return true;
  }
  return false;
}

/**
 * 求把點推到距圓柱表面 `clearance` 以外的最短推離：回傳法線與需要的推離量，不需要則回傳 null。
 * 同一座山的圓柱上下相疊，交界面是「內部面」不是岩壁：若頂／底面外側緊鄰另一顆圓柱，
 * 就不能從那一面推出去（否則會在兩顆圓柱之間來回彈），只能往側面推。
 */
function pushOut(
  c: Collider,
  p: Vector3,
  clearance: number,
  outNormal: Vector3,
  colliders: readonly Collider[],
): number | null {
  const dx = p.x - c.x;
  const dz = p.z - c.z;
  const rh = Math.hypot(dx, dz);
  const dr = rh - c.radius;
  const dy = Math.max(c.y0 - p.y, p.y - c.y1);
  const above = p.y > (c.y0 + c.y1) / 2;
  const hx = rh > 1e-6 ? dx / rh : 1;
  const hz = rh > 1e-6 ? dz / rh : 0;

  if (dr <= 0 && dy <= 0) {
    // 在內部：取最淺的出口（側面、頂面或底面）
    const side = -dr;
    const eps = 1e-3;
    const top = insideAny(colliders, p.x, c.y1 + eps, p.z, c) ? Infinity : c.y1 - p.y;
    const bottom = insideAny(colliders, p.x, c.y0 - eps, p.z, c) ? Infinity : p.y - c.y0;
    if (side <= top && side <= bottom) {
      outNormal.set(hx, 0, hz);
      return side + clearance;
    }
    if (top <= bottom) {
      outNormal.set(0, 1, 0);
      return top + clearance;
    }
    outNormal.set(0, -1, 0);
    return bottom + clearance;
  }

  if (dr > 0 && dy > 0) {
    // 角落區：最近點在圓柱邊緣
    const d = Math.hypot(dr, dy);
    if (d >= clearance) return null;
    outNormal.set(hx * dr, (above ? 1 : -1) * dy, hz * dr).divideScalar(d);
    return clearance - d;
  }
  if (dr > 0) {
    if (dr >= clearance) return null;
    outNormal.set(hx, 0, hz);
    return clearance - dr;
  }
  if (dy >= clearance) return null;
  outNormal.set(0, above ? 1 : -1, 0);
  return clearance - dy;
}

/**
 * 把位置推出所有碰撞體，並把速度中「朝向岩壁」的分量去掉（沿壁滑移）。
 * - 位置一定被推到表面外 `playerRadius + skin`，保證不會卡在石頭內。
 * - 正面直撞（滑移分量幾乎為 0）時，改沿水平切線方向滑開，避免停在原地。
 * 回傳最後一次命中的資訊；沒碰到則為 null。
 */
export function resolveCollisions(
  position: Vector3,
  velocity: Vector3,
  colliders: readonly Collider[],
  playerRadius: number,
  skin = 0.05,
): CollisionHit | null {
  let hit: CollisionHit | null = null;
  const n = new Vector3();
  // 多次迭代處理疊在一起的圓柱或夾角
  for (let iter = 0; iter < 6; iter++) {
    let pushed = false;
    for (const c of colliders) {
      const amount = pushOut(c, position, playerRadius, n, colliders);
      if (amount === null) continue;
      position.addScaledVector(n, amount + skin);
      const vn = velocity.dot(n);
      if (vn < 0) velocity.addScaledVector(n, -vn);
      hit = { normal: n.clone(), depth: amount };
      pushed = true;
    }
    if (!pushed) break;
  }

  if (hit) {
    const speed = velocity.length();
    if (speed < 1e-3) {
      const tangent = new Vector3(0, 1, 0).cross(hit.normal);
      if (tangent.lengthSq() < 1e-6) tangent.set(1, 0, 0);
      velocity.copy(tangent.normalize());
    }
  }
  return hit;
}

/** 位置是否在任何碰撞體內（含玩家半徑）。測試與除錯用。 */
export function isPenetrating(position: Vector3, colliders: readonly Collider[], playerRadius: number): boolean {
  return colliders.some((c) => signedDistance(c, position) < playerRadius - 1e-3);
}

/**
 * 線段 a→b 是否穿過任何碰撞體（各自加大 inflate 公尺）。給鎖定視線、能量彈、箭矢撞山判定用。
 * 先把線段裁到圓柱的高度區間，再看裁切後的水平線段是否進入圓內。
 */
export function segmentBlocked(a: Vector3, b: Vector3, colliders: readonly Collider[], inflate = 0): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const hh = dx * dx + dz * dz;
  for (const c of colliders) {
    const y0 = c.y0 - inflate;
    const y1 = c.y1 + inflate;
    let t0 = 0;
    let t1 = 1;
    if (Math.abs(dy) < 1e-9) {
      if (a.y < y0 || a.y > y1) continue;
    } else {
      const ta = (y0 - a.y) / dy;
      const tb = (y1 - a.y) / dy;
      t0 = Math.max(0, Math.min(ta, tb));
      t1 = Math.min(1, Math.max(ta, tb));
      if (t0 > t1) continue;
    }
    // 裁切後線段上離圓柱中心軸最近的點
    const t = hh < 1e-9 ? t0 : Math.max(t0, Math.min(t1, ((c.x - a.x) * dx + (c.z - a.z) * dz) / hh));
    if (Math.hypot(a.x + dx * t - c.x, a.z + dz * t - c.z) < c.radius + inflate) return true;
  }
  return false;
}

const ab = new Vector3();
const ap = new Vector3();
const closest = new Vector3();

/** 點到線段的最短距離：高速移動的物體用「這一步的移動線段」判定，不會跳過目標。 */
export function segmentPointDistance(a: Vector3, b: Vector3, p: Vector3): number {
  ab.subVectors(b, a);
  const lenSq = ab.lengthSq();
  if (lenSq < 1e-9) return a.distanceTo(p);
  const t = Math.min(1, Math.max(0, ap.subVectors(p, a).dot(ab) / lenSq));
  closest.copy(a).addScaledVector(ab, t);
  return closest.distanceTo(p);
}
