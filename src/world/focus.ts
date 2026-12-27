import { type PerspectiveCamera, Vector2, Vector3, Vector4 } from 'three';

/** 目標周圍的背景光最多壓低這麼多 */
export const FOCUS_DIM = 0.52;
/** 壓低與恢復的時間（秒） */
export const FOCUS_SECONDS = 0.18;

/**
 * 背景發光層共用的「讓位」數值：鎖定的敵機在畫面上的位置、範圍與壓低的程度。
 * 只有聖樹花絲、光柱、氣流這類背景光會讀它；護盾、雷射、箭矢、補給與受擊警告都不受影響。
 */
export const focus = {
  /** x、y：以畫面高為單位、左下為原點；z：完全壓低的半徑；w：壓低程度 0～1 */
  uFocus: { value: new Vector4(0, 0, 0, 0) },
  uViewport: { value: new Vector2(1, 1) },
};

/** 著色器裡乘在發光強度上：目標附近 1 − 壓低程度，往外柔和回到 1 */
export const FOCUS_PARS = /* glsl */ `
  uniform vec4 uFocus;
  uniform vec2 uViewport;
  float focusDim() {
    float d = distance(gl_FragCoord.xy / uViewport.y, uFocus.xy);
    return 1.0 - uFocus.w * (1.0 - smoothstep(uFocus.z, uFocus.z * 2.1 + 0.05, d));
  }`;

export interface FocusTarget {
  position: Vector3;
  /** 機身半徑（公尺） */
  radius: number;
}

const view = new Vector3();

/** 每幀更新：target 是玩家正在對付的敵機；沒有目標或目標在畫面外就慢慢恢復 */
export function updateFocus(target: FocusTarget | null, camera: PerspectiveCamera, width: number, height: number, dt: number): void {
  const f = focus.uFocus.value;
  focus.uViewport.value.set(width, height);
  let goal = 0;
  if (target) {
    camera.updateMatrixWorld();
    view.copy(target.position).applyMatrix4(camera.matrixWorldInverse);
    const depth = -view.z;
    if (depth > 1) {
      const scale = 1 / (2 * depth * Math.tan((camera.fov * Math.PI) / 360));
      const x = view.x * scale + (0.5 * width) / height;
      const y = view.y * scale + 0.5;
      const margin = target.radius * scale;
      if (x > -margin && x < width / height + margin && y > -margin && y < 1 + margin) {
        goal = FOCUS_DIM;
        // 機身外再多留約一個機身高度
        f.x = x;
        f.y = y;
        f.z = Math.min(0.42, Math.max(0.05, margin * 1.9));
      }
    }
  }
  const step = (FOCUS_DIM / FOCUS_SECONDS) * dt;
  f.w = f.w < goal ? Math.min(goal, f.w + step) : Math.max(goal, f.w - step);
}

/** 重來一局：立刻恢復，不留下上一局的暗區 */
export function clearFocus(): void {
  focus.uFocus.value.w = 0;
}
