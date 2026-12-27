import type { GameInput } from '../game/session';

const UP = new Set(['KeyW', 'ArrowUp']);
const DOWN = new Set(['KeyS', 'ArrowDown']);
const LEFT = new Set(['KeyA', 'ArrowLeft']);
const RIGHT = new Set(['KeyD', 'ArrowRight']);
/** 滑鼠左鍵與觸控按鈕以虛擬鍵名記錄，和鍵盤共用同一套狀態 */
const MOUSE = 'MouseLeft';
export const TOUCH_FIRE = 'TouchFire';
export const TOUCH_BOOST = 'TouchBoost';
const BOOST = new Set(['Space', TOUCH_BOOST]);
const FIRE = new Set(['KeyF', 'Enter', 'NumpadEnter', MOUSE, TOUCH_FIRE]);
/** 這些鍵在遊戲中不應觸發頁面捲動或按鈕 */
const CAPTURED = new Set([...UP, ...DOWN, ...LEFT, ...RIGHT, ...BOOST]);

export interface InputActions {
  onRestart(): void;
  onToggleMute(): void;
  /** Enter 在開場畫面等同按下開始；回傳 true 代表這次 Enter 已被用掉，不當成射擊 */
  onStart(): boolean;
}

/**
 * 鍵盤、滑鼠與觸控輸入：方向、衝刺、射擊為持續按住；R／M 為單次觸發（忽略長按重複）。
 * 視窗失焦時清空按鍵，避免切回來時鳥一直轉圈或一直射擊。
 */
export class GameControls {
  private readonly down = new Set<string>();
  /** 這一幀之間點過射擊鍵：即使在兩幀之間按下又放開，也保證射出一箭 */
  private tapped = false;
  inverted = false;
  /** 虛擬搖桿目前的方向，-1～1；由 touchControls.ts 寫入 */
  readonly stick = { turn: 0, pitch: 0 };

  constructor(
    private readonly actions: InputActions,
    canvas: HTMLElement,
  ) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clear);
    document.addEventListener('visibilitychange', this.clear);
    // 只有點在 3D 畫面上才算射擊；點按鈕不會誤射
    canvas.addEventListener('pointerdown', (e) => {
      // 手指點畫面不算：觸控有自己的射箭鈕，才不會調整握姿時誤射
      if (e.button === 0 && e.pointerType !== 'touch') this.press(MOUSE);
    });
    window.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.release(MOUSE);
    });
    window.addEventListener('pointercancel', () => this.release(MOUSE));
  }

  press(code: string): void {
    this.down.add(code);
    if (FIRE.has(code)) this.tapped = true;
  }

  release(code: string): void {
    this.down.delete(code);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // 焦點在「玩法與補給說明」時，Space 與 Enter 是展開、收合，不是衝刺也不是開戰
    if (e.target instanceof HTMLElement && e.target.tagName === 'SUMMARY' && /^(Space|Enter|NumpadEnter)$/.test(e.code)) return;
    if (CAPTURED.has(e.code)) {
      e.preventDefault();
      this.down.add(e.code);
      return;
    }
    if (e.repeat) {
      // 按住 Enter 連射到分出勝負時，長按重複不能順便按下結算面板的按鈕
      if (FIRE.has(e.code)) e.preventDefault();
      return;
    }
    if (e.code === 'KeyR') this.actions.onRestart();
    else if (e.code === 'KeyM') this.actions.onToggleMute();
    else if (FIRE.has(e.code)) {
      if (e.code !== 'KeyF') {
        // 焦點在按鈕上時，Enter 是按按鈕
        if (e.target instanceof HTMLButtonElement || this.actions.onStart()) return;
      }
      this.press(e.code);
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.release(e.code);
  };

  readonly clear = (): void => {
    this.down.clear();
    this.tapped = false;
    this.stick.turn = this.stick.pitch = 0;
  };

  private any(keys: Set<string>): boolean {
    for (const k of keys) if (this.down.has(k)) return true;
    return false;
  }

  /** 每幀讀一次 */
  read(): GameInput {
    let pitch = (this.any(UP) ? 1 : 0) - (this.any(DOWN) ? 1 : 0) + this.stick.pitch;
    if (this.inverted) pitch = -pitch;
    const fire = this.tapped || this.any(FIRE);
    this.tapped = false;
    return {
      pitch,
      turn: (this.any(RIGHT) ? 1 : 0) - (this.any(LEFT) ? 1 : 0) + this.stick.turn,
      boost: this.any(BOOST),
      fire,
    };
  }
}
