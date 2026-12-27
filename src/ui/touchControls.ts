import { type GameControls, TOUCH_BOOST, TOUCH_FIRE } from './input';
import { Pad, STICK, stickVector } from './touchStick';

/** 按下、移動、放開都只認同一根手指；手指滑出控制項範圍也繼續算數；離開遊戲畫面時一律當成放開 */
function track(node: HTMLElement, on: { down(e: PointerEvent): void; move?(e: PointerEvent): void; up(): void }): void {
  const pad = new Pad();
  // 從螢幕邊緣滑動會被瀏覽器當成「上一頁」，按在控制項上的手指都不給它判斷
  node.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !pad.press(e.pointerId)) return;
    node.setPointerCapture(e.pointerId);
    node.classList.add('held');
    on.down(e);
  });
  node.addEventListener('pointermove', (e) => pad.owns(e.pointerId) && on.move?.(e));
  const end = (released: boolean) => {
    if (!released) return;
    node.classList.remove('held');
    on.up();
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) node.addEventListener(type, (e) => end(pad.release(e.pointerId)));
  // 接電話、切到別的 App 時，瀏覽器不一定會通知手指放開了
  window.addEventListener('blur', () => end(pad.reset()));
  document.addEventListener('visibilitychange', () => end(pad.reset()));
}

/**
 * 手機與平板的虛擬控制：左下搖桿、右下射箭與衝刺。
 * 搖桿的中心跟著拇指落點走，不必低頭找位置；放開就回到原位。
 */
export function installTouchControls(input: GameControls): void {
  const zone = document.getElementById('touch-stick')!;
  const base = zone.querySelector<HTMLElement>('.stick-base')!;
  const knob = zone.querySelector<HTMLElement>('.stick-knob')!;
  let centre = { x: 0, y: 0 };

  const steer = (e: PointerEvent) => {
    const s = stickVector(e.clientX - centre.x, e.clientY - centre.y);
    input.stick.turn = s.turn;
    input.stick.pitch = s.pitch;
    knob.style.transform = `translate(${s.knobX.toFixed(1)}px, ${s.knobY.toFixed(1)}px)`;
  };
  track(zone, {
    down(e) {
      base.style.transform = '';
      const area = zone.getBoundingClientRect();
      const rest = base.getBoundingClientRect();
      const home = { x: rest.left + rest.width / 2, y: rest.top + rest.height / 2 };
      // 貼著螢幕邊緣按下時，中心往內收，四個方向才都有推桿的空間
      const inside = (at: number, from: number, to: number) => Math.max(from + STICK.radius, Math.min(to - STICK.radius, at));
      centre = { x: inside(e.clientX, area.left, area.right), y: inside(e.clientY, area.top, area.bottom) };
      base.style.transform = `translate(${centre.x - home.x}px, ${centre.y - home.y}px)`;
      steer(e);
    },
    move: steer,
    up() {
      input.stick.turn = input.stick.pitch = 0;
      base.style.transform = knob.style.transform = '';
    },
  });
  for (const [id, code] of [
    ['touch-fire', TOUCH_FIRE],
    ['touch-boost', TOUCH_BOOST],
  ]) {
    track(document.getElementById(id)!, { down: () => input.press(code), up: () => input.release(code) });
  }
}
