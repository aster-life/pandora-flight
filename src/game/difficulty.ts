import { COMBAT, ENEMIES, type EnemyKind, type EnemySpec } from './config';

export type DifficultyId = 'casual' | 'standard' | 'ace';

/** 一檔難度＝對基準數值（config.ts）的調整；「標準」全部維持基準。 */
export interface Difficulty {
  id: DifficultyId;
  /** 給玩家看的名稱與一句話說明 */
  label: string;
  summary: string;
  playerShields: number;
  /** 以下為倍率，1 = 基準 */
  treeDamage: number;
  enemySpeed: number;
  /** 敵機開火間隔（單機與全隊輪流）：越小越常反擊 */
  fireInterval: number;
  /** 敵機變換航線的頻率與轉向靈敏度：越大越難瞄準 */
  evasion: number;
  gunship: { shield: number; hp: number };
}

export const DIFFICULTIES: Record<DifficultyId, Difficulty> = {
  casual: {
    id: 'casual',
    label: '休閒',
    summary: '4 格護盾，敵機較慢，聖樹受到的傷害減少',
    playerShields: 4,
    treeDamage: 0.6,
    enemySpeed: 0.85,
    fireInterval: 1.5,
    evasion: 0.7,
    gunship: { shield: 2, hp: 2 },
  },
  standard: {
    id: 'standard',
    label: '標準',
    summary: '3 格護盾，攻守平衡',
    playerShields: COMBAT.playerShields,
    treeDamage: 1,
    enemySpeed: 1,
    fireInterval: 1,
    evasion: 1,
    gunship: { shield: ENEMIES.boss.shield, hp: ENEMIES.boss.hp },
  },
  ace: {
    id: 'ace',
    label: '王牌',
    summary: '3 格護盾，敵機更會閃也更常反擊，砲艇更耐打',
    playerShields: COMBAT.playerShields,
    treeDamage: 1,
    enemySpeed: 1.15,
    fireInterval: 0.65,
    evasion: 1.7,
    gunship: { shield: 3, hp: 4 },
  },
};

export const DIFFICULTY_ORDER: readonly DifficultyId[] = ['casual', 'standard', 'ace'];
export const DEFAULT_DIFFICULTY: DifficultyId = 'standard';

/** 套用難度後，某一機種實際使用的數值 */
export function enemySpec(kind: EnemyKind, d: Difficulty): EnemySpec {
  const base = ENEMIES[kind];
  return {
    ...base,
    ...(kind === 'boss' ? d.gunship : null),
    speed: base.speed * d.enemySpeed,
    // 換線越頻繁，轉向也要越靈敏，否則每次掉頭都慢下來，反而更好打
    accel: base.accel * d.enemySpeed * d.evasion,
    laserDps: base.laserDps * d.treeDamage,
    boltInterval: base.boltInterval * d.fireInterval,
  };
}
