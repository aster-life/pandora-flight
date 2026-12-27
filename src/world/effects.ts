import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  NormalBlending,
  Points,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  type Texture,
  Vector3,
} from 'three';

export interface BurstOptions {
  count: number;
  color: Color;
  speed: number;
  life: number;
  size: number;
  /** 額外整體速度（例如跟著玩家前進方向） */
  inherit?: Vector3;
}

/** glow：發光粒子，越來越小直到熄滅；smoke：不發光的煙，邊飄邊散開變淡 */
export type ParticleStyle = 'glow' | 'smoke';
const SMOKE_ALPHA = 0.72;
/** 單一粒子在畫面上最大幾像素：煙要能連成一片，發光粒子則不能蓋住視線 */
const MAX_PIXELS = { glow: 90, smoke: 210 } as const;

/**
 * 粒子爆發池：固定容量、單一 draw call，擊中、爆炸、補給、撞岩共用；砲艇的濃煙另開一池。
 */
export class ParticleBursts {
  readonly points: Points;
  /** 每次爆發實際噴出多少比例的粒子 */
  density = 1;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly fade: Float32Array;
  private readonly baseSize: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private cursor = 0;
  private readonly material: ShaderMaterial;

  constructor(
    glow: Texture,
    private readonly capacity = 1400,
    private readonly style: ParticleStyle = 'glow',
  ) {
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.size = new Float32Array(capacity);
    this.fade = new Float32Array(capacity).fill(1);
    this.baseSize = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new BufferAttribute(this.col, 3));
    geo.setAttribute('aSize', new BufferAttribute(this.size, 1));
    geo.setAttribute('aFade', new BufferAttribute(this.fade, 1));
    this.material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: style === 'glow' ? AdditiveBlending : NormalBlending,
      vertexColors: true,
      uniforms: { uMap: { value: glow }, uPixelRatio: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aFade;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vFade;
        void main() {
          vColor = color;
          vFade = aFade;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(aSize * (260.0 / max(-mv.z, 1.0)), ${MAX_PIXELS[style].toFixed(1)}) * uPixelRatio;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vFade;
        void main() {
          vec4 t = texture2D(uMap, gl_PointCoord);
          gl_FragColor = vec4(vColor, t.a * vFade);
          ${style === 'glow' ? '' : '#include <tonemapping_fragment>\n#include <colorspace_fragment>'}
        }
      `,
    });
    this.points = new Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.name = 'bursts';
    this.points.renderOrder = 5;
  }

  get activeCount(): number {
    let n = 0;
    for (let i = 0; i < this.capacity; i++) if (this.life[i] > 0) n++;
    return n;
  }

  spawn(origin: Vector3, opts: BurstOptions): void {
    const count = Math.ceil(opts.count * this.density);
    for (let k = 0; k < count; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;
      // 均勻球面方向
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const sp = opts.speed * (0.35 + Math.random() * 0.65);
      this.pos[i * 3] = origin.x;
      this.pos[i * 3 + 1] = origin.y;
      this.pos[i * 3 + 2] = origin.z;
      this.vel[i * 3] = r * Math.cos(a) * sp + (opts.inherit?.x ?? 0);
      this.vel[i * 3 + 1] = u * sp + (opts.inherit?.y ?? 0);
      this.vel[i * 3 + 2] = r * Math.sin(a) * sp + (opts.inherit?.z ?? 0);
      const tint = 0.8 + Math.random() * 0.4;
      this.col[i * 3] = opts.color.r * tint;
      this.col[i * 3 + 1] = opts.color.g * tint;
      this.col[i * 3 + 2] = opts.color.b * tint;
      this.maxLife[i] = this.life[i] = opts.life * (0.6 + Math.random() * 0.4);
      this.baseSize[i] = opts.size * (0.6 + Math.random() * 0.6);
    }
  }

  clear(): void {
    this.life.fill(0);
    this.size.fill(0);
    (this.points.geometry.attributes.aSize as BufferAttribute).needsUpdate = true;
  }

  update(dt: number, pixelRatio: number): void {
    this.material.uniforms.uPixelRatio.value = pixelRatio;
    const drag = Math.exp(-2.2 * dt);
    for (let i = 0; i < this.capacity; i++) {
      if (this.life[i] <= 0) {
        this.size[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      this.vel[i * 3] *= drag;
      this.vel[i * 3 + 1] *= drag;
      this.vel[i * 3 + 2] *= drag;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.style === 'glow') {
        this.size[i] = this.baseSize[i] * t;
      } else {
        this.size[i] = this.baseSize[i] * (1 - 0.65 * t * t);
        this.fade[i] = SMOKE_ALPHA * t * Math.min(1, (1 - t) * 8);
      }
    }
    const g = this.points.geometry;
    if (this.style === 'smoke') (g.attributes.aFade as BufferAttribute).needsUpdate = true;
    (g.attributes.position as BufferAttribute).needsUpdate = true;
    (g.attributes.color as BufferAttribute).needsUpdate = true;
    (g.attributes.aSize as BufferAttribute).needsUpdate = true;
  }
}

const FIRE_CAPACITY = 72;
/** 火球由亮到暗的色階 */
const FIRE_RAMP = ['#fff3c4', '#ffb23a', '#ff5a1f', '#7a1a26', '#000000'].map((c) => new Color(c));

/** 火球材質：正對鏡頭處最亮、邊緣柔和，加法混色讓重疊處自然變白熱；顏色轉黑即熄滅。 */
function createFireMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec3 vTint;
      varying vec3 vNormalV;
      varying vec3 vView;
      varying vec3 vDir;
      void main() {
        vTint = instanceColor;
        vDir = position;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vNormalV = normalize(mat3(modelViewMatrix * instanceMatrix) * normalize(position));
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vTint;
      varying vec3 vNormalV;
      varying vec3 vView;
      varying vec3 vDir;
      void main() {
        float facing = clamp(dot(normalize(vNormalV), normalize(vView)), 0.0, 1.0);
        // 火轉紅降溫時從表面破開成一縷一縷，不會變成一顆顆紅色圓球擋住後面的聖樹
        float cool = 1.0 - smoothstep(0.1, 0.95, vTint.r);
        float torn = 0.5 + 0.25 * (sin(vDir.x * 5.3 + vDir.y * 3.1) + sin(vDir.z * 6.1 - vDir.x * 2.7 + 1.3));
        float body = smoothstep(0.05, 0.8, facing) * mix(1.0, smoothstep(0.35, 0.8, torn), cool);
        gl_FragColor = vec4(vTint * (0.4 + 0.95 * facing * facing), body);
      }
    `,
  });
}

/** 低面數火球：一團多面體往外炸開、先脹後縮，顏色由亮黃轉橘紅再熄滅。單一 draw call。 */
export class Fireballs {
  readonly mesh: InstancedMesh;
  private readonly pos = Array.from({ length: FIRE_CAPACITY }, () => new Vector3());
  private readonly vel = Array.from({ length: FIRE_CAPACITY }, () => new Vector3());
  private readonly age = new Float32Array(FIRE_CAPACITY).fill(99);
  private readonly life = new Float32Array(FIRE_CAPACITY).fill(1);
  private readonly size = new Float32Array(FIRE_CAPACITY);
  private cursor = 0;
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly s = new Vector3();
  private readonly c = new Color();
  private readonly axis = new Vector3(0.4, 1, 0.3).normalize();

  constructor() {
    this.mesh = new InstancedMesh(new IcosahedronGeometry(1, 1), createFireMaterial(), FIRE_CAPACITY);
    this.mesh.renderOrder = 6;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.name = 'fireballs';
    for (let i = 0; i < FIRE_CAPACITY; i++) this.mesh.setColorAt(i, FIRE_RAMP[0]);
  }

  get activeCount(): number {
    let n = 0;
    for (let i = 0; i < FIRE_CAPACITY; i++) if (this.age[i] < this.life[i]) n++;
    return n;
  }

  explode(origin: Vector3, radius: number, chunks: number): void {
    for (let k = 0; k < chunks; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % FIRE_CAPACITY;
      const core = k === 0;
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      this.vel[i].set(r * Math.cos(a), u, r * Math.sin(a)).multiplyScalar(core ? 0 : radius * (1.2 + Math.random() * 1.6));
      this.pos[i].copy(origin);
      this.age[i] = core ? 0 : -Math.random() * 0.06;
      this.life[i] = core ? 0.55 : 0.5 + Math.random() * 0.5;
      this.size[i] = core ? radius : radius * (0.25 + Math.random() * 0.35);
    }
  }

  clear(): void {
    this.age.fill(99);
  }

  update(dt: number): void {
    let any = false;
    const drag = Math.exp(-2.6 * dt);
    for (let i = 0; i < FIRE_CAPACITY; i++) {
      const t = this.age[i] / this.life[i];
      if (t >= 1) {
        this.mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0));
        continue;
      }
      any = true;
      this.age[i] += dt;
      this.pos[i].addScaledVector(this.vel[i].multiplyScalar(drag), dt);
      const k = Math.max(0, Math.min(1, t));
      const swell = k < 0.25 ? 0.35 + (k / 0.25) * 0.65 : 1 - ((k - 0.25) / 0.75) ** 2;
      this.s.setScalar(Math.max(0.001, this.size[i] * swell));
      this.q.setFromAxisAngle(this.axis, i * 1.7 + this.age[i] * 5);
      this.mesh.setMatrixAt(i, this.m.compose(this.pos[i], this.q, this.s));
      const f = k * (FIRE_RAMP.length - 1);
      const j = Math.min(FIRE_RAMP.length - 2, Math.floor(f));
      this.mesh.setColorAt(i, this.c.copy(FIRE_RAMP[j]).lerp(FIRE_RAMP[j + 1], f - j));
    }
    this.mesh.visible = any;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

const WAVE_CAPACITY = 10;

/** 爆炸衝擊波：由中心往外擴張、邊緣發亮的球面。單一 draw call。 */
export class Shockwaves {
  readonly mesh: InstancedMesh;
  private readonly slots = Array.from({ length: WAVE_CAPACITY }, () => ({ at: new Vector3(), color: new Color(), radius: 0, age: 1, life: 1 }));
  private cursor = 0;
  private readonly m = new Matrix4();
  private readonly c = new Color();

  constructor() {
    this.mesh = new InstancedMesh(
      new SphereGeometry(1, 56, 34),
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec3 vTint;
          varying vec3 vNormalV;
          varying vec3 vView;
          varying vec3 vDir;
          varying float vNear;
          void main() {
            vTint = instanceColor;
            vDir = position;
            vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            // 掃到鏡頭前時淡掉，不會有大片弧線蓋住畫面
            vNear = smoothstep(18.0, 75.0, -mv.z);
            vNormalV = normalize(mat3(modelViewMatrix * instanceMatrix) * position);
            vView = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: /* glsl */ `
          varying vec3 vTint;
          varying vec3 vNormalV;
          varying vec3 vView;
          varying vec3 vDir;
          varying float vNear;
          void main() {
            // 最外緣淡出，看不出球面的折線；光環集中在邊緣內側，斷成幾段薄弧
            float facing = abs(dot(normalize(vNormalV), normalize(vView)));
            float rim = pow(max(1.0 - facing, 0.0), 13.0) * smoothstep(0.0, 0.1, facing);
            float torn = smoothstep(-0.7, 0.9, sin(vDir.x * 5.1 + 0.6) + sin(vDir.y * 6.7) + sin(vDir.z * 4.3 + 2.0));
            gl_FragColor = vec4(vTint * rim * mix(0.12, 1.15, torn) * vNear, 1.0);
          }
        `,
      }),
      WAVE_CAPACITY,
    );
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 6;
    this.mesh.name = 'shockwaves';
    for (let i = 0; i < WAVE_CAPACITY; i++) this.mesh.setColorAt(i, this.c.set(0));
  }

  get activeCount(): number {
    return this.slots.filter((s) => s.age < s.life).length;
  }

  /** radius：擴張到多大（公尺）；life：花多久（秒） */
  spawn(origin: Vector3, radius: number, color: Color, life = 0.7): void {
    const s = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % WAVE_CAPACITY;
    s.at.copy(origin);
    s.color.copy(color);
    s.radius = radius;
    s.age = 0;
    s.life = life;
  }

  clear(): void {
    for (const s of this.slots) s.age = s.life;
  }

  update(dt: number): void {
    let any = false;
    this.slots.forEach((s, i) => {
      s.age += dt;
      const t = Math.min(1, s.age / s.life);
      if (t < 1) any = true;
      const r = t < 1 ? s.radius * (1 - (1 - t) ** 3) : 0;
      this.mesh.setMatrixAt(i, this.m.makeScale(r, r, r).setPosition(s.at));
      this.mesh.setColorAt(i, this.c.copy(s.color).multiplyScalar(1.5 * (1 - t) ** 1.5));
    });
    this.mesh.visible = any;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
  }
}

/** 每幀重填的光暈點集合：敵機燈號、能量彈、箭矢共用一個 draw call。 */
export class GlowPoints {
  readonly points: Points;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly material: ShaderMaterial;
  private n = 0;

  constructor(
    glow: Texture,
    private readonly capacity: number,
    maxPixels = 110,
  ) {
    this.pos = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.size = new Float32Array(capacity);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    geo.setAttribute('color', new BufferAttribute(this.col, 3).setUsage(DynamicDrawUsage));
    geo.setAttribute('aSize', new BufferAttribute(this.size, 1).setUsage(DynamicDrawUsage));
    this.material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexColors: true,
      blending: AdditiveBlending,
      uniforms: { uMap: { value: glow }, uPixelRatio: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float aSize;
        uniform float uPixelRatio;
        varying vec3 vColor;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(aSize * (520.0 / max(-mv.z, 1.0)), ${maxPixels.toFixed(1)}) * uPixelRatio;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        void main() {
          float a = texture2D(uMap, gl_PointCoord).a;
          // 中心更亮但保留自己的顏色，紅燈不會被洗成白燈
          gl_FragColor = vec4(vColor * (0.7 + 1.5 * a * a * a) + a * a * a * 0.12, a);
        }
      `,
    });
    this.points = new Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  begin(): void {
    this.n = 0;
  }

  add(p: Vector3, color: Color, size: number): void {
    if (this.n >= this.capacity) return;
    p.toArray(this.pos, this.n * 3);
    color.toArray(this.col, this.n * 3);
    this.size[this.n++] = size;
  }

  end(pixelRatio: number): void {
    this.material.uniforms.uPixelRatio.value = pixelRatio;
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    for (const name of ['position', 'color', 'aSize']) (g.attributes[name] as BufferAttribute).needsUpdate = true;
  }
}
