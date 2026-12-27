/**
 * 任務目標與波次提示文字、畫面外敵機箭頭計算（純函式，不碰 DOM／WebGL，可在 Node 測試）。
 */

/** 飛行中左上角的一行目標 */
export function goalText(waves: number, enemies: number): string {
  return `擊落 ${waves} 波共 ${enemies} 架敵機，守住聖樹`;
}

export function waveStartText(wave: number, count: number, hasBoss: boolean): string {
  return hasBoss ? `第 ${wave} 波：指揮砲艇來襲！` : `第 ${wave} 波：${count} 架敵機來襲`;
}

export function waveClearText(wave: number): string {
  return `第 ${wave} 波擊退！第 ${wave + 1} 波逼近中`;
}

/** 鎖定框下方的標籤；砲艇護罩還在時一併標出剩幾點 */
export function lockText(label: string, shield: number, distance: number): string {
  return `${label}・${shield > 0 ? `護罩 ${shield}・` : ''}${Math.round(distance)} 公尺`;
}

export const SHIELD_BREAK_TEXT = '指揮砲艇護盾已破！全力集火！';

export interface EdgeIndicator {
  /** 目標是否在畫面內（扣掉邊距後） */
  onScreen: boolean;
  /** 箭頭位置（NDC，-1～1，x 向右、y 向上）；onScreen 時為目標的投影位置 */
  x: number;
  y: number;
  /** 箭頭指向的螢幕角度（弧度，x 向右、y 向下，0 = 指向右，順時針為正），可直接給 CSS rotate */
  angle: number;
}

/**
 * 依目標在「相機空間」的位置（相機朝 -Z，+X 右、+Y 上）算出畫面邊緣箭頭。
 * - 在前方且投影落在內縮邊框內 → onScreen。
 * - 在前方但超出畫面 → 沿投影方向貼到內縮邊框上。
 * - 在相機後方 → 透視投影會左右上下顛倒，改用相機空間的 x／y 方向決定箭頭在哪一側；
 *   正後方（x、y 幾乎為 0）時放在下緣中央，提示掉頭。
 * marginX／marginY 是 NDC 單位的內縮量（例如 56px ÷ 半寬）。
 */
export function edgeIndicator(
  view: { x: number; y: number; z: number },
  tanHalfFovY: number,
  aspect: number,
  marginX: number,
  marginY: number,
): EdgeIndicator {
  const limX = 1 - marginX;
  const limY = 1 - marginY;
  let dx: number;
  let dy: number;
  if (view.z < 0) {
    const depth = -view.z;
    dx = view.x / (depth * tanHalfFovY * aspect);
    dy = view.y / (depth * tanHalfFovY);
    if (Math.abs(dx) <= limX && Math.abs(dy) <= limY) {
      return { onScreen: true, x: dx, y: dy, angle: Math.atan2(-dy, dx * aspect) };
    }
  } else {
    // 在背後：用水平／垂直方向（換算成與 NDC 相同的比例）決定箭頭方位
    dx = view.x / aspect;
    dy = view.y;
    if (Math.hypot(dx, dy) < 1e-6 * Math.max(1, Math.abs(view.z))) {
      dx = 0;
      dy = -1;
    }
  }
  const scale = Math.min(dx === 0 ? Infinity : limX / Math.abs(dx), dy === 0 ? Infinity : limY / Math.abs(dy));
  const x = dx * scale;
  const y = dy * scale;
  return { onScreen: false, x, y, angle: Math.atan2(-y, x * aspect) };
}

export interface Threat {
  distance: number;
  /** 正在用雷射攻擊聖樹 */
  attackingTree: boolean;
}

/** 同時最多顯示幾支畫面外敵機箭頭 */
export const MAX_THREAT_ARROWS = 3;

/**
 * 畫面外敵機太多時，優先標示正在攻擊聖樹的，其次是最近的。
 * 指向同一處的箭頭（overlaps 回傳 true）只留最優先的一支，標籤才不會互相蓋住。
 */
export function pickThreats<T extends Threat>(offScreen: readonly T[], overlaps: (a: T, b: T) => boolean = () => false, max: number = MAX_THREAT_ARROWS): T[] {
  const picked: T[] = [];
  const byPriority = [...offScreen].sort((a, b) => Number(b.attackingTree) - Number(a.attackingTree) || a.distance - b.distance);
  for (const t of byPriority) {
    if (picked.length >= max) break;
    if (!picked.some((p) => overlaps(p, t))) picked.push(t);
  }
  return picked;
}
