import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshLambertMaterial,
  type PerspectiveCamera,
  type Texture,
  Vector3,
} from 'three';
import type { IslandSpec } from '../game/level';
import { createRng, range } from '../game/rng';
import { patchInAir } from './air';
import { ATLAS, type Rect } from './atlas';
import type { IslandMesh } from './islandMesh';

/** 依畫面上的島寬切換細節：大於 near 用近景樹、小於 far 併成林線；切換帶留 15% 遲滯，不會來回閃 */
export const DETAIL = { near: 260, far: 90, slack: 0.15 } as const;
export type DetailLevel = 0 | 1 | 2;

/** width：島在 1080 行畫面上的寬度（像素）；was：目前的細節等級，-1 = 還沒決定 */
export function detailFor(width: number, was: DetailLevel | -1): DetailLevel {
  const edge = (line: number, above: boolean) => line * (above ? 1 - DETAIL.slack : 1 + DETAIL.slack);
  if (was < 0) return width > DETAIL.near ? 0 : width > DETAIL.far ? 1 : 2;
  if (width > edge(DETAIL.near, was === 0)) return 0;
  if (width > edge(DETAIL.far, was <= 1)) return 1;
  return 2;
}

/** 一株植物：位置（根部）、寬、高、水平轉角、顏色、側面與俯視圖樣 */
interface Plant {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  turn: number;
  tint: Color;
  side: Rect;
  top: Rect;
  /** 前傾（弧度）：貼著崖壁的垂根用 */
  pitch?: number;
}

/** 每株植物在緩衝裡佔的數字：位置 3、寬高 2、轉角與前傾 2、顏色 3、側圖 4、俯視圖 4 */
const STRIDE = 18;

function pack(plants: readonly Plant[]): Float32Array {
  const out = new Float32Array(plants.length * STRIDE);
  plants.forEach((p, i) => out.set([p.x, p.y, p.z, p.width, p.height, p.turn, p.pitch ?? 0, p.tint.r, p.tint.g, p.tint.b, ...p.side, ...p.top], i * STRIDE));
  return out;
}

interface Card {
  /** 四個角（x, y, z；寬高都是 1，根部在原點） */
  corners: [number, number, number][];
  /** 0 = 側面圖、1 = 俯視圖 */
  face: 0 | 1;
}

/** 直立的葉片：繞垂直軸轉 turn，可前後傾斜與平移 */
const upright = (turn: number, o: { x?: number; z?: number; scale?: number; tip?: number; lift?: number } = {}): Card => {
  const { x = 0, z = 0, scale = 1, tip = 0, lift = 0 } = o;
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number): [number, number, number] => [x + (c * (u - 0.5) + s * tip * v) * scale, lift + v * scale, z + (-s * (u - 0.5) + c * tip * v) * scale];
  return { corners: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)], face: 0 };
};
/** 略為下垂的水平葉層 */
const layer = (y: number, size: number, turn: number, x = 0, z = 0): Card[] => {
  // 中心高、四角低：分成四片三角扇太多，用兩片微傾的矩形就有圓頂感
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number, drop: number): [number, number, number] => [x + (c * u - s * v) * size, y - drop, z + (s * u + c * v) * size];
  return [
    { corners: [at(-0.5, -0.5, 0.13), at(0.5, -0.5, 0.13), at(0.5, 0, 0), at(-0.5, 0, 0)], face: 1 },
    { corners: [at(-0.5, 0, 0), at(0.5, 0, 0), at(0.5, 0.5, 0.13), at(-0.5, 0.5, 0.13)], face: 1 },
  ];
};

function cardGeometry(cards: readonly Card[], half: readonly (readonly [number, number])[]): BufferGeometry {
  const position: number[] = [];
  const uv: number[] = [];
  const face: number[] = [];
  const index: number[] = [];
  let tops = 0;
  for (const c of cards) {
    const at = position.length / 3;
    c.corners.forEach((p) => position.push(...p));
    if (c.face === 0) uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    else {
      const [v0, v1] = half[tops++ % half.length];
      uv.push(0, v0, 1, v0, 1, v1, 0, v1);
    }
    face.push(c.face, c.face, c.face, c.face);
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  // 真正的法線在著色器裡由樹心往外推算；這裡只是讓 three 知道要做平滑受光
  g.setAttribute('normal', new BufferAttribute(new Float32Array(position.length).fill(1), 3));
  g.setAttribute('aFace', new BufferAttribute(new Float32Array(face), 1));
  g.setIndex(index);
  return g;
}

const HALVES = [
  [0, 0.5],
  [0.5, 1],
] as const;

/** 近景：扭枝托住四片交錯的寬冠，上面再疊兩層蓬鬆的葉團 */
const nearTree = () => cardGeometry([upright(0), upright(Math.PI / 2), upright(Math.PI / 4, { x: 0.1, z: -0.12, scale: 0.8, tip: -0.12, lift: 0.1 }), upright(-Math.PI / 4, { x: -0.12, z: 0.1, scale: 0.78, tip: 0.14, lift: 0.14 }), ...layer(0.84, 0.94, 0.4), ...layer(0.62, 1.04, 1.7, 0.05, -0.04)], HALVES);
/** 中景：兩片斜交的葉簇加一層樹頂 */
const midTree = () => cardGeometry([upright(0.3), upright(0.3 + Math.PI / 2), ...layer(0.78, 1, 0.4)], HALVES);
/** 遠景：一叢樹併成兩片長長的破邊林線 */
const farTree = () => cardGeometry([upright(0.2), upright(0.2 + Math.PI / 2), ...layer(0.7, 0.96, 0)], HALVES);
const single = () => cardGeometry([upright(0)], HALVES);
const crossed = () => cardGeometry([upright(0), upright(Math.PI / 2, { scale: 0.92 })], HALVES);

interface LeafUniforms {
  uBio: { value: number };
}

/** 葉片材質：法線從樹心往外彎，整叢受光像一團體積；背光時葉緣透光；高處隨風輕擺 */
function createLeafMaterial(side: Texture, top: Texture, u: LeafUniforms, options: { alphaTest: number; hanging?: boolean }): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ side: DoubleSide, alphaTest: options.alphaTest, alphaToCoverage: true });
  return patchInAir(material, {
    key: `leaf-${options.hanging ? 'root' : 'tree'}`,
    uniforms: { ...u, uSide: { value: side }, uTop: { value: top }, uTexel: { value: (side.image as { width?: number } | null)?.width ?? 1024 } },
    vertexPars: /* glsl */ `
      attribute float aFace;
      attribute vec3 iAt;
      attribute vec2 iSize;
      attribute vec2 iTurn;
      attribute vec3 iTint;
      attribute vec4 iSide;
      attribute vec4 iTop;
      uniform float uDrift, uSway, uTime;
      varying vec3 vLeafUv;
      varying vec3 vLeafTint;
      varying vec3 vLeafAt;
      varying float vLeafUp;`,
    vertex: [
      [
        'beginnormal_vertex',
        /* glsl */ `
      vec2 leafTurn = vec2(cos(iTurn.x), sin(iTurn.x));
      ${
        options.hanging
          ? 'objectNormal = vec3(leafTurn.y, 0.35, leafTurn.x);'
          : 'objectNormal = normalize(vec3(position.x, (position.y - 0.42) * 1.1 + 0.3, position.z));\n      objectNormal.xz = vec2(leafTurn.x * objectNormal.x + leafTurn.y * objectNormal.z, -leafTurn.y * objectNormal.x + leafTurn.x * objectNormal.z);'
      }`,
      ],
      [
        'begin_vertex',
        /* glsl */ `
      {
        vec3 p = position * vec3(iSize.x, iSize.y, iSize.x);
        ${options.hanging ? 'p.y -= iSize.y;' : ''}
        p.z += p.y * sin(iTurn.y);
        p.xz = vec2(leafTurn.x * p.x + leafTurn.y * p.z, -leafTurn.y * p.x + leafTurn.x * p.z);
        float reach = ${options.hanging ? '1.0 - position.y' : 'position.y'};
        float wave = sin(uDrift * 0.9 + iAt.x * 0.11 + iAt.z * 0.07) + 0.4 * sin(uDrift * 2.3 + iAt.z * 0.31);
        p.xz += vec2(0.86, 0.51) * wave * reach * reach * iSize.y * ${options.hanging ? '0.012' : '0.018'} * uSway;
        transformed = iAt + p;
        vec4 cell = aFace > 0.5 ? iTop : iSide;
        vLeafUv = vec3(cell.x + uv.x * cell.z, 1.0 - (cell.y + (1.0 - uv.y) * cell.w), aFace);
        vLeafTint = iTint;
        vLeafAt = transformed;
        vLeafUp = position.y;
      }`,
      ],
    ],
    fragmentPars: /* glsl */ `
      uniform sampler2D uSide, uTop;
      uniform float uBio, uTexel;
      varying vec3 vLeafUv;
      varying vec3 vLeafTint;
      varying vec3 vLeafAt;
      varying float vLeafUp;`,
    fragment: [
      [
        '=map_fragment',
        /* glsl */ `
      vec4 leafSide = texture2D(uSide, vLeafUv.xy);
      vec4 leafTop = texture2D(uTop, vLeafUv.xy);
      vec4 leaf = vLeafUv.z > 0.5 ? leafTop : leafSide;
      // 縮得越小葉片越容易整片消失，補回一點覆蓋率
      vec2 texel = vec2(length(dFdx(vLeafUv.xy)), length(dFdy(vLeafUv.xy))) * uTexel;
      leaf.a *= 1.0 + 0.22 * clamp(log2(max(max(texel.x, texel.y), 1.0)), 0.0, 4.0);
      diffuseColor = vec4(leaf.rgb * vLeafTint, leaf.a);`,
      ],
      ['normal_fragment_begin', 'normal = normalize(vNormal);'],
      [
        'emissivemap_fragment',
        /* glsl */ `
      {
        // 背光的薄葉透出光色；樹叢內部與底部較暗
        float through = pow(max(dot(normalize(vLeafAt - cameraPosition), uAirSun), 0.0), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * (uAirGlow * 9.0) * through * smoothstep(0.3, 1.0, vLeafUp);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.5, 0.6, 0.8) * uFlash * max(dot(normalize(vLeafAt - cameraPosition), uFlashDir), 0.0) * 1.4;
        diffuseColor.rgb *= ${options.hanging ? '0.85' : 'mix(0.42, 1.12, smoothstep(0.1, 0.95, vLeafUp))'};
      }`,
      ],
    ],
  });
}

/** 一批同樣長相的植物：每幀只把看得到的島填進緩衝，一個 draw call 畫完 */
class PlantBatch {
  readonly mesh: Mesh<InstancedBufferGeometry, MeshLambertMaterial>;
  private readonly data: Float32Array;
  private readonly fields: InstancedBufferAttribute[] = [];

  constructor(name: string, base: BufferGeometry, material: MeshLambertMaterial, private readonly capacity: number) {
    const geo = new InstancedBufferGeometry();
    geo.setIndex(base.index);
    for (const [key, a] of Object.entries(base.attributes)) geo.setAttribute(key, a);
    this.data = new Float32Array(capacity * STRIDE);
    for (const [key, size] of [['iAt', 3], ['iSize', 2], ['iTurn', 2], ['iTint', 3], ['iSide', 4], ['iTop', 4]] as const) {
      const a = new InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(DynamicDrawUsage);
      this.fields.push(a);
      geo.setAttribute(key, a);
    }
    geo.instanceCount = 0;
    this.mesh = new Mesh(geo, material);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
  }

  fill(groups: readonly Float32Array[]): void {
    let n = 0;
    for (const g of groups) {
      this.data.set(g, n * STRIDE);
      n += g.length / STRIDE;
    }
    let from = 0;
    for (const a of this.fields) {
      const out = a.array as Float32Array;
      for (let i = 0; i < n; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = this.data[i * STRIDE + from + k];
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * a.itemSize);
      a.needsUpdate = true;
      from += a.itemSize;
    }
    this.mesh.geometry.instanceCount = Math.min(n, this.capacity);
    this.mesh.visible = n > 0;
  }
}

export interface FoliageView {
  group: Group;
  /** 垂根與濕肩上會在極夜發亮的位置 */
  glowSpots: { at: Vector3; tint: number }[];
  update(camera: PerspectiveCamera, visible: readonly boolean[]): void;
  /** 目前各細節等級的島數，給自動化測試讀 */
  readonly levels: readonly number[];
  /** 每座島的台地被樹冠蓋住的比例 0～1（主島沒有樹林，記為 0） */
  readonly shares: readonly number[];
}

export interface FoliageTextures {
  canopy: Texture;
  crown: Texture;
  fernRoot: Texture;
}

const TAU = Math.PI * 2;
const pick = <T>(rng: () => number, list: readonly T[]) => list[Math.floor(rng() * list.length) % list.length];
/** 俯視時葉片實際蓋住的半徑，佔樹冠寬度的比例（圖樣邊緣是破碎的） */
const CROWN_REACH = 0.5;

const GREENS = ['#d6f0a8', '#b6dc9a', '#e9ea94', '#9ccf9c', '#c9e08c'].map((c) => new Color(c));
/** 少數開花的樹：淡紫色，讓整片樹林有層次，也呼應聖樹 */
const BLOSSOM = new Color('#f0b7ec').multiplyScalar(2.8);

/** 台地被樹冠蓋住的比例：太少像禿頂，太多就看不到岩台與破口 */
export const CANOPY_SHARE = { min: 0.45, aim: 0.54, max: 0.65 } as const;

interface Grove {
  near: Plant[];
  far: Plant[];
  share: number;
}

/** 一座島的樹林：2～4 群樹叢，中間留出裸露的岩台與破口。scale 放大或縮小每一群的範圍 */
function plantGrove(s: IslandSpec, m: IslandMesh, scale: number): Grove {
  const rng = createRng(s.seed * 13 + 5);
  const near: Plant[] = [];
  const far: Plant[] = [];
  const crowns: { x: number; z: number; r: number }[] = [];
  const rim = (theta: number) => m.radiusAt(theta, 0.97);
  const clumps = s.radius > 40 ? 4 : s.radius > 24 ? 3 : 2;
  const first = m.face + range(rng, -0.5, 0.5);
  for (let c = 0; c < clumps; c++) {
    const theta = first + (c / clumps) * TAU + range(rng, -0.35, 0.35);
    const spread = s.radius * range(rng, 0.3, 0.42) * (clumps === 2 ? 1.15 : 1) * scale;
    const from = (rim(theta) - spread * 0.62) * range(rng, 0.72, 0.98);
    const center = { x: s.x + Math.cos(theta) * from, z: s.z + Math.sin(theta) * from };
    // 每一群有自己的高度，台地看起來一高一低
    const tall = range(rng, 0.78, 1.3) * (c === 0 ? 1.2 : 1);
    const trees = Math.max(3, Math.round((spread * spread) / 13));
    let top = 0;
    for (let t = 0; t < trees; t++) {
      const a = rng() * TAU;
      const r = Math.sqrt(rng()) * spread;
      const x = center.x + Math.cos(a) * r;
      const z = center.z + Math.sin(a) * r;
      if (Math.hypot(x - s.x, z - s.z) > rim(Math.atan2(z - s.z, x - s.x)) * 0.97) continue;
      const kind = Math.floor(rng() * 4);
      const rect = ATLAS.canopy[kind];
      const height = range(rng, 6.2, 9.6) * tall * (1 - 0.38 * (r / spread));
      const width = Math.min(17, (height * rect[2]) / rect[3]) * range(rng, 0.9, 1.15);
      const tint = pick(rng, GREENS).clone().multiplyScalar(range(rng, 1.9, 2.7));
      if (rng() < 0.045) tint.copy(BLOSSOM);
      near.push({ x, y: s.yTop - 0.9, z, width, height, turn: rng() * TAU, tint, side: rect, top: ATLAS.crown[kind] });
      crowns.push({ x: x - s.x, z: z - s.z, r: width * CROWN_REACH });
      top = Math.max(top, height);
    }
    for (let k = 0; k < 2; k++) {
      const a = theta + k * 2.4;
      far.push({ x: center.x + Math.cos(a) * spread * 0.32, y: s.yTop - 1.4, z: center.z + Math.sin(a) * spread * 0.32, width: spread * 1.9, height: top * range(rng, 0.86, 1.02), turn: rng() * TAU, tint: pick(rng, GREENS).clone().multiplyScalar(2), side: ATLAS.canopy[(c + k * 2) % 4], top: ATLAS.crown[(c + k) % 4] });
    }
  }
  // 在台地上均勻取點，看有幾成落在樹冠底下
  const SAMPLES = 300;
  let under = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const a = i * 2.39996;
    const r = Math.sqrt((i + 0.5) / SAMPLES) * rim(Math.atan2(Math.sin(a), Math.cos(a)));
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (crowns.some((k) => Math.hypot(x - k.x, z - k.z) < k.r)) under++;
  }
  return { near, far, share: under / SAMPLES };
}

/** 從最常合用的大小開始試，直到覆蓋率落在目標附近；同一座島每次結果都一樣 */
function growGrove(s: IslandSpec, m: IslandMesh): Grove {
  const miss = (g: Grove) => Math.abs(g.share - CANOPY_SHARE.aim);
  let best: Grove | null = null;
  for (const scale of [1.1, 1.2, 1, 1.3, 0.9, 1.4, 0.8, 1.5, 1.15, 1.25, 1.05, 1.35]) {
    const next = plantGrove(s, m, scale);
    if (!best || miss(next) < miss(best)) best = next;
    if (miss(best) < 0.05) break;
  }
  return best!;
}

/** 每座島的樹叢、蕨類與垂根（主島只有根際的矮叢，不和聖樹搶輪廓）；位置固定在世界座標，轉頭回來不會換樣子 */
export function createFoliage(islands: readonly IslandSpec[], meshes: readonly IslandMesh[], tex: FoliageTextures, u: LeafUniforms): FoliageView {
  const group = new Group();
  group.name = 'foliage';
  const glowSpots: FoliageView['glowSpots'] = [];
  const shares: number[] = [];

  const sets = islands.map((s, i) => {
    const m = meshes[i];
    const rng = createRng(s.seed * 13 + 5);
    const near: Plant[] = [];
    const far: Plant[] = [];
    const low: Plant[] = [];
    const roots: Plant[] = [];
    const rim = (theta: number) => m.radiusAt(theta, 0.97);
    const spot = (theta: number, r: number) => ({ x: s.x + Math.cos(theta) * r, z: s.z + Math.sin(theta) * r });

    const grove = s.sacred ? null : growGrove(s, m);
    shares.push(grove?.share ?? 0);
    if (grove) {
      near.push(...grove.near);
      far.push(...grove.far);
    }

    if (s.sacred) {
      // 聖樹根際：一圈高低錯落的矮叢，幾處留空讓板根露出來
      for (let c = 0; c < 9; c++) {
        const theta = (c / 9) * TAU + range(rng, -0.2, 0.2);
        const bush = range(rng, 0.7, 1.2);
        const center = spot(theta, range(rng, 25, rim(theta) - 5));
        for (let t = 0; t < 9; t++) {
          const a = rng() * TAU;
          const r = Math.sqrt(rng()) * 7.5 * bush;
          const x = center.x + Math.cos(a) * r;
          const z = center.z + Math.sin(a) * r;
          const from = Math.hypot(x - s.x, z - s.z);
          if (from > rim(Math.atan2(z - s.z, x - s.x)) * 0.97 || from < 17) continue;
          const kind = Math.floor(rng() * 4);
          const rect = ATLAS.canopy[kind];
          const height = range(rng, 2.6, 5.2) * bush;
          near.push({ x, y: s.yTop - 0.5 - height * 0.22, z, width: ((height * rect[2]) / rect[3]) * 1.15, height, turn: rng() * TAU, tint: pick(rng, GREENS).clone().multiplyScalar(range(rng, 1.9, 2.7)), side: rect, top: ATLAS.crown[kind] });
        }
        far.push({ ...center, y: s.yTop - 1.6, width: 15 * bush, height: 5.4 * bush, turn: rng() * TAU, tint: pick(rng, GREENS).clone().multiplyScalar(2), side: ATLAS.canopy[c % 4], top: ATLAS.crown[c % 4] });
      }
    }

    // 蕨類：只長在樹腳、水邊與崖肩
    const ferns = Math.round(s.radius * (s.sacred ? 3.4 : 1.15));
    for (let f = 0; f < ferns; f++) {
      const theta = rng() * TAU;
      const r = rim(theta) * (s.sacred && f % 2 ? range(rng, 0.24, 0.62) : range(rng, 0.8, 0.98));
      const kind = rng() < 0.6 ? 0 : 1;
      const rect = ATLAS.fern[kind];
      const height = range(rng, 1.5, 3) * (kind ? 1.25 : 0.85);
      low.push({ ...spot(theta, r), y: s.yTop - 1.1, width: (height * rect[2]) / rect[3], height, turn: rng() * TAU, tint: new Color(1, 1, 1).multiplyScalar(range(rng, 1.1, 1.7)), side: rect, top: rect });
    }

    // 垂根：2～4 束包住同一側，從崖簷下的實際岩面長出；其他方位只有零星幾條
    const bundles = s.sacred ? 4 : 2 + Math.floor(rng() * 3);
    const hang = (theta: number, h: number, length: number, scale: number) => {
      const kind = rng() < 0.6 ? 0 : 1;
      const rect = ATLAS.root[kind];
      const r = m.radiusAt(theta, h) + 0.25;
      const p = spot(theta, r);
      roots.push({ ...p, y: s.yTop - (1 - h) * s.height + length * 0.06, width: Math.max(1.6, ((length * rect[2]) / rect[3]) * scale), height: length, turn: Math.PI / 2 - theta + range(rng, -0.3, 0.3), pitch: range(rng, -0.05, 0.1), tint: new Color(0.72, 0.86, 0.8).multiplyScalar(range(rng, 0.65, 1.15)), side: rect, top: rect });
      if (rng() < 0.4) glowSpots.push({ at: new Vector3(p.x + Math.cos(theta) * 0.6, s.yTop - (1 - h) * s.height + range(rng, -0.4, 0.6), p.z + Math.sin(theta) * 0.6), tint: rng() });
    };
    for (let b = 0; b < bundles; b++) {
      const theta = m.face + 2.3 + b * 0.42 + range(rng, -0.12, 0.12);
      const h = [0.815, 0.645, 0.44, 0.245][(b + Math.floor(rng() * 2)) % 4];
      const strands = 3 + Math.floor(rng() * 4);
      for (let k = 0; k < strands; k++) hang(theta + range(rng, -0.16, 0.16), h - range(rng, 0, 0.012), Math.min(s.height * range(rng, 0.16, 0.34), 30) * (k === 0 ? 1.25 : 1), range(rng, 0.8, 1.5));
    }
    const loose = Math.round(s.radius * 0.36);
    for (let k = 0; k < loose; k++) hang(rng() * TAU, pick(rng, [0.96, 0.815, 0.645]), range(rng, 4, 13), 1);

    return { near: pack(near), far: pack(far), low: pack(low), roots: pack(roots) };
  });

  const count = (key: 'near' | 'far' | 'low' | 'roots') => sets.reduce((n, s) => n + s[key].length / STRIDE, 0);
  const leaf = createLeafMaterial(tex.canopy, tex.crown, u, { alphaTest: 0.42 });
  const small = createLeafMaterial(tex.fernRoot, tex.fernRoot, u, { alphaTest: 0.4 });
  const hanging = createLeafMaterial(tex.fernRoot, tex.fernRoot, u, { alphaTest: 0.4, hanging: true });
  const batches = {
    near: new PlantBatch('trees-near', nearTree(), leaf, count('near')),
    mid: new PlantBatch('trees-mid', midTree(), leaf, count('near')),
    far: new PlantBatch('trees-far', farTree(), leaf, count('far')),
    ferns: new PlantBatch('ferns', crossed(), small, count('low')),
    roots: new PlantBatch('hanging-roots', single(), hanging, count('roots')),
  };
  group.add(...Object.values(batches).map((b) => b.mesh));

  const level = new Array<DetailLevel | -1>(islands.length).fill(-1);
  const levels = [0, 0, 0];
  let last = '';
  return {
    group,
    glowSpots,
    levels,
    shares,
    update(camera, visible) {
      const zoom = 1080 / Math.tan((camera.fov * Math.PI) / 360);
      let key = '';
      islands.forEach((s, i) => {
        const p = camera.position;
        const d = Math.max(1, Math.hypot(p.x - s.x, p.y - s.yTop, p.z - s.z) - s.radius);
        level[i] = detailFor((s.radius / d) * zoom, level[i]);
        key += visible[i] ? level[i] : '-';
      });
      // 視野裡的島與細節都沒變，就不必重填
      if (key === last) return;
      last = key;
      const at = (want: (l: number) => boolean, part: 'near' | 'far' | 'low' | 'roots') => sets.filter((_, i) => visible[i] && want(level[i])).map((s) => s[part]);
      batches.near.fill(at((l) => l === 0, 'near'));
      batches.mid.fill(at((l) => l === 1, 'near'));
      batches.far.fill(at((l) => l === 2, 'far'));
      batches.ferns.fill(at((l) => l === 0, 'low'));
      batches.roots.fill(at((l) => l <= 1, 'roots'));
      for (const l of [0, 1, 2]) levels[l] = level.filter((v, i) => visible[i] && v === l).length;
    },
  };
}
