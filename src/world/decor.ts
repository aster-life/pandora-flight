import { CanvasTexture, ClampToEdgeWrapping, ImageLoader, NoColorSpace, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { assetUrl } from '../assetUrl';
import { createRng, range } from '../game/rng';
import { ATLAS, type Rect } from './atlas';

/**
 * 裝飾用貼圖（public/assets/textures）。少了任何一張遊戲都照常能玩：
 * 先用程式畫的簡單圖樣頂著，載好再換上；載入失敗就一直用程式圖樣，不跳出「素材載入失敗」。
 */
export const DECOR_FILES = {
  canopy: 'canopy.webp',
  crown: 'canopy-top.webp',
  strata: 'strata.webp',
  bark: 'bark.webp',
  cloud: 'cloud.webp',
  moss: 'moss.webp',
  fernRoot: 'fern-root.webp',
} as const;
export type DecorName = keyof typeof DECOR_FILES;
export type Decor = Record<DecorName, Texture>;

/** 開場畫面就看得到的幾張，載好（或確定失敗）才開始；其餘在背景補上 */
const FIRST: readonly DecorName[] = ['canopy', 'crown', 'strata', 'bark', 'cloud'];
const TILED: readonly DecorName[] = ['strata', 'bark', 'moss'];

type Painter = (ctx: CanvasRenderingContext2D, size: number, rng: () => number) => void;

/** 在圖集的每一格裡畫東西；座標換成格子內的 0～1（原點左上） */
const inCells = (cells: readonly Rect[], draw: (ctx: CanvasRenderingContext2D, rng: () => number) => void): Painter => (ctx, size, rng) => {
  for (const [x, y, w, h] of cells) {
    ctx.save();
    ctx.translate(x * size, y * size);
    ctx.scale(w * size, h * size);
    draw(ctx, rng);
    ctx.restore();
  }
};
const blob = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
};
const grain = (light: readonly [number, number, number], rows: boolean): Painter => (ctx, size, rng) => {
  for (let i = 0; i < 90; i++) {
    const k = range(rng, 0.7, 1.25);
    ctx.fillStyle = `rgba(${light.map((c) => Math.round(c * k)).join(',')},0.5)`;
    if (rows) ctx.fillRect(0, rng() * size, size, range(rng, 1, size * 0.06));
    else ctx.fillRect(rng() * size, 0, range(rng, 1, size * 0.05), size);
  }
};

const FALLBACK: Record<DecorName, { base?: string; paint: Painter }> = {
  canopy: {
    paint: inCells(ATLAS.canopy, (ctx, rng) => {
      ctx.fillStyle = '#2f2733';
      ctx.fillRect(0.46, 0.4, 0.07, 0.6);
      for (let i = 0; i < 70; i++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng());
        blob(ctx, 0.5 + Math.cos(a) * r * 0.42, 0.38 + Math.sin(a) * r * 0.28, range(rng, 0.04, 0.09), `hsl(${range(rng, 108, 142)} 26% ${range(rng, 14, 30)}%)`);
      }
    }),
  },
  crown: {
    paint: inCells(ATLAS.crown, (ctx, rng) => {
      for (let i = 0; i < 80; i++) {
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * 0.42;
        blob(ctx, 0.5 + Math.cos(a) * r, 0.5 + Math.sin(a) * r, range(rng, 0.04, 0.09), `hsl(${range(rng, 108, 142)} 26% ${range(rng, 16, 32)}%)`);
      }
    }),
  },
  fernRoot: {
    paint: (ctx, size, rng) => {
      inCells(ATLAS.fern, (c) => {
        for (let i = 0; i < 6; i++) {
          c.strokeStyle = `hsl(125 28% ${range(rng, 16, 30)}%)`;
          c.lineWidth = 0.07;
          c.beginPath();
          c.moveTo(0.5, 1);
          c.quadraticCurveTo(0.5, 0.35, 0.08 + i * 0.17, range(rng, 0.1, 0.5));
          c.stroke();
        }
      })(ctx, size, rng);
      inCells(ATLAS.root, (c) => {
        for (let i = 0; i < 7; i++) {
          const x = 0.12 + i * 0.12;
          c.strokeStyle = `hsl(28 18% ${range(rng, 10, 24)}%)`;
          c.lineWidth = range(rng, 0.03, 0.08);
          c.beginPath();
          c.moveTo(x, 0);
          c.bezierCurveTo(x + 0.06, 0.3, x - 0.06, 0.5, x, range(rng, 0.55, 1));
          c.stroke();
        }
      })(ctx, size, rng);
    },
  },
  strata: { base: '#57525c', paint: grain([92, 86, 96], true) },
  bark: { base: '#4a3a4c', paint: grain([84, 66, 86], false) },
  moss: { base: '#3d4a2c', paint: grain([66, 82, 48], true) },
  cloud: {
    base: '#000',
    paint: (ctx, size, rng) => {
      for (const cell of [0, 1]) {
        for (let i = 0; i < 26; i++) {
          const x = (cell + range(rng, 0.24, 0.76)) * size * 0.5;
          const y = size * range(rng, 0.38, 0.66);
          const r = size * range(rng, 0.05, 0.11);
          const g = ctx.createRadialGradient(x, y, 0, x, y, r);
          g.addColorStop(0, 'rgba(255,255,255,0.34)');
          g.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, size, size);
        }
      }
    },
  },
};

function paintFallback(name: DecorName): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const { base, paint } = FALLBACK[name];
  if (base) {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, size, size);
  }
  paint(ctx, size, createRng(name.length * 97 + name.charCodeAt(0)));
  const tex = new CanvasTexture(canvas);
  tex.name = `fallback:${name}`;
  tex.colorSpace = name === 'cloud' ? NoColorSpace : SRGBColorSpace;
  tex.wrapS = tex.wrapT = TILED.includes(name) ? RepeatWrapping : ClampToEdgeWrapping;
  return tex;
}

export interface DecorSet {
  textures: Decor;
  /** 開場需要的幾張都有著落了（載好或改用程式圖樣），永遠不會失敗 */
  ready: Promise<void>;
}

export function loadDecor(maxAnisotropy: number): DecorSet {
  const names = Object.keys(DECOR_FILES) as DecorName[];
  const textures = Object.fromEntries(names.map((n) => [n, paintFallback(n)])) as unknown as Decor;
  const loader = new ImageLoader();
  const load = async (name: DecorName) => {
    const tex = textures[name];
    tex.anisotropy = Math.min(8, maxAnisotropy);
    try {
      const image = await loader.loadAsync(assetUrl(`textures/${DECOR_FILES[name]}`));
      // 尺寸不同，要先放掉已經送進顯示卡的那一份
      tex.dispose();
      tex.image = image;
      tex.name = DECOR_FILES[name];
      tex.needsUpdate = true;
    } catch {
      console.warn(`裝飾貼圖 ${DECOR_FILES[name]} 沒有載入，改用內建圖樣`);
    }
  };
  const ready = Promise.all(FIRST.map(load)).then(() => {
    for (const n of names) if (!FIRST.includes(n)) void load(n);
  });
  return { textures, ready };
}
