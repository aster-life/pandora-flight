import { AdditiveBlending, BufferAttribute, Color, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';
import { createRng } from '../game/rng';

export interface StreakOptions {
  name: string;
  count: number;
  /** 以鏡頭為中心、無限重複的範圍（公尺） */
  box: Vector3;
  color: string;
  opacity: number;
  /** 粒子本身的速度（m/s）：雨往下掉、風線靜止不動 */
  velocity: Vector3;
  /** 曝光時間（秒）：相對速度 × 它 = 線條長度 */
  exposure: number;
  width: number;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/**
 * 鏡頭四周的細長線條：雨絲與高速風線共用。位置在頂點著色器裡以鏡頭為中心循環，
 * 不管飛多遠都是同一批粒子、一個 draw call；線條方向＝粒子與鏡頭的相對速度，飛越快拉越長。
 */
export class StreakField {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly fallen = new Vector3();

  constructor(private readonly options: StreakOptions) {
    const rng = createRng(options.count);
    const geo = new InstancedBufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 1, 3, 2]);
    geo.setAttribute('iSeed', new InstancedBufferAttribute(Float32Array.from({ length: options.count * 3 }, () => rng()), 3));
    geo.instanceCount = options.count;
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // 線條的正反面取決於鏡頭在哪一側，只畫單面會整批消失
      side: DoubleSide,
      blending: AdditiveBlending,
      uniforms: {
        uBox: { value: options.box },
        uShift: { value: new Vector3() },
        uStreak: { value: new Vector3(0, -1, 0) },
        uWidth: { value: options.width },
        uColor: { value: new Color(options.color) },
        uOpacity: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 iSeed;
        uniform vec3 uBox, uShift, uStreak;
        uniform float uWidth;
        varying vec2 vAt;
        varying float vFade;
        void main() {
          vAt = position.xy;
          vec3 rel = mod(iSeed * uBox + uShift, uBox) - 0.5 * uBox;
          vec4 mv = viewMatrix * vec4(cameraPosition + rel + uStreak * (position.y - 0.5), 1.0);
          vec3 across = cross((viewMatrix * vec4(uStreak, 0.0)).xyz, mv.xyz);
          float len = length(across);
          // 遠處的線條至少留一個像素寬，才不會閃爍
          if (len > 1e-4) mv.xyz += across / len * position.x * max(uWidth, -mv.z * 0.0007);
          // 貼近鏡頭與接近範圍邊緣時淡出，循環時看不出突然出現
          vFade = smoothstep(2.0, 9.0, -mv.z) * (1.0 - smoothstep(0.55, 1.0, length(rel / (0.5 * uBox))));
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vAt;
        varying float vFade;
        void main() {
          float along = smoothstep(0.0, 0.35, vAt.y) * smoothstep(1.0, 0.65, vAt.y);
          gl_FragColor = vec4(uColor, (1.0 - vAt.x * vAt.x) * along * vFade * uOpacity);
        }
      `,
    });
    this.mesh = new Mesh(geo, material);
    this.mesh.name = options.name;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    this.mesh.visible = false;
  }

  /** 只畫這個比例的線條；位置是亂數，少畫幾條看不出缺口 */
  setDensity(density: number): void {
    this.mesh.geometry.instanceCount = Math.round(this.options.count * density);
  }

  /** power：0～1 濃淡，0 就完全不畫；viewer：鏡頭移動速度（m/s） */
  update(dt: number, camera: Vector3, viewer: Vector3, power: number, brighten = 1): void {
    this.mesh.visible = power > 0.01;
    if (!this.mesh.visible) return;
    const { velocity, box, exposure, opacity } = this.options;
    const u = this.mesh.material.uniforms;
    this.fallen.addScaledVector(velocity, dt);
    for (const k of ['x', 'y', 'z'] as const) {
      this.fallen[k] = mod(this.fallen[k], box[k]);
      u.uShift.value[k] = mod(this.fallen[k] - camera[k], box[k]);
    }
    u.uStreak.value.copy(velocity).sub(viewer).multiplyScalar(exposure);
    u.uOpacity.value = opacity * power * brighten;
  }
}
