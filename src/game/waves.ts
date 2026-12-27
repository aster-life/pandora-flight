import { COMBAT, WAVES } from './config';

export type WaveSignal =
  /** 該生成目前這一波了 */
  | 'spawn'
  /** 目前這一波清空，後面還有下一波 */
  | 'cleared'
  /** 最後一波清空 */
  | 'complete';

/** 波次推進：生成 → 清空 → 2 秒提示 → 下一波。只管節奏，不認識敵機。 */
export class WaveDirector {
  /** 目前波次（0 起算） */
  index = 0;
  private state: 'pending' | 'active' | 'intermission' | 'done' = 'pending';
  private timer = 0;

  constructor(
    readonly total: number = WAVES.length,
    readonly gap: number = COMBAT.intermission,
  ) {}

  get inIntermission(): boolean {
    return this.state === 'intermission';
  }

  reset(): void {
    this.index = 0;
    this.state = 'pending';
    this.timer = 0;
  }

  step(dt: number, alive: number): WaveSignal | null {
    switch (this.state) {
      case 'pending':
        this.state = 'active';
        return 'spawn';
      case 'active':
        if (alive > 0) return null;
        if (this.index >= this.total - 1) {
          this.state = 'done';
          return 'complete';
        }
        this.state = 'intermission';
        this.timer = this.gap;
        return 'cleared';
      case 'intermission':
        this.timer -= dt;
        if (this.timer > 1e-9) return null;
        this.index++;
        this.state = 'active';
        return 'spawn';
      case 'done':
        return null;
    }
  }
}
