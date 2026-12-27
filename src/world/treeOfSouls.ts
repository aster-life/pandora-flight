import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshLambertMaterial,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  SphereGeometry,
  type Texture,
  Vector3,
} from 'three';
import type { TreeSpec } from '../game/level';
import { createRng, range } from '../game/rng';
import { fromScreen } from '../game/tone';
import { airUniforms, patchInAir, shaderInAir, WIND } from './air';
import type { Decor } from './decor';
import { focus, FOCUS_PARS } from './focus';
import { buildTreeSkeleton, type Strand, TREE_HEIGHT } from './treeSkeleton';
import type { Ambience } from './weatherView';

/** 同時顯示的護盾受擊漣漪數（= 同時在場的敵機上限） */
export const MAX_IMPACTS = 4;
/** 護盾受擊的青白漣漪從撞擊點擴散到消失（秒） */
const RIPPLE_SECONDS = 0.3;
/** 聖樹是玩家要守護、必須一直找得到的目標：霧的上限打這個折扣 */
const TREE_AIR = 0.62;
/** 勝利綻放：先讓爆炸的光收斂，再由樹根亮到枝梢（秒，全程對齊結算前的 2 秒） */
const BLOOM_FROM = 0.67;
const BLOOM_TO = 2;
/** 綻放的亮帶走到枝梢外的高度（以樹高為 1，花絲末端再往外算） */
const SWEEP_END = 1.45;
/** 鏡頭飛進樹冠附近時，光柱在這麼久之內淡出或恢復（秒） */
const COLUMN_FADE = 0.2;

/** 聖樹各部位共用的光線狀態 */
const createLight = () => ({
  /** 自體發光的強度：血量、天候與勝敗共同決定 */
  uGlow: { value: 1 },
  /** 極夜程度 0～1 */
  uBio: { value: 0 },
  /** 花絲這類不受燈光影響的表面目前該多亮 */
  uSelfLit: { value: 1 },
  /** 1 = 活著、0 = 倒下褪成灰 */
  uLife: { value: 1 },
  /** 勝利亮帶目前走到的高度 */
  uSweep: { value: 0 },
});
type TreeLight = ReturnType<typeof createLight>;

const LIGHT_PARS = /* glsl */ `
  uniform float uGlow, uBio, uSelfLit, uLife, uSweep;
  /** 勝利時由根往上亮起：走過的地方留下餘光，前緣最亮 */
  float sweepAt(float h) {
    float passed = smoothstep(h - 0.02, h + 0.14, uSweep);
    return passed * (0.5 + 1.1 * (1.0 - smoothstep(0.1, 0.5, uSweep - h)));
  }
  vec3 fade(vec3 c) { return mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))) * 0.55, c, uLife); }`;

/** 紫褐樹皮：縱向木脊受光、溝縫壓暗，青脈只在樹根與下半截樹幹的溝縫裡 */
function createBarkMaterial(bark: Texture, noise: Texture, light: TreeLight): MeshLambertMaterial {
  return patchInAir(
    new MeshLambertMaterial(),
    {
      key: 'tree-bark',
      uniforms: { ...light, ...focus, uBark: { value: bark }, uNoise: { value: noise }, uDeep: { value: new Color('#5d4862') }, uRidge: { value: new Color('#e6c6cf') }, uVein: { value: fromScreen('#6eddd7') } },
      vertexPars: 'attribute vec3 aWood;\nvarying vec3 vWood;\nvarying vec2 vBarkUv;',
      vertex: [['begin_vertex', 'vWood = aWood;\nvBarkUv = uv;']],
      fragmentPars: `
        uniform sampler2D uBark, uNoise;
        uniform vec3 uDeep, uRidge, uVein;
        varying vec3 vWood;
        varying vec2 vBarkUv;
        ${LIGHT_PARS}`,
      fragment: [
        [
          'color_fragment',
          /* glsl */ `
          float grain = dot(texture2D(uBark, vBarkUv).rgb, vec3(0.34));
          float grain2 = dot(texture2D(uBark, vBarkUv * vec2(2.0, 2.7) + 0.37).rgb, vec3(0.34));
          float relief = clamp(vWood.x * 0.55 + (grain - 0.12) * 2.6 + (grain2 - 0.12) * 0.9, 0.0, 1.0);
          diffuseColor.rgb = mix(uDeep * 0.62, uRidge, relief * relief * 0.55 + relief * 0.45);
          // 樹冠底下與根部貼地處照不到天光
          diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 0.07, vWood.z)) * mix(1.0, 0.7, smoothstep(0.52, 0.72, vWood.z));
          diffuseColor.rgb = fade(diffuseColor.rgb);`,
        ],
        [
          'emissivemap_fragment',
          /* glsl */ `
          float path = texture2D(uNoise, vBarkUv * vec2(0.31, 0.12) + 0.2).g;
          float wide = max(0.014, fwidth(path) * 0.9);
          float groove = (1.0 - smoothstep(wide * 0.5, wide * 1.6, abs(path - 0.5))) * smoothstep(0.42, 0.6, texture2D(uNoise, vBarkUv * vec2(0.13, 0.21)).a);
          float low = 1.0 - smoothstep(0.16, 0.42, vWood.z);
          float vein = groove * low * vWood.y * (1.0 - vWood.x * 0.6);
          totalEmissiveRadiance += uVein * vein * uGlow * uLife * (0.35 + 0.75 * uBio);
          totalEmissiveRadiance += mix(uVein, vec3(1.0, 0.72, 0.95), vWood.z) * (0.1 + 0.5 * vWood.x) * 0.32 * sweepAt(vWood.z);`,
        ],
      ],
    },
    TREE_AIR,
  );
}

/** 粉紫樹冠：沿用葉團貼圖的明暗，換成聖樹自己的顏色；背光面透出一點暖粉 */
function createLeafMaterial(map: Texture, light: TreeLight): MeshLambertMaterial {
  return patchInAir(
    new MeshLambertMaterial({ side: DoubleSide, alphaTest: 0.42, alphaToCoverage: true, map }),
    {
      key: 'tree-leaf',
      uniforms: { ...light, ...focus, uShade: { value: new Color('#b98fbe') }, uMid: { value: new Color('#f8cfdf') }, uTip: { value: new Color('#fff0fa') } },
      vertexPars: 'attribute vec2 aLeaf;\nuniform float uDrift, uSway;\nvarying vec3 vLeaf;',
      vertex: [
        [
          'begin_vertex',
          `vLeaf = vec3(aLeaf, position.y / ${TREE_HEIGHT.toFixed(1)});
          transformed.xz += vec2(${WIND.x}, ${WIND.z}) * sin(uDrift * 1.1 + aLeaf.y * 6.3 + position.x * 0.06) * 0.28 * uSway;
          transformed.y += sin(uDrift * 1.5 + aLeaf.y * 9.0) * 0.14 * uSway;`,
        ],
      ],
      fragmentPars: `
        uniform vec3 uShade, uMid, uTip;
        varying vec3 vLeaf;
        ${LIGHT_PARS}
        ${FOCUS_PARS}`,
      fragment: [
        [
          'color_fragment',
          /* glsl */ `
          float leafLight = smoothstep(0.02, 0.34, dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)));
          float high = vLeaf.x;
          vec3 leafColor = mix(uShade, uMid, clamp(leafLight * 0.8 + high * 0.35, 0.0, 1.0));
          leafColor = mix(leafColor, uTip, smoothstep(0.55, 1.0, leafLight) * (0.25 + 0.6 * high));
          diffuseColor.rgb = fade(leafColor * mix(0.62, 1.0, smoothstep(0.0, 0.7, high)));`,
        ],
        // 葉片兩面都用往外彎的法線，不因為看到背面就翻黑
        ['=normal_fragment_begin', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;'],
        [
          'emissivemap_fragment',
          /* glsl */ `
          totalEmissiveRadiance += leafColor * (0.1 + 0.12 * uBio) * uGlow * uLife * (0.4 + 0.6 * leafLight) * focusDim();
          // 夕陽從葉團後面透過來，薄的地方最亮
          vec3 through = normalize(vAir);
          float back = 0.35 + 0.65 * pow(max(dot(through, uAirSun), 0.0), 2.0);
          totalEmissiveRadiance += fade(leafColor) * uAirGlow * 2.6 * back * (0.35 + 0.65 * leafLight) * focusDim();
          totalEmissiveRadiance += leafColor * 0.85 * sweepAt(vLeaf.z) * (0.3 + 0.7 * leafLight);`,
        ],
      ],
    },
    TREE_AIR,
  );
}

/** 垂掛的花序：面向鏡頭的細長絲帶，上寬下窄、串著一顆顆花苞，同一簇一起隨風擺、末端慢半拍 */
function createStrands(strands: readonly Strand[], light: TreeLight): { mesh: Mesh; material: ShaderMaterial } {
  const rng = createRng(31);
  const plane = new PlaneGeometry(2, 1, 1, 9).translate(0, 0.5, 0);
  const geo = new InstancedBufferGeometry();
  geo.setIndex(plane.index);
  geo.setAttribute('position', plane.attributes.position);
  const top = new Float32Array(strands.length * 4);
  const lean = new Float32Array(strands.length * 4);
  strands.forEach((s, i) => {
    top.set([s.top.x, s.top.y, s.top.z, s.length], i * 4);
    lean.set([s.out.x, s.out.z, s.cluster, rng()], i * 4);
  });
  geo.setAttribute('aTop', new InstancedBufferAttribute(top, 4));
  geo.setAttribute('aLean', new InstancedBufferAttribute(lean, 4));
  geo.instanceCount = strands.length;
  const material = shaderInAir(
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { ...airUniforms(), ...light, ...focus, uRoot: { value: fromScreen('#7d5a95') }, uTip: { value: fromScreen('#e6a9d8') }, uBead: { value: fromScreen('#fbd9f2') } },
      vertexShader: /* glsl */ `
        attribute vec4 aTop;
        attribute vec4 aLean;
        uniform float uDrift, uSway;
        uniform vec2 uViewport;
        varying vec2 vRibbon;
        varying vec4 vStrand;
        #include <fog_pars_vertex>
        vec3 along(float t) {
          float len = aTop.w;
          vec3 p = aTop.xyz;
          p.y -= len * t;
          // 往外撇一點再垂下
          p.xz += aLean.xy * len * 0.17 * (1.0 - (1.0 - t) * (1.0 - t));
          // 同簇同步、每條略有先後；末端比根部慢，擺幅約長度的 3～6%
          float phase = uDrift * 1.15 + aLean.z * 1.7 + aLean.w * 0.7 - t * 0.38;
          float reach = len * t * t * uSway;
          float far = smoothstep(420.0, 160.0, distance((modelMatrix * vec4(aTop.xyz, 1.0)).xyz, cameraPosition)) * 0.5 + 0.5;
          p.xz += vec2(${WIND.x}, ${WIND.z}) * (sin(phase) * 0.045 + 0.02) * reach * far;
          p.xz += vec2(-${WIND.z}, ${WIND.x}) * sin(phase * 0.63 + aLean.w * 5.0) * 0.022 * reach * far;
          return p;
        }
        void main() {
          float t = position.y;
          vec4 here = modelViewMatrix * vec4(along(t), 1.0);
          vec4 next = modelViewMatrix * vec4(along(t + 0.06), 1.0);
          vec2 dir = normalize(next.xy / next.z - here.xy / here.z + vec2(0.0, 1e-5)) * -1.0;
          // 上半截是蓬鬆的花串，往下收成單顆花苞
          float width = mix(0.5, 0.17, smoothstep(0.0, 0.85, t)) * (0.8 + 0.4 * aLean.w);
          float pixel = -here.z / (projectionMatrix[1][1] * uViewport.y * 0.5);
          float drawn = max(width, pixel * 0.8);
          vec4 mvPosition = here;
          mvPosition.xy += vec2(-dir.y, dir.x) * position.x * drawn;
          vRibbon = vec2(position.x, t);
          // 靠近鏡頭的花絲淡出，飛進樹冠不會整片糊住視野；太細的改用透明度表現
          vStrand = vec4(aLean.w, aTop.w, smoothstep(14.0, 60.0, -here.z) * min(1.0, width / drawn * 1.15), (aTop.y - aTop.w * t) / ${TREE_HEIGHT.toFixed(1)});
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uRoot, uTip, uBead;
        varying vec2 vRibbon;
        varying vec4 vStrand;
        #include <common>
        #include <fog_pars_fragment>
        ${LIGHT_PARS}
        ${FOCUS_PARS}
        void main() {
          float t = vRibbon.y;
          float seed = vStrand.x;
          // 花苞的間距固定（公尺），長短絲帶看起來才一致
          float cell = t * vStrand.y / 0.92 + seed * 7.0;
          float id = floor(cell);
          float pick = fract(sin(id * 12.9898 + seed * 78.233) * 43758.5453);
          vec2 q = vec2(vRibbon.x, (fract(cell) - 0.5) * 2.0);
          float bead = 1.0 - smoothstep(0.55, 1.0, length(q * vec2(1.0, 0.95)));
          float stem = (1.0 - smoothstep(0.16, 0.42, abs(vRibbon.x))) * 0.5;
          float body = max(bead * (0.62 + 0.38 * pick), stem);
          vec3 color = mix(uRoot, uTip, smoothstep(0.05, 0.9, t + (pick - 0.5) * 0.35));
          color *= 0.72 + 0.42 * bead;
          // 只有少數花苞是真正的光源
          float lamp = step(0.86, pick) * bead * smoothstep(0.15, 0.5, t);
          float glow = uGlow * focusDim();
          color = fade(color) * mix(uSelfLit, 1.0, 0.25) * (0.62 + 0.38 * glow);
          color += uBead * lamp * glow * uLife * (0.35 + 0.95 * uBio);
          color += uTip * 0.95 * sweepAt(0.78 + 0.5 * t) * (0.35 + 0.65 * bead);
          float alpha = body * smoothstep(0.0, 0.05, t) * (1.0 - smoothstep(0.93, 1.0, t)) * vStrand.z * 0.92;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(color, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
    TREE_AIR,
  );
  const mesh = new Mesh(geo, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.name = 'tree-strands';
  return { mesh, material };
}

/** 樹冠裡零星飄著的光點 */
function createFireflies(strands: readonly Strand[], glow: Texture, light: TreeLight): { points: Points; material: ShaderMaterial } {
  const rng = createRng(77);
  const count = 90;
  const pos = new Float32Array(count * 3);
  const mood = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const s = strands[Math.floor(rng() * strands.length)];
    pos.set([s.top.x + range(rng, -4, 4), s.top.y - s.length * range(rng, 0, 1), s.top.z + range(rng, -4, 4)], i * 3);
    mood.set([rng() * Math.PI * 2, rng() < 0.4 ? 1 : 0], i * 2);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('aMood', new BufferAttribute(mood, 2));
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { ...light, ...focus, uTime: { value: 0 }, uPixelRatio: { value: 1 }, uMap: { value: glow }, uCool: { value: fromScreen('#6eddd7') }, uWarm: { value: fromScreen('#f3bfe6') } },
    vertexShader: /* glsl */ `
      attribute vec2 aMood;
      uniform float uTime, uPixelRatio;
      varying vec2 vSpark;
      void main() {
        vSpark = vec2(0.5 + 0.5 * sin(uTime * 1.3 + aMood.x * 4.0), aMood.y);
        vec3 p = position + vec3(sin(uTime * 0.4 + aMood.x), sin(uTime * 0.6 + aMood.x * 2.0), cos(uTime * 0.5 + aMood.x)) * 1.2;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp(1.1 * 700.0 / max(-mv.z, 1.0), 2.0, 26.0) * uPixelRatio;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uCool, uWarm;
      varying vec2 vSpark;
      ${LIGHT_PARS}
      ${FOCUS_PARS}
      void main() {
        float a = texture2D(uMap, gl_PointCoord).a;
        gl_FragColor = vec4(mix(uCool, uWarm, vSpark.y) * uGlow * uLife * (0.3 + 0.8 * uBio) * focusDim(), a * a * vSpark.x);
      }
    `,
  });
  const points = new Points(geo, material);
  points.renderOrder = 3;
  points.name = 'tree-fireflies';
  return { points, material };
}

const SURFACE_VERTEX = /* glsl */ `
  varying vec3 vDir;
  varying vec3 vNormalV;
  varying vec3 vView;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vDir = normalize(position);
    vNormalV = normalize(normalMatrix * normal);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;

/** 極薄的青色護盾：正面幾乎透明，只在邊緣留下斷續的弧光；受擊時從命中點擴散青白漣漪 */
function createShieldMaterial(noise: Texture): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: {
      uNoise: { value: noise },
      uSpin: { value: 0 },
      uTime: { value: 0 },
      uHealth: { value: 1 },
      uDim: { value: 1 },
      uRim: { value: fromScreen('#7fe9e4') },
      uImpacts: { value: Array.from({ length: MAX_IMPACTS }, () => new Vector3()) },
      uPower: { value: new Array<number>(MAX_IMPACTS).fill(0) },
      /** 每道漣漪已經過的時間比例；1 = 已消失 */
      uRipple: { value: new Array<number>(MAX_IMPACTS).fill(1) },
    },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoise;
      uniform float uSpin, uTime, uHealth, uDim;
      uniform vec3 uRim;
      uniform vec3 uImpacts[${MAX_IMPACTS}];
      uniform float uPower[${MAX_IMPACTS}];
      uniform float uRipple[${MAX_IMPACTS}];
      varying vec3 vDir;
      varying vec3 vNormalV;
      varying vec3 vView;
      void main() {
        float facing = abs(dot(normalize(vNormalV), normalize(vView)));
        float edge = pow(max(1.0 - facing, 0.0), 7.0);
        // 弧光本來就斷斷續續；血量越低，缺口越多
        vec2 around = vec2(atan(vDir.z, vDir.x) / 6.28318 * 2.0 + uSpin, vDir.y * 0.42 - uSpin * 0.6);
        float n = texture2D(uNoise, around).g;
        float arc = smoothstep(0.5, 0.64, n + 0.14 * uHealth - 0.1);
        // 貼近島面的地方收掉，地上不留一圈光盤
        float ground = smoothstep(-0.62, -0.3, vDir.y);
        float alpha = (edge * mix(0.012, 0.21, arc) + 0.01) * ground;
        float burn = 0.0;
        for (int i = 0; i < ${MAX_IMPACTS}; i++) {
          float d = distance(vDir, uImpacts[i]);
          float age = uRipple[i];
          float ring = exp(-((d - age * 0.62) * (d - age * 0.62)) * 169.0) * (1.0 - age) * (1.0 - age);
          burn += ring * 0.75 + uPower[i] * (exp(-d * 30.0) * 0.7 + exp(-d * 9.0) * 0.1 * (0.6 + 0.4 * sin(d * 60.0 - uTime * 22.0)));
        }
        vec3 color = mix(uRim, vec3(1.0, 1.25, 1.3), min(1.0, burn * 1.4));
        gl_FragColor = vec4(color, min(alpha * uDim + burn * 0.8, 0.9));
      }
    `,
  });
}

/** 樹冠上方的定位光柱：空氣裡的散射，邊緣柔、越高越淡，沒有實心的管壁 */
function createColumnMaterial(noise: Texture, light: TreeLight): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: { ...light, ...focus, uNoise: { value: noise }, uRise: { value: 0 }, uColor: { value: fromScreen('#8fdde0') }, uStrength: { value: 1 } },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoise;
      uniform float uRise, uStrength;
      uniform vec3 uColor;
      varying vec3 vNormalV;
      varying vec3 vView;
      varying vec2 vUv;
      ${LIGHT_PARS}
      ${FOCUS_PARS}
      void main() {
        float soft = pow(abs(dot(normalize(vNormalV), normalize(vView))), 3.2);
        float fadeOut = smoothstep(0.0, 0.16, vUv.y) * pow(max(1.0 - vUv.y, 0.0), 1.7);
        float dust = 0.55 + 0.9 * texture2D(uNoise, vec2(vUv.x * 2.0, vUv.y * 1.1 - uRise)).g * texture2D(uNoise, vec2(vUv.x * 3.0 + 0.4, vUv.y * 0.35 - uRise * 0.5)).a;
        gl_FragColor = vec4(uColor, 0.075 * soft * fadeOut * dust * uStrength * focusDim());
      }
    `,
  });
}

/** 勝利時由樹冠往外擴散的一圈薄光 */
function createWaveMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: { uFade: { value: 0 }, uLow: { value: fromScreen('#6eddd7') }, uHigh: { value: fromScreen('#e9a6d9') } },
    vertexShader: SURFACE_VERTEX,
    fragmentShader: /* glsl */ `
      uniform float uFade;
      uniform vec3 uLow, uHigh;
      varying vec3 vDir;
      varying vec3 vNormalV;
      varying vec3 vView;
      void main() {
        float rim = pow(max(1.0 - abs(dot(normalize(vNormalV), normalize(vView))), 0.0), 3.4);
        gl_FragColor = vec4(mix(uLow, uHigh, smoothstep(-0.4, 0.7, vDir.y)), rim * 0.34 * uFade);
      }
    `,
  });
}

export type TreeMood = 'alive' | 'bloom' | 'fallen';

export interface TreeView {
  group: Group;
  /** 雷射命中護盾的位置（世界座標）與強度；每幀由戰鬥呈現層更新 */
  setImpact(i: number, point: Vector3 | null): void;
  /** 被打中：護盾從命中點盪開漣漪 */
  flash(): void;
  setMood(mood: TreeMood): void;
  readonly mood: TreeMood;
  /** 勝利亮帶走到哪裡：0 = 還沒開始，1 = 已亮到枝梢 */
  readonly bloomProgress: number;
  /** camera：鏡頭位置，太靠近樹冠時收起光柱 */
  update(params: { time: number; dt: number; health: number; pixelRatio: number; ambience: Ambience; camera: Vector3 }): void;
}

export function createTreeOfSouls(spec: TreeSpec, decor: Pick<Decor, 'bark' | 'crown'>, noise: Texture, glow: Texture): TreeView {
  const group = new Group();
  group.name = 'tree-of-souls';
  group.position.copy(spec.base);
  const light = createLight();
  const skeleton = buildTreeSkeleton();

  const bark = new Mesh(skeleton.bark, createBarkMaterial(decor.bark, noise, light));
  bark.name = 'tree-bark';
  const leaves = new Mesh(skeleton.leaves, createLeafMaterial(decor.crown, light));
  leaves.name = 'tree-leaves';
  const strands = createStrands(skeleton.strands, light);
  const fireflies = createFireflies(skeleton.strands, glow, light);

  const shieldMat = createShieldMaterial(noise);
  const shield = new Mesh(new SphereGeometry(spec.shieldRadius, 64, 40), shieldMat);
  shield.position.y = spec.crown.y - spec.base.y;
  shield.renderOrder = 4;
  shield.name = 'tree-shield';

  const columnMat = createColumnMaterial(noise, light);
  const column = new Mesh(new CylinderGeometry(17, 11, 420, 32, 1, true), columnMat);
  column.position.y = TREE_HEIGHT * 0.72 + 210;
  column.renderOrder = 1;
  column.name = 'tree-beam';

  const waveMat = createWaveMaterial();
  const wave = new Mesh(new SphereGeometry(1, 128, 72), waveMat);
  wave.position.y = shield.position.y;
  wave.visible = false;
  wave.frustumCulled = false;
  wave.renderOrder = 6;
  wave.name = 'tree-bloom-wave';

  group.add(bark, leaves, column, strands.mesh, fireflies.points, shield, wave);

  const impacts = shieldMat.uniforms.uImpacts.value as Vector3[];
  const power = shieldMat.uniforms.uPower.value as number[];
  const ripple = shieldMat.uniforms.uRipple.value as number[];
  const target = new Array<number>(MAX_IMPACTS).fill(0);
  const crown = spec.crown.clone();
  let mood: TreeMood = 'alive';
  let bloomTime = 0;
  let brightness = 1;
  let life = 1;
  let columnNear = 1;

  const progress = () => (mood === 'bloom' ? Math.min(1, Math.max(0, (bloomTime - BLOOM_FROM) / (BLOOM_TO - BLOOM_FROM))) : 0);

  return {
    group,
    get mood() {
      return mood;
    },
    get bloomProgress() {
      return progress();
    },
    setImpact(i, point) {
      target[i] = point ? 1 : 0;
      if (point) impacts[i].copy(point).sub(spec.crown).normalize();
    },
    flash() {
      const active = target.findIndex((t) => t > 0);
      for (let i = 0; i < MAX_IMPACTS; i++) if (target[i] > 0 || (active < 0 && i === 0)) ripple[i] = 0;
    },
    setMood(next) {
      mood = next;
      bloomTime = 0;
      if (next === 'alive') {
        brightness = 1;
        life = 1;
        ripple.fill(1);
        power.fill(0);
        target.fill(0);
      }
    },
    update({ time, dt, health, pixelRatio, ambience, camera }) {
      const { bio, calm } = ambience;
      for (let i = 0; i < MAX_IMPACTS; i++) {
        power[i] += (target[i] - power[i]) * (1 - Math.exp(-12 * dt));
        ripple[i] = Math.min(1, ripple[i] + dt / RIPPLE_SECONDS);
      }
      if (mood === 'bloom') bloomTime += dt;

      // 血量越低樹光越黯；倒下時熄滅褪色。勝利的亮起交給由根到梢的亮帶
      const ease = 1 - Math.exp(-2.4 * dt);
      brightness += ((mood === 'fallen' ? 0.05 : mood === 'bloom' ? 1.1 : 0.5 + 0.5 * health) - brightness) * ease;
      life += ((mood === 'fallen' ? 0 : 1) - life) * ease;
      const swept = progress();
      light.uGlow.value = brightness;
      light.uBio.value = bio;
      light.uSelfLit.value = ambience.selfLit;
      light.uLife.value = life;
      light.uSweep.value = swept > 0 ? swept * SWEEP_END : -1;

      const inside = camera.distanceTo(crown) < 95;
      columnNear = Math.max(0, Math.min(1, columnNear + ((inside ? -1 : 1) * dt) / COLUMN_FADE));
      columnMat.uniforms.uStrength.value = columnNear * brightness * life * (0.3 + 0.7 * ambience.selfLit) * (1 + 0.6 * swept);
      column.visible = columnNear > 0;
      if (!calm) {
        columnMat.uniforms.uRise.value = time * 0.012;
        shieldMat.uniforms.uSpin.value = time * 0.008;
        fireflies.material.uniforms.uTime.value = time;
      }
      fireflies.material.uniforms.uPixelRatio.value = pixelRatio;

      shieldMat.uniforms.uTime.value = time;
      shieldMat.uniforms.uHealth.value = health;
      shieldMat.uniforms.uDim.value = 1 - 0.35 * bio;
      shield.visible = mood !== 'fallen';

      const spread = (bloomTime - BLOOM_FROM) / 2.6;
      wave.visible = mood === 'bloom' && spread > 0 && spread < 1;
      if (wave.visible) {
        const radius = 20 + 300 * (1 - (1 - spread) ** 2);
        wave.scale.setScalar(radius);
        // 光環掃過鏡頭時淡掉，不會有一整片亮色蓋住畫面
        const clear = Math.min(1, Math.max(0, (Math.abs(camera.distanceTo(crown) - radius) - 12) / 80));
        waveMat.uniforms.uFade.value = (1 - spread) ** 1.3 * clear;
      }
    },
  };
}
