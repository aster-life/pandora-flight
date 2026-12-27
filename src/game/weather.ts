import { Color } from 'three';
import { createRng, range } from './rng';
import type { Phase } from './session';
import { fromScreen } from './tone';

/** 黃昏 → 雷雨 → 螢光極夜；勝利後轉為聖樹覺醒的慶典光色 */
export type WeatherId = 'dusk' | 'storm' | 'night' | 'bloom';

const COLORS = ['zenith', 'mid', 'horizon', 'fog', 'cloudTop', 'cloudBase', 'hemiSky', 'hemiGround', 'sun', 'rim'] as const;
/** 其中這些是「最後在螢幕上看到的顏色」，要先反推色調映射；其餘是燈光顏色 */
const ON_SCREEN: ReadonlySet<string> = new Set(['zenith', 'mid', 'horizon', 'fog', 'cloudTop', 'cloudBase']);
const LEVELS = [
  ...(['fogNear', 'fogFar', 'fogCap', 'hemiPower', 'sunPower', 'rimPower', 'azimuth', 'elevation', 'sunGlow'] as const),
  ...(['selfLit', 'overcast', 'rain', 'stars', 'aurora', 'moon', 'wet', 'shafts', 'gust', 'glow'] as const),
  ...(['bloomPower', 'bloomSpread', 'bloomFloor'] as const),
] as const;

/** 一種天候的完整樣貌：顏色與強度都可以線性內插 */
export type WeatherLook = Record<(typeof COLORS)[number], Color> & Record<(typeof LEVELS)[number], number>;

const look = (colors: Record<(typeof COLORS)[number], string>, levels: Record<(typeof LEVELS)[number], number>): WeatherLook => ({
  ...(Object.fromEntries(COLORS.map((k) => [k, ON_SCREEN.has(k) ? fromScreen(colors[k]) : new Color(colors[k])])) as Record<(typeof COLORS)[number], Color>),
  ...levels,
});

const deg = (d: number) => (d * Math.PI) / 180;

/**
 * 各欄位的意思：
 * fogNear／fogFar 是霧從哪裡開始、到哪裡最濃（公尺），fogCap 是最濃時混入的比例，遠方仍留得住剪影；
 * azimuth／elevation 是主光從哪個方位、多高照過來（0 = 開場時的正前方，往右為正）；
 * selfLit 是瀑布、氣流這類不受燈光影響的表面亮度；wet 是迎雨面的潮濕程度；shafts 是破雲斜光；
 * gust 是風勢，1 = 平常；glow 是生物螢光亮度，1 = 黃昏時的基準；
 * bloomPower／bloomSpread／bloomFloor 是柔光的強度、半徑與門檻。
 */
export const LOOKS: Record<WeatherId, WeatherLook> = {
  dusk: look(
    { zenith: '#555675', mid: '#b98d9c', horizon: '#ffc89f', fog: '#c4a3ac', cloudTop: '#f4d2b6', cloudBase: '#756887', hemiSky: '#b9b4dc', hemiGround: '#8d7a86', sun: '#ffd5a2', rim: '#e79ab0' },
    { fogNear: 45, fogFar: 275, fogCap: 0.82, hemiPower: 2.5, sunPower: 5.6, rimPower: 0.7, azimuth: deg(-33.5), elevation: deg(13), sunGlow: 1, selfLit: 1, overcast: 0, rain: 0, stars: 0, aurora: 0, moon: 0, wet: 0, shafts: 1, gust: 1, glow: 1, bloomPower: 0.28, bloomSpread: 0.34, bloomFloor: 1.1 },
  ),
  storm: look(
    { zenith: '#15283f', mid: '#4b637c', horizon: '#95b1c7', fog: '#829aaf', cloudTop: '#99afc1', cloudBase: '#344e66', hemiSky: '#a9bfd6', hemiGround: '#51646f', sun: '#c3d6ea', rim: '#6f8aa6' },
    { fogNear: 34, fogFar: 205, fogCap: 0.86, hemiPower: 2.3, sunPower: 2.7, rimPower: 0.3, azimuth: deg(-48), elevation: deg(38), sunGlow: 0, selfLit: 0.55, overcast: 1, rain: 1, stars: 0, aurora: 0, moon: 0, wet: 1, shafts: 0.3, gust: 1.9, glow: 1.1, bloomPower: 0.16, bloomSpread: 0.25, bloomFloor: 1.22 },
  ),
  night: look(
    { zenith: '#09132a', mid: '#1f3154', horizon: '#425675', fog: '#384d70', cloudTop: '#586f95', cloudBase: '#192842', hemiSky: '#5a76b4', hemiGround: '#2a4058', sun: '#adc9ed', rim: '#5f86c0' },
    { fogNear: 42, fogFar: 235, fogCap: 0.78, hemiPower: 1.25, sunPower: 2, rimPower: 0.4, azimuth: deg(34), elevation: deg(32), sunGlow: 0, selfLit: 0.42, overcast: 0, rain: 0, stars: 1, aurora: 0.12, moon: 1, wet: 0.35, shafts: 0, gust: 0.9, glow: 2.2, bloomPower: 0.32, bloomSpread: 0.3, bloomFloor: 1.08 },
  ),
  bloom: look(
    { zenith: '#101b3c', mid: '#354678', horizon: '#7f86b4', fog: '#5a6a96', cloudTop: '#93a0cf', cloudBase: '#33426e', hemiSky: '#93a3e0', hemiGround: '#5a6a8c', sun: '#cfd8f6', rim: '#b490d0' },
    { fogNear: 44, fogFar: 260, fogCap: 0.78, hemiPower: 1.9, sunPower: 2.4, rimPower: 0.6, azimuth: deg(34), elevation: deg(32), sunGlow: 0, selfLit: 0.62, overcast: 0, rain: 0, stars: 0.75, aurora: 1, moon: 1, wet: 0.2, shafts: 0, gust: 0.8, glow: 2, bloomPower: 0.3, bloomSpread: 0.26, bloomFloor: 1.1 },
  ),
};

/** 生物螢光比黃昏多亮多少：0 = 黃昏的樣子，1 = 極夜全面亮起 */
export const bioGlow = (l: WeatherLook): number => Math.max(0, Math.min(1, (l.glow - 1) / (LOOKS.night.glow - 1)));

/** 天候轉換時間（秒） */
export const WEATHER_BLEND = 3;

/** 依戰況決定該是什麼天候；落敗時停留在當波的天候 */
export function weatherFor(phase: Phase, wave: number): WeatherId {
  if (phase === 'preview') return 'dusk';
  if (phase === 'victory') return 'bloom';
  return (['dusk', 'storm', 'night'] as const)[Math.min(wave, 3) - 1];
}

/** 一道閃電從亮起到熄滅的時間（秒）；其中亮兩下，之後才會再打下一道 */
const FLASH_SECONDS = 0.8;
const STRIKE_GAP: readonly [number, number] = [5, 10];

const smooth = (t: number) => t * t * (3 - 2 * t);
const copyLook = (from: WeatherLook, to: WeatherLook) => {
  for (const k of COLORS) to[k].copy(from[k]);
  for (const k of LEVELS) to[k] = from[k];
};
const cloneLook = (from: WeatherLook): WeatherLook => {
  const out = { ...from };
  for (const k of COLORS) out[k] = from[k].clone();
  return out;
};

export interface WeatherSignals {
  /** 這一刻打下新的閃電 */
  strike: boolean;
  /** 遠方的雷聲傳到了 */
  thunder: boolean;
}

/** 天候狀態：把目前樣貌平滑轉到目標天候，並在雷雨中定時打閃電。 */
export class Weather {
  id: WeatherId = 'dusk';
  /** 目前畫面該用的樣貌（每次 update 就地更新） */
  readonly look = cloneLook(LOOKS.dusk);
  /** 閃電亮度 0～1 */
  flash = 0;
  /** 閃電方位（弧度，以鏡頭為中心） */
  bearing = 0;
  private readonly from = cloneLook(LOOKS.dusk);
  private blend = 1;
  private readonly rng = createRng(815);
  private nextStrike = 0;
  private sinceStrike = Infinity;
  private thunderIn = Infinity;

  /** 轉換進度 0～1；1 = 已完全變成目前天候 */
  get progress(): number {
    return this.blend;
  }

  /** 重來一局：立刻回到黃昏，不留下雨、閃電或還沒傳到的雷聲 */
  reset(): void {
    this.id = 'dusk';
    this.blend = 1;
    copyLook(LOOKS.dusk, this.look);
    this.flash = 0;
    this.nextStrike = 0;
    this.sinceStrike = Infinity;
    this.thunderIn = Infinity;
  }

  /** goal 改變時，從「當下的樣貌」開始轉，轉到一半再換目標也不會跳色 */
  update(dt: number, goal: WeatherId): WeatherSignals {
    if (goal !== this.id) {
      this.id = goal;
      this.blend = 0;
      copyLook(this.look, this.from);
      this.nextStrike = 0.5;
    }
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / WEATHER_BLEND);
      const t = smooth(this.blend);
      const to = LOOKS[this.id];
      for (const k of COLORS) this.look[k].copy(this.from[k]).lerp(to[k], t);
      for (const k of LEVELS) this.look[k] = this.from[k] + (to[k] - this.from[k]) * t;
    }
    return this.lightning(dt);
  }

  private lightning(dt: number): WeatherSignals {
    const signals = { strike: false, thunder: false };
    // 烏雲密布之後才開始打雷
    if (this.id === 'storm' && this.look.overcast > 0.8) {
      this.nextStrike -= dt;
      if (this.nextStrike <= 0) {
        this.nextStrike = range(this.rng, ...STRIKE_GAP);
        this.sinceStrike = 0;
        this.thunderIn = range(this.rng, 0.5, 1.5);
        this.bearing = this.rng() * Math.PI * 2;
        signals.strike = true;
      }
    }
    const t = this.sinceStrike;
    this.flash = t < FLASH_SECONDS ? Math.max(Math.exp(-t * 16), t > 0.17 ? 0.8 * Math.exp(-(t - 0.17) * 7) : 0) * (1 - t / FLASH_SECONDS) : 0;
    this.sinceStrike += dt;
    this.thunderIn -= dt;
    if (this.thunderIn <= 0) {
      this.thunderIn = Infinity;
      signals.thunder = true;
    }
    return signals;
  }
}
