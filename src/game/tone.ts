import { Color } from 'three';

/** 全場固定曝光；換天候只改燈光與顏色，不改曝光，畫面才不會忽明忽暗 */
export const EXPOSURE = 1;

/** three 的 ACES 色調映射用到的兩個矩陣（列優先） */
const ACES_IN = [0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777];
const ACES_OUT = [1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602];

type Triple = [number, number, number];

const mul = (m: readonly number[], [x, y, z]: Triple): Triple => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];

function invert(m: readonly number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map((v) => v / det);
}
const IN_INVERSE = invert(ACES_IN);
const OUT_INVERSE = invert(ACES_OUT);

/** 場景亮度 → 螢幕顏色（線性），與 three 的 ACESFilmicToneMapping 相同 */
export function toScreen(scene: Color): Color {
  const v = mul(ACES_IN, scene.toArray().map((c) => (c * EXPOSURE) / 0.6) as Triple).map((x) => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081)) as Triple;
  return new Color(...(mul(ACES_OUT, v).map((c) => Math.min(1, Math.max(0, c))) as Triple));
}

/**
 * 螢幕顏色 → 場景亮度：設計稿的色票是「最後在螢幕上看到的顏色」，
 * 先反推色調映射之前該有多亮，經過輸出後才會剛好落在色票上。
 */
export function fromScreen(hex: string): Color {
  const v = mul(OUT_INVERSE, new Color(hex).toArray() as Triple).map((y) => {
    const t = Math.min(0.96, Math.max(0, y));
    const a = 1 - 0.983729 * t;
    const b = 0.0245786 - 0.432951 * t;
    const c = -(0.000090537 + 0.238081 * t);
    return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  }) as Triple;
  return new Color(...(mul(IN_INVERSE, v).map((x) => Math.max(0, (x * 0.6) / EXPOSURE)) as Triple));
}
