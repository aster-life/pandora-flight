import { Vector3 } from 'three';
import { COMBAT } from './config';
import { segmentBlocked, segmentPointDistance, type Collider } from './collision';
import type { Enemy } from './enemies';

/** 瞄準射線：通常是鏡頭位置與畫面正中央的方向，所以準心圈看到什麼就鎖定什麼。 */
export interface Aim {
  origin: Vector3;
  direction: Vector3;
}

const toEnemy = new Vector3();

/**
 * 寬容自動鎖定：在準心圈內、射程內（以玩家位置計）、沒被山擋住的敵機中，選離準心最近的一架。
 */
export function selectLock(
  enemies: readonly Enemy[],
  aim: Aim,
  player: Vector3,
  colliders: readonly Collider[],
  maxAngle: number = COMBAT.lockAngle,
  range: number = COMBAT.lockRange,
): Enemy | null {
  let best: Enemy | null = null;
  let bestAngle = maxAngle;
  for (const e of enemies) {
    if (!e.alive || e.position.distanceTo(player) > range) continue;
    const angle = toEnemy.subVectors(e.position, aim.origin).angleTo(aim.direction);
    if (angle > bestAngle) continue;
    if (segmentBlocked(player, e.position, colliders)) continue;
    best = e;
    bestAngle = angle;
  }
  return best;
}

export interface Arrow {
  id: number;
  position: Vector3;
  velocity: Vector3;
  life: number;
  /** 發射當下鎖定的敵機；沒鎖定就直飛 */
  target: Enemy | null;
}

export interface ArrowHit {
  arrow: Arrow;
  enemy: Enemy;
}

const desired = new Vector3();
const axis = new Vector3();
const prev = new Vector3();

/** 朝目標（含移動預判）轉向，每秒最多轉 turnRate 弧度。 */
function home(arrow: Arrow, turnRate: number, dt: number): void {
  const t = arrow.target;
  if (!t || !t.alive) return;
  const speed = arrow.velocity.length();
  const eta = arrow.position.distanceTo(t.position) / speed;
  desired.copy(t.position).addScaledVector(t.velocity, eta).sub(arrow.position);
  const angle = arrow.velocity.angleTo(desired);
  if (angle < 1e-5) return;
  axis.crossVectors(arrow.velocity, desired);
  if (axis.lengthSq() < 1e-9) axis.set(0, 1, 0);
  arrow.velocity.applyAxisAngle(axis.normalize(), Math.min(angle, turnRate * dt)).setLength(speed);
}

/** 納美能量箭：冷卻、導引、命中與撞山。 */
export class Quiver {
  readonly arrows: Arrow[] = [];
  private cooldown = 0;
  private nextId = 0;

  reset(): void {
    this.arrows.length = 0;
    this.cooldown = 0;
  }

  get ready(): boolean {
    return this.cooldown <= 0;
  }

  /** 冷卻中回傳 null。沒鎖定時飛向準心正中央。 */
  fire(muzzle: Vector3, aim: Aim, target: Enemy | null): Arrow | null {
    if (!this.ready) return null;
    this.cooldown = COMBAT.arrowCooldown;
    // 直飛的箭瞄準「準心方向、射程處」的那個點，抵銷鏡頭與騎士位置的視差
    const velocity = new Vector3().copy(aim.origin).addScaledVector(aim.direction, COMBAT.lockRange).sub(muzzle);
    if (target) {
      // 鎖定時先偏向目標一半，剩下交給飛行中的導引，看起來是弧線而不是瞬間轉彎
      velocity.normalize().add(desired.subVectors(target.position, muzzle).normalize());
    }
    velocity.setLength(COMBAT.arrowSpeed);
    const arrow: Arrow = { id: this.nextId++, position: muzzle.clone(), velocity, life: COMBAT.arrowLife, target };
    this.arrows.push(arrow);
    return arrow;
  }

  step(dt: number, enemies: readonly Enemy[], colliders: readonly Collider[]): { hits: ArrowHit[]; sparks: Vector3[] } {
    this.cooldown = Math.max(0, this.cooldown - dt);
    const hits: ArrowHit[] = [];
    const sparks: Vector3[] = [];
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i];
      home(a, COMBAT.arrowTurnRate, dt);
      prev.copy(a.position);
      a.position.addScaledVector(a.velocity, dt);
      a.life -= dt;
      const enemy = enemies.find((e) => e.alive && segmentPointDistance(prev, a.position, e.position) <= e.spec.radius + COMBAT.arrowRadius);
      if (enemy) hits.push({ arrow: a, enemy });
      else if (segmentBlocked(prev, a.position, colliders)) sparks.push(a.position.clone());
      else if (a.life > 0) continue;
      this.arrows.splice(i, 1);
    }
    return { hits, sparks };
  }
}

export interface Bolt {
  id: number;
  position: Vector3;
  velocity: Vector3;
  life: number;
}

const relPrev = new Vector3();
const relCurr = new Vector3();
const ORIGIN = new Vector3();

/** 敵方紅色能量彈：直線飛行、不導引，轉向就閃得掉；撞山會消失。 */
export class BoltField {
  readonly bolts: Bolt[] = [];
  private nextId = 0;

  reset(): void {
    this.bolts.length = 0;
  }

  fire(from: Vector3, direction: Vector3): Bolt {
    const bolt: Bolt = {
      id: this.nextId++,
      position: from.clone(),
      velocity: direction.clone().setLength(COMBAT.boltSpeed),
      life: COMBAT.boltLife,
    };
    this.bolts.push(bolt);
    return bolt;
  }

  /** 回傳這一步擊中玩家的能量彈位置（以兩者的相對移動判定，高速交會也不會漏判）。 */
  step(dt: number, playerPrev: Vector3, player: Vector3, playerRadius: number, colliders: readonly Collider[]): Vector3[] {
    const hits: Vector3[] = [];
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      relPrev.subVectors(b.position, playerPrev);
      prev.copy(b.position);
      b.position.addScaledVector(b.velocity, dt);
      relCurr.subVectors(b.position, player);
      b.life -= dt;
      if (segmentPointDistance(relPrev, relCurr, ORIGIN) <= playerRadius + COMBAT.boltRadius) hits.push(b.position.clone());
      else if (b.life > 0 && !segmentBlocked(prev, b.position, colliders)) continue;
      this.bolts.splice(i, 1);
    }
    return hits;
  }
}
