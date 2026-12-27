import { Vector3 } from 'three';
import { COMBAT, FLIGHT, MAX_FRAME_DT, MAX_PHYSICS_STEP, SUPPLY, TAILWIND, TREE, type EnemyKind } from './config';
import { resolveCollisions, segmentPointDistance } from './collision';
import { DEFAULT_DIFFICULTY, DIFFICULTIES, type Difficulty, type DifficultyId } from './difficulty';
import { EnemySquad, type Enemy } from './enemies';
import { FlightModel, forwardFromAngles, NO_INPUT, type FlightInput } from './flight';
import type { Level } from './level';
import { ScoreBoard } from './score';
import { SupplyField } from './supplies';
import { TailwindField } from './tailwind';
import { BoltField, Quiver, selectLock, type Aim } from './weapons';
import { WaveDirector } from './waves';

export type Phase = 'preview' | 'flying' | 'victory' | 'defeat';

export interface GameInput extends FlightInput {
  /** 射擊鍵按住（或這一幀剛點過） */
  fire?: boolean;
}

export interface BattleResult {
  outcome: 'victory' | 'defeat';
  /** 落敗原因：聖樹倒下或護盾用盡 */
  cause: 'tree' | 'shields' | null;
  timeSeconds: number;
  treeHp: number;
  kills: number;
  rams: number;
  /** 打到第幾波（1 起算） */
  wave: number;
  difficulty: DifficultyId;
  score: number;
  bestCombo: number;
}

export type GameEvent =
  | { type: 'start' }
  | { type: 'restart' }
  | { type: 'waveStart'; wave: number; count: number }
  | { type: 'waveClear'; wave: number }
  | { type: 'lock'; enemy: Enemy }
  | { type: 'arrow'; position: Vector3; locked: boolean }
  | { type: 'spark'; position: Vector3 }
  | { type: 'enemyHit'; enemy: Enemy; position: Vector3; by: 'arrow' | 'ram'; shielded: boolean }
  | { type: 'shieldBreak'; enemy: Enemy; position: Vector3; by: 'arrow' | 'ram' }
  | { type: 'enemyDown'; enemy: Enemy; kind: EnemyKind; position: Vector3; by: 'arrow' | 'ram'; combo: number; points: number }
  | { type: 'tailwind'; index: number }
  | { type: 'boltCharge'; enemy: Enemy }
  | { type: 'boltFired'; position: Vector3 }
  | { type: 'playerHit'; position: Vector3; shields: number }
  | { type: 'treeHit'; hp: number }
  | { type: 'supply'; index: number; position: Vector3; restored: 'shield' | 'tree' | 'energy' }
  | { type: 'bump'; position: Vector3 }
  | { type: 'collision'; normal: Vector3; position: Vector3 }
  | { type: 'boundary'; active: boolean }
  | { type: 'finish'; result: BattleResult };

const push = new Vector3();

/**
 * 保衛聖樹空戰的完整狀態機：preview → flying → victory／defeat，R／再戰回到 flying 並完全重置。
 * 不碰 DOM／WebGL，所有回饋以事件陣列回傳給呈現層。
 */
export class GameSession {
  phase: Phase = 'preview';
  readonly flight: FlightModel;
  readonly squad: EnemySquad;
  readonly waves = new WaveDirector();
  readonly quiver = new Quiver();
  readonly bolts = new BoltField();
  readonly supplies: SupplyField;
  readonly tailwinds: TailwindField;
  readonly score = new ScoreBoard();
  /** 這一局的難度；只能在開局時換 */
  difficulty: Difficulty = DIFFICULTIES[DEFAULT_DIFFICULTY];
  elapsed = 0;
  treeHp: number = TREE.maxHp;
  shields: number = this.difficulty.playerShields;
  /** 中彈後的閃爍無敵剩餘秒數 */
  hitInvulnerable = 0;
  /** 衝刺撞擊後的無敵剩餘秒數 */
  ramInvulnerable = 0;
  kills = 0;
  rams = 0;
  /** 目前鎖定的敵機 */
  locked: Enemy | null = null;
  /** 敵機雷射正在攻擊聖樹 */
  treeUnderAttack = false;
  result: BattleResult | null = null;
  boundaryActive = false;
  private sinceCollision = 99;
  private sinceBump = 99;
  private sinceTreeEvent = 99;
  private readonly defaultAim: Aim = { origin: new Vector3(), direction: new Vector3() };

  constructor(readonly level: Level) {
    this.flight = new FlightModel(level.start);
    this.squad = new EnemySquad(level);
    this.supplies = new SupplyField(level.supplies);
    this.tailwinds = new TailwindField(level.tailwinds);
  }

  /** 目前波次（1 起算） */
  get wave(): number {
    return this.waves.index + 1;
  }

  get enemiesLeft(): number {
    return this.squad.alive.length;
  }

  get invulnerable(): boolean {
    return this.hitInvulnerable > 0 || this.ramInvulnerable > 0;
  }

  start(difficulty?: DifficultyId): GameEvent[] {
    if (this.phase !== 'preview') return [];
    return this.restart(difficulty);
  }

  /** R 鍵／再戰一局：立刻從起點重來（preview 階段等同開始）；沒指定難度就沿用上一局 */
  restart(difficulty: DifficultyId = this.difficulty.id): GameEvent[] {
    const type = this.phase === 'preview' ? 'start' : 'restart';
    this.difficulty = DIFFICULTIES[difficulty];
    this.flight.reset();
    this.squad.reset(this.difficulty);
    this.tailwinds.reset();
    this.score.reset();
    this.waves.reset();
    this.quiver.reset();
    this.bolts.reset();
    this.supplies.reset();
    this.elapsed = 0;
    this.treeHp = TREE.maxHp;
    this.shields = this.difficulty.playerShields;
    this.hitInvulnerable = 0;
    this.ramInvulnerable = 0;
    this.kills = 0;
    this.rams = 0;
    this.locked = null;
    this.treeUnderAttack = false;
    this.result = null;
    this.boundaryActive = false;
    this.sinceCollision = 99;
    this.sinceBump = 99;
    this.sinceTreeEvent = 99;
    this.phase = 'flying';
    return [{ type }];
  }

  /**
   * 推進一幀；內部會切成不超過 MAX_PHYSICS_STEP 的子步長。
   * aim 是瞄準射線（呈現層傳入鏡頭正中央）；省略時以機頭方向瞄準。
   */
  update(frameDt: number, input: GameInput = NO_INPUT, aim?: Aim): GameEvent[] {
    const events: GameEvent[] = [];
    if (this.phase === 'preview') return events;
    const dt = Math.min(Math.max(frameDt, 0), MAX_FRAME_DT);
    const steps = Math.max(1, Math.ceil(dt / MAX_PHYSICS_STEP));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) this.step(h, input, aim, events);
    return events;
  }

  private step(h: number, input: GameInput, aim: Aim | undefined, events: GameEvent[]): void {
    const { flight, level } = this;
    // 結算後鳥仍繼續滑翔（不吃輸入），畫面不會凍結
    const fighting = this.phase === 'flying';
    const { prev, hit, boundary } = flight.step(fighting ? input : NO_INPUT, h, level.colliders, fighting ? this.ramTarget() : null);
    this.sinceCollision += h;
    this.sinceBump += h;
    this.hitInvulnerable = Math.max(0, this.hitInvulnerable - h);
    this.ramInvulnerable = Math.max(0, this.ramInvulnerable - h);
    if (hit) {
      if (this.sinceCollision > 0.35) events.push({ type: 'collision', normal: hit.normal, position: flight.position.clone() });
      this.sinceCollision = 0;
    }
    const boundaryNow = boundary > 0;
    if (boundaryNow !== this.boundaryActive) {
      this.boundaryActive = boundaryNow;
      events.push({ type: 'boundary', active: boundaryNow });
    }

    // 敵機與飛行中的箭在結算後仍會動，但不再造成任何傷害
    const squad = this.squad.step(h, fighting ? flight : null);
    const volley = this.quiver.step(h, this.squad.enemies, level.colliders);
    if (!fighting) {
      this.bolts.step(h, prev, flight.position, -Infinity, level.colliders);
      return;
    }

    this.elapsed += h;
    this.score.step(h);

    this.collectSupplies(h, prev, events);
    this.rideTailwind(h, prev, events);

    // --- 能量箭 ---
    for (const { arrow, enemy } of volley.hits) this.strike(enemy, COMBAT.arrowDamage, 'arrow', arrow.position, events);
    for (const position of volley.sparks) events.push({ type: 'spark', position });
    this.contact(prev, events);
    const sight = aim ?? this.noseAim();
    const locked = selectLock(this.squad.enemies, sight, flight.position, level.colliders);
    if (locked && locked !== this.locked) events.push({ type: 'lock', enemy: locked });
    this.locked = locked;
    if (input.fire) {
      const muzzle = forwardFromAngles(flight.yaw, flight.pitch).multiplyScalar(3).add(flight.position);
      muzzle.y += 1.4;
      if (this.quiver.fire(muzzle, sight, locked)) events.push({ type: 'arrow', position: muzzle, locked: !!locked });
    }

    // --- 敵方火力 ---
    for (const enemy of squad.charging) events.push({ type: 'boltCharge', enemy });
    for (const shot of squad.shots) {
      this.bolts.fire(shot.from, shot.direction);
      events.push({ type: 'boltFired', position: shot.from });
    }
    for (const position of this.bolts.step(h, prev, flight.position, FLIGHT.playerRadius, level.colliders)) this.hurtPlayer(position, events);
    this.drainTree(squad.treeDamage, h, events);

    // --- 勝負與波次（每步只在結尾推進一次；同一步同時發生時，落敗優先） ---
    if (this.treeHp <= 0) this.finish('defeat', 'tree', events);
    else if (this.shields <= 0) this.finish('defeat', 'shields', events);
    else this.advanceWave(h, events);
  }

  /** 衝刺輔助的目標：鎖定中且夠近的敵機 */
  private ramTarget(): Vector3 | null {
    const e = this.locked;
    return e?.alive && e.position.distanceTo(this.flight.position) <= COMBAT.ramAssistRange ? e.position : null;
  }

  private noseAim(): Aim {
    this.defaultAim.origin.copy(this.flight.position);
    forwardFromAngles(this.flight.yaw, this.flight.pitch, this.defaultAim.direction);
    return this.defaultAim;
  }

  private advanceWave(h: number, events: GameEvent[]): void {
    const signal = this.waves.step(h, this.enemiesLeft);
    if (signal === 'spawn') {
      const spawned = this.squad.spawnWave(this.waves.index, this.flight.position);
      events.push({ type: 'waveStart', wave: this.wave, count: spawned.length });
    } else if (signal === 'cleared') {
      events.push({ type: 'waveClear', wave: this.wave });
    } else if (signal === 'complete') {
      this.finish('victory', null, events);
    }
  }

  private collectSupplies(h: number, prev: Vector3, events: GameEvent[]): void {
    for (const index of this.supplies.step(h, prev, this.flight.position)) {
      this.flight.addBoostEnergy(SUPPLY.energy);
      let restored: 'shield' | 'tree' | 'energy' = 'energy';
      if (this.shields < this.difficulty.playerShields) {
        this.shields++;
        restored = 'shield';
      } else if (this.treeHp < TREE.maxHp) {
        this.treeHp = Math.min(TREE.maxHp, this.treeHp + SUPPLY.treeHeal);
        restored = 'tree';
      }
      events.push({ type: 'supply', index, position: this.level.supplies[index].clone(), restored });
    }
  }

  private rideTailwind(h: number, prev: Vector3, events: GameEvent[]): void {
    const index = this.tailwinds.step(h, prev, this.flight.position);
    if (this.tailwinds.inside >= 0) this.flight.rideTailwind();
    if (index < 0) return;
    this.flight.addBoostEnergy(TAILWIND.energy);
    events.push({ type: 'tailwind', index });
  }

  private strike(enemy: Enemy, damage: number, by: 'arrow' | 'ram', position: Vector3, events: GameEvent[]): void {
    const result = this.squad.damage(enemy, damage);
    if (result === 'none') return;
    if (result === 'down') {
      this.kills++;
      const points = this.score.kill(enemy.kind);
      events.push({ type: 'enemyDown', enemy, kind: enemy.kind, position: enemy.position.clone(), by, combo: this.score.combo, points });
    } else if (result === 'shieldBreak') {
      this.score.shieldBreak();
      events.push({ type: 'shieldBreak', enemy, position: enemy.position.clone(), by });
    } else {
      events.push({ type: 'enemyHit', enemy, position: position.clone(), by, shielded: result === 'shield' });
    }
  }

  /** 玩家與敵機機身接觸：衝刺中是撞擊，否則只是互相推開。兩種情況都不會穿過機身。 */
  private contact(prev: Vector3, events: GameEvent[]): void {
    const { flight } = this;
    for (const e of this.squad.enemies) {
      if (!e.alive) continue;
      const touch = e.spec.radius + FLIGHT.playerRadius;
      const near = segmentPointDistance(prev, flight.position, e.position);
      if (flight.boosting && e.ramCooldown <= 0 && near <= touch + COMBAT.ramReach) {
        e.ramCooldown = COMBAT.ramRepeatDelay;
        this.rams++;
        this.ramInvulnerable = COMBAT.ramInvulnerability;
        this.strike(e, COMBAT.ramDamage, 'ram', flight.position, events);
        if (!e.alive) {
          // 撞毀：直接從火球中衝出去
          flight.applyBurst();
          continue;
        }
        this.shove(e, COMBAT.ramKnock);
      } else if (near <= touch) {
        this.shove(e, COMBAT.ramKnock * 0.5);
        if (this.sinceBump > 0.6) events.push({ type: 'bump', position: flight.position.clone() });
        this.sinceBump = 0;
      }
    }
  }

  /** 把玩家推到敵機機身外，並給一段會衰減的側向位移；敵機也往反方向退。 */
  private shove(e: Enemy, speed: number): void {
    const { flight } = this;
    push.subVectors(flight.position, e.position);
    if (push.lengthSq() < 1e-4) push.set(0, 1, 0);
    push.normalize();
    // 正面撞上時改往上方與側面滑開，不會被頂在機身前面
    const head = -push.dot(flight.velocity) / Math.max(1, flight.velocity.length());
    if (head > 0.75) push.set(push.x, Math.max(push.y, 0) + 0.9, push.z).normalize();
    const touch = e.spec.radius + FLIGHT.playerRadius;
    const gap = touch - flight.position.distanceTo(e.position);
    if (gap > 0) {
      flight.position.addScaledVector(push, gap);
      resolveCollisions(flight.position, flight.velocity, this.level.colliders, FLIGHT.playerRadius);
    }
    // 還在被更強的力道推開時不覆蓋，否則撞擊後的下一步就會被輕觸的推力蓋掉
    if (flight.knock.length() >= speed * 0.5) return;
    flight.applyKnock(push.clone().multiplyScalar(speed));
    e.velocity.addScaledVector(push, -speed * 0.35);
  }

  private hurtPlayer(position: Vector3, events: GameEvent[]): void {
    if (this.invulnerable || this.shields <= 0) return;
    this.shields--;
    this.hitInvulnerable = COMBAT.hitInvulnerability;
    events.push({ type: 'playerHit', position, shields: this.shields });
  }

  private drainTree(damage: number, h: number, events: GameEvent[]): void {
    this.treeUnderAttack = damage > 0;
    this.sinceTreeEvent += h;
    if (damage <= 0) return;
    this.treeHp = Math.max(0, this.treeHp - damage);
    if (this.sinceTreeEvent < TREE.hitEventInterval) return;
    this.sinceTreeEvent = 0;
    events.push({ type: 'treeHit', hp: this.treeHp });
  }

  private finish(outcome: 'victory' | 'defeat', cause: BattleResult['cause'], events: GameEvent[]): void {
    this.phase = outcome;
    this.locked = null;
    this.treeUnderAttack = false;
    this.result = {
      outcome,
      cause,
      timeSeconds: this.elapsed,
      treeHp: this.treeHp,
      kills: this.kills,
      rams: this.rams,
      wave: this.wave,
      difficulty: this.difficulty.id,
      score: this.score.score,
      bestCombo: this.score.best,
    };
    events.push({ type: 'finish', result: this.result });
  }
}
