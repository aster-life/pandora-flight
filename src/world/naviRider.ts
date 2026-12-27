import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Points,
  PointsMaterial,
  SphereGeometry,
  type Texture,
  TorusGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PALETTE } from '../game/config';
import { patchMaterial } from './air';

/**
 * 程式化低面數納美人騎士（Na'vi 意象）：坐在靈鳥頸根的鞍位上，面向 -Z。
 * 座標以「鞍位」為原點，掛在靈鳥身體群組底下，跟著振翅上下起伏。
 *
 * 繪製成本：下半身、上半身、頭部各一個合併網格，手臂＋辮子＋尾巴＋韁繩共用一個每幀更新的管狀網格，
 * 再加一組發光斑點，合計 5 次 draw call；純視覺，不參與碰撞。
 */

const SKIN = new Color('#45b8f0');
const SKIN_DARK = new Color('#2a86d6');
const HAIR = new Color('#1a1238');
const GOLD = new Color(PALETTE.duskGold);
const MAGENTA = new Color(PALETTE.duskMagenta);
const CLOTH = new Color('#6b3a2a');

/** 鞍位在靈鳥身體座標中的位置：靈鳥模型頸根的皮鞍正上方，骨盆底部剛好壓在鞍面上 */
export const RIDER_SEAT = new Vector3(0, 0.44, -1.52);
/** 雙手握韁繩的位置（身體座標） */
export const RIDER_GRIPS: readonly Vector3[] = [new Vector3(-0.2, 0.5, -2.57), new Vector3(0.2, 0.5, -2.57)];
/** 韁繩另一端繫在靈鳥頸側的位置（身體座標）；在頭部骨頭之前，頭轉動時不會被扯開 */
export const REIN_ENDS: readonly Vector3[] = [new Vector3(-0.17, -0.02, -2.9), new Vector3(0.17, -0.02, -2.9)];

const SPINE_LENGTH = 0.72;
const UPPER_ARM = 0.28;
const FOREARM = 0.25;
const BRAID_LINKS = 7;
const BRAID_LINK = 0.15;
const TAIL_LINKS = 7;
const TAIL_LINK = 0.17;

function painted(geo: BufferGeometry, color: Color): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const n = g.attributes.position.count;
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) color.toArray(colors, i * 3);
  g.setAttribute('color', new BufferAttribute(colors, 3));
  return g;
}

/** 從 a 到 b 的圓柱（低面數），回傳已上色幾何 */
function limb(a: Vector3, b: Vector3, r0: number, r1: number, color: Color, sides = 5): BufferGeometry {
  const len = a.distanceTo(b);
  const geo = new CylinderGeometry(r1, r0, len, sides);
  geo.translate(0, len / 2, 0);
  const dir = b.clone().sub(a).normalize();
  const q = new Vector3(0, 1, 0);
  const mesh = new Mesh(geo);
  mesh.quaternion.setFromUnitVectors(q, dir);
  mesh.position.copy(a);
  mesh.updateMatrix();
  geo.applyMatrix4(mesh.matrix);
  return painted(geo, color);
}

function blob(pos: Vector3, scale: Vector3, color: Color, w = 7, h = 5): BufferGeometry {
  const geo = new SphereGeometry(1, w, h);
  geo.scale(scale.x, scale.y, scale.z);
  geo.translate(pos.x, pos.y, pos.z);
  return painted(geo, color);
}

function merged(parts: BufferGeometry[]): BufferGeometry {
  const geo = mergeGeometries(parts, false);
  if (!geo) throw new Error('騎士幾何合併失敗');
  geo.computeVertexNormals();
  return geo;
}

/**
 * 管狀網格：多條折線各自畫成方形截面的細管，所有折線共用一個 BufferGeometry（一次 draw call），
 * 每幀只更新頂點位置。材質用 flatShading，法線由著色器即時推導，不必重算。
 */
class TubeSet {
  readonly geometry = new BufferGeometry();
  private readonly offsets: number[] = [];
  private readonly radii: number[][] = [];
  private readonly positions: Float32Array;
  private readonly t = new Vector3();
  private readonly s1 = new Vector3();
  private readonly s2 = new Vector3();
  private readonly ref = new Vector3();

  constructor(strands: { radii: number[]; color: Color | ((i: number) => Color) }[]) {
    const SIDES = 4;
    let vertexCount = 0;
    const index: number[] = [];
    const colors: number[] = [];
    for (const strand of strands) {
      const n = strand.radii.length;
      this.offsets.push(vertexCount);
      this.radii.push(strand.radii);
      for (let i = 0; i < n; i++) {
        const c = typeof strand.color === 'function' ? strand.color(i) : strand.color;
        for (let j = 0; j < SIDES; j++) colors.push(c.r, c.g, c.b);
      }
      for (let i = 0; i < n - 1; i++) {
        for (let j = 0; j < SIDES; j++) {
          const a = vertexCount + i * SIDES + j;
          const b = vertexCount + i * SIDES + ((j + 1) % SIDES);
          const c = a + SIDES;
          const d = b + SIDES;
          index.push(a, c, b, b, c, d);
        }
      }
      vertexCount += n * SIDES;
    }
    this.positions = new Float32Array(vertexCount * 3);
    this.geometry.setAttribute('position', new BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('normal', new BufferAttribute(new Float32Array(vertexCount * 3), 3));
    this.geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 3));
    this.geometry.setIndex(index);
  }

  /** 設定第 k 條折線的節點位置（數量需與建立時的 radii 相同） */
  setStrand(k: number, points: readonly Vector3[]): void {
    const radii = this.radii[k];
    const base = this.offsets[k];
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      this.t.subVectors(next, prev).normalize();
      this.ref.set(1, 0, 0);
      if (Math.abs(this.t.x) > 0.9) this.ref.set(0, 1, 0);
      this.s1.crossVectors(this.t, this.ref).normalize();
      this.s2.crossVectors(this.t, this.s1);
      const r = radii[i];
      for (let j = 0; j < 4; j++) {
        const a = (j / 4) * Math.PI * 2 + Math.PI / 4;
        const ca = Math.cos(a) * r;
        const sa = Math.sin(a) * r;
        const o = (base + i * 4 + j) * 3;
        this.positions[o] = p.x + this.s1.x * ca + this.s2.x * sa;
        this.positions[o + 1] = p.y + this.s1.y * ca + this.s2.y * sa;
        this.positions[o + 2] = p.z + this.s1.z * ca + this.s2.z * sa;
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
  }
}

export interface RiderState {
  pitch: number;
  roll: number;
  /** 0（巡航）～1（爆發最高速） */
  speedT: number;
  boosting: boolean;
}

export interface NaviRiderView {
  root: Group;
  animate(dt: number, state: RiderState): void;
  /** 目前上身前傾角（弧度，0 = 坐直） */
  readonly lean: number;
  /** 目前辮子往後飄的角度（弧度，0 = 垂直下垂，π/2 = 水平往後） */
  readonly braidAngle: number;
  /** 雙手抓握點到肩膀的距離超出手臂長度的量（公尺，0 = 手臂夠長、確實握住韁繩） */
  readonly armStretch: number;
}

export function createNaviRider(glow: Texture): NaviRiderView {
  const root = new Group();
  root.name = 'navi-rider';
  root.position.copy(RIDER_SEAT);
  // 接近電影比例（坐姿約 1.6 公尺、靈鳥翼展 13.5 公尺），第三人稱追尾鏡頭下才看得清楚
  const SCALE = 1.55;
  root.scale.setScalar(SCALE);

  const skinMat = new MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.5,
    metalness: 0.05,
  });
  // 肩與上背受光、腰與腿側漸暗，靠近鞍面最暗，人才有體積；背光時邊緣勾一道天光，輪廓不會糊進靈鳥
  patchMaterial(skinMat, {
    key: 'navi-rider',
    vertexPars: 'varying float vHeight;',
    vertex: [['begin_vertex', 'vHeight = position.y;']],
    fragmentPars: 'uniform vec3 uAirHorizon;\nvarying float vHeight;',
    fragment: [
      [
        '=emissivemap_fragment',
        `{
          float up = dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
          float edge = pow(max(1.0 - abs(dot(normal, normalize(vViewPosition))), 0.0), 2.0);
          float shade = mix(0.42, 1.2, smoothstep(-0.6, 0.85, up)) * mix(0.45, 1.0, smoothstep(-0.15, 0.24, vHeight));
          diffuseColor.rgb *= shade;
          totalEmissiveRadiance += vColor.rgb * 0.17 * shade + uAirHorizon * edge * 0.4 * smoothstep(-0.3, 0.5, up);
        }`,
      ],
    ],
  });

  // --- 下半身（固定在鞍位）：骨盆、腰布、發光腰帶、跨坐雙腿 ---
  const hip = new Vector3(0, 0.08, 0);
  const lowerParts = [
    blob(hip, new Vector3(0.2, 0.13, 0.17), SKIN),
    blob(new Vector3(0, 0.02, -0.06), new Vector3(0.17, 0.1, 0.14), CLOTH, 6, 4),
  ];
  const belt = painted(new TorusGeometry(0.19, 0.04, 4, 12).rotateX(Math.PI / 2).translate(0, 0.14, 0), GOLD);
  lowerParts.push(belt);
  for (const side of [-1, 1]) {
    const h = new Vector3(side * 0.13, 0.04, -0.02);
    // 雙腿夾在頸根兩側、翼根前方，振翅時翅膀不會掃到腿
    const knee = new Vector3(side * 0.31, -0.07, -0.36);
    const foot = new Vector3(side * 0.27, -0.5, -0.4);
    lowerParts.push(limb(h, knee, 0.085, 0.065, SKIN), limb(knee, foot, 0.06, 0.04, SKIN_DARK));
    lowerParts.push(blob(knee, new Vector3(0.07, 0.07, 0.07), GOLD, 5, 3)); // 膝環
  }
  const lower = new Mesh(merged(lowerParts), skinMat);
  root.add(lower);

  // --- 上半身（繞骨盆前傾）：細長軀幹、肩飾 ---
  const spine = new Group();
  spine.name = 'navi-rider-torso';
  spine.position.copy(hip);
  root.add(spine);
  const chestTop = new Vector3(0, SPINE_LENGTH, 0);
  const upperParts = [
    limb(new Vector3(0, 0.02, 0), new Vector3(0, SPINE_LENGTH * 0.62, 0), 0.11, 0.15, SKIN, 6),
    blob(new Vector3(0, SPINE_LENGTH * 0.72, 0), new Vector3(0.24, 0.12, 0.12), SKIN, 7, 4), // 肩線
    limb(chestTop.clone().setY(SPINE_LENGTH * 0.78), chestTop.clone().setY(SPINE_LENGTH + 0.08), 0.05, 0.045, SKIN, 5), // 頸
  ];
  for (const side of [-1, 1]) {
    // 肩飾：金色肩墊＋洋紅羽飾，從後方看最醒目
    upperParts.push(blob(new Vector3(side * 0.23, SPINE_LENGTH * 0.74, 0.02), new Vector3(0.08, 0.05, 0.08), GOLD, 5, 3));
    const feather = painted(
      new ConeGeometry(0.045, 0.22, 4)
        .rotateX(Math.PI / 2 + 0.5)
        .translate(side * 0.25, SPINE_LENGTH * 0.76, 0.12),
      MAGENTA,
    );
    upperParts.push(feather);
  }
  // 項鍊
  upperParts.push(painted(new TorusGeometry(0.1, 0.022, 3, 10).rotateX(Math.PI / 2).translate(0, SPINE_LENGTH * 0.8, 0), GOLD));
  const upper = new Mesh(merged(upperParts), skinMat);
  spine.add(upper);

  // --- 頭（自己抬頭看前方）：細長頭型、尖耳、深色頭髮 ---
  const headPivot = new Group();
  headPivot.name = 'navi-rider-head';
  headPivot.position.set(0, SPINE_LENGTH + 0.06, 0);
  spine.add(headPivot);
  const headParts = [
    blob(new Vector3(0, 0.13, -0.02), new Vector3(0.1, 0.14, 0.12), SKIN, 7, 5),
    blob(new Vector3(0, 0.17, 0.03), new Vector3(0.105, 0.12, 0.11), HAIR, 6, 4), // 頭髮
  ];
  for (const side of [-1, 1]) {
    headParts.push(
      painted(
        new ConeGeometry(0.04, 0.16, 4)
          .rotateZ(-side * 1.1)
          .translate(side * 0.13, 0.18, 0.0),
        SKIN_DARK,
      ),
    );
  }
  const head = new Mesh(merged(headParts), skinMat);
  headPivot.add(head);

  // --- 發光斑點：額頭、肩、背脊（生物螢光）---
  const spotGeo = new BufferGeometry();
  const spotLocal = [
    [0, 0.2, -0.11, 'head'],
    [0.06, 0.24, -0.08, 'head'],
    [-0.06, 0.24, -0.08, 'head'],
    [0.16, SPINE_LENGTH * 0.76, 0.09, 'spine'],
    [-0.16, SPINE_LENGTH * 0.76, 0.09, 'spine'],
    [0, SPINE_LENGTH * 0.55, 0.13, 'spine'],
    [0, SPINE_LENGTH * 0.35, 0.14, 'spine'],
    [0, SPINE_LENGTH * 0.15, 0.14, 'spine'],
  ] as const;
  const headSpots = spotLocal.filter((s) => s[3] === 'head').map((s) => [s[0], s[1], s[2]]);
  const spineSpots = spotLocal.filter((s) => s[3] === 'spine').map((s) => [s[0], s[1], s[2]]);
  spotGeo.setAttribute('position', new BufferAttribute(new Float32Array(spineSpots.flat()), 3));
  const spotMat = new PointsMaterial({
    size: 0.32,
    map: glow,
    color: PALETTE.bioCyan,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    sizeAttenuation: true,
  });
  spine.add(new Points(spotGeo, spotMat));
  const headSpotGeo = new BufferGeometry();
  headSpotGeo.setAttribute('position', new BufferAttribute(new Float32Array(headSpots.flat()), 3));
  headPivot.add(new Points(headSpotGeo, spotMat));

  // --- 手臂、辮子、尾巴：每幀依姿態重算的細管 ---
  const tubes = new TubeSet([
    { radii: [0.055, 0.045, 0.035], color: SKIN }, // 左臂
    { radii: [0.055, 0.045, 0.035], color: SKIN }, // 右臂
    {
      radii: Array.from({ length: BRAID_LINKS + 1 }, (_, i) => 0.06 - i * 0.005),
      color: (i) => (i === BRAID_LINKS - 1 ? GOLD : HAIR), // 辮尾金色髮飾
    },
    { radii: Array.from({ length: TAIL_LINKS + 1 }, (_, i) => 0.07 - i * 0.007), color: (i) => (i % 2 ? SKIN : SKIN_DARK) },
    { radii: [0.018, 0.018], color: CLOTH }, // 左韁繩
    { radii: [0.018, 0.018], color: CLOTH }, // 右韁繩
  ]);
  const limbs = new Mesh(tubes.geometry, skinMat);
  limbs.name = 'navi-rider-limbs';
  limbs.frustumCulled = false; // 頂點每幀變動；騎士永遠在鏡頭前方附近
  root.add(limbs);

  // 抓握點換算到騎士座標（扣掉鞍位與縮放）
  const toRider = (at: Vector3) => at.clone().sub(RIDER_SEAT).divideScalar(SCALE);
  const gripLocal = RIDER_GRIPS.map(toRider);
  REIN_ENDS.forEach((end, k) => tubes.setStrand(4 + k, [gripLocal[k], toRider(end)]));
  const shoulderLocal = [new Vector3(-0.21, SPINE_LENGTH * 0.74, 0), new Vector3(0.21, SPINE_LENGTH * 0.74, 0)];
  const braidRootLocal = new Vector3(0, 0.16, 0.12);
  const tailRoot = new Vector3(0, 0.1, 0.16);

  const shoulder = new Vector3();
  const elbow = new Vector3();
  const dir = new Vector3();
  const bend = new Vector3();
  const armPts = [new Vector3(), new Vector3(), new Vector3()];
  const braidPts = Array.from({ length: BRAID_LINKS + 1 }, () => new Vector3());
  const tailPts = Array.from({ length: TAIL_LINKS + 1 }, () => new Vector3());

  let lean = 1.0;
  let side = 0;
  let crouch = 0;
  let braidAngle = 0.95;
  let time = 0;
  let armStretch = 0;
  const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt);

  const view: NaviRiderView = {
    root,
    get lean() {
      return lean;
    },
    get braidAngle() {
      return braidAngle;
    },
    get armStretch() {
      return armStretch;
    },
    animate(dt, { pitch, roll, speedT, boosting }) {
      time += dt;
      const sT = Math.max(0, Math.min(1, speedT));
      // 前傾：巡航約 57°；衝刺／高速壓更低；俯衝再前壓、爬升稍微坐起
      const targetLean = 1.0 + (boosting ? 0.32 : 0) + 0.15 * sT - Math.max(-0.8, Math.min(0.8, pitch)) * 0.2;
      lean += (Math.min(1.3, targetLean) - lean) * damp(5, dt);
      // 轉彎：上身往彎內側傾、頭往彎內看
      side += (roll * 0.45 - side) * damp(6, dt);
      crouch += ((boosting ? 1 : 0) - crouch) * damp(5, dt);

      spine.rotation.set(-lean, 0, side * 0.6, 'XYZ');
      spine.position.y = hip.y - crouch * 0.05;
      headPivot.rotation.set(lean * 0.8, side * 0.9, 0, 'YXZ');
      spine.updateMatrix();
      headPivot.updateMatrix();

      // 手臂：兩段式 IK，手固定握住韁繩，手肘往外撐
      armStretch = 0;
      for (let k = 0; k < 2; k++) {
        shoulder.copy(shoulderLocal[k]).applyMatrix4(spine.matrix);
        const hand = gripLocal[k];
        dir.subVectors(hand, shoulder);
        armStretch = Math.max(armStretch, (dir.length() - UPPER_ARM - FOREARM) * SCALE);
        const d = Math.min(dir.length(), UPPER_ARM + FOREARM - 1e-4);
        dir.normalize();
        const along = (UPPER_ARM * UPPER_ARM - FOREARM * FOREARM + d * d) / (2 * d);
        const h = Math.sqrt(Math.max(0, UPPER_ARM * UPPER_ARM - along * along));
        bend.set(k === 0 ? -0.4 : 0.4, 0.6, 0.5); // 手肘往外上方微撐
        bend.addScaledVector(dir, -bend.dot(dir)).normalize();
        elbow.copy(shoulder).addScaledVector(dir, along).addScaledVector(bend, h);
        armPts[0].copy(shoulder);
        armPts[1].copy(elbow);
        armPts[2].copy(hand);
        tubes.setStrand(k, armPts);
      }

      // 辮子：巡航時沿背部垂下，速度越快越往後飄離背部（約 0.95 → 1.5 弧度），加上隨風擺動
      const targetBraid = Math.min(1.5, 0.95 + 0.5 * sT + (boosting ? 0.1 : 0));
      braidAngle += (targetBraid - braidAngle) * damp(4, dt);
      braidPts[0].copy(braidRootLocal).applyMatrix4(headPivot.matrix).applyMatrix4(spine.matrix);
      const flutter = 0.05 + 0.12 * sT;
      for (let i = 0; i < BRAID_LINKS; i++) {
        const phi = braidAngle + i * 0.06 * (1 - sT);
        const sway = Math.sin(time * (3 + 5 * sT) - i * 0.7) * flutter;
        dir.set(Math.sin(sway) + side * 0.25, -Math.cos(phi), Math.sin(phi)).normalize(); // 轉彎時往彎外甩
        braidPts[i + 1].copy(braidPts[i]).addScaledVector(dir, BRAID_LINK);
      }
      tubes.setStrand(2, braidPts);

      // 尾巴：沿著靈鳥背往後伸，速度越快越平直、擺動越快
      tailPts[0].copy(tailRoot);
      const tailPhi = 1.72 - 0.12 * sT;
      for (let i = 0; i < TAIL_LINKS; i++) {
        const sway = Math.sin(time * (2 + 4 * sT) - i * 0.55) * (0.08 + 0.1 * sT) * (i / TAIL_LINKS + 0.3);
        const phi = tailPhi + i * 0.05 * (1 - sT);
        dir.set(Math.sin(sway) + side * 0.15, -Math.cos(phi), Math.sin(phi)).normalize();
        tailPts[i + 1].copy(tailPts[i]).addScaledVector(dir, TAIL_LINK);
      }
      tubes.setStrand(3, tailPts);
    },
  };
  view.animate(0, { pitch: 0, roll: 0, speedT: 0, boosting: false });
  return view;
}
