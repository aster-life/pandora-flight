import { BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, ShaderMaterial, type Texture, type Vector3 } from 'three';

/** 光束離鏡頭多遠（公尺）：比它近的岩壁會擋住光，比它遠的天空才被照亮 */
const DISTANCE = 460;
/** 光束最濃的地方蓋過背景多少；規格是 6～10% */
const DENSITY = 0.1;

export interface GodRaysView {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  /** strength：天候給的光束強度 0～1；sun：主光方向 */
  update(camera: Vector3, sun: Vector3, tint: Color, strength: number): void;
}

/** 破雲斜光：從主光上方的雲隙斜斜落下兩道，被山擋住的部分看不到，進到準心附近自動收淡。 */
export function createGodRays(noise: Texture): GodRaysView {
  // 每道光：雲隙的位置、落下的位置、上下寬度、濃度（以主光方位為正前方，單位公尺）
  const beams = [
    { from: [-46, 330], to: [96, -70], width: [20, 104], power: 1 },
    { from: [-92, 318], to: [-128, -70], width: [13, 66], power: 0.7 },
  ] as const;
  const position: number[] = [];
  const ray: number[] = [];
  const index: number[] = [];
  const ROWS = 10;
  beams.forEach((b, k) => {
    for (let j = 0; j <= ROWS; j++) {
      const t = j / ROWS;
      const x = b.from[0] + (b.to[0] - b.from[0]) * t;
      const y = b.from[1] + (b.to[1] - b.from[1]) * t;
      const half = (b.width[0] + (b.width[1] - b.width[0]) * t) / 2;
      const v = position.length / 3;
      position.push(x - half, y, -DISTANCE, x + half, y, -DISTANCE);
      ray.push(-1, t, b.power, k * 0.37, 1, t, b.power, k * 0.37);
      if (j < ROWS) index.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
  });
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geo.setAttribute('aRay', new BufferAttribute(new Float32Array(ray), 4));
  geo.setIndex(index);
  const mesh = new Mesh(
    geo,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { uNoise: { value: noise }, uTint: { value: new Color() }, uStrength: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec4 aRay;
        varying vec4 vRay;
        varying vec4 vClip;
        void main() {
          vRay = aRay;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vClip = gl_Position;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uNoise;
        uniform vec3 uTint;
        uniform float uStrength;
        varying vec4 vRay;
        varying vec4 vClip;
        void main() {
          float across = max(1.0 - vRay.x * vRay.x, 0.0);
          // 光束裡一絲一絲的明暗
          float streaks = 0.55 + 0.9 * texture2D(uNoise, vec2(vRay.x * 0.16 + vRay.w, vRay.y * 0.05)).g;
          float along = smoothstep(0.0, 0.16, vRay.y) * smoothstep(1.0, 0.42, vRay.y);
          // 進到準心附近收淡，不干擾瞄準
          float aim = length(vClip.xy / vClip.w * vec2(1.6, 1.0));
          float alpha = across * across * streaks * along * vRay.z * uStrength * mix(0.25, 1.0, smoothstep(0.12, 0.5, aim));
          gl_FragColor = vec4(uTint, min(alpha, 1.0) * ${DENSITY.toFixed(2)});
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  mesh.name = 'god-rays';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1.2;
  const u = mesh.material.uniforms;
  return {
    mesh,
    update(camera, sun, tint, strength) {
      mesh.visible = strength > 0.01;
      mesh.position.copy(camera);
      mesh.rotation.y = Math.atan2(-sun.x, -sun.z);
      (u.uTint.value as Color).copy(tint).multiplyScalar(2.4);
      u.uStrength.value = strength;
    },
  };
}
