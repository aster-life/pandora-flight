import { type IUniform, MeshStandardMaterial, type Texture } from 'three';
import { patchInAir } from './air';

export interface RockTextures {
  strata: Texture;
  detail: Texture;
  moss: Texture;
  noise: Texture;
}

export interface RockUniforms {
  /** 生物螢光 0～1 */
  uBio: IUniform<number>;
  /** 雨中的潮濕程度 0～1 */
  uWet: IUniform<number>;
}

/**
 * 浮空山的岩面：以世界座標投影，岩理在整座山上連續、不拉伸。
 * 依高度、坡度與濕度分三區：朝上的崖頂覆苔、岩腹露出斜層岩、底部轉成冷灰暗岩；
 * 裂隙與崖簷下壓暗，迎雨面與瀑布旁較光滑；極夜只有裂隙、濕肩裡的苔點發光。
 */
export function createRockMaterial(tex: RockTextures, u: RockUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.8, metalness: 0 });
  return patchInAir(material, {
    key: 'island-rock',
    uniforms: { ...u, uStrata: { value: tex.strata }, uDetail: { value: tex.detail }, uMoss: { value: tex.moss }, uNoise: { value: tex.noise } },
    vertexPars: /* glsl */ `
      attribute vec4 aRock;
      varying vec4 vRock;
      varying vec3 vAt;
      varying vec3 vUpN;`,
    vertex: [
      [
        'begin_vertex',
        /* glsl */ `
      vRock = aRock;
      vAt = (modelMatrix * vec4(position, 1.0)).xyz;
      vUpN = objectNormal;`,
      ],
    ],
    fragmentPars: /* glsl */ `
      uniform sampler2D uStrata, uDetail, uMoss, uNoise;
      uniform float uBio, uWet;
      varying vec4 vRock;
      varying vec3 vAt;
      varying vec3 vUpN;
      float gRockRough;
      float gRockWet;
      vec3 gRockNormal;
      vec3 gRockGlow;`,
    fragment: [
      [
        'color_fragment',
        /* glsl */ `
      {
        vec3 N = normalize(vUpN);
        vec3 shift = vec3(vRock.w * 61.0, vRock.w * 23.0, vRock.w * 37.0);
        vec3 at = vAt + shift;
        float side = smoothstep(0.36, 0.64, abs(N.x) / (abs(N.x) + abs(N.z) + 1e-4));
        vec4 cloudy = texture2D(uNoise, at.xz * 0.011 + at.y * vec2(0.007, 0.004));
        vec4 speck = texture2D(uNoise, mix(at.xy, at.zy, side) * 0.071);
        // 岩腹：細層理（一層約 2 公尺）加上放大四倍的寬層理，兩個方向的投影柔和相接
        vec2 face = (side < 0.5 ? at.xy : at.zy) / 19.0;
        vec3 fine = mix(texture2D(uStrata, at.xy / 19.0).rgb, texture2D(uStrata, at.zy / 19.0).rgb, side);
        float broad = mix(texture2D(uStrata, at.xy / 83.0 + 0.37).g, texture2D(uStrata, at.zy / 83.0 + 0.37).g, side);
        vec3 grain = texture2D(uDetail, (N.y > 0.7 ? at.xz : mix(at.xy, at.zy, step(0.5, side))) / 9.0).rgb;
        vec3 rock = fine * vec3(0.86, 0.96, 1.2) * (0.55 + broad * 5.2) * (0.72 + grain.g * 2.6);
        // 每座山的岩色略有差異，同一座山的暖灰與冷灰也不均勻
        rock *= mix(vec3(1.1, 0.99, 0.9), vec3(0.9, 1.0, 1.1), smoothstep(0.3, 0.7, cloudy.g * 0.6 + vRock.w * 0.4));

        float h = vRock.x + (cloudy.a - 0.5) * 0.12;
        float ao = vRock.y;
        // 暗底
        float low = smoothstep(0.32, 0.1, h);
        rock = mix(rock, vec3(dot(rock, vec3(0.33))) * vec3(0.8, 0.86, 0.98), low * 0.75) * (1.0 - 0.28 * low);

        // 苔：崖頂最厚；崖簷上緣與水線、裂隙裡長成一條一條
        vec3 mossy = texture2D(uMoss, at.xz / 7.5).rgb;
        mossy = mix(vec3(dot(mossy, vec3(0.33))), mossy, 0.6) * mix(vec3(0.5, 1.5, 0.42), vec3(0.86, 1.62, 0.36), cloudy.g);
        float crown = smoothstep(0.68, 0.88, h) * smoothstep(0.35, 0.78, N.y) * smoothstep(0.04, 0.32, cloudy.r * 0.55 + speck.g * 0.6);
        float ledge = smoothstep(0.3, 0.74, N.y) * smoothstep(0.2, 0.55, h) * smoothstep(0.3, 0.6, speck.g + cloudy.a * 0.3);
        float streak = smoothstep(0.5, 0.86, h) * smoothstep(0.56, 0.86, texture2D(uNoise, vec2((at.x + at.z) * 0.052, at.y * 0.006)).g) * 0.75;
        float drape = max(streak, vRock.z * smoothstep(0.35, 0.7, speck.a) * 0.6);
        float moss = clamp(max(max(crown * 0.93, ledge * 0.85), drape * (1.0 - low)), 0.0, 1.0);
        vec3 wallMoss = mix(mossy, vec3(0.042, 0.088, 0.036) * (0.6 + speck.g), smoothstep(0.6, 0.2, N.y));
        rock = mix(rock, wallMoss * 1.35, moss);

        gRockWet = clamp(vRock.z * 0.95 + uWet * smoothstep(-0.05, 0.75, N.y) * (0.65 + 0.35 * speck.g), 0.0, 1.0);
        rock *= (1.0 - 0.38 * gRockWet) * mix(0.42, 1.0, ao);
        diffuseColor.rgb = rock;
        // 水膜只反光在朝上與直立的面；崖簷底面若也反光，低處的背光會在那裡拉出一條紅色亮帶
        gRockWet *= smoothstep(-0.45, 0.0, N.y);
        gRockRough = mix(mix(0.8, 0.95, moss), mix(0.4, 0.52, moss), gRockWet);

        // 由岩理亮度推出凹凸：往旁邊各取一點算坡度；太遠時淡出，避免閃爍
        float relief = smoothstep(240.0, 30.0, length(vAt - cameraPosition)) * (1.0 - 0.6 * moss) * smoothstep(0.85, 0.55, N.y);
        vec2 e = vec2(0.006, 0.0);
        float here = texture2D(uStrata, face).g;
        vec2 slope = vec2(texture2D(uStrata, face + e.xy).g - here, texture2D(uStrata, face + e.yx).g - here) / 0.114;
        vec3 along = side < 0.5 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
        gRockNormal = normalize(N - (along * slope.x + vec3(0.0, 1.0, 0.0) * slope.y) * relief * 1.3);

        // 發光苔：只在裂隙、崖簷下與水邊，一小叢一小叢
        // 只取一個投影方向：兩個方向的座標混在一起，光斑會被拉成指紋狀的條紋
        vec2 wall = side < 0.5 ? at.xy : at.zy;
        float nook = max(smoothstep(0.84, 0.5, ao), vRock.z * 0.2) * smoothstep(0.03, 0.12, vRock.x);
        float clump = smoothstep(0.56, 0.7, texture2D(uNoise, wall * 0.043).a * 0.45 + texture2D(uNoise, wall * 0.15 + 0.3).g * 0.55);
        float dots = smoothstep(0.42, 0.74, texture2D(uNoise, wall * 0.27).b);
        gRockGlow = vec3(0.087, 0.615, 0.51) * nook * clump * (0.06 + 1.2 * dots) * uBio;
      }`,
      ],
      ['roughnessmap_fragment', 'roughnessFactor = gRockRough;'],
      ['normal_fragment_maps', 'normal = normalize((viewMatrix * vec4(gRockNormal, 0.0)).xyz);'],
      [
        'emissivemap_fragment',
        /* glsl */ `
      {
        // 濕面映出天空：只在掠角明顯
        float graze = pow(1.0 - max(dot(gRockNormal, normalize(cameraPosition - vAt)), 0.0), 4.0);
        totalEmissiveRadiance += gRockGlow + uAirHorizon * gRockWet * graze * 0.32;
        // 閃電掃過濕亮的崖肩
        totalEmissiveRadiance += vec3(0.45, 0.55, 0.8) * uFlash * pow(max(dot(gRockNormal, normalize(uFlashDir + vec3(0.0, 0.5, 0.0))), 0.0), 3.0) * gRockWet * 0.16;
      }`,
      ],
    ],
  });
}
