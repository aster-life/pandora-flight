/** 畫質檔位：high＝完整畫質；saver＝省電流暢，給手機、內建顯示晶片與沒有顯示卡可用的電腦 */
export type Quality = 'high' | 'saver';

export interface QualityLook {
  /** 像素比上限 */
  maxPixelRatio: number;
  /** 整張畫面最多畫多少像素；大螢幕會依此再調低解析度 */
  maxPixels: number;
  /** 發光物的光暈後製與破雲斜光 */
  glow: boolean;
  /** 雲朵、雨絲、粒子畫多少比例 */
  density: number;
  /** 雲海每個像素往下找幾步：越多越蓬鬆，也越吃顯示卡 */
  cloudSteps: number;
  /** 兩格畫面至少隔多久（毫秒）：高更新率的手機不必畫到 120 幀 */
  minFrameGap: number;
}

export const QUALITY: Record<Quality, QualityLook> = {
  high: { maxPixelRatio: 2, maxPixels: Infinity, glow: true, density: 1, cloudSteps: 9, minFrameGap: 0 },
  saver: { maxPixelRatio: 1.5, maxPixels: 1_000_000, glow: false, density: 0.5, cloudSteps: 4, minFrameGap: 10 },
};
/** 解析度再低也不低於這個比例，遠方的敵機才看得清楚 */
const MIN_PIXEL_RATIO = 0.5;

export function pixelRatioFor(quality: Quality, devicePixelRatio: number, width: number, height: number): number {
  const { maxPixelRatio, maxPixels } = QUALITY[quality];
  const affordable = Math.sqrt(maxPixels / Math.max(1, width * height));
  return Math.min(devicePixelRatio, maxPixelRatio, Math.max(MIN_PIXEL_RATIO, affordable));
}

export interface Device {
  /** 主要用手指操作 */
  touch: boolean;
  /** 瀏覽器回報的顯示卡名稱；問不到就是空字串 */
  renderer: string;
  /** 處理器執行緒數與記憶體（GB）；問不到就是 0 */
  cores: number;
  memory: number;
}

const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render|software/i;
/** 內建顯示晶片：Intel 除了 A770、B580 這類 Arc 獨立顯示卡都是；AMD 是名稱有 Graphics 或 780M 這類型號、又不是 RX 加數字的 */
const INTEGRATED = /^(?!.*\barc\b.*\b[ab]\d{3}).*\bintel\b.*(graphics|\barc\b)|radeon(?!.*\brx \d{3}).*(graphics|\b\d{3}m\b)/i;

/** 第一次開啟時該用哪一檔；問不到的項目不列入判斷 */
export function suggestQuality(d: Device): Quality {
  const modest = (d.cores > 0 && d.cores <= 4) || (d.memory > 0 && d.memory <= 4);
  return d.touch || modest || SOFTWARE.test(d.renderer) || INTEGRATED.test(d.renderer) ? 'saver' : 'high';
}

export function readDevice(gl: WebGLRenderingContext | WebGL2RenderingContext, touch: boolean): Device {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return {
    touch,
    renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''),
    cores: navigator.hardwareConcurrency ?? 0,
    memory: (navigator as { deviceMemory?: number }).deviceMemory ?? 0,
  };
}

const STORAGE_KEY = 'pandora-flight:quality';

/** 玩家上次自己選的檔位；沒選過就是 null */
export function loadQuality(): Quality | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'high' || saved === 'saver' ? saved : null;
  } catch {
    return null;
  }
}

export function saveQuality(quality: Quality): void {
  try {
    localStorage.setItem(STORAGE_KEY, quality);
  } catch {
    /* 瀏覽器不給存就只在這次有效 */
  }
}

const HIGH_RUNNING_KEY = 'pandora-flight:high-running';

/**
 * 手機用高畫質時留一個「正在跑」的記號，正常離開或切到背景就拿掉。
 * 記憶體不夠時系統會直接關掉分頁，來不及拿掉記號：下次打開看到它，就知道高畫質撐不住。
 */
export function markHighRunning(on: boolean): void {
  try {
    if (on) localStorage.setItem(HIGH_RUNNING_KEY, '1');
    else localStorage.removeItem(HIGH_RUNNING_KEY);
  } catch {
    /* 存不了就沒有這層保護 */
  }
}

/** 上次用高畫質時是不是沒有正常離開；是的話改回省電流暢，免得每次打開都再當一次 */
export function recoverFromCrash(): void {
  try {
    if (localStorage.getItem(HIGH_RUNNING_KEY) === null) return;
  } catch {
    return;
  }
  saveQuality('saver');
  markHighRunning(false);
}
