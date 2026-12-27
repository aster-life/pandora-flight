import { BufferAttribute, BufferGeometry, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, ShaderMaterial, type Texture, Vector3 } from 'three';
import { WORLD } from '../game/config';
import type { IslandSpec } from '../game/level';
import { createRng, range } from '../game/rng';
import { airUniforms, SEA_TOP, shaderInAir, WIND } from './air';
import type { Waterfall } from './islands';

/** 雲海起伏的幅度（公尺，往上往下各這麼多） */
const SWELL = 5;

/** 雲面在某處（世界座標扣掉風的位移）有多高：雲海本身與立在上面的雲朵共用，交界才對得準 */
const SEA_HEIGHT = /* glsl */ `
  float seaHeight(vec2 at) {
    return ${SEA_TOP.toFixed(1)} + (textureLod(uNoise, at / 760.0, 1.0).r * 0.68 + textureLod(uNoise, at / 233.0 + 0.4, 1.0).r * 0.32 - 0.5) * ${(SWELL * 2).toFixed(1)};
  }
  const vec2 SEA_DRIFT = vec2(${(WIND.x * 0.6).toFixed(3)}, ${(WIND.z * 0.6).toFixed(3)});`;

/** 以鏡頭為中心、越遠越疏的圓盤網格 */
function createDisc(inner: number, outer: number, rings: number, spokes: number): BufferGeometry {
  const position = new Float32Array(((rings + 1) * spokes + 1) * 3);
  const index: number[] = [];
  const centre = (rings + 1) * spokes;
  for (let j = 0; j <= rings; j++) {
    const r = inner * (outer / inner) ** (j / rings);
    for (let i = 0; i < spokes; i++) {
      const a = ((i + (j % 2) * 0.5) / spokes) * Math.PI * 2;
      position.set([Math.cos(a) * r, 0, Math.sin(a) * r], (j * spokes + i) * 3);
      const n = (i + 1) % spokes;
      if (j === 0) index.push(centre, n, i);
      if (j < rings) {
        const p = j * spokes;
        const q = p + spokes;
        if (j % 2 === 0) index.push(p + i, p + n, q + i, p + n, q + n, q + i);
        else index.push(p + i, q + n, q + i, p + i, p + n, q + n);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setIndex(index);
  return g;
}

/** 雲面往下凹陷的最大深度（公尺）：片段著色器沿視線往下找，斜看時雲團會互相遮住，才有蓬鬆的體積 */
const BILLOW = 24;

/** 低層雲海：不透明、有起伏的連續雲面；大雲團與細碎雲絮兩種尺度，暗谷寬、亮脊窄。 */
function createSea(noise: Texture, puffs: Texture): Mesh<BufferGeometry, ShaderMaterial> {
  const material = shaderInAir(
    new ShaderMaterial({
      defines: { STEPS: 9 },
      uniforms: { ...airUniforms(), uNoise: { value: noise }, uPuffs: { value: puffs } },
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        uniform sampler2D uNoise;
        uniform float uDrift;
        varying vec2 vAt;
        ${SEA_HEIGHT}
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vAt = world.xz - SEA_DRIFT * uDrift;
          world.y = seaHeight(vAt);
          vec4 mvPosition = viewMatrix * world;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #define AIR_DONE
        #include <fog_pars_fragment>
        uniform sampler2D uNoise, uPuffs;
        uniform vec3 uCloudTop;
        varying vec2 vAt;
        vec2 warp;
        float foot;
        float lodFor(float period) { return log2(max(foot * 256.0 / period, 1.0)); }
        float swell;
        /** 雲面在某處隆起多高 0～1：一團團圓頂騎在大塊起伏上，暗谷寬、亮脊窄 */
        float billow(vec2 p) {
          return clamp(textureLod(uPuffs, (p + warp) / 430.0, lodFor(430.0)).r * 0.8 + swell, 0.0, 1.0);
        }
        void main() {
          float d = length(vAir);
          vec3 dir = vAir / d;
          float sink = max(-dir.y, 0.075);
          // 一個像素涵蓋的雲面大小：越遠、越斜就取越模糊的一層，才不會閃爍
          foot = d * 0.0012 / sqrt(sink);
          // 只取最平緩的那幾層：扭曲與起伏都要緩，雲團才不會被拉成拖影
          warp = (vec2(textureLod(uNoise, vAt / 910.0, 4.0).a, textureLod(uNoise, vAt / 870.0 + 0.3, 4.0).g) - 0.5) * 90.0;
          swell = textureLod(uNoise, vAt / 1270.0, 3.0).g * 0.85 - 0.36;
          // 沿視線往下走，碰到隆起的雲團就停；越遠起伏越淺，盡頭攤平
          vec2 reach = dir.xz / sink * ${BILLOW.toFixed(1)} * smoothstep(1300.0, 260.0, d);
          float t = 0.0;
          float before = 1.0 - billow(vAt);
          float after = before;
          for (int i = 0; i < STEPS; i++) {
            if (after <= 0.0) break;
            before = after;
            t += 1.0 / float(STEPS);
            after = 1.0 - t - billow(vAt + reach * t);
          }
          t -= (1.0 / float(STEPS)) * clamp(after / min(after - before, -0.0001), 0.0, 1.0);
          vec2 at = vAt + reach * max(t, 0.0);
          float h = billow(at);
          // 細碎的雲絮只在近處看得到
          float fine = smoothstep(420.0, 60.0, d);
          float wisp = (texture2D(uPuffs, (at + warp) / 97.0).g - 0.5) * fine;
          // 朝光源的那一側隆起就受光，背光側與谷底沉進暗色
          vec2 lean = normalize(uAirSun.xz + 1e-4);
          float slope = h - billow(at + lean * 17.0);
          float valley = smoothstep(0.1, 0.78, h + wisp * 0.16);
          float lit = clamp(valley * 0.66 + slope * 1.9 + wisp * 0.26 - 0.06, 0.0, 1.0);
          vec3 deep = uCloudBase * mix(0.6, 1.0, smoothstep(0.05, 0.45, h));
          // 三段明暗：暗谷、帶霧的中間調、只有迎光雲脊才到最亮
          vec3 color = mix(deep, mix(uCloudBase, airFog, 0.78), smoothstep(0.0, 0.5, lit));
          color = mix(color, uCloudTop, smoothstep(0.48, 1.0, lit) * 0.94);
          // 背光看過去，雲脊邊緣透出光色
          color += uAirGlow * pow(max(dot(dir, uAirSun), 0.0), 4.0) * valley * 2.4;
          // 閃電只照亮那一側的雲
          color += vec3(0.42, 0.52, 0.8) * uFlash * pow(max(dot(normalize(dir.xz), uFlashDir.xz), 0.0), 5.0) * valley * smoothstep(150.0, 700.0, d) * 0.6;
          // 越遠越平，盡頭與天空的地平線同色
          color = mix(color, airTint(d, dir), smoothstep(160.0, 1100.0, d) * 0.6);
          color = mix(color, hazeAt(dir, airFog, uAirHorizon, uAirSun), smoothstep(800.0, 2200.0, d));
          gl_FragColor = vec4(color, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  const mesh = new Mesh(createDisc(24, 2700, 46, 96), material);
  mesh.name = 'cloud-sea';
  // 近處的山與樹先畫，雲海只補沒被擋住的地方
  mesh.renderOrder = 0.5;
  mesh.frustumCulled = false;
  return mesh;
}

/** 一片雲：立著面向鏡頭的卡片 */
interface Bank {
  at: Vector3;
  width: number;
  height: number;
  opacity: number;
  /** 0 = 厚實的雲脊、1 = 破碎的雲脊 */
  cell: 0 | 1;
  /** 往鏡頭推近這麼多公尺：雲永遠在岩腳前面，不會與岩面切出硬線 */
  push: number;
  /** 來回飄動的幅度（公尺）；負值 = 一直往下風處飄，飄到底再淡入重來 */
  drift: number;
  /** 這個距離（公尺）以內淡掉，不會糊住鏡頭 */
  fade: number;
}

function createBanks(name: string, banks: readonly Bank[], mask: Texture, noise: Texture, soft = 0.5): Mesh<InstancedBufferGeometry, ShaderMaterial> {
  const rng = createRng(6173);
  const plane = new PlaneGeometry(1, 1);
  const geo = new InstancedBufferGeometry();
  geo.setIndex(plane.index);
  geo.setAttribute('position', plane.attributes.position);
  geo.setAttribute('uv', plane.attributes.uv);
  geo.setAttribute('iAt', new InstancedBufferAttribute(Float32Array.from(banks.flatMap((b) => b.at.toArray())), 3));
  geo.setAttribute('iSize', new InstancedBufferAttribute(Float32Array.from(banks.flatMap((b) => [b.width, b.height, b.push, b.fade])), 4));
  // 左右翻轉一半的雲，兩種圖樣就有四種長相
  geo.setAttribute('iLook', new InstancedBufferAttribute(Float32Array.from(banks.flatMap((b) => [b.cell + (rng() < 0.5 ? 0 : 2), b.opacity, b.drift, rng()])), 4));
  geo.instanceCount = banks.length;
  const material = shaderInAir(
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { ...airUniforms(), uMask: { value: mask }, uNoise: { value: noise } },
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        attribute vec3 iAt;
        attribute vec4 iSize;
        attribute vec4 iLook;
        uniform float uDrift;
        uniform sampler2D uNoise;
        varying vec2 vUv;
        varying vec2 vCard;
        varying float vAlpha;
        varying float vHigh;
        varying float vSide;
        uniform vec3 uAirSun;
        ${SEA_HEIGHT}
        void main() {
          vCard = uv;
          float cell = mod(iLook.x, 2.0);
          // 遮罩圖上下各有一段空白，只取中間有雲的部分
          vUv = vec2((cell + (iLook.x > 1.5 ? 1.0 - uv.x : uv.x)) * 0.5, 0.22 + uv.y * 0.56);
          vec3 wind = vec3(${WIND.x.toFixed(2)}, 0.0, ${WIND.z.toFixed(2)});
          vec3 at = iAt;
          float life = 1.0;
          if (iLook.z < 0.0) {
            // 薄霧：往下風處飄走，頭尾淡入淡出
            float t = fract(uDrift * 2.0 / -iLook.z + iLook.w);
            at += wind * (t - 0.35) * -iLook.z;
            life = sin(t * 3.14159);
          } else {
            at += wind * sin(uDrift * 1.3 / max(iLook.z, 1.0) + iLook.w * 6.283) * iLook.z;
          }
          vec3 toEye = cameraPosition - at;
          float flat2 = max(length(toEye.xz), 0.001);
          vec2 n = toEye.xz / flat2;
          at.xz += n * min(iSize.z, flat2 * 0.6);
          vec3 p = at + vec3(n.y, 0.0, -n.x) * position.x * iSize.x + vec3(0.0, position.y * iSize.y, 0.0);
          // 從正上方看立著的雲會變成一條線，先淡掉
          float steep = abs(toEye.y) / max(length(toEye), 0.001);
          vAlpha = iLook.y * life * smoothstep(iSize.w * 0.35, iSize.w, length(cameraPosition - at)) * smoothstep(0.88, 0.5, steep);
          vHigh = p.y - seaHeight(p.xz - SEA_DRIFT * uDrift);
          // 卡片的哪一側朝著主光
          vSide = position.x * 2.0 * dot(vec2(n.y, -n.x), normalize(uAirSun.xz + 1e-4));
          vec4 mvPosition = viewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #define AIR_DONE
        #include <fog_pars_fragment>
        uniform sampler2D uMask;
        uniform vec3 uCloudTop;
        varying vec2 vUv;
        varying vec2 vCard;
        varying float vAlpha;
        varying float vHigh;
        varying float vSide;
        void main() {
          float m = texture2D(uMask, vUv).r;
          // 遮罩本身帶著蓬鬆的明暗：亮的是受光的雲頂；再加上朝主光那一側較亮
          float above = texture2D(uMask, vUv + vec2(0.0, 0.05)).r;
          float lit = clamp(m * 0.62 + (m - above) * 0.9 + (vCard.y - 0.5) * 0.5 + vSide * 0.22, 0.0, 1.0);
          float edge = smoothstep(0.0, 0.08, vCard.x) * smoothstep(1.0, 0.92, vCard.x);
          float alpha = smoothstep(0.01, ${soft.toFixed(2)}, m) * vAlpha * edge * smoothstep(-1.0, 6.0, vHigh);
          if (alpha < 0.004) discard;
          float d = length(vAir);
          vec3 dir = vAir / d;
          vec3 color = mix(uCloudBase, mix(uCloudBase, airFog, 0.8), smoothstep(0.0, 0.5, lit));
          color = mix(color, uCloudTop, smoothstep(0.4, 0.95, lit) * ${(1.5 - soft).toFixed(2)});
          color += uAirGlow * pow(max(dot(dir, uAirSun), 0.0), 4.0) * (1.0 - m) * 2.0;
          color += vec3(0.42, 0.52, 0.8) * uFlash * pow(max(dot(normalize(dir.xz), uFlashDir.xz), 0.0), 5.0) * 0.5;
          color = mix(color, airTint(d, dir), smoothstep(80.0, 700.0, d) * 0.55);
          color = mix(color, hazeAt(dir, airFog, uAirHorizon, uAirSun), smoothstep(900.0, 2100.0, d) * 0.8);
          gl_FragColor = vec4(color, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  const mesh = new Mesh(geo, material);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return mesh;
}

/** 只留一部分的雲：每隔幾片均勻地抽掉，不會有哪個方位整片空掉 */
function thin(full: InstancedBufferGeometry, density: number): InstancedBufferGeometry {
  if (density >= 1) return full;
  const kept = Array.from({ length: full.instanceCount }, (_, i) => i).filter((i) => Math.floor((i + 1) * density) > Math.floor(i * density));
  const geo = new InstancedBufferGeometry();
  geo.setIndex(full.index);
  for (const [name, attribute] of Object.entries(full.attributes)) {
    if (!(attribute instanceof InstancedBufferAttribute)) {
      geo.setAttribute(name, attribute);
      continue;
    }
    const { array, itemSize } = attribute;
    geo.setAttribute(name, new InstancedBufferAttribute(Float32Array.from(kept.flatMap((i) => [...array.subarray(i * itemSize, (i + 1) * itemSize)])), itemSize));
  }
  geo.instanceCount = kept.length;
  return geo;
}

export interface CloudSeaView {
  group: Group;
  /** density：雲朵畫多少比例；steps：雲海的蓬鬆程度（見 quality.ts） */
  setDetail(density: number, steps: number): void;
  update(camera: Vector3): void;
}

/** 三層雲：連續的低層雲海、接住岩腳的破碎雲脊、崖邊與瀑尾的薄霧。 */
export function createCloudSea(islands: readonly IslandSpec[], falls: readonly Waterfall[], noise: Texture, puffs: Texture, mask: Texture): CloudSeaView {
  const group = new Group();
  group.name = 'clouds';
  const rng = createRng(555);
  const sea = createSea(noise, puffs);
  const banks: Bank[] = [];
  const TAU = Math.PI * 2;
  const cell = () => (rng() < 0.5 ? 0 : 1) as 0 | 1;

  // 中層：低矮的島腳下圍一圈，高處的島只讓一部分的尖底沒入雲裡
  for (const s of islands) {
    const bottom = s.yTop - s.height;
    if (bottom < 22) {
      for (let k = 0; k < 3; k++) {
        banks.push({ at: new Vector3(s.x + range(rng, -20, 20), SEA_TOP + range(rng, 4, 9), s.z + range(rng, -20, 20)), width: s.radius * range(rng, 2.6, 4), height: range(rng, 20, 30), opacity: range(rng, 0.6, 0.85), cell: cell(), push: s.radius * 0.55 + 6 + k * 5, drift: range(rng, 8, 16), fade: 70 });
      }
    } else if (rng() < 0.62) {
      const w = s.radius * range(rng, 2, 3);
      banks.push({ at: new Vector3(s.x + range(rng, -0.35, 0.35) * s.radius, bottom + s.height * range(rng, 0.04, 0.12), s.z + range(rng, -0.35, 0.35) * s.radius), width: w, height: w * range(rng, 0.3, 0.4), opacity: range(rng, 0.5, 0.78), cell: cell(), push: s.radius * 0.45 + 5, drift: range(rng, 5, 12), fade: 90 });
    }
  }
  // 開闊處的低矮雲脊，靠鏡頭移動產生遠近層次
  for (let i = 0; i < 74; i++) {
    const a = i * 2.39996 + range(rng, -0.2, 0.2);
    const r = 90 + 700 * Math.sqrt((i + rng()) / 74);
    const width = range(rng, 70, 190);
    const height = Math.min(44, width * range(rng, 0.3, 0.42));
    // 下半截埋在雲海裡，雲頂不高過最低的飛行高度
    banks.push({ at: new Vector3(WORLD.centerX + Math.cos(a) * r, Math.min(SEA_TOP + height * 0.22, 6 - height * 0.5), WORLD.centerZ + Math.sin(a) * r), width, height, opacity: range(rng, 0.6, 0.95), cell: rng() < 0.75 ? 0 : 1, push: 0, drift: range(rng, 20, 40), fade: 60 });
  }
  // 遠方的雲堤，接住到不了的遠島
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU + range(rng, -0.1, 0.1);
    const r = range(rng, 860, 1500);
    const width = range(rng, 380, 760);
    banks.push({ at: new Vector3(WORLD.centerX + Math.cos(a) * r, SEA_TOP + range(rng, 14, 40), WORLD.centerZ + Math.sin(a) * r), width, height: width * range(rng, 0.13, 0.2), opacity: range(rng, 0.55, 0.85), cell: cell(), push: 0, drift: range(rng, 30, 60), fade: 200 });
  }

  // 近層薄霧：瀑布尾端最多，其餘在崖壁背風側
  const mist: Bank[] = [];
  for (const f of falls) {
    const { height } = f.island;
    for (let k = 0; k < 6; k++) {
      const up = [0.34, 0.24, 0.13, 0.04, -0.04, -0.12][k];
      const size = f.width * range(rng, 1.5, 2.3) * (1 + k * 0.12);
      mist.push({ at: f.mist.clone().add(new Vector3(range(rng, -3, 3), height * up, range(rng, -3, 3))), width: size, height: size * range(rng, 0.62, 0.95), opacity: [0.08, 0.12, 0.16, 0.16, 0.16, 0.12][k] * 1.6, cell: cell(), push: 3 + k, drift: -range(rng, 14, 24), fade: 34 });
    }
  }
  for (const s of islands) {
    const lee = Math.atan2(WIND.z, WIND.x);
    for (let k = 0; k < 2; k++) {
      const a = lee + range(rng, -0.8, 0.8);
      const r = s.radius * range(rng, 0.75, 1.05);
      const size = s.radius * range(rng, 0.9, 1.5);
      mist.push({ at: new Vector3(s.x + Math.cos(a) * r, s.yTop - s.height * range(rng, 0.3, 0.75), s.z + Math.sin(a) * r), width: size, height: size * 0.42, opacity: range(rng, 0.07, 0.16), cell: 1, push: s.radius * 0.4, drift: -range(rng, 18, 34), fade: 40 });
    }
  }

  const near = createBanks('cliff-mist', mist, mask, noise, 1);
  near.renderOrder = 2.2;
  const middle = createBanks('cloud-banks', banks, mask, noise);
  group.add(sea, middle, near);
  const layers = [middle, near].map((mesh) => ({ mesh, full: mesh.geometry }));
  return {
    group,
    setDetail(density, steps) {
      for (const { mesh, full } of layers) {
        if (mesh.geometry !== full) mesh.geometry.dispose();
        mesh.geometry = thin(full, density);
      }
      sea.material.defines.STEPS = steps;
      sea.material.needsUpdate = true;
    },
    update(camera) {
      // 圓盤跟著鏡頭走，但雲的花紋固定在世界座標；每次移動一格，頂點才不會在雲面上滑動
      sea.position.set(Math.round(camera.x / 8) * 8, 0, Math.round(camera.z / 8) * 8);
    },
  };
}
