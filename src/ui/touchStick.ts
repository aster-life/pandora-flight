/** 虛擬搖桿的運算（純函式，像素座標）與「一個控制項只認一根手指」的規則 */

/** radius：推到底要移動多遠；deadZone：半徑的這個比例以內當成沒有推 */
export const STICK = { radius: 54, deadZone: 0.16 } as const;

export interface StickState {
  /** +1 右轉、-1 左轉 */
  turn: number;
  /** +1 爬升、-1 俯衝 */
  pitch: number;
  /** 桿頭離中心多遠（像素） */
  knobX: number;
  knobY: number;
}

/** 拇指離搖桿中心的位移 → 轉向與爬升；螢幕的 y 往下為正，往上推是爬升 */
export function stickVector(dx: number, dy: number): StickState {
  const reach = Math.hypot(dx, dy);
  if (reach === 0) return { turn: 0, pitch: 0, knobX: 0, knobY: 0 };
  const push = Math.min(1, reach / STICK.radius);
  const amount = Math.max(0, push - STICK.deadZone) / (1 - STICK.deadZone);
  const [ux, uy] = [dx / reach, dy / reach];
  return { turn: ux * amount, pitch: -uy * amount, knobX: ux * push * STICK.radius, knobY: uy * push * STICK.radius };
}

/** 記住是哪根手指按下的：其他手指碰到、放開都不算數，左右手同時操作才不會打架 */
export class Pad {
  private finger: number | null = null;

  press(id: number): boolean {
    if (this.finger !== null) return false;
    this.finger = id;
    return true;
  }

  owns(id: number): boolean {
    return this.finger === id;
  }

  release(id: number): boolean {
    if (this.finger !== id) return false;
    return this.reset();
  }

  /** 不管是哪根手指都放開；原本就沒有按著回 false */
  reset(): boolean {
    const held = this.finger !== null;
    this.finger = null;
    return held;
  }
}
