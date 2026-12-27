import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, ShaderMaterial, type Texture, Vector3 } from 'three';
import type { Level } from '../game/level';
import { createRng, range } from '../game/rng';
import { fromScreen } from '../game/tone';
import type { Ambience } from './weatherView';

export interface SeedsView {
  points: Points;
  setDensity(density: number): void;
  update(time: number, pixelRatio: number, ambience: Ambience): void;
}

/** 聖樹種子：緩慢飄浮的青藍發光粒子（單一 Points）。 */
export function createAtmosphere(level: Level, glow: Texture): SeedsView {
  const rng = createRng(99);
  const count = 650;
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  const sizes = new Float32Array(count);
  const samples = level.route.getSpacedPoints(200);
  for (let i = 0; i < count; i++) {
    let p: Vector3;
    if (i < count * 0.6) {
      p = samples[Math.floor(rng() * samples.length)].clone();
      p.add(new Vector3(range(rng, -45, 45), range(rng, -25, 30), range(rng, -45, 45)));
    } else {
      const s = level.islands[Math.floor(rng() * level.islands.length)];
      const a = rng() * Math.PI * 2;
      const r = s.radius * range(rng, 1.1, 2.2);
      p = new Vector3(s.x + Math.cos(a) * r, s.yTop + range(rng, -s.height * 0.6, 25), s.z + Math.sin(a) * r);
    }
    p.toArray(positions, i * 3);
    phases[i] = rng() * Math.PI * 2;
    sizes[i] = range(rng, 1.2, 3.2);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('aPhase', new BufferAttribute(phases, 1));
  geo.setAttribute('aSize', new BufferAttribute(sizes, 1));
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uMap: { value: glow },
      uColor: { value: fromScreen('#9adfe0') },
      uBio: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform float uBio;
      varying float vPulse;
      void main() {
        vec3 p = position;
        p.y += sin(uTime * 0.45 + aPhase) * 3.0 + uTime * 0.6 - floor((uTime * 0.6 + aPhase) / 30.0) * 30.0;
        p.x += sin(uTime * 0.3 + aPhase * 2.0) * 2.0;
        p.z += cos(uTime * 0.27 + aPhase * 3.0) * 2.0;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vPulse = 0.55 + 0.45 * sin(uTime * 1.7 + aPhase * 5.0);
        gl_PointSize = clamp(aSize * (170.0 / max(-mv.z, 1.0)), 1.2, 15.0) * (1.0 + 0.25 * uBio) * uPixelRatio;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      uniform float uBio;
      varying float vPulse;
      void main() {
        vec4 t = texture2D(uMap, gl_PointCoord);
        gl_FragColor = vec4(uColor * (0.4 + 0.45 * uBio), t.a * t.a * vPulse);
      }
    `,
  });
  const points = new Points(geo, material);
  points.frustumCulled = false;
  points.name = 'seeds';
  points.renderOrder = 3;
  return {
    points,
    setDensity: (density) => geo.setDrawRange(0, Math.round(count * density)),
    update(time, pixelRatio, ambience) {
      const u = material.uniforms;
      if (!ambience.calm) u.uTime.value = time;
      u.uPixelRatio.value = pixelRatio;
      u.uBio.value = ambience.bio;
    },
  };
}
