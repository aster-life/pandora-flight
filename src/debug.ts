import { type Mesh, type Object3D, type PerspectiveCamera, type Scene, Vector3, type WebGLRenderer } from 'three';
import type { AudioEngine } from './audio/audioEngine';
import type { EnemyKind } from './game/config';
import { forwardFromAngles, yawFromDirection } from './game/flight';
import { clearance } from './game/level';
import type { GameSession } from './game/session';
import type { Weather } from './game/weather';
import type { GameControls } from './ui/input';
import type { QualityPicker } from './ui/qualityPicker';
import type { TouchMode } from './ui/touchMode';
import type { CameraRig } from './world/cameraRig';
import type { CombatView } from './world/combatView';
import type { Fireballs, ParticleBursts, Shockwaves } from './world/effects';
import type { IkranView } from './world/ikran';
import type { PostFx } from './world/postfx';
import type { TreeView } from './world/treeOfSouls';

interface DebugDeps {
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  /** render() 立即畫一幀（含柔光與色調映射），與玩家看到的相同 */
  postfx: PostFx;
  session: GameSession;
  audio: AudioEngine;
  input: GameControls;
  bursts: ParticleBursts;
  fireballs: Fireballs;
  shockwaves: Shockwaves;
  combat: CombatView;
  weather: Weather;
  rig: CameraRig;
  ikran: IkranView;
  tree: TreeView;
  quality: QualityPicker;
  touch: TouchMode;
  getFps(): number;
}

/**
 * 給自動化實測讀取的狀態介面（window.__flight）。
 * - snapshot()／sampleCanvas() 為唯讀觀測，任何時候都可用。
 * - 布置場面用的測試輔助只有網址帶 ?debug=1 才會掛上，一般玩家不會用到；
 *   即使使用，鎖定、命中、撞擊、掉血與勝負仍由正常的遊戲迴圈判定。
 */
export function installDebugApi(d: DebugDeps): void {
  const s = d.session;
  /** 場景裡實際掛著的匯入模型：來源檔、三角形數、有沒有貼圖、目前是否看得到 */
  const importedModels = () => {
    const found: { file: string; triangles: number; textured: boolean; visible: boolean }[] = [];
    d.scene.traverse((o) => {
      if (!o.userData.source) return;
      const mesh = o as Mesh;
      let visible = true;
      o.traverseAncestors((p) => (visible &&= p.visible));
      const map = (mesh.material as { map?: { image?: unknown } }).map;
      found.push({ file: o.userData.source, triangles: mesh.geometry.index!.count / 3, textured: !!map?.image, visible: visible && o.visible });
    });
    return found;
  };
  /** 物件目前在畫面上的位置（像素，左上為原點） */
  const onScreen = (o: Object3D) => {
    const p = o.getWorldPosition(new Vector3()).project(d.camera);
    return [((p.x + 1) / 2) * window.innerWidth, ((1 - p.y) / 2) * window.innerHeight];
  };
  const api: Record<string, unknown> = {
    snapshot() {
      const f = s.flight;
      const info = d.renderer.info.render;
      return {
        phase: s.phase,
        difficulty: s.difficulty.id,
        score: s.score.score,
        combo: s.score.combo,
        bestCombo: s.score.best,
        weather: {
          id: d.weather.id,
          progress: d.weather.progress,
          rain: d.weather.look.rain,
          stars: d.weather.look.stars,
          glow: d.weather.look.glow,
          flash: d.weather.flash,
          sky: d.weather.look.zenith.getHexString(),
        },
        tailwind: { inside: s.tailwinds.inside, active: s.flight.tailwind > 0 },
        elapsed: s.elapsed,
        wave: s.wave,
        enemiesLeft: s.enemiesLeft,
        enemies: s.squad.alive.map((e) => ({
          id: e.id,
          kind: e.kind,
          hp: e.hp,
          shield: e.shield,
          damaged: e.damaged,
          position: e.position.toArray(),
          distance: e.position.distanceTo(f.position),
          attackingTree: e.attackingTree,
          charge: e.charge,
        })),
        locked: s.locked ? { id: s.locked.id, kind: s.locked.kind } : null,
        arrows: s.quiver.arrows.length,
        bolts: s.bolts.bolts.length,
        kills: s.kills,
        rams: s.rams,
        treeHp: s.treeHp,
        treeUnderAttack: s.treeUnderAttack,
        treeMood: d.tree.mood,
        shields: s.shields,
        invulnerable: s.invulnerable,
        suppliesReady: s.supplies.readyCount,
        speedKmh: f.speedKmh,
        boost: f.boostEnergy,
        boosting: f.boosting,
        position: f.position.toArray(),
        yaw: f.yaw,
        pitch: f.pitch,
        roll: f.roll,
        boundary: s.boundaryActive,
        muted: d.audio.isMuted,
        inverted: d.input.inverted,
        stick: { ...d.input.stick },
        touch: d.touch.active,
        quality: d.quality.value,
        audioState: d.audio.state,
        audioSamples: d.audio.readySamples,
        musicPlaying: d.audio.musicPlaying,
        fov: d.rig.fov,
        rendering: d.postfx.mode,
        treeAt: onScreen(d.tree.group),
        drawCalls: info.calls,
        triangles: info.triangles,
        pixelRatio: d.renderer.getPixelRatio(),
        fps: d.getFps(),
        particles: d.bursts.activeCount,
        fireballs: d.fireballs.activeCount,
        shockwaves: d.shockwaves.activeCount,
        gunshipShield: d.combat.gunshipShieldVisible,
        visibleLayers: ['rain', 'wind-lines', 'lightning-bolt', 'plant-halos', 'ikran-glows', 'tailwinds'].filter((name) => d.scene.getObjectByName(name)?.visible),
        models: importedModels(),
        rider: {
          present: !!d.ikran.root.getObjectByName('navi-rider'),
          lean: d.ikran.rider.lean,
          braidAngle: d.ikran.rider.braidAngle,
          armStretch: d.ikran.rider.armStretch,
          head: onScreen(d.ikran.root.getObjectByName('navi-rider-head')!),
        },
      };
    },
    /** 立即渲染一幀並抽樣像素，判斷畫面是否正常（非全黑、有層次） */
    sampleCanvas() {
      d.postfx.render();
      const gl = d.renderer.getContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const px = new Uint8Array(4);
      const lum: number[] = [];
      for (let gy = 1; gy < 12; gy++) {
        for (let gx = 1; gx < 16; gx++) {
          gl.readPixels(Math.floor((gx / 16) * w), Math.floor((gy / 12) * h), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          lum.push(0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2]);
        }
      }
      const mean = lum.reduce((a, b) => a + b, 0) / lum.length;
      const std = Math.sqrt(lum.reduce((a, b) => a + (b - mean) ** 2, 0) / lum.length);
      const nonBlack = lum.filter((l) => l > 8).length / lum.length;
      return { mean, std, nonBlack, samples: lum.length, width: w, height: h };
    },
  };

  if (new URLSearchParams(window.location.search).has('debug')) {
    const placePlayer = (at: Vector3, lookAt: Vector3) => {
      const f = s.flight;
      const to = lookAt.clone().sub(at).normalize();
      f.position.copy(at);
      f.yaw = yawFromDirection(to.x, to.z);
      f.pitch = Math.asin(to.y);
      f.roll = 0;
      f.knock.set(0, 0, 0);
      d.rig.snapBehind(f.position, forwardFromAngles(f.yaw, f.pitch));
    };
    const pick = (kind?: EnemyKind) => s.squad.alive.find((e) => !kind || e.kind === kind);

    // 放到某架敵機外側、面向它（聖樹會在它後方），lift 可以從上方俯看；接下來由正常迴圈判定鎖定、命中或撞擊
    api.faceEnemy = (distance = 90, kind?: EnemyKind, lift = 0) => {
      const e = pick(kind);
      if (!e) return false;
      const out = e.position.clone().sub(s.level.tree.crown).setY(0).normalize();
      for (const turn of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2]) {
        const at = e.position.clone().addScaledVector(out.clone().applyAxisAngle(new Vector3(0, 1, 0), turn), distance);
        at.y += lift;
        if (clearance(at, s.level.colliders) < 6) continue;
        // 拉高時瞄準點同步壓低，敵機才會出現在靈鳥上方、不被擋住
        placePlayer(at, e.position.clone().setY(e.position.y - lift));
        return true;
      }
      return false;
    };
    // 每架剩餘敵機都補上一支會命中的箭，走正常的擊落流程清場
    api.clearWave = () => {
      for (const e of s.squad.alive) {
        e.hp = 1;
        e.shield = 0;
        s.quiver.arrows.push({ id: -1, position: e.position.clone(), velocity: new Vector3(0, 0, -1), life: 1, target: null });
      }
      return s.enemiesLeft;
    };
    // 放到任意位置、面向任意一點：重現固定鏡位用
    api.placeAt = (at: number[], lookAt: number[]) => placePlayer(new Vector3(...at), new Vector3(...lookAt));
    api.setTreeHp = (hp: number) => (s.treeHp = Math.max(0.01, hp));
    api.setShields = (n: number) => (s.shields = Math.max(1, n));
    // 從正前方射來一顆能量彈
    api.incomingBolt = (distance = 60) => {
      const f = s.flight;
      const dir = forwardFromAngles(f.yaw, f.pitch);
      s.bolts.fire(f.position.clone().addScaledVector(dir, distance), dir.negate());
    };
    api.placeNearSupply = (index: number, distance = 30) => {
      const o = s.level.supplies[index];
      placePlayer(o.clone().add(new Vector3(0, 0, distance)), o);
    };
    // 放到第 index 條氣流的入口外，正對著流動方向
    api.placeNearStream = (index: number, distance = 30) => {
      const { curve } = s.level.tailwinds[index];
      const mouth = curve.getPointAt(0);
      placePlayer(mouth.clone().addScaledVector(curve.getTangentAt(0), -distance), mouth);
    };
    // 騎士特寫：把追尾鏡頭拉近（scale < 1），1 = 恢復
    api.setChaseDistance = (scale = 1) => (d.rig.distanceScale = Math.max(0.2, Math.min(1, scale)));
  }

  (window as unknown as { __flight: typeof api }).__flight = api;
}
