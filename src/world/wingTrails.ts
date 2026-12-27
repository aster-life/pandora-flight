import { AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial, Vector3 } from 'three';
import { fromScreen } from '../game/tone';

/** 每條光軌的節點數與總時間（秒） */
const NODES = 52;
const LIFE = 0.85;
/** 一幀移動超過這個距離就當成瞬移（重來、換位置），光軌從新位置重新開始 */
const TELEPORT = 25;

/** 兩側翼尖拖出的光軌：世界座標的細帶，永遠面向鏡頭；速度越快越亮。 */
export class WingTrails {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly heads = [new Vector3(), new Vector3()];
  private readonly points: Float32Array;
  private readonly position: BufferAttribute;
  private readonly tangent: BufferAttribute;
  private readonly between = new Vector3();
  private started = false;
  private wait = 0;

  constructor() {
    const count = 2 * NODES * 2;
    this.points = new Float32Array(2 * NODES * 3);
    this.position = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
    this.tangent = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
    const side = new Float32Array(count * 2);
    const index: number[] = [];
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < NODES; i++) {
        const v = (t * NODES + i) * 2;
        side.set([-1, i / (NODES - 1), 1, i / (NODES - 1)], v * 2);
        if (i < NODES - 1) index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      }
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', this.position);
    geo.setAttribute('aTangent', this.tangent);
    geo.setAttribute('aSide', new BufferAttribute(side, 2));
    geo.setIndex(index);
    this.mesh = new Mesh(
      geo,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
        uniforms: { uPower: { value: 0 }, uNear: { value: fromScreen('#7fdfe6') }, uFar: { value: fromScreen('#b98ad0') } },
        vertexShader: /* glsl */ `
          attribute vec3 aTangent;
          attribute vec2 aSide;
          varying vec2 vSide;
          varying float vNear;
          void main() {
            vSide = aSide;
            vec4 mv = viewMatrix * vec4(position, 1.0);
            vec3 t = (viewMatrix * vec4(aTangent, 0.0)).xyz;
            vec3 across = cross(t, mv.xyz);
            float len = length(across);
            // 尾端會從鏡頭兩側掠過：越靠近鏡頭越細越淡，才不會變成擋視線的寬帶
            float ahead = max(-mv.z, 0.0);
            vNear = smoothstep(1.0, 7.0, ahead);
            // 從翼尖的一個點開始展開，再往尾端收細
            if (len > 1e-4) mv.xyz += across / len * aSide.x * 0.15 * min(1.0, ahead / 12.0) * smoothstep(0.0, 0.12, aSide.y) * (1.0 - 0.75 * aSide.y);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uPower;
          uniform vec3 uNear;
          uniform vec3 uFar;
          varying vec2 vSide;
          varying float vNear;
          void main() {
            float edge = 1.0 - vSide.x * vSide.x;
            float fade = (1.0 - vSide.y) * (1.0 - vSide.y);
            gl_FragColor = vec4(mix(uNear, uFar, vSide.y), edge * fade * vNear * uPower * 0.5);
          }
        `,
      }),
    );
    this.mesh.name = 'wing-trails';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
  }

  /** tips：兩側翼尖的世界座標；power：0～1 亮度 */
  update(dt: number, tips: readonly [Vector3, Vector3], power: number): void {
    const jumped = !this.started || tips[0].distanceTo(this.heads[0]) > TELEPORT;
    this.wait += dt;
    const step = LIFE / (NODES - 1);
    // 節點以固定時間間隔往後推，光軌長度才不會跟著幀率改變
    const shift = Math.min(NODES - 1, Math.floor(this.wait / step));
    this.wait -= Math.floor(this.wait / step) * step;
    for (let t = 0; t < 2; t++) {
      const base = t * NODES * 3;
      if (jumped) {
        for (let i = 0; i < NODES; i++) tips[t].toArray(this.points, base + i * 3);
      } else {
        for (let k = 0; k < shift; k++) {
          this.points.copyWithin(base + 3, base, base + (NODES - 1) * 3);
          // 一幀跨過好幾個間隔時，中間的節點用直線補上
          this.between.lerpVectors(this.heads[t], tips[t], k / shift).toArray(this.points, base + 3);
        }
        tips[t].toArray(this.points, base);
      }
      this.heads[t].copy(tips[t]);
    }
    this.started = true;
    for (let t = 0; t < 2; t++) {
      for (let i = 0; i < NODES; i++) {
        const at = (t * NODES + i) * 3;
        const a = (t * NODES + Math.max(0, i - 1)) * 3;
        const b = (t * NODES + Math.min(NODES - 1, i + 1)) * 3;
        for (let s = 0; s < 2; s++) {
          const v = (t * NODES + i) * 2 + s;
          this.position.setXYZ(v, this.points[at], this.points[at + 1], this.points[at + 2]);
          this.tangent.setXYZ(v, this.points[a] - this.points[b], this.points[a + 1] - this.points[b + 1], this.points[a + 2] - this.points[b + 2]);
        }
      }
    }
    this.position.needsUpdate = true;
    this.tangent.needsUpdate = true;
    this.mesh.material.uniforms.uPower.value = power;
  }
}
