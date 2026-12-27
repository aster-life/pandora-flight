/**
 * 畫面提示的排版（純函式，像素座標）：鎖定標籤挑不擋人的一側，箭頭避開正在顯示的提示。
 */

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type LabelSide = 'above' | 'below' | 'right' | 'left';

export interface LabelSpot {
  side: LabelSide;
  /** 標籤中心 */
  x: number;
  y: number;
}

/** 標籤離鎖定框的距離；左右兩側多留一段給引線 */
export const LABEL_GAP = { near: 7, side: 26 } as const;

export const around = (x: number, y: number, width: number, height: number): Rect => ({ left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 });

/** 兩個矩形重疊的面積；沒碰到就是 0 */
export function overlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

/**
 * 鎖定標籤放哪一側：先試上方、下方，都會擋到騎士或其他提示才移到側邊。
 * previous 是上一幀的位置：只要那一側仍然乾淨就不換，標籤不會在兩側之間跳來跳去。
 */
export function placeLabel(frame: Rect, label: { width: number; height: number }, keepClear: readonly Rect[], screen: { width: number; height: number }, previous?: LabelSide): LabelSpot {
  const cx = (frame.left + frame.right) / 2;
  const cy = (frame.top + frame.bottom) / 2;
  const spots: LabelSpot[] = [
    { side: 'above', x: cx, y: frame.top - LABEL_GAP.near - label.height / 2 },
    { side: 'below', x: cx, y: frame.bottom + LABEL_GAP.near + label.height / 2 },
    { side: 'right', x: frame.right + LABEL_GAP.side + label.width / 2, y: cy },
    { side: 'left', x: frame.left - LABEL_GAP.side - label.width / 2, y: cy },
  ];
  const area = label.width * label.height;
  const blocked = (s: LabelSpot): number => {
    const box = around(s.x, s.y, label.width, label.height);
    const inside = overlap(box, { left: 0, top: 0, right: screen.width, bottom: screen.height });
    return keepClear.reduce((sum, r) => sum + overlap(box, r), area - inside);
  };
  const same = spots.find((s) => s.side === previous);
  if (same && blocked(same) < 1) return same;
  let best = spots[0];
  let least = Infinity;
  for (const s of spots) {
    const b = blocked(s);
    if (b < least - 1) {
      least = b;
      best = s;
    }
  }
  return best;
}

/** 畫面邊緣的箭頭碰到提示文字時，沿水平方向往近的一側挪開；兩側都放不下就維持原位 */
export function sidestep(x: number, y: number, size: { width: number; height: number }, keepClear: readonly Rect[], screenWidth: number): number {
  let at = x;
  for (const r of keepClear) {
    if (overlap(around(at, y, size.width, size.height), r) <= 0) continue;
    const half = size.width / 2;
    const options = [r.left - half - 4, r.right + half + 4].filter((o) => o >= half && o <= screenWidth - half);
    if (options.length) at = options.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));
  }
  return at;
}

/**
 * 敵機箭頭離畫面邊緣的距離：上下留多一點，不壓到左下的護盾面板、右上的積分連段與頂端血量條。
 * 觸控時直式畫面停在搖桿與按鈕上方；橫式很矮，縮小留白才不會全擠在畫面中線。
 */
export function edgeMargin(width: number, height: number, touch: boolean): { x: number; y: number } {
  if (!touch) return { x: 74, y: 166 };
  return { x: 74, y: height > width ? Math.min(236, height * 0.28) : Math.min(166, height * 0.27) };
}
