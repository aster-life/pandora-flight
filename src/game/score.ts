import { SCORE, type EnemyKind } from './config';

/** 戰鬥積分與連段：10 秒內接連擊落就累加，第 n 連段的得分是 n 倍。 */
export class ScoreBoard {
  score = 0;
  /** 目前連段；0 = 沒有進行中的連段 */
  combo = 0;
  best = 0;
  /** 連段還剩幾秒 */
  comboLeft = 0;

  reset(): void {
    this.score = 0;
    this.combo = 0;
    this.best = 0;
    this.comboLeft = 0;
  }

  step(dt: number): void {
    if (this.combo === 0) return;
    this.comboLeft = Math.max(0, this.comboLeft - dt);
    if (this.comboLeft === 0) this.combo = 0;
  }

  /** 擊落一架，回傳這次得到的分數 */
  kill(kind: EnemyKind): number {
    this.combo++;
    this.best = Math.max(this.best, this.combo);
    this.comboLeft = SCORE.comboWindow;
    const points = SCORE.kill[kind] * this.combo;
    this.score += points;
    return points;
  }

  /** 打破砲艇護罩：固定加分，不是擊落，所以不影響連段 */
  shieldBreak(): void {
    this.score += SCORE.shieldBreak;
  }
}
