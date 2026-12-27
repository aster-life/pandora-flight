import { Vector3 } from 'three';
import { FLIGHT, TAILWIND, WORLD } from './config';
import { resolveCollisions, type Collider, type CollisionHit } from './collision';

export interface FlightInput {
  /** +1 爬升、-1 俯衝（已套用「反轉上下」設定） */
  pitch: number;
  /** +1 右轉、-1 左轉 */
  turn: number;
  boost: boolean;
}

/** 衝刺自動對準時，這個幅度以內當成沒有推桿：拇指按著搖桿很難剛好停在正中央 */
const IDLE = 0.25;
const idle = (axis: number) => Math.abs(axis) < IDLE;

export const NO_INPUT: FlightInput = { pitch: 0, turn: 0, boost: false };

export interface FlightStepResult {
  prev: Vector3;
  hit: CollisionHit | null;
  /** 0 = 在航域內；>0 代表超出 soft 邊界、正在自動回航（數值越大越接近 hard 邊界） */
  boundary: number;
}

export function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** yaw = 0 時面向 -Z；右轉 yaw 遞減。 */
export function forwardFromAngles(yaw: number, pitch: number, out = new Vector3()): Vector3 {
  const cp = Math.cos(pitch);
  return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
}

export function yawFromDirection(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

function approach(current: number, target: number, response: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-response * dt));
}

export interface StartPose {
  position: Vector3;
  yaw: number;
}

/**
 * 街機式飛行模型：
 * - 轉彎時自動傾斜（bank），放開方向鍵自動回正。
 * - 俯衝加速、爬升減速，速度會被阻尼拉回巡航速度。
 * - 衝刺消耗能量、停止後延遲自動回復；能量耗盡後需回到門檻才能再衝。
 * - 撞毀敵機與順風的爆發速度、被推開的位移另外疊加並逐步衰減。
 */
export class FlightModel {
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  /** 被撞開時的額外位移速度，平滑衰減到 0 */
  readonly knock = new Vector3();
  yaw = 0;
  pitch = 0;
  roll = 0;
  /** 不含爆發的基礎速度 */
  baseSpeed: number = FLIGHT.cruiseSpeed;
  burst = 0;
  /** 順風加速的剩餘秒數；期間速度維持在高檔，衝刺也不耗能量 */
  tailwind = 0;
  boostEnergy = 1;
  boostLocked = false;
  boosting = false;
  /** 振翅強度 0..1（給模型動畫與音效） */
  flapIntensity = 0.3;
  private sinceBoost = 10;

  constructor(private readonly start: StartPose) {
    this.reset();
  }

  get speed(): number {
    return Math.min(this.baseSpeed + this.burst, FLIGHT.burstMaxSpeed);
  }

  get speedKmh(): number {
    return this.speed * 3.6;
  }

  reset(): void {
    this.position.copy(this.start.position);
    this.yaw = this.start.yaw;
    this.pitch = 0;
    this.roll = 0;
    this.baseSpeed = FLIGHT.cruiseSpeed;
    this.burst = 0;
    this.tailwind = 0;
    this.knock.set(0, 0, 0);
    this.boostEnergy = 1;
    this.boostLocked = false;
    this.boosting = false;
    this.flapIntensity = 0.3;
    this.sinceBoost = 10;
    forwardFromAngles(this.yaw, this.pitch, this.velocity).multiplyScalar(this.speed);
  }

  /** 撞毀敵機後的爆發加速 */
  applyBurst(amount: number = FLIGHT.ramBurst): void {
    this.burst = Math.max(this.burst, amount);
  }

  /** 身在順風氣流裡：立刻加速，離開後再維持一小段時間 */
  rideTailwind(): void {
    this.tailwind = TAILWIND.seconds;
    this.applyBurst(TAILWIND.speed);
  }

  /** 被推開：不改變航向，位移會在約 1 秒內平滑消失 */
  applyKnock(impulse: Vector3): void {
    this.knock.copy(impulse);
  }

  /** 立刻補充衝刺能量，並解除耗盡鎖定 */
  addBoostEnergy(amount: number): void {
    this.boostEnergy = Math.min(1, this.boostEnergy + amount);
    if (this.boostEnergy >= FLIGHT.boostRestartThreshold) this.boostLocked = false;
  }

  /** 邊界狀態：0 = 航域內，(0,1] = 超出 soft 邊界的程度 */
  boundaryLevel(): number {
    const dx = this.position.x - WORLD.centerX;
    const dz = this.position.z - WORLD.centerZ;
    const r = Math.hypot(dx, dz);
    const horizontal = (r - WORLD.softRadius) / (WORLD.hardRadius - WORLD.softRadius);
    const low = (WORLD.softMinY - this.position.y) / (WORLD.softMinY - WORLD.hardMinY);
    const high = (this.position.y - WORLD.softMaxY) / (WORLD.hardMaxY - WORLD.softMaxY);
    const level = Math.max(horizontal, low, high);
    return level > 0 ? Math.min(1, level) : 0;
  }

  /** homing：衝刺時要自動對準的目標；只補玩家沒有按的方向，按了方向鍵就完全聽玩家的。 */
  step(input: FlightInput, dt: number, colliders: readonly Collider[], homing: Vector3 | null = null): FlightStepResult {
    const prev = this.position.clone();
    const turn = Math.max(-1, Math.min(1, input.turn));
    let pitchIn = Math.max(-1, Math.min(1, input.pitch));

    // --- 邊界輔助：柔和轉回航域中心、拉回安全高度 ---
    const dx = this.position.x - WORLD.centerX;
    const dz = this.position.z - WORLD.centerZ;
    const r = Math.hypot(dx, dz);
    const horizontal = Math.max(0, Math.min(1, (r - WORLD.softRadius) / (WORLD.hardRadius - WORLD.softRadius)));
    if (horizontal > 0) {
      const homeYaw = yawFromDirection(-dx, -dz);
      const diff = wrapAngle(homeYaw - this.yaw);
      const maxStep = WORLD.returnYawRate * (0.35 + 0.65 * horizontal) * dt;
      this.yaw += Math.max(-maxStep, Math.min(maxStep, diff));
    }
    if (this.position.y < WORLD.softMinY) pitchIn = Math.max(pitchIn, 0.6);
    if (this.position.y > WORLD.softMaxY) pitchIn = Math.min(pitchIn, -0.4);

    // --- 轉向與姿態 ---
    let pitchGoal = pitchIn * FLIGHT.maxPitch;
    if (homing && input.boost && !this.boostLocked) {
      const to = homing.clone().sub(this.position);
      if (idle(pitchIn)) pitchGoal = Math.max(-FLIGHT.maxPitch, Math.min(FLIGHT.maxPitch, Math.atan2(to.y, Math.hypot(to.x, to.z))));
      if (idle(turn)) {
        const maxStep = FLIGHT.yawRate * dt;
        this.yaw += Math.max(-maxStep, Math.min(maxStep, wrapAngle(yawFromDirection(to.x, to.z) - this.yaw)));
      }
    }
    this.yaw = wrapAngle(this.yaw - turn * FLIGHT.yawRate * dt);
    this.roll = approach(this.roll, -turn * FLIGHT.maxBank, FLIGHT.bankResponse, dt);
    this.pitch = approach(this.pitch, pitchGoal, FLIGHT.pitchResponse, dt);

    // --- 衝刺能量 ---
    if (this.boostLocked && this.boostEnergy >= FLIGHT.boostRestartThreshold) this.boostLocked = false;
    this.boosting = input.boost && !this.boostLocked && this.boostEnergy > 0;
    if (this.boosting) {
      if (this.tailwind <= 0) this.boostEnergy -= FLIGHT.boostDrain * dt;
      this.sinceBoost = 0;
      if (this.boostEnergy <= 0) {
        this.boostEnergy = 0;
        this.boostLocked = true;
        this.boosting = false;
      }
    } else {
      this.sinceBoost += dt;
      if (this.sinceBoost >= FLIGHT.boostRegenDelay) {
        this.boostEnergy = Math.min(1, this.boostEnergy + FLIGHT.boostRegen * dt);
      }
    }

    // --- 速度 ---
    let accel = -FLIGHT.gravity * Math.sin(this.pitch);
    if (this.boosting) accel += FLIGHT.boostAccel;
    this.baseSpeed += accel * dt;
    this.baseSpeed += (FLIGHT.cruiseSpeed - this.baseSpeed) * (1 - Math.exp(-FLIGHT.drag * dt));
    this.baseSpeed = Math.max(FLIGHT.minSpeed, Math.min(FLIGHT.maxSpeed, this.baseSpeed));
    if (this.tailwind > 0) this.tailwind = Math.max(0, this.tailwind - dt);
    else this.burst *= Math.exp(-FLIGHT.burstDecay * dt);
    if (this.burst < 0.01) this.burst = 0;

    // 振翅強度：衝刺最強、爬升次之、俯衝收翼滑翔
    const climb = Math.max(0, this.pitch / FLIGHT.maxPitch);
    const dive = Math.max(0, -this.pitch / FLIGHT.maxPitch);
    const targetFlap = this.boosting ? 1 : Math.max(0, Math.min(1, 0.3 + 0.6 * climb - 0.35 * dive));
    this.flapIntensity = approach(this.flapIntensity, targetFlap, 5, dt);

    // --- 積分 ---
    forwardFromAngles(this.yaw, this.pitch, this.velocity).multiplyScalar(this.speed);
    this.position.addScaledVector(this.velocity, dt).addScaledVector(this.knock, dt);
    this.knock.multiplyScalar(Math.exp(-FLIGHT.knockDecay * dt));
    if (this.knock.lengthSq() < 0.01) this.knock.set(0, 0, 0);

    // --- 硬邊界：超過即夾回 ---
    const ndx = this.position.x - WORLD.centerX;
    const ndz = this.position.z - WORLD.centerZ;
    const nr = Math.hypot(ndx, ndz);
    if (nr > WORLD.hardRadius) {
      const k = WORLD.hardRadius / nr;
      this.position.x = WORLD.centerX + ndx * k;
      this.position.z = WORLD.centerZ + ndz * k;
    }
    this.position.y = Math.max(WORLD.hardMinY, Math.min(WORLD.hardMaxY, this.position.y));

    // --- 岩石碰撞：推離 + 沿壁滑移，並把航向轉到滑移方向 ---
    const hit = resolveCollisions(this.position, this.velocity, colliders, FLIGHT.playerRadius);
    if (hit) {
      const dir = this.velocity.clone().normalize();
      // 純垂直滑移時沒有水平分量，保留原航向
      if (Math.abs(dir.x) + Math.abs(dir.z) > 1e-4) this.yaw = yawFromDirection(dir.x, dir.z);
      this.pitch = Math.max(-FLIGHT.maxPitch, Math.min(FLIGHT.maxPitch, Math.asin(Math.max(-1, Math.min(1, dir.y)))));
      this.baseSpeed = Math.max(FLIGHT.minSpeed, this.baseSpeed * FLIGHT.collisionSpeedKeep);
      this.burst *= FLIGHT.collisionSpeedKeep;
      forwardFromAngles(this.yaw, this.pitch, this.velocity).multiplyScalar(this.speed);
    }

    return { prev, hit, boundary: this.boundaryLevel() };
  }
}
