import { PerspectiveCamera, Vector3 } from 'three';
import { FLIGHT, WORLD } from '../game/config';
import { resolveCollisions, type Collider } from '../game/collision';

const BASE_FOV = 68;
/** 左右至少看得到這麼寬（度）；直式手機照原本的視角只剩 35 度，敵機一轉就出畫面 */
const MIN_ACROSS = 50;

/** 依畫面長寬比決定垂直視角：橫式不變，直式拉高到左右夠寬 */
export function fovFor(base: number, aspect: number): number {
  const needed = (Math.atan(Math.tan((MIN_ACROSS * Math.PI) / 360) / aspect) * 360) / Math.PI;
  return Math.max(base, needed);
}

/** 預覽環繞聖樹的半徑：小於空戰空域半徑，鏡頭不會穿過外圍的山 */
const PREVIEW_RADIUS = 118;
/** 鏡頭與注視點高出靈鳥的距離 */
const CAMERA_LIFT = 6.4;
const LOOK_LIFT = 5.2;

/**
 * 第三人稱跟隨鏡頭：
 * - 預覽：環繞浮空山群緩慢運鏡。
 * - 飛行：平滑追尾，高速時 FOV 拉開、撞毀敵機時短暫 FOV 衝擊，撞擊與中彈時輕微震動。
 *   視線與飛行方向大致平行、靈鳥落在畫面下半，正中央留給準心圈。
 * - 鏡頭本身也會被推出岩石，避免畫面卡進山裡。
 */
export class CameraRig {
  private readonly lookTarget = new Vector3();
  private readonly desired = new Vector3();
  private readonly desiredLook = new Vector3();
  private fovKick = 0;
  private shake = 0;
  private blend = 0;
  private readonly scratch = new Vector3();
  /** 追尾距離倍率（1 = 正常；僅供 ?debug=1 的騎士特寫截圖使用） */
  distanceScale = 1;

  constructor(readonly camera: PerspectiveCamera) {
    camera.fov = BASE_FOV;
  }

  kickFov(amount = 12): void {
    this.fovKick = Math.max(this.fovKick, amount);
  }

  addShake(amount = 0.8): void {
    this.shake = Math.max(this.shake, amount);
  }

  /** 進入飛行時從目前位置平滑接手 */
  beginChase(): void {
    this.blend = 0;
  }

  /** 重飛時直接把鏡頭放到鳥後方，不從遠處飄回來 */
  snapBehind(position: Vector3, forward: Vector3): void {
    this.camera.position.copy(position).addScaledVector(forward, -20).add(new Vector3(0, CAMERA_LIFT, 0));
    this.lookTarget.copy(position).addScaledVector(forward, 12).add(new Vector3(0, LOOK_LIFT, 0));
    this.camera.lookAt(this.lookTarget);
    this.blend = 1;
  }

  updatePreview(time: number, dt: number): void {
    const angle = time * 0.05 + 0.6;
    const center = this.scratch.set(WORLD.centerX, 122, WORLD.centerZ);
    this.desired.set(center.x + Math.cos(angle) * PREVIEW_RADIUS, 160 + Math.sin(time * 0.11) * 18, center.z + Math.sin(angle) * PREVIEW_RADIUS);
    // 注視點往鏡頭左側偏，讓聖樹出現在開場面板右邊而不是被它蓋住（窄視窗時面板置中，不偏移）
    const shift = this.camera.aspect > 1.2 ? -PREVIEW_RADIUS * 0.42 : 0;
    center.x += Math.sin(angle) * shift;
    center.z -= Math.cos(angle) * shift;
    this.camera.position.lerp(this.desired, 1 - Math.exp(-1.5 * dt));
    this.lookTarget.lerp(center, 1 - Math.exp(-2 * dt));
    this.camera.lookAt(this.lookTarget);
    this.applyFov(0, dt);
  }

  updateChase(
    dt: number,
    position: Vector3,
    forward: Vector3,
    speed: number,
    roll: number,
    colliders: readonly Collider[],
  ): void {
    this.blend = Math.min(1, this.blend + dt * 0.8);
    // 水平化的後方位置，避免俯衝時鏡頭翻到正上方
    const back = this.scratch.set(forward.x, forward.y * 0.5, forward.z).normalize();
    const speedT = Math.max(0, Math.min(1, (speed - FLIGHT.cruiseSpeed) / (FLIGHT.burstMaxSpeed - FLIGHT.cruiseSpeed)));
    const distance = (19 + speedT * 5) * this.distanceScale;
    this.desired.copy(position).addScaledVector(back, -distance).add(new Vector3(0, CAMERA_LIFT * this.distanceScale, 0));
    this.desiredLook.copy(position).addScaledVector(forward, 12).add(new Vector3(0, LOOK_LIFT * this.distanceScale, 0));

    const follow = 1 - Math.exp(-(1.5 + 4.5 * this.blend) * dt);
    this.camera.position.lerp(this.desired, follow);
    this.lookTarget.lerp(this.desiredLook, 1 - Math.exp(-8 * dt));

    // 鏡頭也不能穿進岩石
    resolveCollisions(this.camera.position, new Vector3(), colliders, 1.5);

    if (this.shake > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake;
      this.shake *= Math.exp(-6 * dt);
    }
    this.camera.lookAt(this.lookTarget);
    this.camera.rotateZ(roll * 0.22);
    this.applyFov(speedT, dt);
  }

  private applyFov(speedT: number, dt: number): void {
    this.fovKick *= Math.exp(-3 * dt);
    const target = fovFor(BASE_FOV, this.camera.aspect) + speedT * 18 + this.fovKick;
    const next = this.camera.fov + (target - this.camera.fov) * (1 - Math.exp(-5 * dt));
    if (Math.abs(next - this.camera.fov) > 0.01) {
      this.camera.fov = next;
      this.camera.updateProjectionMatrix();
    }
  }

  get fov(): number {
    return this.camera.fov;
  }
}
