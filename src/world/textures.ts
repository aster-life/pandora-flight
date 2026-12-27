import { CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, SRGBColorSpace } from 'three';
import { createRng, range } from '../game/rng';

/** 程式化柔邊雲朵貼圖（無外部素材）。 */
export function createCloudTexture(seed = 7): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rng = createRng(seed);
  ctx.clearRect(0, 0, size, size);
  for (let i = 0; i < 26; i++) {
    const angle = rng() * Math.PI * 2;
    const dist = Math.pow(rng(), 0.8) * size * 0.26;
    const x = size / 2 + Math.cos(angle) * dist;
    const y = size / 2 + Math.sin(angle) * dist * 0.7;
    const r = size * (0.12 + rng() * 0.16);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.42)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.14)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** 柔和圓形光暈貼圖（光點、粒子共用）。 */
export function createGlowTexture(): CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/**
 * 可無縫重複的雜訊：雲海、天空雲層、岩面交界共用，比在著色器裡即時計算省得多。
 * R = 雲團（大塊蓬鬆），G = 平滑起伏，B = 細碎，A = 另一組平滑起伏。
 */
export function createNoiseTexture(size = 256): DataTexture {
  const rng = createRng(90125);
  /** 一層可重複的平滑雜訊，cells = 一張圖裡有幾格 */
  const layer = (cells: number) => {
    const g = Float32Array.from({ length: cells * cells }, () => rng());
    return (x: number, y: number) => {
      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx);
      const sy = ty * ty * (3 - 2 * ty);
      const at = (i: number, j: number) => g[(j % cells) * cells + (i % cells)];
      return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
    };
  };
  const octaves = (first: number, count: number, gain: number, billow: boolean) => {
    const layers = Array.from({ length: count }, (_, i) => layer(first * 2 ** i));
    return (x: number, y: number) => {
      let sum = 0;
      let weight = 0;
      let a = 1;
      for (const l of layers) {
        const n = l(x, y);
        sum += a * (billow ? Math.abs(2 * n - 1) : n);
        weight += a;
        a *= gain;
      }
      return sum / weight;
    };
  };
  const channels = [octaves(4, 5, 0.52, true), octaves(4, 4, 0.5, false), octaves(24, 3, 0.6, false), octaves(5, 4, 0.5, false)].map((f) => {
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) v[y * size + x] = f(x, y);
    // 拉開到 0～1，著色器裡的門檻才好抓
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of v) {
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
    }
    return v.map((n) => (n - lo) / (hi - lo));
  });
  return tiling(channels, size);
}

/** 四組 0～1 的數值合成一張可重複鋪排的貼圖 */
function tiling(channels: readonly Float32Array[], size: number): DataTexture {
  const data = new Uint8Array(size * size * 4);
  channels.forEach((v, c) => v.forEach((n, i) => (data[i * 4 + c] = n * 255)));
  const tex = new DataTexture(data, size, size, RGBAFormat);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 積雲專用的雜訊：許多大小不一的圓頂疊在一起，圓頂之間是深溝，看起來就是一團一團的雲。
 * R = 大雲團（含細部），G = 只有細小的雲絮。
 */
export function createPuffTexture(size = 256): DataTexture {
  const rng = createRng(4471);
  /** 每格一個圓頂，取最高的那一個；左右上下接得起來 */
  const domes = (cells: number) => {
    const spots = Array.from({ length: cells * cells }, () => ({ x: rng(), y: rng(), tall: range(rng, 0.5, 1) }));
    return (x: number, y: number) => {
      const fx = (x / size) * cells;
      const fy = (y / size) * cells;
      const cx = Math.floor(fx);
      const cy = Math.floor(fy);
      let top = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const s = spots[((cy + j + cells) % cells) * cells + ((cx + i + cells) % cells)];
          const r2 = (cx + i + s.x - fx) ** 2 + (cy + j + s.y - fy) ** 2;
          if (r2 < 1) top = Math.max(top, s.tall * Math.sqrt(1 - r2));
        }
      }
      return top;
    };
  };
  const stack = (layers: readonly [cells: number, weight: number][]) => {
    const fs = layers.map(([cells, weight]) => ({ f: domes(cells), weight }));
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) v[y * size + x] = fs.reduce((sum, { f, weight }) => sum + f(x, y) * weight, 0);
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of v) {
      lo = Math.min(lo, n);
      hi = Math.max(hi, n);
    }
    return v.map((n) => (n - lo) / (hi - lo));
  };
  const big = stack([
    [5, 1],
    [11, 0.55],
    [23, 0.3],
    [47, 0.15],
  ]);
  const small = stack([
    [17, 1],
    [37, 0.5],
  ]);
  return tiling([big, small, small, big], size);
}
