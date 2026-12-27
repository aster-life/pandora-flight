import { BufferAttribute, DoubleSide, Mesh, NormalBlending, ShaderMaterial, TubeGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TAILWIND } from '../game/config';
import type { TailwindStream } from '../game/tailwind';
import { fromScreen } from '../game/tone';
import { focus, FOCUS_PARS } from './focus';
import type { Ambience } from './weatherView';

export interface TailwindView {
  mesh: Mesh;
  /** inside：玩家目前在第幾條氣流裡（-1 = 不在），那一條會更亮；天色暗時跟著收斂 */
  update(time: number, dt: number, inside: number, ambience: Ambience): void;
}

/** 弧線往前走的速度（公尺／秒）；減少動態時放慢，仍看得出方向 */
const FLOW = { normal: 42, calm: 12 } as const;

/**
 * 順風氣流帶：左右一對沒有合攏的薄弧順流往前走，中間只有幾條細細的方向線。
 * 管子中央完全透空，準心、敵機與補給在氣流裡外都看得清楚。三條合併成一個 draw call。
 */
export function createTailwindView(streams: readonly TailwindStream[]): TailwindView {
  const tubes = streams.map(({ curve }, i) => {
    const length = curve.getLength();
    const geo = new TubeGeometry(curve, Math.ceil(length / 5), TAILWIND.radius * 0.86, 36, false);
    const normal = geo.attributes.normal as BufferAttribute;
    const stream = new Float32Array(normal.count * 3);
    // 第三個數字：管壁朝上或朝下的程度；弧線只畫在左右兩側，上下留開口
    for (let k = 0; k < normal.count; k++) stream.set([i, length, normal.getY(k)], k * 3);
    geo.setAttribute('aStream', new BufferAttribute(stream, 3));
    return geo;
  });
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    // 疊加發光的同時稍微蓋住背景：在夕陽前仍是青色，不會被洗成一片白
    blending: NormalBlending,
    premultipliedAlpha: true,
    uniforms: {
      ...focus,
      uFlow: { value: 0 },
      uPower: { value: 1 },
      uActive: { value: new Array<number>(streams.length).fill(0) },
      uThin: { value: fromScreen('#7fdcd9') },
      uBright: { value: fromScreen('#c4f3ee') },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aStream;
      uniform float uActive[${streams.length}];
      varying vec2 vUv;
      varying vec2 vRun;
      varying float vId;
      varying float vOpen;
      varying float vActive;
      varying float vDepth;
      void main() {
        vUv = uv;
        vId = aStream.x;
        vRun = vec2(uv.x * aStream.y, aStream.y);
        vOpen = aStream.z;
        vActive = uActive[int(aStream.x + 0.5)];
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uFlow, uPower;
      uniform vec3 uThin, uBright;
      varying vec2 vUv;
      varying vec2 vRun;
      varying float vId;
      varying float vOpen;
      varying float vActive;
      varying float vDepth;
      ${FOCUS_PARS}
      // 內插後的編號會有極小誤差，先取整再算雜湊，否則會出現雜點
      float hash(float n) { return fract(sin(floor(n + 0.5) * 91.7 + floor(vId + 0.5) * 13.1) * 43758.5453); }
      void main() {
        const float LANES = 11.0;
        // 細方向線：繞著管壁緩緩旋轉，頭亮尾淡
        float at = vUv.y * LANES + vUv.x * 3.0;
        float lane = mod(floor(at), LANES);
        float h = hash(lane);
        float off = abs(fract(at) - 0.5) * 2.0;
        // 線寬約 0.2 公尺，太遠時至少一個像素
        float px = fwidth(at) * 2.0;
        float half1 = max(0.035, px * 0.75);
        float line = smoothstep(half1, half1 * 0.35, off) * min(1.0, 0.035 / half1 + 0.35);
        float s = fract(vRun.x / 74.0 - uFlow / 74.0 * (0.8 + 0.5 * h) + h);
        line *= step(0.2, h) * pow(s, 2.2) * smoothstep(1.0, 0.97, s);
        // 左右一對薄弧：前緣銳利、後方拖一小段淡尾
        float gap = fract(vRun.x / 58.0 - uFlow / 58.0) * 58.0;
        float soft = fwidth(vRun.x) * 1.2;
        float arc = smoothstep(56.6 - soft, 57.2, gap) * smoothstep(58.0, 57.7, gap);
        arc += smoothstep(47.0, 57.0, gap) * step(gap, 57.4) * 0.09;
        float open = smoothstep(0.72, 0.4, abs(vOpen));
        arc *= open;
        float ends = smoothstep(0.0, 0.04, vUv.x) * smoothstep(1.0, 0.9, vUv.x);
        // 入口的一對弧固定在原地，告訴玩家從這裡飛進去
        float gate = smoothstep(0.75 + soft, 0.2, abs(vRun.x - 2.4)) * open;
        // 貼近鏡頭時淡出，飛在裡面不擋視線
        float near = smoothstep(5.0, 40.0, vDepth);
        float alpha = (line * 0.5 + arc * 0.62) * ends + gate * 0.8;
        alpha = min(1.0, alpha * near * uPower * (0.8 + 0.5 * vActive)) * focusDim();
        if (alpha < 0.004) discard;
        vec3 color = mix(uThin, uBright, clamp(arc * 0.6 + gate * 0.5, 0.0, 1.0));
        gl_FragColor = vec4(color * alpha, alpha * 0.8);
      }
    `,
  });
  const mesh = new Mesh(mergeGeometries(tubes)!, material);
  tubes.forEach((g) => g.dispose());
  mesh.name = 'tailwinds';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3.5;
  const active = material.uniforms.uActive.value as number[];
  return {
    mesh,
    update(_time, dt, inside, ambience) {
      material.uniforms.uFlow.value += dt * (ambience.calm ? FLOW.calm : FLOW.normal);
      material.uniforms.uPower.value = 0.5 + 0.5 * Math.min(1, ambience.selfLit);
      for (let i = 0; i < active.length; i++) active[i] += ((i === inside ? 1 : 0) - active[i]) * (1 - Math.exp(-6 * dt));
    },
  };
}
