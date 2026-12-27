import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Frustum,
  Group,
  Matrix4,
  Mesh,
  type PerspectiveCamera,
  Points,
  PointsMaterial,
  ShaderMaterial,
  Sphere,
  type Texture,
  Vector3,
} from 'three';
import { WORLD } from '../game/config';
import type { IslandSpec } from '../game/level';
import { createRng, range } from '../game/rng';
import { airUniforms, shaderInAir, WIND } from './air';
import { createFoliage, type FoliageTextures } from './foliage';
import { createIslandMesh, islandKind } from './islandMesh';
import { createRockMaterial, type RockTextures } from './rockMaterial';
import type { Ambience } from './weatherView';

/** 島離鏡頭超過這個距離（公尺）就改用較粗的網格 */
const FAR_ROCK = 260;

/** 一道瀑布：從崖頂缺口流出、往外落下，尾端散進霧裡 */
export interface Waterfall {
  island: IslandSpec;
  /** 流出的方位（弧度） */
  theta: number;
  /** 落點附近：水柱散成霧的位置 */
  mist: Vector3;
  width: number;
}

/** 每道瀑布流出的方位（弧度，依島的種子）：沿用原本的落點，玩家記得的地標不會換位置 */
const FALL_ANGLES: Readonly<Record<number, readonly number[]>> = {
  7: [2.191, 0.821],
  536325: [2.423],
  752015: [-1.631],
  892621: [0.764],
  221413: [-2.444],
  750056: [0.932],
  719750: [-1.75],
  735017: [-1.458],
};
/** 新加進來的島沒有指定方位時，朝航域中心垂下 */
const fallAngles = (s: IslandSpec): readonly number[] => (s.waterfall ? (FALL_ANGLES[s.seed] ?? [Math.atan2(WORLD.centerZ - s.z, WORLD.centerX - s.x)]) : []);

/** 水柱：一股主水、兩股斷續的副水。貼著缺口流出後往外落，中段被風推偏，尾端散開。 */
function createWaterfallGeometry(falls: readonly { s: IslandSpec; theta: number; lip: (t: number) => number }[]): BufferGeometry {
  const position: number[] = [];
  const fall: number[] = [];
  const index: number[] = [];
  const ACROSS = 4;
  for (const { s, theta, lip } of falls) {
    const R = s.radius;
    const length = s.height * 1.17;
    const rng = createRng(s.seed * 3 + Math.round(theta * 1000));
    const strands = [
      { side: 0, width: R * 0.24, reach: 1, density: 0.92, lag: 0 },
      { side: R * 0.21, width: R * 0.1, reach: range(rng, 0.66, 0.8), density: 0.55, lag: 0.02 },
      { side: -R * range(rng, 0.18, 0.24), width: R * 0.08, reach: range(rng, 0.46, 0.62), density: 0.42, lag: 0.045 },
    ];
    for (const k of strands) {
      const at = theta + k.side / R;
      const edge = lip(at);
      const rows = 26;
      const seed = rng();
      const first = position.length / 3;
      for (let j = 0; j <= rows; j++) {
        const t = j / rows;
        const drop = (k.lag + t * k.reach) * length;
        // 先沿崖頂流到邊緣，翻過崖口後幾乎垂直落下；岩壁往下內收，水柱自然懸空
        const out = edge - 1.5 + 3.2 * (1 - Math.exp(-t * 16)) + R * 0.06 * t;
        // 中段被風推開，尾端散寬
        const push = length * 0.07 * Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.62) ** 2;
        const spread = k.width * (0.72 + 0.35 * t + 1.1 * t * t * t);
        for (let i = 0; i <= ACROSS; i++) {
          const u = (i / ACROSS) * 2 - 1;
          const bulge = (1 - u * u) * spread * 0.12;
          const r = out + bulge;
          const x = s.x + Math.cos(at) * r - Math.sin(at) * u * spread * 0.5 + WIND.x * push;
          const z = s.z + Math.sin(at) * r + Math.cos(at) * u * spread * 0.5 + WIND.z * push;
          position.push(x, s.yTop - s.height * 0.012 - drop, z);
          fall.push(u, t, (k.width * 0.5) / 3, drop / 13 + seed * 7, k.density, seed);
          if (i < ACROSS && j < rows) {
            const v = first + j * (ACROSS + 1) + i;
            index.push(v, v + ACROSS + 1, v + 1, v + 1, v + ACROSS + 1, v + ACROSS + 2);
          }
        }
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  const packed = new Float32Array(fall);
  const pick = (offset: number, size: number) => {
    const out = new Float32Array((packed.length / 6) * size);
    for (let v = 0; v < packed.length / 6; v++) for (let c = 0; c < size; c++) out[v * size + c] = packed[v * 6 + offset + c];
    return new BufferAttribute(out, size);
  };
  g.setAttribute('aFlow', pick(0, 4));
  g.setAttribute('aStrand', pick(4, 2));
  g.setIndex(index);
  return g;
}

function createWaterfallMaterial(noise: Texture): ShaderMaterial {
  return shaderInAir(
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { ...airUniforms(), uNoise: { value: noise }, uBio: { value: 0 } },
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        attribute vec4 aFlow;
        attribute vec2 aStrand;
        uniform float uDrift, uSway;
        varying vec4 vFlow;
        varying vec2 vStrand;
        void main() {
          vFlow = aFlow;
          vStrand = aStrand;
          vec3 p = position;
          // 水柱越往下越受陣風擺動
          float gust = sin(uDrift * 0.55 + aStrand.y * 9.0 - aFlow.y * 3.0) * aFlow.y * aFlow.y * 1.6 * uSway;
          p.xz += vec2(${WIND.x.toFixed(2)}, ${WIND.z.toFixed(2)}) * gust;
          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <fog_pars_fragment>
        uniform sampler2D uNoise;
        uniform float uTime, uBio;
        uniform vec3 uCloudTop;
        varying vec4 vFlow;
        varying vec2 vStrand;
        void main() {
          float t = vFlow.y;
          vec2 at = vec2(vFlow.x * vFlow.z * 0.62 + vStrand.y, vFlow.w * 0.13);
          // 細長的水絲往下流；越往下越破碎，最後只剩霧
          float threads = texture2D(uNoise, vec2(at.x, at.y * 0.55 + uTime * 0.2)).b;
          float clumps = texture2D(uNoise, vec2(at.x * 0.5 + 0.31, at.y * 0.8 + uTime * 0.26)).g;
          float edge = 1.0 - pow(abs(vFlow.x), mix(3.5, 1.4, t));
          // 兩側的水絲參差不齊，不會像一條布
          edge *= smoothstep(0.0, 0.5, edge + threads * 0.7 - 0.42);
          float body = mix(0.4, 0.86, vStrand.x) * edge;
          float broken = smoothstep(mix(0.12, 0.62, t) + (1.0 - vStrand.x) * 0.22, mix(0.5, 1.0, t) + (1.0 - vStrand.x) * 0.1, threads * 0.55 + clumps * 0.6);
          float alpha = body * mix(0.1 + 0.9 * broken, broken, smoothstep(0.02, 0.4, t)) * smoothstep(1.0, 0.45, t) * smoothstep(0.0, 0.05 + 0.04 * threads, t);
          // 水色取雲光的亮度、偏冷；越往下越接近周圍的霧
          vec3 cool = vec3(dot(uCloudTop, vec3(0.3, 0.59, 0.11))) * vec3(0.8, 0.94, 1.04);
          vec3 water = mix(mix(uCloudBase, cool, 0.25 + 0.75 * broken * threads * 1.3), mix(uCloudBase, uCloudTop, 0.7), smoothstep(0.45, 0.95, t));
          water += vec3(0.02, 0.2, 0.2) * uBio * broken * 0.12;
          gl_FragColor = vec4(water + vec3(0.4, 0.5, 0.7) * uFlash * 0.25, alpha);
          if (gl_FragColor.a < 0.01) discard;
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
}

export interface IslandTextures extends RockTextures, FoliageTextures {
  glow: Texture;
}

export interface IslandsView {
  group: Group;
  falls: readonly Waterfall[];
  /** 目前畫面內各細節等級的島數（近、中、遠） */
  readonly levels: readonly number[];
  update(time: number, camera: PerspectiveCamera, ambience: Ambience): void;
}

/** 可達的浮空山：岩體、樹叢、垂根與瀑布。看不到的島整座不畫。 */
export function createIslands(islands: readonly IslandSpec[], tex: IslandTextures): IslandsView {
  const group = new Group();
  group.name = 'islands';
  const uBio = { value: 0 };
  const uWet = { value: 0 };

  const shapes = islands.map((s, i) => createIslandMesh(s, islandKind(i, s), fallAngles(s)));
  const rockMat = createRockMaterial(tex, { uBio, uWet });
  const rocks = islands.map((s, i) => {
    const rock = new Mesh(shapes[i].geometry, rockMat);
    rock.position.set(s.x, s.yTop, s.z);
    rock.name = 'island-rock';
    group.add(rock);
    return rock;
  });

  const foliage = createFoliage(islands, shapes, tex, { uBio });
  group.add(foliage.group);

  // 極夜才亮：垂根與濕肩上的一小點一小點螢光
  const haloGeo = new BufferGeometry();
  const spots = foliage.glowSpots;
  const colors = [new Color('#53cebd'), new Color('#3fb7c9'), new Color('#7fd9c0')];
  haloGeo.setAttribute('position', new BufferAttribute(Float32Array.from(spots.flatMap((g) => g.at.toArray())), 3));
  haloGeo.setAttribute('color', new BufferAttribute(Float32Array.from(spots.flatMap((g) => colors[Math.floor(g.tint * colors.length)].toArray())), 3));
  const haloMat = new PointsMaterial({ map: tex.glow, size: 2.6, vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending, fog: false });
  const halos = new Points(haloGeo, haloMat);
  halos.name = 'plant-halos';
  halos.visible = false;
  halos.renderOrder = 3;
  group.add(halos);

  const falls: Waterfall[] = [];
  const sources = islands.flatMap((s, i) =>
    fallAngles(s).map((theta) => {
      const r = s.radius * 1.06;
      falls.push({ island: s, theta, width: s.radius * 0.3, mist: new Vector3(s.x + Math.cos(theta) * r, s.yTop - s.height * 1.02, s.z + Math.sin(theta) * r) });
      return { s, theta, lip: (at: number) => shapes[i].radiusAt(at, 0.985) };
    }),
  );
  const water = new Mesh(createWaterfallGeometry(sources), createWaterfallMaterial(tex.noise));
  water.name = 'waterfalls';
  water.renderOrder = 1.5;
  group.add(water);

  const frustum = new Frustum();
  const matrix = new Matrix4();
  // 包住岩體與上方的樹
  const bounds = islands.map((s) => new Sphere(new Vector3(s.x, s.yTop - s.height * 0.42, s.z), Math.hypot(s.height * 0.58 + 16, s.radius * 1.15)));
  const visible = islands.map(() => true);

  return {
    group,
    falls,
    levels: foliage.levels,
    update(time, camera, ambience) {
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      islands.forEach((s, i) => {
        visible[i] = frustum.intersectsSphere(bounds[i]);
        rocks[i].visible = visible[i];
        const { near, far } = shapes[i].detail;
        rocks[i].geometry.setDrawRange(...(camera.position.distanceTo(bounds[i].center) - s.radius > FAR_ROCK ? far : near));
      });
      foliage.update(camera, visible);
      uBio.value = ambience.bio;
      uWet.value = ambience.wet;
      water.material.uniforms.uBio.value = ambience.bio;
      halos.visible = ambience.bio > 0.02;
      haloMat.opacity = ambience.bio * (0.42 + (ambience.calm ? 0 : 0.06 * Math.sin(time * 1.1)));
    },
  };
}
