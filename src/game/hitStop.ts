/** 頓幀期間的時間流速（不完全停住，粒子與鏡頭仍有一點動態） */
const SLOW = 0.06;

/** 命中頓幀：重擊的瞬間讓整個遊戲時間慢下來幾十毫秒，打擊感更重。 */
export class HitStop {
  private left = 0;

  /** 真實秒數；已在頓幀中時取較長者，不累加 */
  trigger(seconds: number): void {
    this.left = Math.max(this.left, seconds);
  }

  clear(): void {
    this.left = 0;
  }

  /** 輸入真實經過時間，回傳遊戲應推進的時間 */
  apply(dt: number): number {
    if (this.left <= 0) return dt;
    const held = Math.min(this.left, dt);
    this.left -= held;
    return dt - held * (1 - SLOW);
  }
}
