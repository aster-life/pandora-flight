/** 會用來玩遊戲的實體按鍵：按了就代表改用鍵盤 */
const PLAY_KEYS = /^(Key[WASDFRM]|Arrow|Space|Enter)/;

/**
 * 目前用手指還是滑鼠鍵盤操作。手機與平板一開始就是觸控；觸控筆電預設是滑鼠鍵盤，
 * 手指碰到畫面才換成觸控介面，再按鍵盤就換回來。樣式靠 <html class="touch"> 切換。
 */
export class TouchMode {
  private on = window.matchMedia('(pointer: coarse)').matches;
  /** 按在按鈕或面板上時，先記著要換成哪一種，等這次點擊送達再換 */
  private waiting: boolean | null = null;
  /** 切換時通知：版面與畫面尺寸要重新計算 */
  onChange = () => {};

  constructor() {
    this.apply();
    window.addEventListener(
      'pointerdown',
      (e) => {
        this.waiting = null;
        // 觸控筆與繪圖板的筆兩種介面都能用，維持現狀
        if (e.pointerType === 'pen') return;
        const touch = e.pointerType === 'touch';
        // 馬上換版面的話，按鈕會從手指底下移走，點到旁邊那顆
        if ((e.target as Element).closest?.('.toggle, .panel')) this.waiting = touch;
        else this.set(touch);
      },
      true,
    );
    window.addEventListener('click', () => {
      if (this.waiting !== null) this.set(this.waiting);
      this.waiting = null;
    });
    window.addEventListener('keydown', (e) => PLAY_KEYS.test(e.code) && this.set(false), true);
    // 雙指縮放、長按選單、拖曳捲動與下拉重整：CSS 擋不住的瀏覽器由這裡擋；面板內容太長時仍可捲動
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('contextmenu', (e) => this.on && e.preventDefault());
    document.addEventListener('touchmove', (e) => (e.touches.length > 1 || !(e.target as Element).closest?.('.panel')) && e.cancelable && e.preventDefault(), { passive: false });
  }

  get active(): boolean {
    return this.on;
  }

  private set(on: boolean): void {
    if (this.on === on) return;
    this.on = on;
    this.apply();
    this.onChange();
  }

  private apply(): void {
    document.documentElement.classList.toggle('touch', this.on);
  }
}
