/**
 * 全域可調參數。純資料，不依賴 DOM / WebGL，可在 Node 測試中直接使用。
 */

/** 潘朵拉 4 主色（鎖定）與衍生色。 */
export const PALETTE = {
  /** 深靛青空 */
  skyIndigo: '#0d1446',
  skyZenith: '#050826',
  /** 暖金／洋紅日暮霞光 */
  duskGold: '#ffb347',
  duskMagenta: '#e0408f',
  /** 苔蘚翠綠浮山 */
  mossGreen: '#2f8f4e',
  mossDeep: '#17492f',
  rock: '#5a6390',
  rockDeep: '#2e3560',
  /** 青藍生物發光 */
  bioCyan: '#3ff4ff',
  bioBlue: '#2a9dff',
  fog: '#3b2c66',
} as const;

export const FLIGHT = {
  /** 巡航速度（m/s）；約 122 km/h */
  cruiseSpeed: 34,
  minSpeed: 18,
  /** 一般狀態（含俯衝與衝刺）速度上限 */
  maxSpeed: 82,
  /** 撞毀敵機後短暫爆發的絕對上限 */
  burstMaxSpeed: 105,
  boostAccel: 42,
  /** 速度回歸巡航的阻尼係數（1/s） */
  drag: 0.55,
  /** 俯衝加速／爬升減速的重力分量係數 */
  gravity: 24,
  /** 轉彎角速度（rad/s） */
  yawRate: 1.3,
  maxBank: 0.95,
  bankResponse: 4.5,
  maxPitch: 0.8,
  pitchResponse: 2.6,
  /** 衝刺能量消耗／回復（每秒，能量範圍 0..1） */
  boostDrain: 0.34,
  boostRegen: 0.2,
  boostRegenDelay: 0.7,
  /** 能量耗盡後需回復到此值才能再次衝刺，避免閃爍 */
  boostRestartThreshold: 0.15,
  /** 衝刺撞毀敵機後的爆發加速（m/s）與衰減（1/s） */
  ramBurst: 16,
  burstDecay: 1.4,
  /** 被撞開時的額外位移速度衰減（1/s） */
  knockDecay: 3.4,
  /** 玩家碰撞半徑（公尺） */
  playerRadius: 2.2,
  /** 撞岩後速度保留比例 */
  collisionSpeedKeep: 0.86,
} as const;

/** 靈魂聖樹與它立足的主島（位於航域中心） */
export const TREE = {
  maxHp: 100,
  islandRadius: 50,
  islandHeight: 112,
  islandTop: 92,
  /** 樹幹碰撞體 */
  trunkRadius: 8,
  trunkHeight: 42,
  /** 半透明護盾光罩：球心離主島頂的高度與半徑 */
  shieldCenterHeight: 32,
  shieldRadius: 46,
  /** 低於此血量時改用更急的提示 */
  lowHp: 30,
  /** 持續受攻擊時，多久回報一次受擊事件（秒） */
  hitEventInterval: 0.5,
} as const;

export type EnemyKind = 'scout' | 'rotor' | 'escort' | 'boss';

export interface EnemySpec {
  /** 給玩家看的名稱 */
  label: string;
  hp: number;
  /** 防護罩：先扣完才會傷到機身；0 = 沒有護罩 */
  shield: number;
  /** 盤旋時的速度（m/s） */
  speed: number;
  accel: number;
  /** 命中與避山用的半徑（公尺） */
  radius: number;
  /** 盤旋半徑與高度範圍（高度相對主島頂） */
  orbitRadius: readonly [number, number];
  orbitHeight: readonly [number, number];
  /** 對聖樹的雷射每秒傷害；0 = 沒有雷射 */
  laserDps: number;
  /** 對玩家發射能量彈的間隔（秒）；0 = 不射擊 */
  boltInterval: number;
  /** 一次發射幾顆 */
  boltCount: number;
}

export const ENEMIES: Record<EnemyKind, EnemySpec> = {
  scout: {
    label: '偵察無人機',
    hp: 1,
    shield: 0,
    speed: 11,
    accel: 16,
    radius: 4.5,
    orbitRadius: [100, 112],
    orbitHeight: [14, 30],
    laserDps: 0,
    boltInterval: 0,
    boltCount: 0,
  },
  rotor: {
    label: '武裝旋翼機',
    hp: 2,
    shield: 0,
    speed: 25,
    accel: 34,
    radius: 5.5,
    orbitRadius: [82, 106],
    orbitHeight: [14, 58],
    laserDps: 0.35,
    boltInterval: 6.5,
    boltCount: 1,
  },
  escort: {
    label: '護衛機',
    hp: 2,
    shield: 0,
    speed: 29,
    accel: 40,
    radius: 5.5,
    orbitRadius: [84, 112],
    orbitHeight: [18, 66],
    laserDps: 0.28,
    boltInterval: 6.5,
    boltCount: 1,
  },
  boss: {
    label: '指揮砲艇',
    hp: 3,
    shield: 2,
    speed: 13,
    accel: 14,
    radius: 11,
    orbitRadius: [92, 104],
    orbitHeight: [30, 48],
    laserDps: 0.65,
    boltInterval: 5.5,
    boltCount: 3,
  },
};

/** 3 波共 9 架 */
export const WAVES: readonly (readonly EnemyKind[])[] = [
  ['scout', 'scout'],
  ['rotor', 'rotor', 'rotor'],
  ['boss', 'escort', 'escort', 'escort'],
];
export const TOTAL_ENEMIES = WAVES.reduce((n, w) => n + w.length, 0);

export const COMBAT = {
  /** 波次之間的提示時間（秒） */
  intermission: 2,
  playerShields: 3,
  /** 中彈後的閃爍無敵時間（秒） */
  hitInvulnerability: 1.5,

  /** 準心圈的半角（弧度）與鎖定距離：圈內、射程內、沒被山擋住就自動鎖定 */
  lockAngle: 0.22,
  lockRange: 220,
  arrowCooldown: 0.35,
  arrowSpeed: 240,
  arrowLife: 1.5,
  arrowDamage: 1,
  /** 鎖定後的導引轉向速度（rad/s） */
  arrowTurnRate: 5.5,
  /** 命中判定的額外寬容半徑 */
  arrowRadius: 2.5,

  /** 衝刺撞擊：傷害、撞擊後短暫無敵、同一架的再次撞擊間隔（秒） */
  ramDamage: 2,
  ramInvulnerability: 1,
  ramRepeatDelay: 0.9,
  /** 撞擊判定的額外寬容半徑 */
  ramReach: 2,
  /** 衝刺輔助：鎖定中的敵機在這個距離內，機頭自動朝它修正（玩家按方向鍵時不介入） */
  ramAssistRange: 90,
  /** 撞上但沒擊毀時，被推開的速度（m/s） */
  ramKnock: 34,

  /** 敵機雷射射程（到聖樹護盾中心）與啟動前的蓄力時間 */
  laserRange: 122,
  laserWarmup: 0.9,
  /** 能量彈：紅色預警時間、速度、壽命、半徑、射程、全隊最短發射間隔 */
  boltTelegraph: 0.9,
  boltSpeed: 78,
  boltLife: 4,
  boltRadius: 1.5,
  boltRange: 190,
  boltMinRange: 26,
  boltSquadGap: 2.4,
  /** 三連發的散布角（弧度） */
  boltFan: 0.09,
} as const;

/** 順風氣流帶：飛進去就免費加速 */
export const TAILWIND = {
  /** 氣流管的半徑（公尺） */
  radius: 11,
  /** 氣流帶離岩面至少這麼遠（從管壁算起） */
  clearance: 5,
  /** 額外疊加的速度（m/s）；離開氣流後再維持 seconds 秒才開始衰減 */
  speed: 40,
  seconds: 1.4,
  /** 每次飛入回補的衝刺能量，以及同一條氣流再次回補的間隔（秒） */
  energy: 0.2,
  cooldown: 4,
} as const;

/** 擊殺積分與連段 */
export const SCORE = {
  /** 這段時間內再擊落一架就累加連段（秒） */
  comboWindow: 10,
  kill: { scout: 100, rotor: 200, escort: 250, boss: 1000 } satisfies Record<EnemyKind, number>,
  shieldBreak: 300,
} as const;

/** 聖樹補給光點 */
export const SUPPLY = {
  count: 16,
  pickupRadius: 7,
  respawnSeconds: 14,
  energy: 0.6,
  /** 護盾已滿時，改為回復聖樹血量 */
  treeHeal: 5,
} as const;

export const WORLD = {
  /** 航域中心（水平） */
  centerX: 40,
  centerZ: 30,
  /** 超出 soft 半徑開始提示與自動回航，hard 半徑為絕對上限 */
  softRadius: 560,
  hardRadius: 720,
  softMinY: 22,
  hardMinY: 8,
  softMaxY: 280,
  hardMaxY: 320,
  /** 自動回航轉向速度（rad/s） */
  returnYawRate: 1.7,
} as const;

/** 物理子步長上限（秒），避免高速穿透 */
export const MAX_PHYSICS_STEP = 1 / 60;
/** 單幀 dt 上限（秒），切分頁回來時不會瞬移 */
export const MAX_FRAME_DT = 1 / 20;
