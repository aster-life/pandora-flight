import { BackSide, Color, Mesh, ShaderMaterial, SphereGeometry, type Texture, Vector3 } from 'three';
import type { WeatherLook } from '../game/weather';
import { HAZE_AT } from './air';

/** 主光（夕陽、雲隙光、月亮）照過來的方向 */
export function lightDirection(look: WeatherLook, out = new Vector3()): Vector3 {
  const flat = Math.cos(look.elevation);
  return out.set(Math.sin(look.azimuth) * flat, Math.sin(look.elevation), -Math.cos(look.azimuth) * flat);
}

export interface SkyView {
  mesh: Mesh<SphereGeometry, ShaderMaterial>;
  /** sun：主光方向；flash：閃電亮度 0～1；bearing：閃電方位（水平方向） */
  update(time: number, camera: Vector3, look: WeatherLook, sun: Vector3, flash: number, bearing: Vector3): void;
}

/**
 * 天空穹頂：天頂 → 地平線漸層，加上高空雲層與霞光；
 * 依天候再疊上烏雲與雲隙亮帶、閃電、月亮、繁星與極光。單一 draw call、不受霧影響。
 * 整片天空的亮度壓在柔光門檻以下，只有場景裡真正的光源才會暈開。
 */
export function createSky(noise: Texture, puffs: Texture): SkyView {
  const material = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uNoise: { value: noise },
      uPuffs: { value: puffs },
      uZenith: { value: new Color() },
      uMid: { value: new Color() },
      uHorizon: { value: new Color() },
      uFog: { value: new Color() },
      uTop: { value: new Color() },
      uBase: { value: new Color() },
      uLight: { value: new Color() },
      uSun: { value: new Vector3(0, 1, 0) },
      uTime: { value: 0 },
      uSunGlow: { value: 1 },
      uMoon: { value: 0 },
      uOvercast: { value: 0 },
      uStars: { value: 0 },
      uAurora: { value: 0 },
      uFlash: { value: 0 },
      uFlashDir: { value: new Vector3(0, 0, -1) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uNoise, uPuffs;
      uniform vec3 uZenith, uMid, uHorizon, uFog, uTop, uBase, uLight, uSun, uFlashDir;
      uniform float uTime, uSunGlow, uMoon, uOvercast, uStars, uAurora, uFlash;
      varying vec3 vDir;
      ${HAZE_AT}
      float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      /** 一層圓形星點：scale 越大越小越密 */
      vec3 starLayer(vec3 d, float scale, float density) {
        vec3 id = floor(d * scale);
        float h = hash(id);
        if (h > density) return vec3(0.0);
        vec3 jitter = vec3(hash(id + 11.0), hash(id + 23.0), hash(id + 37.0)) - 0.5;
        float r = length(fract(d * scale) - 0.5 - jitter * 0.5);
        float k = hash(id + 51.0);
        float twinkle = 0.75 + 0.25 * sin(uTime * (1.0 + 2.0 * k) + k * 40.0);
        return mix(vec3(0.6, 0.78, 1.0), vec3(1.0, 0.9, 0.82), hash(id + 5.0)) * smoothstep(0.26, 0.0, r) * (0.25 + 1.2 * k * k) * twinkle;
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float up = max(h, 0.0);
        float toSun = max(dot(d, uSun), 0.0);
        // 霞光只在主光那一側的低空，另一側偏紫灰
        vec3 haze = hazeAt(d, uFog, uHorizon, uSun);
        vec3 col = mix(haze, uMid, smoothstep(0.0, 0.3, h));
        col = mix(col, uZenith, smoothstep(0.2, 0.85, h));
        col += uLight * (pow(toSun, 6.0) * 0.16 + pow(toSun, 60.0) * 0.4 + smoothstep(0.9993, 0.9997, toSun) * 1.5) * uSunGlow;

        // 繁星與一道淡淡的銀河
        if (uStars > 0.003) {
          float clear = smoothstep(0.05, 0.4, h) * uStars;
          float ridge = dot(d, vec3(0.62, -0.5, 0.6));
          float haze = exp(-ridge * ridge * 14.0) * (0.3 + 0.7 * texture2D(uNoise, d.xz * 0.6).g);
          col += (starLayer(d, 95.0, 0.05) + starLayer(d, 210.0, 0.09) * 0.7 + mix(vec3(0.05, 0.08, 0.2), vec3(0.14, 0.09, 0.2), d.x * 0.5 + 0.5) * haze * 0.5) * clear;
        }
        // 滿月：表面有淡淡的月海，外圍一圈柔和月暈
        if (uMoon > 0.003) {
          float disc = smoothstep(0.99955, 0.9997, toSun);
          float maria = 0.72 + 0.28 * smoothstep(0.35, 0.65, texture2D(uNoise, d.xy * 9.0).g);
          col = mix(col, vec3(0.86, 0.93, 1.02) * maria, disc * uMoon);
          col += uLight * (pow(toSun, 900.0) * 0.32 + pow(toSun, 40.0) * 0.07) * (1.0 - disc) * uMoon;
        }
        // 極光：薄青到淡紫的光簾，掛在天空上緣，不落到戰鬥中心
        if (uAurora > 0.003) {
          vec2 q = normalize(d.xz + 1e-5);
          float base = 0.2 + 0.12 * texture2D(uNoise, q * 0.24 + uTime * 0.0011).g;
          float rise = h - base;
          float rays = 0.4 + 0.8 * texture2D(uNoise, vec2(atan(q.y, q.x) * 1.9 + uTime * 0.004, uTime * 0.003)).b;
          float sheet = smoothstep(0.0, 0.05, rise) * exp(-max(rise, 0.0) * 4.6) * smoothstep(0.3, 0.62, texture2D(uNoise, q * 0.2 + 0.4 + uTime * 0.0008).a);
          col += mix(vec3(0.16, 0.7, 0.6), vec3(0.5, 0.29, 0.69), smoothstep(0.03, 0.34, rise)) * sheet * rays * 0.7 * uAurora;
        }
        // 高空雲層：平常是疏落的薄雲，暴雨時整片壓下來
        vec2 p = d.xz / (up + 0.16);
        vec2 wind = uTime * vec2(0.0012, 0.0007);
        // 先扭曲座標再取樣，雲的邊緣才有翻捲的形狀
        p += (vec2(texture2D(uNoise, p * 0.11).a, texture2D(uNoise, p * 0.13 + 0.4).g) - 0.5) * 0.9;
        float n = texture2D(uNoise, p * 0.047 + wind).g * 0.52 + texture2D(uPuffs, p * vec2(0.12, 0.15) - wind * 0.5).r * 0.34 + texture2D(uPuffs, p * 0.33 + 0.2).g * 0.14;
        float cover = mix(smoothstep(0.42 + 0.12 * uStars, 0.6 + 0.12 * uStars, n) * mix(0.95, 0.7, uStars), smoothstep(0.16, 0.36, n), uOvercast);
        // 往主光方向再取一次：前面沒有更厚的雲擋住，這一側就鑲上亮邊
        vec2 ahead = normalize(uSun.xz + 1e-4) * 0.22;
        float open = n - texture2D(uNoise, (p + ahead) * 0.047 + wind).g * 0.52 - texture2D(uPuffs, (p + ahead) * vec2(0.12, 0.15) - wind * 0.5).r * 0.34 - 0.07;
        float body = smoothstep(0.46, 0.76, n);
        float bright = clamp(0.66 - body * 0.95 + open * 2.8, 0.0, 1.0);
        vec3 lit = mix(mix(uBase, uZenith, 0.35) * 0.82, uTop, bright) + uLight * pow(toSun, 5.0) * 0.3 * uSunGlow * bright;
        // 烏雲：上緣深、往地平線逐漸透光，並留一塊亮灰的雲隙讓飛機顯形
        float gap = smoothstep(0.1, 0.95, dot(normalize(d.xz + 1e-5), normalize(uSun.xz + 1e-5))) * smoothstep(0.34, 0.06, h);
        vec3 dark = mix(uZenith * 0.62, uMid, smoothstep(0.6, 0.32, n) * 0.6 + open * 0.9 + gap * 0.3);
        dark = mix(dark, uHorizon, smoothstep(0.3, 0.02, h) * (0.55 + 0.45 * gap));
        dark += vec3(0.5, 0.6, 0.85) * uFlash * smoothstep(0.35, 0.8, n) * 0.3;
        col = mix(col, mix(lit, dark, uOvercast), cover * smoothstep(-0.01, 0.12, h) * mix(0.8, 1.0, uOvercast));
        if (uFlash > 0.003) {
          float near = max(dot(normalize(d.xz + 1e-5), uFlashDir.xz), 0.0);
          col += vec3(0.5, 0.6, 0.9) * uFlash * pow(near, 9.0) * exp(-abs(h - 0.14) * 3.6) * 0.62;
        }
        // 地平線附近融進遠霧，與雲海盡頭同色，看不出交界
        col = mix(col, haze, smoothstep(0.05, -0.012, h));
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        gl_FragColor = vec4(col * min(1.0, 1.0 / max(luma, 0.001)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new Mesh(new SphereGeometry(3000, 48, 24), material);
  // 深度固定在最遠：不透明的東西都畫完才畫天空，被擋住的部分就不必算
  mesh.renderOrder = 0.9;
  mesh.frustumCulled = false;
  mesh.name = 'sky';
  const u = material.uniforms;
  return {
    mesh,
    update(time, camera, look, sun, flash, bearing) {
      mesh.position.copy(camera);
      u.uTime.value = time;
      u.uZenith.value.copy(look.zenith);
      u.uMid.value.copy(look.mid);
      u.uHorizon.value.copy(look.horizon);
      u.uFog.value.copy(look.fog);
      u.uTop.value.copy(look.cloudTop);
      u.uBase.value.copy(look.cloudBase);
      u.uLight.value.copy(look.sun);
      u.uSun.value.copy(sun);
      u.uSunGlow.value = look.sunGlow;
      u.uMoon.value = look.moon;
      u.uOvercast.value = look.overcast;
      u.uStars.value = look.stars;
      u.uAurora.value = look.aurora;
      u.uFlash.value = flash;
      u.uFlashDir.value.copy(bearing);
    },
  };
}
