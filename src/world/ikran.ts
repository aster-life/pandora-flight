import { Bone, type BufferGeometry, Color, Group, MeshStandardMaterial, Skeleton, SkinnedMesh, type Texture, Vector3 } from 'three';
import { PALETTE } from '../game/config';
import type { ImportedModel } from './assets';
import { GlowPoints } from './effects';
import { bakeIkran, enrichModel, IKRAN_BONES, IKRAN_JOINTS, type IkranBone } from './importedModels';
import { createNaviRider, type NaviRiderView, RIDER_SEAT } from './naviRider';
import { WingTrails } from './wingTrails';

export interface IkranMotion {
  /** 0（巡航）～1（爆發最高速），給騎士辮子／尾巴飄動與翼尖光軌用 */
  speedT?: number;
  boosting?: boolean;
  /** 天候帶來的額外生物螢光 0～1：背脊、翼緣光點與翼尖光軌一起亮起 */
  bio?: number;
  pixelRatio?: number;
}

export interface IkranView {
  root: Group;
  /** 翼尖光軌（世界座標），要直接加進場景，不能掛在 root 底下 */
  trails: WingTrails;
  /** 背脊與翼緣的螢光點（世界座標），同樣要直接加進場景 */
  glows: GlowPoints;
  /** 背上的納美人騎士 */
  rider: NaviRiderView;
  /** 依姿態更新振翅、收翼、尾巴擺動與騎士姿勢；root 的位置與方向要先設定好 */
  animate(dt: number, flapIntensity: number, pitch: number, roll: number, motion?: IkranMotion): void;
  /** 本幀是否剛開始下拍（給振翅音效同步） */
  downstroke: boolean;
}

/** 建立骨架：每根骨頭的初始位置就是關節位置，方向都與靈鳥相同 */
function createBones(): Record<IkranBone, Bone> {
  const bones = Object.fromEntries(
    IKRAN_BONES.map((name) => {
      const b = new Bone();
      b.name = `ikran-${name}`;
      return [name, b];
    }),
  ) as Record<IkranBone, Bone>;
  const J = IKRAN_JOINTS;
  const attach = (child: IkranBone, parent: IkranBone, at: Vector3, parentAt = new Vector3()) => {
    bones[parent].add(bones[child]);
    bones[child].position.copy(at).sub(parentAt);
  };
  attach('head', 'body', J.head);
  attach('tail', 'body', J.tail);
  attach('tailTip', 'tail', J.tailTip, J.tail);
  for (const side of ['R', 'L'] as const) {
    const at = (v: Vector3) => (side === 'R' ? v : v.clone().setX(-v.x));
    attach(`shoulder${side}`, 'body', at(J.shoulder));
    attach(`elbow${side}`, `shoulder${side}`, at(J.elbow), at(J.shoulder));
    attach(`wrist${side}`, `elbow${side}`, at(J.wrist), at(J.elbow));
  }
  return bones;
}

/** 螢光點的位置：沿背脊一排，加上兩側翅膀前緣；記的是頂點編號，之後跟著骨架一起動 */
function pickGlowSpots(geo: BufferGeometry): { vertex: number; spine: boolean; along: number }[] {
  const p = geo.attributes.position;
  const nearest = (inside: (x: number, z: number) => boolean, score: (x: number, y: number, z: number) => number): number => {
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const z = p.getZ(i);
      if (!inside(x, z)) continue;
      const s = score(x, p.getY(i), z);
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    return best;
  };
  const spots: { vertex: number; spine: boolean; along: number }[] = [];
  const box = geo.boundingBox ?? (geo.computeBoundingBox(), geo.boundingBox!);
  for (let k = 0; k < 13; k++) {
    const z0 = box.min.z + 0.9 + ((box.max.z - box.min.z - 1.4) * k) / 12;
    spots.push({ vertex: nearest((x, z) => Math.abs(x) < 0.3 && Math.abs(z - z0) < 0.3, (_x, y) => y), spine: true, along: k / 12 });
  }
  for (const side of [1, -1]) {
    for (let k = 0; k < 9; k++) {
      const x0 = side * (1.5 + 0.63 * k);
      spots.push({ vertex: nearest((x) => Math.abs(x - x0) < 0.2, (_x, _y, z) => -z), spine: false, along: k / 8 });
    }
  }
  return spots.filter((s) => s.vertex >= 0);
}

/**
 * 靈鳥（Ikran 意象）：使用匯入的 GLB 模型，載入時配上骨架，所以能真正振翅、收翼與擺尾。
 * 模型面向 -Z，翼展 13.5 公尺；root 的 rotation 由外部設定（order YXZ：yaw → pitch → roll）。
 */
export function createIkran(glow: Texture, model: ImportedModel): IkranView {
  const root = new Group();
  root.name = 'ikran';
  root.rotation.order = 'YXZ';

  const bones = createBones();
  const { body, head, tail, tailTip } = bones;
  root.add(body);

  const uBio = { value: 0 };
  const material = new MeshStandardMaterial({ map: model.map, color: new Color().setScalar(1.35), roughness: 0.92, metalness: 0 });
  // 青藍斑點是生物螢光；翼膜的橘紅像透光；其餘給一點底光，逆光時不會變成黑影。
  // 騎士正下方壓一塊柔和的接觸陰影，人才像真的坐在鞍上
  const seat = RIDER_SEAT.toArray().map((v) => v.toFixed(2)).join(', ');
  enrichModel(
    material,
    'ikran',
    'c * (0.2 + vec3(0.2, 1.5, 1.7) * smoothstep(0.12, 0.45, min(c.g, c.b) - c.r) * (1.0 + 1.5 * uBio) + 0.55 * smoothstep(0.2, 0.7, c.r - c.b))',
    `mix(0.6, 1.12, smoothstep(-0.7, 0.8, up)) * mix(0.3, 1.0, smoothstep(0.25, 1.0, length((rest - vec3(${seat})) * vec3(1.15, 0.8, 0.72))))`,
    0.35,
    { uBio },
  );
  const skin = new SkinnedMesh(bakeIkran(model.geometry), material);
  skin.name = 'ikran-model';
  skin.userData.source = model.file;
  skin.frustumCulled = false; // 靈鳥永遠在鏡頭附近，不必每幀重算變形後的範圍
  root.add(skin);
  root.updateMatrixWorld(true);
  skin.bind(new Skeleton(IKRAN_BONES.map((name) => bones[name])));

  // 背上的納美人騎士：掛在身體骨頭下，跟著振翅起伏
  const rider = createNaviRider(glow);
  body.add(rider.root);

  const trails = new WingTrails();
  const spots = pickGlowSpots(skin.geometry);
  const glows = new GlowPoints(glow, spots.length, 44);
  glows.points.name = 'ikran-glows';
  glows.points.visible = false;
  const spot = new Vector3();
  const spineTint = new Color(PALETTE.bioCyan);
  const wingTint = new Color(PALETTE.bioBlue);
  const tipR = IKRAN_JOINTS.wingtip.clone().sub(IKRAN_JOINTS.wrist);
  const tipL = tipR.clone().setX(-tipR.x);
  const tips: [Vector3, Vector3] = [new Vector3(), new Vector3()];

  let phase = 0;
  let fold = 0;
  let time = 0;
  let trailPower = 0;
  const view: IkranView = {
    root,
    trails,
    glows,
    rider,
    downstroke: false,
    animate(dt, flapIntensity, pitch, roll, motion = {}) {
      time += dt;
      const prevPhase = phase;
      const freq = 0.7 + 2.3 * flapIntensity;
      phase += dt * Math.PI * 2 * freq;
      // 翅膀到最高點（sin = 1，phase = π/2 + 2πk）的瞬間 = 開始下拍
      const cycle = (ph: number) => Math.floor((ph - Math.PI / 2) / (Math.PI * 2));
      view.downstroke = cycle(prevPhase) !== cycle(phase);
      const amp = 0.12 + 0.5 * flapIntensity;
      const targetFold = Math.max(0, Math.min(1, -pitch * 1.6)); // 俯衝收翼
      fold += (targetFold - fold) * (1 - Math.exp(-4 * dt));

      // 振翅由肩往翼尖傳遞：越外側越晚到位，翅膀看起來才有彈性
      const open = 1 - fold * 0.7;
      const wave = (delay: number) => Math.sin(phase - delay) * amp * open;
      const shoulder = 0.08 + wave(0) - fold * 0.12;
      const elbow = 0.04 + wave(0.6) * 0.45 - fold * 0.1;
      const wrist = wave(1.2) * 0.5 - fold * 0.12;
      for (const [side, sign] of [
        ['R', 1],
        ['L', -1],
      ] as const) {
        // 轉彎時內側翼稍微收、外側翼展開
        bones[`shoulder${side}`].rotation.set(sign * roll * 0.12, -sign * fold * 0.3, sign * shoulder);
        bones[`elbow${side}`].rotation.set(0, -sign * fold * 0.4, sign * elbow);
        bones[`wrist${side}`].rotation.set(0, -sign * fold * 0.45, sign * wrist);
      }
      body.position.y = -Math.sin(phase) * 0.18 * amp;
      // 頭往轉彎的方向看；俯衝與爬升時稍微抬平視線
      head.rotation.set(-pitch * 0.12 + Math.sin(phase - 0.4) * 0.03, roll * 0.28 + Math.sin(time * 0.7) * 0.04, 0);
      tail.rotation.set(-pitch * 0.2 + Math.sin(phase - 1) * 0.04, Math.sin(time * 1.3) * 0.06 + roll * 0.16, 0);
      tailTip.rotation.set(-pitch * 0.12, Math.sin(time * 1.3 - 0.8) * 0.1 + roll * 0.16, 0);

      const speedT = motion.speedT ?? 0;
      const boosting = motion.boosting ?? false;
      rider.animate(dt, { pitch, roll, speedT, boosting });

      root.updateMatrixWorld(true);
      tips[0].copy(tipR).applyMatrix4(bones.wristR.matrixWorld);
      tips[1].copy(tipL).applyMatrix4(bones.wristL.matrixWorld);
      trailPower += ((boosting ? 0.95 : 0.35 + 0.4 * speedT) - trailPower) * (1 - Math.exp(-6 * dt));
      const bio = motion.bio ?? 0;
      uBio.value = bio;
      trails.update(dt, tips, trailPower * (1 + bio));

      glows.points.visible = bio > 0.02;
      if (glows.points.visible) {
        glows.begin();
        for (const s of spots) {
          skin.applyBoneTransform(s.vertex, spot.fromBufferAttribute(skin.geometry.attributes.position, s.vertex));
          // 稍微浮出表面，光點才不會被身體遮掉一半
          if (s.spine) spot.y += 0.12;
          else spot.z -= 0.1;
          // 光由頭往尾、由肩往翼尖一波一波流過
          const flow = 0.6 + 0.4 * Math.sin(time * 3.2 - s.along * 5);
          glows.add(spot.applyMatrix4(skin.matrixWorld), s.spine ? spineTint : wingTint, bio * flow * (s.spine ? 0.62 : 0.4 + 0.35 * s.along));
        }
        glows.end(motion.pixelRatio ?? 1);
      }
    },
  };
  return view;
}
