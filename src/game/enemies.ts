import { Vector3 } from 'three';
import { COMBAT, ENEMIES, TREE, WAVES, type EnemyKind, type EnemySpec } from './config';
import { resolveCollisions, segmentBlocked, signedDistance, type Collider } from './collision';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, enemySpec, type Difficulty } from './difficulty';
import { wrapAngle, yawFromDirection } from './flight';
import type { Level, TreeSpec } from './level';
import { createRng, range } from './rng';

/** 敵機離岩面至少保持的距離（硬保證，避山轉向失敗時由碰撞推離補上） */
export const ENEMY_SKIN = 1;
/** 開始轉向避山的距離 */
const AVOID_MARGIN = 11;

/** 第 2、3 波各架的進場方位：相對於「玩家在聖樹的哪一側」（弧度，π = 聖樹正對面） */
const ENTRY_OFFSETS: readonly (readonly number[])[] = [
  [1.3, -1.35, 2.9],
  [Math.PI, 1.15, -1.15, 2.3],
];

/** 一次攻擊的結果：打在護罩上、打破護罩、傷到機身、擊毀；none = 早就被擊毀 */
export type DamageResult = 'none' | 'shield' | 'shieldBreak' | 'body' | 'down';

export class Enemy {
  hp: number;
  /** 防護罩剩餘點數 */
  shield: number;
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  yaw = 0;
  /** 機身傾斜（呈現用） */
  bank = 0;
  pitch = 0;
  /** 盤旋參數 */
  orbitAngle = 0;
  orbitDir: 1 | -1 = 1;
  orbitRadius = 0;
  orbitHeight = 0;
  /** 多久後換一次盤旋高度與方向 */
  shuffleIn = 0;
  /** 雷射蓄力 0..1；到 1 才會造成傷害 */
  laserHeat = 0;
  /** 能量彈預警 0..1；0 = 沒在瞄準玩家 */
  charge = 0;
  boltIn = 0;
  /** 剛被打中的時間，給閃白用 */
  sinceHit = 99;
  /** 衝刺撞擊後，多久內不會被同一次衝刺重複計算 */
  ramCooldown = 0;

  constructor(
    readonly id: number,
    readonly kind: EnemyKind,
    readonly spec: EnemySpec = ENEMIES[kind],
  ) {
    this.hp = spec.hp;
    this.shield = spec.shield;
  }

  get alive(): boolean {
    return this.hp > 0;
  }

  /** 看得出受了重傷：護罩被打破，或血量剩一半以下 */
  get damaged(): boolean {
    return this.shield <= 0 && (this.spec.shield > 0 || this.hp <= this.spec.hp / 2);
  }

  /** 正在用雷射攻擊聖樹 */
  get attackingTree(): boolean {
    return this.alive && this.laserHeat >= 1;
  }

  /** 機頭砲口位置 */
  muzzle(out = new Vector3()): Vector3 {
    const r = this.spec.radius * 0.95;
    return out.set(this.position.x - Math.sin(this.yaw) * r, this.position.y - this.spec.radius * 0.28, this.position.z - Math.cos(this.yaw) * r);
  }
}

export interface SquadTarget {
  position: Vector3;
  velocity: Vector3;
}

export interface SquadStep {
  /** 這一步對聖樹造成的雷射傷害 */
  treeDamage: number;
  /** 開始蓄力瞄準玩家的敵機 */
  charging: Enemy[];
  /** 發射的能量彈（起點與方向） */
  shots: { enemy: Enemy; from: Vector3; direction: Vector3 }[];
}

const goal = new Vector3();
const want = new Vector3();
const push = new Vector3();
const dir = new Vector3();
const probe = new Vector3();
const lateral = new Vector3();
const aimAt = new Vector3();

/** 前方有山時，沿山壁切線方向偏轉（多個取樣點，越近權重越高）。 */
function avoidance(e: Enemy, colliders: readonly Collider[], out: Vector3): Vector3 {
  out.set(0, 0, 0);
  dir.copy(e.velocity);
  if (dir.lengthSq() < 1e-6) return out;
  dir.normalize();
  const look = Math.max(26, e.spec.speed * 1.7) + e.spec.radius;
  const keep = e.spec.radius + AVOID_MARGIN;
  for (const c of colliders) {
    if (Math.hypot(c.x - e.position.x, c.z - e.position.z) > c.radius + look + keep) continue;
    for (const t of [0.15, 0.45, 0.75, 1]) {
      probe.copy(e.position).addScaledVector(dir, look * t);
      const gap = signedDistance(c, probe) - keep;
      if (gap >= 0) continue;
      const weight = (1.15 - t * 0.6) * Math.min(1, -gap / AVOID_MARGIN);
      lateral.set(probe.x - c.x, 0, probe.z - c.z);
      lateral.addScaledVector(dir, -lateral.dot(dir));
      // 正對著山軸飛：左右都一樣，固定選一側，避免原地猶豫
      if (lateral.lengthSq() < 1) lateral.set(-dir.z, 0, dir.x);
      out.addScaledVector(lateral.normalize(), weight);
      // 快到山頂或山底時，順勢從上／下方越過
      if (probe.y > c.y1 - 14) out.y += weight;
      else if (probe.y < c.y0 + 14) out.y -= weight;
    }
  }
  return out;
}

/** 一整隊敵機：生成、盤旋、避山、雷射攻樹、對玩家射擊。 */
export class EnemySquad {
  readonly enemies: Enemy[] = [];
  private rng = createRng(1);
  private nextId = 0;
  private squadGap = 0;
  private difficulty: Difficulty = DIFFICULTIES[DEFAULT_DIFFICULTY];

  constructor(
    private readonly level: Level,
    private readonly seed = 77,
  ) {
    this.reset();
  }

  get alive(): Enemy[] {
    return this.enemies.filter((e) => e.alive);
  }

  /** 清空敵機；之後生成的敵機都套用這個難度 */
  reset(difficulty: Difficulty = this.difficulty): void {
    this.difficulty = difficulty;
    this.enemies.length = 0;
    this.rng = createRng(this.seed);
    this.nextId = 0;
    this.squadGap = 0;
  }

  /**
   * 生成第 index 波（0 起算），回傳新敵機。
   * 第 1 波固定在起點正前方；之後依玩家目前方位，從側翼與聖樹另一側進場，把戰鬥拉到聖樹周圍。
   */
  spawnWave(index: number, player: Vector3 = this.level.start.position): Enemy[] {
    const kinds = WAVES[index] ?? [];
    const spawned = kinds.map((kind, i) => {
      const e = new Enemy(this.nextId++, kind, enemySpec(kind, this.difficulty));
      e.position.copy(this.spawnPosition(index, i, player));
      const { base } = this.level.tree;
      e.orbitAngle = Math.atan2(e.position.z - base.z, e.position.x - base.x);
      e.orbitDir = i % 2 ? -1 : 1;
      this.shuffle(e, false);
      dir.subVectors(this.level.tree.crown, e.position).setY(0).normalize();
      e.velocity.copy(dir).multiplyScalar(e.spec.speed);
      e.yaw = yawFromDirection(dir.x, dir.z);
      // 每架錯開第一次射擊
      e.boltIn = e.spec.boltInterval * (0.55 + 0.3 * i);
      return e;
    });
    this.enemies.push(...spawned);
    return spawned;
  }

  private spawnPosition(wave: number, i: number, player: Vector3): Vector3 {
    if (wave === 0) return this.level.scoutSpawns[i % this.level.scoutSpawns.length];
    const { base } = this.level.tree;
    const bearing = Math.atan2(player.z - base.z, player.x - base.x);
    const offsets = ENTRY_OFFSETS[(wave - 1) % ENTRY_OFFSETS.length];
    const angle = bearing + offsets[i % offsets.length];
    let best = this.level.spawnPoints[0];
    let bestDiff = Infinity;
    for (const p of this.level.spawnPoints) {
      const diff = Math.abs(wrapAngle(Math.atan2(p.z - base.z, p.x - base.x) - angle));
      if (diff < bestDiff) {
        bestDiff = diff;
        best = p;
      }
    }
    return best;
  }

  /** 換一組盤旋半徑／高度；turn 為 true 時有機會掉頭 */
  private shuffle(e: Enemy, turn: boolean): void {
    e.orbitRadius = range(this.rng, e.spec.orbitRadius[0], e.spec.orbitRadius[1]);
    e.orbitHeight = TREE.islandTop + range(this.rng, e.spec.orbitHeight[0], e.spec.orbitHeight[1]);
    const { evasion } = this.difficulty;
    e.shuffleIn = range(this.rng, 4, 8) / evasion;
    if (turn && this.rng() < Math.min(0.75, 0.4 * evasion)) e.orbitDir = e.orbitDir === 1 ? -1 : 1;
  }

  /** 先扣護罩、再扣血；打破護罩的那一擊不會傷到機身。中彈的敵機會立刻變換路線閃避。 */
  damage(e: Enemy, amount: number): DamageResult {
    if (!e.alive) return 'none';
    e.sinceHit = 0;
    let result: DamageResult;
    if (e.shield > 0) {
      e.shield = Math.max(0, e.shield - amount);
      result = e.shield > 0 ? 'shield' : 'shieldBreak';
    } else {
      e.hp = Math.max(0, e.hp - amount);
      result = e.alive ? 'body' : 'down';
    }
    if (e.alive) this.shuffle(e, true);
    return result;
  }

  step(dt: number, player: SquadTarget | null): SquadStep {
    const { tree, colliders } = this.level;
    const result: SquadStep = { treeDamage: 0, charging: [], shots: [] };
    this.squadGap = Math.max(0, this.squadGap - dt);
    const alive = this.alive;
    for (const e of alive) {
      e.sinceHit += dt;
      e.ramCooldown = Math.max(0, e.ramCooldown - dt);
      this.move(e, alive, tree, colliders, dt);
      this.attackTree(e, tree, dt, result);
      this.attackPlayer(e, player, colliders, dt, result);
    }
    return result;
  }

  private move(e: Enemy, squad: readonly Enemy[], tree: TreeSpec, colliders: readonly Collider[], dt: number): void {
    e.shuffleIn -= dt;
    if (e.shuffleIn <= 0) this.shuffle(e, true);
    const rx = e.position.x - tree.base.x;
    const rz = e.position.z - tree.base.z;
    const r = Math.hypot(rx, rz);
    const { speed, accel } = e.spec;
    // 進場時加速趕到戰場，進入盤旋區後放慢（偵察機全程慢速，讓玩家熱身）
    const cruise = e.kind !== 'scout' && r > 150 ? speed * 1.6 : speed;
    if (r < e.orbitRadius + 45) {
      // 已在盤旋區：目標點永遠在前方約 0.4 弧度
      e.orbitAngle = Math.atan2(rz, rx) + e.orbitDir * 0.4;
    }
    goal.set(tree.base.x + Math.cos(e.orbitAngle) * e.orbitRadius, e.orbitHeight, tree.base.z + Math.sin(e.orbitAngle) * e.orbitRadius);
    want.subVectors(goal, e.position).setLength(cruise);

    // 隊友間距
    for (const o of squad) {
      if (o === e) continue;
      const keep = e.spec.radius + o.spec.radius + 14;
      const d = e.position.distanceTo(o.position);
      if (d >= keep) continue;
      push.subVectors(e.position, o.position);
      if (d < 1e-3) push.set(e.id % 2 ? 1 : -1, 0, 0);
      want.addScaledVector(push.normalize(), cruise * 1.4 * (1 - d / keep));
    }

    avoidance(e, colliders, push);
    want.addScaledVector(push, cruise * 1.8).clampLength(speed * 0.5, cruise);

    push.subVectors(want, e.velocity).clampLength(0, accel * dt);
    e.velocity.add(push);
    e.position.addScaledVector(e.velocity, dt);
    // 機身真的碰在一起時硬性分開（上面的間距只是轉向意願，迎面交錯時不夠快）
    for (const o of squad) {
      if (o === e) continue;
      const overlap = e.spec.radius + o.spec.radius + 0.5 - e.position.distanceTo(o.position);
      if (overlap <= 0) continue;
      push.subVectors(e.position, o.position);
      if (push.lengthSq() < 1e-6) push.set(0, 1, 0);
      e.position.addScaledVector(push.normalize(), overlap);
    }
    resolveCollisions(e.position, e.velocity, colliders, e.spec.radius + ENEMY_SKIN);

    // 機頭：攻擊聖樹時朝向聖樹，其餘朝飛行方向
    const facing = e.laserHeat > 0 ? dir.subVectors(tree.crown, e.position) : dir.copy(e.velocity);
    if (Math.hypot(facing.x, facing.z) > 0.5) {
      const diff = wrapAngle(yawFromDirection(facing.x, facing.z) - e.yaw);
      const turn = Math.max(-2.4 * dt, Math.min(2.4 * dt, diff));
      e.yaw = wrapAngle(e.yaw + turn);
    }
    // 往側向移動時機身跟著傾斜
    const sideSpeed = e.velocity.x * Math.cos(e.yaw) - e.velocity.z * Math.sin(e.yaw);
    const forwardSpeed = -e.velocity.x * Math.sin(e.yaw) - e.velocity.z * Math.cos(e.yaw);
    const k = 1 - Math.exp(-3 * dt);
    e.bank += ((-sideSpeed / speed) * 0.35 - e.bank) * k;
    e.pitch += ((-forwardSpeed / speed) * 0.16 - e.pitch) * k;
  }

  private attackTree(e: Enemy, tree: TreeSpec, dt: number, result: SquadStep): void {
    if (e.spec.laserDps <= 0) return;
    const inRange = e.position.distanceTo(tree.crown) <= COMBAT.laserRange;
    if (!inRange) {
      e.laserHeat = 0;
      return;
    }
    e.laserHeat = Math.min(1, e.laserHeat + dt / COMBAT.laserWarmup);
    if (e.laserHeat >= 1) result.treeDamage += e.spec.laserDps * dt;
  }

  private attackPlayer(e: Enemy, player: SquadTarget | null, colliders: readonly Collider[], dt: number, result: SquadStep): void {
    if (e.spec.boltInterval <= 0) return;
    e.boltIn = Math.max(0, e.boltIn - dt);
    if (!player) {
      e.charge = 0;
      return;
    }
    const distance = e.position.distanceTo(player.position);
    const canSee = distance <= COMBAT.boltRange && distance >= COMBAT.boltMinRange && !segmentBlocked(e.position, player.position, colliders);
    if (e.charge === 0) {
      if (e.boltIn > 0 || this.squadGap > 0 || !canSee) return;
      // 全隊輪流開火：同一時間只有一架在瞄準，玩家看得出是誰要射
      this.squadGap = COMBAT.boltSquadGap * this.difficulty.fireInterval;
      result.charging.push(e);
    }
    e.charge = Math.min(1, e.charge + dt / COMBAT.boltTelegraph);
    if (e.charge < 1) return;
    e.charge = 0;
    e.boltIn = e.spec.boltInterval * range(this.rng, 0.85, 1.25);
    if (!canSee) return;
    // 瞄準玩家的預計位置：一直直飛會被打中，轉向或衝刺就能閃開
    const from = e.muzzle();
    const eta = distance / COMBAT.boltSpeed;
    aimAt.copy(player.position).addScaledVector(player.velocity, eta).sub(from).normalize();
    for (let i = 0; i < e.spec.boltCount; i++) {
      const fan = (i - (e.spec.boltCount - 1) / 2) * COMBAT.boltFan;
      const direction = aimAt.clone();
      direction.x = aimAt.x * Math.cos(fan) - aimAt.z * Math.sin(fan);
      direction.z = aimAt.x * Math.sin(fan) + aimAt.z * Math.cos(fan);
      result.shots.push({ enemy: e, from: from.clone(), direction });
    }
  }
}
