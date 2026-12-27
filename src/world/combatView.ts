import {
  AdditiveBlending,
  BufferAttribute,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  type Texture,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { COMBAT, ENEMIES, PALETTE, type EnemyKind } from '../game/config';
import type { Enemy } from '../game/enemies';
import type { TreeSpec } from '../game/level';
import type { GameSession } from '../game/session';
import { fromScreen } from '../game/tone';
import { patchMaterial } from './air';
import type { ImportedModel } from './assets';
import { GlowPoints, type ParticleBursts } from './effects';
import { buildEnemyModel, type EnemyModel } from './enemyModels';
import { bakeGunship, enrichModel, PLATING } from './importedModels';
import { MAX_IMPACTS, type TreeView } from './treeOfSouls';

const RED = new Color('#ff2a1c');
const RED_HOT = new Color('#ff8a5c');
const GOLD = new Color(PALETTE.duskGold);
/** 箭與能量彈是亮度超過 1 的光源，柔光只會從它們身上暈開 */
const ARROW = GOLD.clone().multiplyScalar(1.9);
const CYAN = new Color(PALETTE.bioCyan);
const SPARK = new Color('#ff7a3a');
const SPARK_HOT = new Color('#ffe2a8');
/** 煙被機身的火光照亮，在極夜裡才看得見 */
const SMOKE = new Color('#6f6470');
const SMOKE_LIT = new Color('#c9683f');

/** 砲艇護罩：罩住整架機身的扁橢球（半徑，公尺）與中心高度 */
const GUNSHIP_SHIELD = { radii: [15.5, 8.4, 17] as const, lift: 0.9 };
/** 護罩被打破後碎裂消散的時間（秒） */
const SHIELD_BREAK_SECONDS = 0.22;
/** 打破護罩的那一擊，機身在這段時間內不閃白，紅環碎裂才看得清楚（秒） */
const BREAK_HUSH = 0.3;

const MAX_ARROWS = 12;
const MAX_BOLTS = 24;

/** 旋翼殘影：在圓盤上畫出轉動的葉片，不必真的轉動幾何 */
function createRotorMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float a = atan(p.y, p.x);
        // 四片葉片：前緣清楚、後方拖著殘影，越靠葉尖越淡；葉尖一圈橘色警示漆
        float lag = fract(a * 0.63662 - uTime * 9.0);
        float blade = smoothstep(0.0, 0.03, lag) * exp(-lag * 6.0);
        float tip = smoothstep(0.84, 0.87, r) * (1.0 - smoothstep(0.93, 0.95, r));
        float rim = smoothstep(0.9, 0.97, r) * (1.0 - smoothstep(0.98, 1.0, r));
        float alpha = (0.1 + blade * mix(0.85, 0.5, r)) * smoothstep(1.0, 0.95, r) * smoothstep(0.08, 0.14, r) + rim * 0.3 + tip * 0.08;
        gl_FragColor = vec4(mix(vec3(0.12, 0.14, 0.2), vec3(0.88, 0.45, 0.3), max(rim, tip * 0.8)), min(alpha, 1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** 指揮砲艇：貼圖偏暗，提亮後在夜空前才看得清楚；紅燈與艙內紅光自己發亮 */
function createGunshipMaterial(map: Texture): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ map, color: new Color().setScalar(2.6), roughness: 0.55, metalness: 0.15 });
  enrichModel(material, 'gunship', 'c * (0.22 + 5.0 * smoothstep(0.3, 0.7, c.r - max(c.g, c.b)))', 'mix(0.62, 1.15, smoothstep(-0.7, 0.8, up)) * plating(rest, vec3(2.1, 1.3, 2.9), 0.2)', 0.42);
  return material;
}

/** 指揮砲艇的紅色防護罩：中央幾乎透明、邊緣一整圈實紅再鑲一道暗邊；中彈處擴散漣漪，打破時整圈立刻斷開 */
function createGunshipShieldMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    // 發光的同時蓋住部分背景：在發亮的聖樹前仍看得出是紅色護罩
    premultipliedAlpha: true,
    uniforms: { uTime: { value: 0 }, uPower: { value: 1 }, uHit: { value: 0 }, uHitDir: { value: new Vector3(0, 0, 1) }, uBreak: { value: 0 }, uRed: { value: fromScreen('#ff5149') }, uHot: { value: fromScreen('#ffd2b8') }, uDark: { value: fromScreen('#2a0b14') } },
    vertexShader: /* glsl */ `
      uniform float uBreak;
      varying vec2 vUv;
      varying vec3 vDir;
      varying vec3 vNormalV;
      varying vec3 vView;
      void main() {
        vUv = uv;
        vDir = normalize(position);
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position * (1.0 + 0.42 * uBreak * (2.0 - uBreak)), 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime, uPower, uHit, uBreak;
      uniform vec3 uHitDir, uRed, uHot, uDark;
      varying vec2 vUv;
      varying vec3 vDir;
      varying vec3 vNormalV;
      varying vec3 vView;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      /** 六角格：x = 離格線的距離，yz = 這一格的編號 */
      vec3 hexCell(vec2 p) {
        const vec2 s = vec2(1.0, 1.7320508);
        vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
        vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
        vec3 near = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec3(h.xy, 0.0) : vec3(h.zw, 1.0);
        vec2 id = near.z < 0.5 ? c.xy : c.zw + 17.0;
        vec2 a = abs(near.xy);
        return vec3(0.5 - max(dot(a, s * 0.5), a.x), id);
      }
      void main() {
        float facing = abs(dot(normalize(vNormalV), normalize(vView)));
        float ring = smoothstep(0.46, 0.16, facing);
        float outer = smoothstep(0.17, 0.06, facing);
        vec3 cell = hexCell(vUv * vec2(26.0, 13.0));
        float grid = smoothstep(0.09, 0.0, cell.x);
        float shimmer = 0.6 + 0.4 * sin(uTime * 2.6 + hash(cell.yz) * 6.283);
        float d = distance(vDir, uHitDir);
        float hit = uHit * (exp(-d * 3.4) * 1.3 + smoothstep(0.16, 0.0, abs(d - (1.0 - uHit) * 1.9)));
        float alpha = mix(0.03, 0.42, ring * ring) + grid * (0.012 + 0.1 * ring) * shimmer + hit * (0.2 + 0.5 * grid);
        vec3 color = mix(uRed, uHot, clamp(hit * 0.8, 0.0, 1.0));
        // 最外緣一道暗邊：疊在發亮的聖樹前也分得出紅環
        color = mix(color, uDark, outer * (1.0 - min(hit, 1.0)));
        alpha = mix(alpha, 0.5, outer * 0.6);
        if (uBreak > 0.0) {
          // 破掉的瞬間完整的環就不見了，只剩幾段短弧往外飛散
          float piece = step(0.62 + 0.3 * uBreak, hash(floor(vUv * vec2(18.0, 9.0)) + 3.0));
          alpha = piece * (0.12 + ring) * 0.8 * (1.0 - uBreak);
          color = mix(uRed, uHot, 0.5);
        }
        alpha = min(1.0, alpha * uPower);
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor = vec4(gl_FragColor.rgb * alpha, alpha * 0.85);
      }
    `,
  });
}

/** 偵察機、旋翼機與護衛機：機身上下明暗分明，邊緣勾一道金屬冷光，在雲霧前也看得出機型 */
function createHullMaterial(): MeshStandardMaterial {
  return patchMaterial(new MeshStandardMaterial({ vertexColors: true }), {
    key: 'enemy-hull',
    vertexPars: 'attribute vec3 aFinish;\nvarying vec3 vFinish;\nvarying vec3 vHullAt;',
    vertex: [['begin_vertex', 'vFinish = aFinish;\nvHullAt = position;']],
    fragmentPars: `uniform vec3 uAirHorizon;\nvarying vec3 vFinish;\nvarying vec3 vHullAt;\n${PLATING}`,
    fragment: [
      [
        'emissivemap_fragment',
        `{
          vec3 toEye = normalize(vViewPosition);
          vec3 sky = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          float edge = pow(max(1.0 - abs(dot(normal, toEye)), 0.0), 2.5);
          float up = dot(normal, sky);
          // 只有烤漆蒙皮有面板接縫；亮鋼、玻璃與發光件沒有
          float skin = smoothstep(0.3, 0.4, vFinish.x) * (1.0 - step(1.0, vFinish.z));
          diffuseColor.rgb *= mix(1.0, plating(vHullAt, vec3(0.7, 0.52, 0.94), 0.42), skin) * mix(0.55, 1.2, smoothstep(-0.7, 0.8, up));
          roughnessFactor = vFinish.x;
          metalnessFactor = vFinish.y;
          // 光滑的鋼件與座艙罩映出一點天色
          float mirror = smoothstep(-0.15, 0.6, dot(reflect(-toEye, normal), sky)) * (1.0 - vFinish.x);
          totalEmissiveRadiance += vColor.rgb * (0.05 + vFinish.z) + uAirHorizon * (edge * (0.22 + 0.32 * smoothstep(-0.3, 0.7, up)) + mirror * (0.05 + 0.5 * pow(1.0 - vFinish.x, 6.0) + 0.4 * edge)) * (1.0 - smoothstep(1.0, 2.0, vFinish.z));
        }`,
      ],
    ],
  });
}

interface EnemyView {
  kind: EnemyKind;
  root: Group;
  material: MeshStandardMaterial;
  model: EnemyModel;
  /** 目前顯示哪一架；null = 閒置 */
  enemy: Enemy | null;
}

export interface CombatView {
  group: Group;
  reset(): void;
  /** 砲艇護罩在這個位置（世界座標）被打中 */
  hitGunshipShield(at: Vector3): void;
  /** 護罩目前看不看得到（含碎裂消散中） */
  readonly gunshipShieldVisible: boolean;
  update(params: { time: number; dt: number; pixelRatio: number }): void;
}

/** 敵機、雷射、能量彈、能量箭與衝刺光錐的呈現；只讀取 session，不改動任何戰況。 */
export function createCombatView(
  session: GameSession,
  tree: TreeSpec,
  treeView: TreeView,
  bursts: ParticleBursts,
  smoke: ParticleBursts,
  glow: Texture,
  gunship: ImportedModel,
): CombatView {
  const group = new Group();
  group.name = 'combat';

  // --- 敵機模型池：每一波最多同時出現的數量 ---
  const rotorMat = createRotorMaterial();
  const views: EnemyView[] = [];
  const shieldMat = createGunshipShieldMaterial();
  const gunshipShield = new Mesh(new SphereGeometry(1, 44, 28).scale(...GUNSHIP_SHIELD.radii), shieldMat);
  gunshipShield.position.y = GUNSHIP_SHIELD.lift;
  gunshipShield.name = 'gunship-shield';
  gunshipShield.renderOrder = 4;
  gunshipShield.visible = false;
  const pool: Record<EnemyKind, number> = { scout: 2, rotor: 3, escort: 3, boss: 1 };
  for (const kind of Object.keys(pool) as EnemyKind[]) {
    const model = kind === 'boss' ? bakeGunship(gunship.geometry) : buildEnemyModel(kind);
    for (let i = 0; i < pool[kind]; i++) {
      const material = kind === 'boss' ? createGunshipMaterial(gunship.map) : createHullMaterial();
      const root = new Group();
      root.name = `enemy-${kind}`;
      root.rotation.order = 'YXZ';
      root.visible = false;
      const rotors = new Mesh(model.rotors, rotorMat);
      rotors.renderOrder = 1;
      const body = new Mesh(model.body, material);
      if (kind === 'boss') {
        body.name = 'gunship-model';
        body.userData.source = gunship.file;
        root.add(gunshipShield);
      }
      root.add(body, rotors);
      group.add(root);
      views.push({ kind, root, material, model, enemy: null });
    }
  }

  // --- 敵機雷射：細亮核心＋寬光暈 ---
  const beams = new InstancedMesh(
    new CylinderGeometry(1, 1, 1, 7, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5),
    // 發光的同時蓋住背景：在夕陽、雲海或發亮的聖樹前都還是紅的
    new MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false, side: DoubleSide, fog: false }),
    MAX_IMPACTS * 2,
  );
  // --- 能量彈核心 ---
  const boltMesh = new InstancedMesh(new IcosahedronGeometry(1, 2), new MeshBasicMaterial({ color: new Color(2.4, 0.75, 0.42), fog: false }), MAX_BOLTS);
  // --- 能量箭：實色金箭頭拖著青藍尾光。不用加法混色，否則在發光的聖樹前會被洗成白色而看不見 ---
  const head = new ConeGeometry(1, 4.4, 6).rotateX(Math.PI / 2).translate(0, 0, 2.2);
  const tail = new CylinderGeometry(0.6, 0.05, 17, 6, 5, true).rotateX(Math.PI / 2).translate(0, 0, -8.5);
  for (const g of [head, tail]) {
    const pos = g.attributes.position as BufferAttribute;
    const colors = new Float32Array(pos.count * 4);
    const c = new Color();
    for (let i = 0; i < pos.count; i++) {
      const back = Math.max(0, -pos.getZ(i)) / 17;
      c.copy(ARROW).lerp(CYAN, Math.min(1, back * 2.4)).toArray(colors, i * 4);
      colors[i * 4 + 3] = (1 - back) ** 1.6;
    }
    g.setAttribute('color', new BufferAttribute(colors, 4));
  }
  const arrowMesh = new InstancedMesh(
    mergeGeometries([head, tail])!,
    new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide, fog: false }),
    MAX_ARROWS,
  );
  head.dispose();
  tail.dispose();
  for (const [mesh, name] of [
    [beams, 'enemy-lasers'],
    [boltMesh, 'enemy-bolts'],
    [arrowMesh, 'arrows'],
  ] as const) {
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    mesh.count = 0;
    mesh.name = name;
    group.add(mesh);
  }

  const glows = new GlowPoints(glow, 96);
  glows.points.name = 'combat-glows';
  group.add(glows.points);

  // --- 衝刺光錐：看得出「現在撞上去會撞爆敵機」 ---
  const ramMat = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPower: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vNormalV;
      varying vec3 vView;
      varying float vZ;
      void main() {
        vZ = position.z;
        vNormalV = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uPower;
      varying vec3 vNormalV;
      varying vec3 vView;
      varying float vZ;
      void main() {
        float rim = pow(max(1.0 - abs(dot(normalize(vNormalV), normalize(vView))), 0.0), 1.6);
        float streak = 0.65 + 0.35 * sin(vZ * 3.0 + uTime * 40.0);
        float front = smoothstep(2.0, -5.0, vZ);
        gl_FragColor = vec4(mix(vec3(0.1, 0.5, 0.55), vec3(0.9, 0.5, 0.18), front), rim * streak * uPower * (0.1 + 0.42 * front));
      }
    `,
  });
  const ram = new Mesh(new SphereGeometry(1, 20, 14).scale(4.4, 3.2, 7), ramMat);
  ram.name = 'ram-cone';
  ram.visible = false;
  ram.renderOrder = 5;
  group.add(ram);

  const m = new Matrix4();
  const q = new Quaternion();
  const s = new Vector3();
  const from = new Vector3();
  const to = new Vector3();
  const dir = new Vector3();
  const zAxis = new Vector3(0, 0, 1);
  const tint = new Color();
  let sparkIn = 0;
  let ramPower = 0;
  let shieldHit = 0;
  /** 護罩破掉多久了；null = 還在 */
  let brokenFor: number | null = null;

  /** 砲艇護罩：有護罩時亮著、快破時閃爍，歸零後碎裂消散 */
  const updateGunshipShield = (e: Enemy, time: number, dt: number) => {
    if (e.shield > 0) brokenFor = null;
    else brokenFor = (brokenFor ?? 0) + dt;
    shieldHit = Math.max(0, shieldHit - dt * 1.9);
    gunshipShield.visible = brokenFor === null || brokenFor < SHIELD_BREAK_SECONDS;
    if (!gunshipShield.visible) return;
    const u = shieldMat.uniforms;
    u.uTime.value = time;
    u.uHit.value = shieldHit;
    u.uBreak.value = (brokenFor ?? 0) / SHIELD_BREAK_SECONDS;
    u.uPower.value = e.shield === 1 ? 0.72 + 0.28 * Math.sin(time * 13) : 1;
  };

  /** 受了重傷：拖著煙與火星，看得出快被擊落；砲艇從兩具引擎冒濃煙並迸出電火花 */
  const smolder = (v: EnemyView, e: Enemy) => {
    if (e.kind !== 'boss') {
      bursts.spawn(e.position, { count: 3, color: SPARK, speed: 5, life: 0.9, size: e.spec.radius * 0.5, inherit: dir.set(0, 5, 0) });
      return;
    }
    const critical = e.hp <= e.spec.hp / 2;
    for (const engine of v.model.lights.slice(-2)) {
      to.copy(engine.at).applyMatrix4(v.root.matrixWorld);
      smoke.spawn(to, { count: critical ? 3 : 2, color: SMOKE, speed: 4, life: 2.6, size: critical ? 30 : 24, inherit: dir.set(0, 9, 0) });
      smoke.spawn(to, { count: 1, color: SMOKE_LIT, speed: 3, life: 0.8, size: 16, inherit: dir });
      bursts.spawn(to, { count: critical ? 6 : 4, color: SPARK, speed: 10, life: 0.9, size: 5.5, inherit: dir.set(0, 6, 0) });
    }
    if (Math.random() < 0.3) {
      to.set((Math.random() - 0.5) * 16, 2.5, (Math.random() - 0.5) * 14).applyMatrix4(v.root.matrixWorld);
      bursts.spawn(to, { count: 16, color: SPARK_HOT, speed: 30, life: 0.5, size: 2.6 });
    }
  };

  const assign = () => {
    const alive = session.squad.alive;
    for (const v of views) if (v.enemy && !alive.includes(v.enemy)) v.enemy = null;
    for (const e of alive) {
      if (views.some((v) => v.enemy === e)) continue;
      const free = views.find((v) => v.kind === e.kind && !v.enemy);
      if (free) free.enemy = e;
    }
  };

  const drawBeam = (slot: number, radius: number, color: Color) => {
    dir.subVectors(to, from);
    const len = dir.length();
    q.setFromUnitVectors(zAxis, dir.divideScalar(len));
    beams.setMatrixAt(slot, m.compose(from, q, s.set(radius, radius, len)));
    beams.setColorAt(slot, color);
  };

  return {
    group,
    get gunshipShieldVisible() {
      return gunshipShield.visible && !!gunshipShield.parent?.visible;
    },
    hitGunshipShield(at) {
      shieldHit = 1;
      gunshipShield.worldToLocal(shieldMat.uniforms.uHitDir.value.copy(at)).normalize();
    },
    reset() {
      for (const v of views) {
        v.enemy = null;
        v.root.visible = false;
      }
      for (let i = 0; i < MAX_IMPACTS; i++) treeView.setImpact(i, null);
      ramPower = 0;
      shieldHit = 0;
      brokenFor = null;
    },
    update({ time, dt, pixelRatio }) {
      assign();
      glows.begin();
      rotorMat.uniforms.uTime.value = time;
      sparkIn -= dt;
      const spark = sparkIn <= 0;
      if (spark) sparkIn = 0.09;

      let beamCount = 0;
      let laser = 0;
      for (const v of views) {
        const e = v.enemy;
        v.root.visible = !!e;
        if (!e) continue;
        v.root.position.copy(e.position);
        v.root.position.y += Math.sin(time * 2.2 + e.id * 2) * 0.35;
        v.root.rotation.set(e.pitch, e.yaw, e.bank);
        v.root.updateMatrixWorld();
        if (e.kind === 'boss') updateGunshipShield(e, time, dt);
        // 護罩還在、或剛被打破時機身不閃白（由護罩的漣漪與碎裂表現）
        const hushed = e.shield > 0 || (e.kind === 'boss' && brokenFor !== null && brokenFor < BREAK_HUSH && e.spec.shield > 0);
        const flash = hushed ? 0 : Math.max(0, 1 - e.sinceHit / 0.16) * (e.kind === 'boss' ? 0.6 : 1);
        // 平時帶一點暗紅自發光：機身在深色天空前仍看得出輪廓；砲艇的底光由貼圖提供，這裡只留一點，才不會蓋掉機身紋理
        const base = e.kind === 'boss' ? 0.2 : 1;
        v.material.emissive.setRGB(0.07 * base + flash, 0.03 * base + flash * 0.75, 0.05 * base + flash * 0.5);

        // 航行燈與砲口；瞄準玩家時砲口的紅光明顯脹大
        v.model.lights.forEach((l, i) => {
          to.copy(l.at).applyMatrix4(v.root.matrixWorld);
          const pulse = i === 0 ? 0.75 + 0.25 * Math.sin(time * 9 + e.id) + e.charge * 3.2 : 0.7 + 0.3 * Math.sin(time * 5 + i * 2 + e.id);
          glows.add(to, i === 0 && e.charge > 0 ? tint.copy(RED).lerp(RED_HOT, e.charge) : RED, l.size * 0.42 * pulse);
        });

        if (spark && e.damaged) smolder(v, e);

        // 雷射：蓄力時是一條細瞄準線，啟動後變成粗光束打在護盾上；分出勝負就停火（護盾已經不在了）
        if (e.laserHeat > 0 && laser < MAX_IMPACTS && session.phase === 'flying') {
          from.copy(v.model.lights[0].at).applyMatrix4(v.root.matrixWorld);
          to.subVectors(from, tree.crown).setLength(tree.shieldRadius).add(tree.crown);
          const on = e.laserHeat >= 1;
          const wide = e.kind === 'boss' ? 1.9 : 1;
          const flicker = 0.85 + 0.15 * Math.sin(time * 47 + e.id * 3);
          if (on) {
            drawBeam(beamCount++, 0.26 * wide * flicker, tint.setRGB(3.4, 1.15, 0.8));
            drawBeam(beamCount++, 0.86 * wide * flicker, tint.setRGB(1.15, 0.05, 0.035));
            glows.add(to, RED_HOT, 6 * wide * flicker);
          } else {
            drawBeam(beamCount++, 0.13, tint.copy(RED).multiplyScalar(0.5 + 0.7 * e.laserHeat));
          }
          treeView.setImpact(laser++, on ? to : null);
        }
      }
      for (; laser < MAX_IMPACTS; laser++) treeView.setImpact(laser, null);
      beams.count = beamCount;
      beams.instanceMatrix.needsUpdate = true;
      if (beams.instanceColor) beams.instanceColor.needsUpdate = true;

      const bolts = session.bolts.bolts;
      boltMesh.count = Math.min(MAX_BOLTS, bolts.length);
      for (let i = 0; i < boltMesh.count; i++) {
        q.setFromAxisAngle(zAxis, time * 9 + i);
        boltMesh.setMatrixAt(i, m.compose(bolts[i].position, q, s.setScalar(1.05)));
        glows.add(bolts[i].position, RED, 9 + 1.5 * Math.sin(time * 30 + i));
      }
      boltMesh.instanceMatrix.needsUpdate = true;

      const arrows = session.quiver.arrows;
      arrowMesh.count = Math.min(MAX_ARROWS, arrows.length);
      for (let i = 0; i < arrowMesh.count; i++) {
        q.setFromUnitVectors(zAxis, dir.copy(arrows[i].velocity).normalize());
        // 尾光隨飛行距離拉長：剛離弓時短（不會穿過鏡頭），飛遠後從後方也看得到一道光軌
        const flown = (COMBAT.arrowLife - arrows[i].life) * COMBAT.arrowSpeed;
        arrowMesh.setMatrixAt(i, m.compose(arrows[i].position, q, s.set(1, 1, Math.min(2.2, Math.max(0.3, flown / 17)))));
        glows.add(arrows[i].position, GOLD, 8);
      }
      arrowMesh.instanceMatrix.needsUpdate = true;
      glows.end(pixelRatio);

      const f = session.flight;
      const charging = f.boosting && session.phase === 'flying';
      ramPower += ((charging ? 1 : 0) - ramPower) * (1 - Math.exp(-9 * dt));
      ram.visible = ramPower > 0.02;
      if (ram.visible) {
        ram.position.copy(f.position);
        ram.rotation.set(f.pitch, f.yaw, f.roll, 'YXZ');
        ramMat.uniforms.uPower.value = ramPower;
        ramMat.uniforms.uTime.value = time;
      }
    },
  };
}

/** 依機種決定爆炸規模 */
export function explosionScale(kind: EnemyKind): number {
  return ENEMIES[kind].radius / ENEMIES.rotor.radius;
}
