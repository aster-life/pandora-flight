import { Color, type IUniform, type Material, ShaderChunk, type ShaderMaterial, UniformsLib, UniformsUtils, Vector3 } from 'three';

/** 低層雲海的平均頂面高度：最低可飛高度（8 公尺）再往下 22 公尺 */
export const SEA_TOP = -14;

/** 空氣遠近、風與雲海：整座場景共用同一份數值，由 weatherView.ts 每幀更新 */
export const air = {
  /** 遠處最多混入多少霧色 */
  uAirCap: { value: 0.82 },
  /** 地平線色：越遠的東西越接近它 */
  uAirHorizon: { value: new Color() },
  /** 朝光源方向的霧會帶一點光色 */
  uAirGlow: { value: new Color() },
  uAirSun: { value: new Vector3(0, 1, 0) },
  /** 雲海的受光面與背光面 */
  uCloudTop: { value: new Color() },
  uCloudBase: { value: new Color() },
  /** 風推動雲與枝葉的累計距離（公尺）；暴雨時走得快一點 */
  uDrift: { value: 0 },
  /** 枝葉擺動幅度，1 = 平常 */
  uSway: { value: 1 },
  uTime: { value: 0 },
  /** 閃電亮度與方位：只照亮那一側的雲腹與濕亮的表面 */
  uFlash: { value: 0 },
  uFlashDir: { value: new Vector3(0, 0, -1) },
};

/** 風吹的方向（水平） */
export const WIND = new Vector3(0.86, 0, 0.51);

/** 天地交界的霧色：朝主光那一側偏地平線亮色，背光側偏霧色；天空、雲海與遠景共用，盡頭才接得起來 */
export const HAZE_AT = /* glsl */ `vec3 hazeAt(vec3 dir, vec3 fogTint, vec3 horizon, vec3 sun) {
      float side = smoothstep(-0.55, 0.95, dot(normalize(dir.xz + 1e-5), normalize(sun.xz + 1e-5)));
      return mix(fogTint, horizon, 0.08 + 0.6 * side * side);
    }`;

const AIR_PARS = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  // 直接畫到螢幕時，three 給的是已轉成螢幕色彩的霧色；先換回線性，後面的混色與色調映射才會和後製輸出同色
  #ifdef TONE_MAPPING
    #define airFog sRGBTransferEOTF(vec4(fogColor, 1.0)).rgb
  #else
    #define airFog fogColor
  #endif
  uniform float fogNear;
  uniform float fogFar;
  varying vec3 vAir;
  #ifdef AIR
    uniform float uAirCap;
    uniform vec3 uAirHorizon;
    uniform vec3 uAirGlow;
    uniform vec3 uAirSun;
    uniform vec3 uCloudBase;
    uniform float uFlash;
    uniform vec3 uFlashDir;
    ${HAZE_AT}
    /** 這個方向、這個距離的霧是什麼顏色 */
    vec3 airTint(float d, vec3 dir) {
      // 景物比背後的天空少帶一點霞光，逆光時才留得住紫灰的剪影
      vec3 c = mix(airFog, hazeAt(dir, airFog, uAirHorizon, uAirSun), smoothstep(fogFar * 0.6, 1100.0, d) * 0.22);
      float toSun = max(dot(dir, uAirSun), 0.0);
      return c + uAirGlow * toSun * toSun * toSun * smoothstep(fogNear, 700.0, d) * 0.55;
    }
    /** 霧從起點慢慢加深、到終點混滿：近處與中景留得住岩色與草木，遠方仍到指定的比例 */
    float airAmount(float d) {
      float t = clamp((d - fogNear) / (fogFar - fogNear), 0.0, 1.0);
      return t * t * (1.7 - 0.7 * t) * uAirCap;
    }
    vec3 airApply(vec3 color, float capScale) {
      float d = length(vAir);
      vec3 dir = vAir / max(d, 0.001);
      vec3 c = mix(color, airTint(d, dir), airAmount(d) * capScale);
      // 越靠近雲海頂面越融進雲色，岩腳才不會有一條硬切線
      float y = cameraPosition.y + vAir.y;
      return mix(c, mix(uCloudBase, airTint(d, dir), smoothstep(60.0, 420.0, d) * 0.8), smoothstep(${(SEA_TOP + 24).toFixed(1)} + d * 0.07, ${(SEA_TOP - 1).toFixed(1)}, y) * 0.94);
    }
  #endif
#endif`;

let installed = false;

/**
 * 把 three 內建的霧換成這個場景的空氣遠近：依真實距離（不是畫面深度）計算，轉頭時霧不會跟著跑；
 * 標了 AIR 的景物吃完整的霧，其餘（敵機、靈鳥、騎士）只染一點，遠遠也認得出來。
 * 必須在任何材質編譯之前呼叫一次。
 */
export function installAir(): void {
  if (installed) return;
  installed = true;
  ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n  varying vec3 vAir;\n#endif';
  ShaderChunk.fog_vertex = '#ifdef USE_FOG\n  vAir = (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz;\n#endif';
  ShaderChunk.fog_pars_fragment = AIR_PARS;
  // 霧要在色調映射之前加；three 原本排在最後，直接輸出時遠景會和天空、雲海對不上。自己處理遠近的雲海標 AIR_DONE 跳過。
  // 自訂著色器的結尾：一般混色的都要接 tonemapping_fragment 與 colorspace_fragment；疊加發光的不接，
  // 直接輸出時是在螢幕色彩上相加，轉換後會過亮、洗成白點
  ShaderChunk.tonemapping_fragment = `#if defined(USE_FOG) && !defined(AIR_DONE)
  #ifdef AIR
    gl_FragColor.rgb = airApply(gl_FragColor.rgb, AIR);
  #else
    gl_FragColor.rgb = mix(gl_FragColor.rgb, airFog, smoothstep(fogNear * 1.5, fogFar * 1.4, length(vAir)) * 0.34);
  #endif
#endif
${ShaderChunk.tonemapping_fragment}`;
  ShaderChunk.fog_fragment = '';
}

/** 自訂著色器要吃空氣遠近時用的 uniforms：霧的部分各自一份（three 會更新），其餘共用 */
export const airUniforms = (): Record<string, IUniform> => ({ ...UniformsUtils.clone(UniformsLib.fog), ...air });

export interface Patch {
  /** 這段修改的名字：three 依它決定能不能共用編譯好的著色器 */
  key: string;
  uniforms?: Record<string, IUniform>;
  /** 頂點／片段著色器最前面的宣告 */
  vertexPars?: string;
  fragmentPars?: string;
  /** [錨點, 接在後面的程式碼]；以 = 開頭的錨點代表整行換掉 */
  vertex?: [string, string][];
  fragment?: [string, string][];
}

/** 替內建材質加上自訂著色器片段；霧只染一點，適合敵機、靈鳥這種必須看清楚的主角 */
export function patchMaterial<T extends Material>(material: T, patch: Patch): T {
  const apply = (source: string, pars: string, edits: [string, string][]) =>
    `${pars}\n${edits.reduce((code, [anchor, extra]) => {
      const whole = anchor.startsWith('=');
      const at = `#include <${whole ? anchor.slice(1) : anchor}>`;
      if (!code.includes(at)) throw new Error(`著色器裡找不到 ${at}`);
      return code.replace(at, whole ? extra : `${at}\n${extra}`);
    }, source)}`;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, air, patch.uniforms);
    shader.vertexShader = apply(shader.vertexShader, patch.vertexPars ?? '', patch.vertex ?? []);
    shader.fragmentShader = apply(shader.fragmentShader, patch.fragmentPars ?? '', patch.fragment ?? []);
  };
  material.customProgramCacheKey = () => patch.key;
  return material;
}

/**
 * 同上，並讓它吃場景完整的空氣遠近。
 * capScale：霧的上限乘上這個比例，聖樹這種必須一直找得到的目標用小一點。
 */
export function patchInAir<T extends Material>(material: T, patch: Patch, capScale = 1): T {
  material.defines = { ...material.defines, AIR: capScale.toFixed(2) };
  return patchMaterial(material, patch);
}

/** 給 ShaderMaterial 用：開啟空氣遠近 */
export function shaderInAir(material: ShaderMaterial, capScale = 1): ShaderMaterial {
  material.fog = true;
  material.defines = { ...material.defines, AIR: capScale.toFixed(2) };
  return material;
}
