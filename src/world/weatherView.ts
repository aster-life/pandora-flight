import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  type DirectionalLight,
  DoubleSide,
  type Fog,
  Group,
  type HemisphereLight,
  Mesh,
  type PerspectiveCamera,
  ShaderMaterial,
  Vector3,
  type Texture,
} from 'three';
import { bioGlow, type Weather } from '../game/weather';
import { createRng, range } from '../game/rng';
import { air } from './air';
import { createGodRays } from './godRays';
import { lightDirection, type SkyView } from './sky';
import { StreakField } from './streaks';

/** 閃電離鏡頭的水平距離（公尺）：在所有浮空山後方 */
const BOLT_DISTANCE = 1500;
/** 閃電落在鏡頭正前方左右各這麼寬的範圍內（弧度），玩家才看得到，而不是打在背後 */
const BOLT_SPREAD = 0.85;
/** 系統設定要求減少動態時，閃光只留這個比例 */
const REDUCED_FLASH = 0.3;
const FLASH_TINT = new Color('#cfdcff');

/** 各景物共用的天候數值 */
export interface Ambience {
  /** 生物螢光額外亮度 0～1 */
  bio: number;
  /** 不受燈光影響的表面（瀑布、氣流）的亮度，1 = 黃昏 */
  selfLit: number;
  /** 迎雨面的潮濕程度 0～1 */
  wet: number;
  /** 破雲斜光的強度 0～1 */
  shafts: number;
  flash: number;
  /** 系統設定要求減少動態：停掉裝飾性的飄動與脈動 */
  calm: boolean;
  /** 主光照過來的方向 */
  readonly sun: Vector3;
}

export interface WeatherView {
  group: Group;
  readonly ambience: Ambience;
  /** density：雨絲與風線畫多少比例；shafts：要不要畫破雲斜光 */
  setDetail(density: number, shafts: boolean): void;
  /** viewer：玩家的移動速度（決定雨絲傾斜與長度）；wind：順風加速的程度 0～1 */
  update(p: { time: number; dt: number; camera: PerspectiveCamera; viewer: Vector3; wind: number }): void;
}

interface Lights {
  fog: Fog;
  hemi: HemisphereLight;
  sun: DirectionalLight;
  rim: DirectionalLight;
}

/** 一道鋸齒狀的主閃電加上幾條分岔，畫在 -Z 方向的平面上 */
function createBoltGeometry(): BufferGeometry {
  const rng = createRng(2611);
  const position: number[] = [];
  const side: number[] = [];
  const index: number[] = [];
  const ribbon = (x: number, y: number, toY: number, lean: number, width: number, strength: number, forks: number) => {
    const steps = Math.max(4, Math.round((y - toY) / 34));
    let from: number | null = null;
    for (let i = 0; i <= steps; i++) {
      const w = width * (1 - 0.6 * (i / steps));
      const v = position.length / 3;
      position.push(x - w, y, 0, x + w, y, 0);
      side.push(-1, strength * (1 - 0.55 * (i / steps)), 1, strength * (1 - 0.55 * (i / steps)));
      if (from !== null) index.push(from, from + 1, v, from + 1, v + 1, v);
      from = v;
      if (forks > 0 && i > 1 && rng() < 0.34) {
        ribbon(x, y, y - range(rng, 130, 260), (rng() < 0.5 ? -1 : 1) * range(rng, 14, 30), width * 0.5, strength * 0.5, 0);
        forks--;
      }
      y -= (y - toY) / Math.max(1, steps - i);
      x += lean + range(rng, -26, 26);
    }
  };
  ribbon(0, 760, -80, 3, 17, 1, 4);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geo.setAttribute('aSide', new BufferAttribute(new Float32Array(side), 2));
  geo.setIndex(index);
  return geo;
}

function createBolt(): Mesh<BufferGeometry, ShaderMaterial> {
  const mesh = new Mesh(
    createBoltGeometry(),
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
      uniforms: { uFlash: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec2 aSide;
        varying vec2 vSide;
        void main() {
          vSide = aSide;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uFlash;
        varying vec2 vSide;
        void main() {
          float r = abs(vSide.x);
          float core = smoothstep(0.26, 0.08, r);
          float halo = pow(max(1.0 - r, 0.0), 2.4) * 0.45;
          gl_FragColor = vec4(mix(vec3(0.3, 0.42, 0.85), vec3(1.7, 1.85, 2.2), core), (core + halo) * vSide.y * uFlash);
        }
      `,
    }),
  );
  mesh.name = 'lightning-bolt';
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 1;
  return mesh;
}

/** 把天候狀態套到燈光、空氣遠近與天空，並畫出雨絲、閃電與順風風線。 */
export function createWeatherView(weather: Weather, sky: SkyView, lights: Lights, noise: Texture): WeatherView {
  const group = new Group();
  group.name = 'weather';
  const rain = new StreakField({
    name: 'rain',
    count: 2600,
    box: new Vector3(96, 64, 96),
    color: '#9db6cf',
    opacity: 0.42,
    velocity: new Vector3(11, -52, 7),
    exposure: 0.032,
    width: 0.018,
  });
  const gusts = new StreakField({
    name: 'wind-lines',
    count: 420,
    box: new Vector3(80, 52, 80),
    color: '#8fe3e6',
    opacity: 0.3,
    velocity: new Vector3(),
    exposure: 0.11,
    width: 0.03,
  });
  const bolt = createBolt();
  const rays = createGodRays(noise);
  group.add(rays.mesh, bolt, rain.mesh, gusts.mesh);

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ambience: Ambience = { bio: 0, selfLit: 1, wet: 0, shafts: 0, flash: 0, calm: false, sun: new Vector3(0, 1, 0) };
  const boltDir = new Vector3(0, 0, -1);
  const facing = new Vector3();
  const rimFrom = new Vector3();
  let wasFlashing = false;
  let shaftPower = 1;

  return {
    group,
    ambience,
    setDetail(density, shafts) {
      rain.setDensity(density);
      gusts.setDensity(density);
      shaftPower = shafts ? 1 : 0;
    },
    update({ time, dt, camera, viewer, wind }) {
      const { look } = weather;
      const flash = weather.flash * (reduced.matches ? REDUCED_FLASH : 1);
      if (weather.flash > 0 && !wasFlashing) {
        // 新的一道閃電：決定落在畫面的哪一側，之後鏡頭轉動也固定在世界同一個方位
        camera.getWorldDirection(facing);
        const angle = Math.atan2(facing.z, facing.x) + (weather.bearing / Math.PI - 1) * BOLT_SPREAD;
        boltDir.set(Math.cos(angle), 0, Math.sin(angle));
        bolt.scale.x = weather.bearing % 0.2 < 0.1 ? 1 : -1;
      }
      wasFlashing = weather.flash > 0;
      bolt.visible = flash > 0.02;
      if (bolt.visible) {
        bolt.position.set(camera.position.x + boltDir.x * BOLT_DISTANCE, 0, camera.position.z + boltDir.z * BOLT_DISTANCE);
        bolt.rotation.y = Math.atan2(-boltDir.x, -boltDir.z);
        bolt.material.uniforms.uFlash.value = Math.min(1, flash * 1.6);
      }

      const sun = lightDirection(look, ambience.sun);
      const calm = reduced.matches;
      lights.fog.color.copy(look.fog);
      lights.fog.near = look.fogNear;
      lights.fog.far = look.fogFar;
      lights.hemi.color.copy(look.hemiSky);
      lights.hemi.groundColor.copy(look.hemiGround);
      lights.hemi.intensity = look.hemiPower + flash * 0.5;
      lights.sun.position.copy(sun).multiplyScalar(500);
      lights.sun.color.copy(look.sun);
      lights.sun.intensity = look.sunPower;
      // 補光平常從主光的低處背側勾邊；閃電亮起時改由閃電那一側照過來，只掃到相鄰的崖肩與葉面
      const struck = Math.min(1, flash * 2);
      lights.rim.position.set(-sun.x * 300, -60, -sun.z * 300).lerp(rimFrom.set(boltDir.x * 300, 170, boltDir.z * 300), struck);
      lights.rim.color.copy(look.rim).lerp(FLASH_TINT, struck);
      lights.rim.intensity = look.rimPower + flash * 5;
      sky.update(time, camera.position, look, sun, flash, boltDir);
      rays.update(camera.position, sun, look.sun, look.shafts * shaftPower);

      air.uAirCap.value = look.fogCap;
      air.uAirHorizon.value.copy(look.horizon);
      air.uAirGlow.value.copy(look.sun).multiplyScalar(0.13 * look.sunGlow);
      air.uAirSun.value.copy(sun);
      air.uCloudTop.value.copy(look.cloudTop);
      air.uCloudBase.value.copy(look.cloudBase);
      air.uDrift.value += dt * look.gust * (calm ? 0.3 : 1);
      air.uSway.value = look.gust * (calm ? 0.3 : 1);
      air.uTime.value = time;
      air.uFlash.value = flash;
      air.uFlashDir.value.copy(boltDir);

      ambience.bio = bioGlow(look);
      ambience.selfLit = look.selfLit;
      ambience.wet = look.wet;
      ambience.shafts = look.shafts;
      ambience.flash = flash;
      ambience.calm = calm;

      rain.update(dt, camera.position, viewer, look.rain, 1 + flash);
      gusts.update(dt, camera.position, viewer, wind);
    },
  };
}
