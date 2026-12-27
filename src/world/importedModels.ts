import { BufferAttribute, type BufferGeometry, CircleGeometry, type IUniform, Matrix4, type MeshStandardMaterial, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchMaterial } from './air';

/**
 * 匯入的 GLB 轉成遊戲座標：頭朝 -Z、上方 +Y、單位公尺。
 * 兩個檔案的最長邊都是 1，方向則各不相同（下面兩個矩陣由實際模型量出來）。
 */
/** 靈鳥檔案：背朝 +X、頭朝 +Y、翅膀沿 Z */
const IKRAN_BASIS = new Matrix4().set(0, 0, -1, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 0, 1);
/** 砲艇檔案：機首朝 +X、上方 +Y */
const GUNSHIP_BASIS = new Matrix4().set(0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1);

/** 靈鳥翼展（公尺） */
export const IKRAN_SPAN = 13.5;
/** 砲艇含前後砲管的全長（公尺）；機身剛好填滿半徑 11 公尺的碰撞球 */
export const GUNSHIP_LENGTH = 26;

function bake(source: BufferGeometry, basis: Matrix4, scale: number): BufferGeometry {
  const geo = source.clone();
  // 檔案裡的法線是壓縮過的 8 位元整數，換成浮點數再轉方向，光影才平滑
  const n = geo.attributes.normal;
  const normals = new Float32Array(n.count * 3);
  for (let i = 0; i < n.count; i++) normals.set([n.getX(i), n.getY(i), n.getZ(i)], i * 3);
  geo.setAttribute('normal', new BufferAttribute(normals, 3));
  geo.applyMatrix4(new Matrix4().makeScale(scale, scale, scale).multiply(basis));
  geo.computeBoundingSphere();
  return geo;
}

// ---------- 靈鳥 ----------

/** 骨骼順序（skinIndex 用） */
export const IKRAN_BONES = ['body', 'head', 'tail', 'tailTip', 'shoulderR', 'elbowR', 'wristR', 'shoulderL', 'elbowL', 'wristL'] as const;
export type IkranBone = (typeof IKRAN_BONES)[number];

/** 關節位置（靈鳥座標；左翼左右對稱） */
export const IKRAN_JOINTS = {
  head: new Vector3(0, -0.12, -3.0),
  tail: new Vector3(0, 0.05, 1.5),
  tailTip: new Vector3(0, -0.06, 2.9),
  shoulder: new Vector3(0.6, -0.02, -0.8),
  elbow: new Vector3(2.0, -0.05, -1.0),
  wrist: new Vector3(3.4, -0.05, -1.4),
  wingtip: new Vector3(6.72, -0.07, 1.1),
} as const;

const smooth = (from: number, to: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * 檔案本身沒有骨架，這裡依位置分配每個頂點跟著哪根骨頭動。
 * 相鄰關節的過渡帶彼此不重疊，所以每個頂點最多受兩根骨頭影響。
 */
export function ikranWeights(x: number, z: number): [bone: number, weight: number][] {
  const bone = (name: IkranBone) => IKRAN_BONES.indexOf(name);
  // 尾鰭也往兩側張開，不能被當成翅膀
  const wing = 1 - smooth(1.7, 2.2, z);
  const ax = Math.abs(x);
  const shoulder = smooth(0.45, 1.15, ax) * wing;
  if (shoulder > 0) {
    const side = x > 0 ? 'R' : 'L';
    const elbow = smooth(1.4, 2.6, ax) * wing;
    const wrist = smooth(2.8, 4.2, ax) * wing;
    return [
      [bone('body'), 1 - shoulder],
      [bone(`shoulder${side}`), shoulder - elbow],
      [bone(`elbow${side}`), elbow - wrist],
      [bone(`wrist${side}`), wrist],
    ];
  }
  const head = smooth(-2.9, -3.5, z);
  const tail = smooth(1.2, 2.2, z);
  const tip = smooth(2.4, 3.4, z);
  return [
    [bone('body'), 1 - head - tail],
    [bone('head'), head],
    [bone('tail'), tail - tip],
    [bone('tailTip'), tip],
  ];
}

export function bakeIkran(source: BufferGeometry): BufferGeometry {
  const geo = bake(source, IKRAN_BASIS, IKRAN_SPAN);
  const p = geo.attributes.position;
  const index = new Uint8Array(p.count * 4);
  const weight = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    ikranWeights(p.getX(i), p.getZ(i)).forEach(([b, w], k) => {
      index[i * 4 + k] = b;
      weight[i * 4 + k] = w;
    });
  }
  geo.setAttribute('skinIndex', new BufferAttribute(index, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(weight, 4));
  return geo;
}

// ---------- 指揮砲艇 ----------

/** 涵道旋翼：中心、內徑（機體座標；左右對稱） */
export const GUNSHIP_DUCT = { center: new Vector3(8.44, 2.05, -0.73), radius: 2.7 } as const;

export function bakeGunship(source: BufferGeometry): { body: BufferGeometry; rotors: BufferGeometry; lights: { at: Vector3; size: number }[] } {
  const { center, radius } = GUNSHIP_DUCT;
  const both = (x: number, y: number, z: number, size: number) => [-1, 1].map((s) => ({ at: new Vector3(s * x, y, z), size }));
  return {
    body: bake(source, GUNSHIP_BASIS, GUNSHIP_LENGTH),
    rotors: mergeGeometries([-1, 1].map((s) => new CircleGeometry(radius, 24).rotateX(-Math.PI / 2).translate(s * center.x, center.y, center.z)))!,
    lights: [
      { at: new Vector3(0, -1.6, -13), size: 20 }, // 主砲砲口
      ...both(11.9, 1.3, -0.73, 8), // 旋翼外緣航行燈
      ...both(2.7, 3.7, 8.8, 6), // 垂直尾翼頂端
      ...both(1.87, 1.4, 8.4, 13), // 引擎噴口
    ],
  };
}

// ---------- 材質 ----------

/**
 * 機身面板：錯開排列的接縫、沿縫的鉚釘、每片深淺不同；at 是機體座標（公尺），size 是一片的長寬高，depth 是接縫多深。
 * 一個像素蓋過接縫寬度時自動淡掉，遠看不會閃爍。
 */
export const PLATING = /* glsl */ `
float plating(vec3 at, vec3 size, float depth) {
  at.x = abs(at.x);
  vec3 dx = dFdx(at);
  vec3 dy = dFdy(at);
  vec3 facing = abs(normalize(cross(dx, dy) + 1e-9));
  vec3 px = sqrt(dx * dx + dy * dy);
  vec3 cell = at / size + 0.25;
  cell.z += 0.5 * mod(floor(cell.x) + floor(cell.y), 2.0);
  vec3 gap = (0.5 - abs(fract(cell) - 0.5)) * size;
  // 與表面平行的那一組接縫不畫，否則整片會變黑
  vec3 across = (1.0 - smoothstep(0.7, 0.9, facing)) * (1.0 - smoothstep(0.05, 0.15, px));
  vec3 seam = (1.0 - smoothstep(vec3(0.006), 0.014 + px, gap)) * across;
  float grain = max(px.x, max(px.y, px.z));
  vec3 stud = abs(fract(at / 0.16) - 0.5) * 0.16;
  float dots = 1.0 - smoothstep(0.018, 0.026 + grain, length(stud * (1.0 - facing)));
  float row = max(max(across.x * step(abs(gap.x - 0.075), 0.03), across.y * step(abs(gap.y - 0.075), 0.03)), across.z * step(abs(gap.z - 0.075), 0.03));
  vec3 id = floor(cell);
  float tone = fract(sin(dot(id, vec3(12.99, 78.23, 37.72))) * 43758.55);
  return (1.0 - depth * max(seam.x, max(seam.y, seam.z))) * (0.9 + 0.2 * tone) * (1.0 - 0.6 * depth * dots * row * (1.0 - smoothstep(0.02, 0.05, grain)));
}`;

/**
 * 匯入模型的材質：貼圖上特定顏色的部分自己發光（檔案沒有附發光貼圖），再補上下明暗與邊緣輪廓光。
 * glow、shade 都是 GLSL：glow 用貼圖顏色 c 算出自發光；shade 是整體明暗倍率，可用 rest（未變形前的位置）與 up（朝上程度 -1～1）。
 */
export function enrichModel(material: MeshStandardMaterial, key: string, glow: string, shade: string, rim: number, uniforms: Record<string, IUniform<number>> = {}): void {
  patchMaterial(material, {
    key,
    uniforms,
    vertexPars: 'varying vec3 vRest;',
    vertex: [['begin_vertex', 'vRest = position;']],
    fragmentPars: `${Object.keys(uniforms).map((name) => `uniform float ${name};\n`).join('')}uniform vec3 uAirHorizon;\nvarying vec3 vRest;\n${PLATING}`,
    fragment: [
      [
        'emissivemap_fragment',
        `{
          vec3 c = texture2D(map, vMapUv).rgb;
          vec3 rest = vRest;
          float up = dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
          float edge = pow(max(1.0 - abs(dot(normal, normalize(vViewPosition))), 0.0), 3.0);
          float shade = ${shade};
          diffuseColor.rgb *= shade;
          totalEmissiveRadiance += (${glow}) * shade + uAirHorizon * edge * ${rim.toFixed(2)} * smoothstep(-0.4, 0.6, up);
        }`,
      ],
    ],
  });
}
