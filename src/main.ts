import './styles.css';
import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PerspectiveCamera,
  Scene,
  Timer,
  Vector3,
  WebGLRenderer,
} from 'three';
import { AudioEngine } from './audio/audioEngine';
import { installDebugApi } from './debug';
import { COMBAT, FLIGHT, PALETTE, TREE } from './game/config';
import { forwardFromAngles } from './game/flight';
import { edgeIndicator, lockText, pickThreats, SHIELD_BREAK_TEXT, waveClearText, waveStartText } from './game/guide';
import { HitStop } from './game/hitStop';
import { buildLevel } from './game/level';
import { GameSession, type BattleResult, type GameEvent } from './game/session';
import { EXPOSURE } from './game/tone';
import { Weather, weatherFor } from './game/weather';
import type { Aim } from './game/weapons';
import { DifficultyPicker } from './ui/difficultyPicker';
import { showFailure } from './ui/failure';
import { EDGE_LABEL_PX, Hud, type ThreatMarker } from './ui/hud';
import { GameControls } from './ui/input';
import { around, edgeMargin } from './ui/layout';
import { markHighRunning, pixelRatioFor, QUALITY, readDevice, recoverFromCrash, saveQuality, suggestQuality } from './ui/quality';
import { QualityPicker } from './ui/qualityPicker';
import { installTouchControls } from './ui/touchControls';
import { TouchMode } from './ui/touchMode';
import { installAir } from './world/air';
import { type GameAssets, loadGameAssets } from './world/assets';
import { createAtmosphere } from './world/atmosphere';
import { CameraRig } from './world/cameraRig';
import { createCloudSea } from './world/cloudSea';
import { createCombatView, explosionScale } from './world/combatView';
import { type Decor, loadDecor } from './world/decor';
import { createDistantRocks } from './world/distant';
import { Fireballs, ParticleBursts, Shockwaves } from './world/effects';
import { clearFocus, updateFocus } from './world/focus';
import { createIkran } from './world/ikran';
import { createIslands } from './world/islands';
import { createPostFx } from './world/postfx';
import { createSky } from './world/sky';
import { createSupplyView } from './world/supplyView';
import { createTailwindView } from './world/tailwindView';
import { createCloudTexture, createGlowTexture, createNoiseTexture, createPuffTexture } from './world/textures';
import { createTreeOfSouls } from './world/treeOfSouls';
import { createWeatherView } from './world/weatherView';

/** 素材超過這個時間還沒下載完就當成失敗，不讓玩家無限等待（毫秒） */
const LOAD_TIMEOUT = 60_000;
/** 顯示卡中斷後等瀏覽器自己恢復的時間；超過就請玩家重新載入（毫秒） */
const CONTEXT_GRACE = 4000;
/** 分出勝負後，先讓玩家看完爆炸與聖樹的反應，再跳出結算面板（秒） */
const RESULT_DELAY = { victory: 2, defeat: 1.3 } as const;

/** 高畫質的反鋸齒由後製負責；手機預設不開後製，改用繪圖環境內建的（行動顯示晶片做這件事幾乎不花力氣） */
function createRenderer(canvas: HTMLCanvasElement, antialias: boolean): WebGLRenderer | null {
  try {
    const renderer = new WebGLRenderer({ canvas, antialias, powerPreference: 'high-performance' });
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = EXPOSURE;
    return renderer;
  } catch (err) {
    console.warn('WebGL 初始化失敗', err);
    return null;
  }
}

/** 開場：先顯示遊戲說明，素材載好、場景建好才開放「開始迎戰」；任何一步失敗都換成可以重新載入的說明卡片 */
async function boot(): Promise<void> {
  const canvas = document.getElementById('scene') as HTMLCanvasElement;
  const touch = new TouchMode();
  const renderer = createRenderer(canvas, touch.active);
  if (!renderer) return showFailure('webgl-error');
  stop = () => renderer.setAnimationLoop(null);
  // 顯示卡重設或遠端桌面切換時，瀏覽器會收回繪圖環境，通常馬上歸還並由 three.js 自動重建
  let grace = 0;
  canvas.addEventListener('webglcontextlost', () => (grace = window.setTimeout(crash, CONTEXT_GRACE, new Error('顯示卡中斷後沒有恢復'))));
  canvas.addEventListener('webglcontextrestored', () => window.clearTimeout(grace));
  const picker = new DifficultyPicker();
  if (touch.active) recoverFromCrash();
  const quality = new QualityPicker(suggestQuality(readDevice(renderer.getContext(), touch.active)));
  const audio = new AudioEngine();
  audio.preload();
  const anisotropy = renderer.capabilities.getMaxAnisotropy();
  const decor = loadDecor(anisotropy);
  let assets: GameAssets;
  try {
    const timeout = new Promise<never>((_, reject) => window.setTimeout(reject, LOAD_TIMEOUT, new Error('下載逾時')));
    [assets] = await Promise.race([Promise.all([loadGameAssets(anisotropy), decor.ready]), timeout]);
  } catch (err) {
    console.warn('遊戲素材載入失敗', err);
    return showFailure('load-error');
  }
  startGame({ canvas, renderer, audio, assets, decor: decor.textures, picker, quality, touch });
  const start = document.getElementById('btn-start') as HTMLButtonElement;
  start.textContent = '開始迎戰';
  start.disabled = false;
}

/** 停止主迴圈；繪圖器建好之後才有東西可停 */
let stop = () => {};

/** 沒有預期到的錯誤：遊戲停在原地，原因留在 console 供查修，玩家看到的是可以重新載入的卡片 */
function crash(err: unknown): void {
  console.error('遊戲中斷', err);
  stop();
  // 手機多半是高畫質撐不住：重新載入時改用省電流暢，才不會一直停在同一張卡片
  if (document.documentElement.classList.contains('touch')) saveQuality('saver');
  showFailure('crash-error');
}

interface Setup {
  canvas: HTMLCanvasElement;
  renderer: WebGLRenderer;
  audio: AudioEngine;
  assets: GameAssets;
  decor: Decor;
  picker: DifficultyPicker;
  quality: QualityPicker;
  touch: TouchMode;
}

function startGame({ canvas, renderer, audio, assets, decor, picker, quality, touch }: Setup): void {
  installAir();
  // --- 場景 ---
  const scene = new Scene();
  const fog = new Fog(PALETTE.fog);
  scene.fog = fog;
  const camera = new PerspectiveCamera(68, 1, 0.5, 4200);
  camera.position.set(400, 200, 400);

  const hemi = new HemisphereLight();
  const sun = new DirectionalLight();
  const rim = new DirectionalLight();
  scene.add(hemi, sun, rim);

  const level = buildLevel();
  const session = new GameSession(level);

  const cloudTex = createCloudTexture();
  const glowTex = createGlowTexture();
  const noise = createNoiseTexture();
  const puffs = createPuffTexture();
  const sky = createSky(noise, puffs);
  const weather = new Weather();
  const skies = createWeatherView(weather, sky, { fog, hemi, sun, rim }, noise);
  const islands = createIslands(level.islands, { ...decor, detail: assets.islandRock, noise, glow: glowTex });
  const clouds = createCloudSea(level.islands, islands.falls, noise, puffs, decor.cloud);
  const distant = createDistantRocks(noise);
  const seeds = createAtmosphere(level, glowTex);
  const tree = createTreeOfSouls(level.tree, decor, noise, glowTex);
  const supplies = createSupplyView(session.supplies, glowTex);
  const tailwinds = createTailwindView(level.tailwinds);
  const ikran = createIkran(glowTex, assets.ikran);
  const bursts = new ParticleBursts(glowTex);
  const smoke = new ParticleBursts(cloudTex, 420, 'smoke');
  // 在聖樹與護盾之後畫，煙才蓋得住後面的光
  smoke.points.renderOrder = 4.5;
  smoke.points.name = 'smoke';
  const fireballs = new Fireballs();
  const shockwaves = new Shockwaves();
  const combat = createCombatView(session, level.tree, tree, bursts, smoke, glowTex, assets.gunship);
  scene.add(sky.mesh, distant, islands.group, clouds.group, seeds.points, tree.group, supplies.group, tailwinds.mesh, combat.group);
  scene.add(ikran.root, ikran.trails.mesh, ikran.glows.points, smoke.points, fireballs.mesh, shockwaves.mesh, bursts.points, skies.group);
  const postfx = createPostFx(renderer, scene, camera, QUALITY[quality.value].glow);

  const rig = new CameraRig(camera);
  const hud = new Hud();
  const hitStop = new HitStop();
  hud.showPreview();

  /** 已分出勝負、等待跳出的結算 */
  let pending: { result: BattleResult; wait: number } | null = null;
  /** 排定稍後發生的爆炸（砲艇連環殉爆）；重來時全部取消 */
  let chain: { wait: number; run: () => void }[] = [];

  // --- 操作 ---
  const startBattle = () => {
    void audio.unlock();
    input.clear();
    handleEvents(session.restart(picker.value));
  };
  const input = new GameControls(
    {
      onStart: () => {
        if (session.phase !== 'preview') return false;
        startBattle();
        return true;
      },
      onRestart: startBattle,
      onToggleMute: () => hud.setMuted(audio.toggleMute()),
    },
    canvas,
  );
  const bindButton = (id: string, fn: () => void) => {
    const btn = document.getElementById(id) as HTMLButtonElement;
    btn.addEventListener('click', () => {
      fn();
      // 按完立刻移除焦點，避免 Space（衝刺）或 Enter（射箭）又觸發這顆按鈕
      btn.blur();
    });
  };
  /**
   * 戰鬥中與剛結束時的按鈕：手指放開就算數。左手還按著搖桿的位置時，瀏覽器不會替第二根手指送出 click；
   * 只有一根手指時則會多送一次，那一次要略過。
   */
  const bindTap = (id: string, fn: () => void) => {
    const btn = document.getElementById(id) as HTMLButtonElement;
    let handled = -Infinity;
    btn.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch') return;
      const r = btn.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
      fn();
      // 切換畫質可能卡住一下，做完才開始計時，隨後的 click 才認得出是同一次
      handled = performance.now();
    });
    bindButton(id, () => handled + 600 < performance.now() && fn());
  };
  bindButton('btn-start', startBattle);
  bindTap('btn-again', startBattle);
  bindTap('btn-retry', startBattle);
  bindTap('btn-restart', startBattle);
  bindTap('btn-quality', () => quality.toggle());
  bindTap('btn-mute', () => hud.setMuted(audio.toggleMute()));
  bindTap('btn-invert', () => {
    input.inverted = !input.inverted;
    hud.setInverted(input.inverted);
  });

  installTouchControls(input);

  // --- 事件 → 視覺／音效／HUD 回饋 ---
  const gold = new Color(PALETTE.duskGold);
  const petal = new Color('#e08fc8');
  const cyan = new Color(PALETTE.bioCyan);
  const moss = new Color(PALETTE.mossGreen);
  const ember = new Color('#ff7a2e');
  const red = new Color('#ff3a28');
  const soot = new Color('#4a424e');
  const shard = new Color('#ffc4a8');
  const forward = new Vector3();

  const explode = (position: Vector3, scale: number) => {
    fireballs.explode(position, 4.6 * scale, Math.round(7 + 6 * scale));
    bursts.spawn(position, { count: Math.round(44 * scale), color: ember, speed: 34 * scale, life: 1.1, size: 3.2 });
    bursts.spawn(position, { count: Math.round(22 * scale), color: gold, speed: 52 * scale, life: 0.7, size: 2 });
    audio.explosion(scale);
  };

  /** 砲艇墜毀：主爆炸之後，機身各處接連殉爆，每一下都推出一圈衝擊波 */
  const destroyGunship = (position: Vector3) => {
    explode(position, explosionScale('boss'));
    shockwaves.spawn(position, 42, ember, 0.7);
    rig.addShake(2.4);
    rig.kickFov(9);
    const blasts = [
      { wait: 0.2, at: new Vector3(9, 3, -4), size: 1, wave: 24, tint: gold },
      { wait: 0.42, at: new Vector3(-10, -2, 5), size: 1.2, wave: 28, tint: red },
      { wait: 0.72, at: new Vector3(2, 5, 9), size: 1.6, wave: 52, tint: gold },
    ];
    for (const b of blasts) {
      const at = b.at.add(position);
      chain.push({
        wait: b.wait,
        run: () => {
          explode(at, b.size);
          shockwaves.spawn(at, b.wave, b.tint, 0.7);
          smoke.spawn(at, { count: 14, color: soot, speed: 13, life: 2.4, size: 22 });
          rig.addShake(1.5);
        },
      });
    }
  };

  function handleEvents(events: GameEvent[]): void {
    for (const e of events) {
      switch (e.type) {
        case 'start':
        case 'restart':
          pending = null;
          chain = [];
          wind = 0;
          weather.reset();
          audio.restart();
          hitStop.clear();
          bursts.clear();
          fireballs.clear();
          smoke.clear();
          shockwaves.clear();
          combat.reset();
          tree.setMood('alive');
          clearFocus();
          ikran.root.visible = true;
          hud.showFlying(session.difficulty);
          forwardFromAngles(session.flight.yaw, 0, forward);
          rig.snapBehind(session.flight.position, forward);
          break;
        case 'waveStart':
          hud.toast(waveStartText(e.wave, e.count, session.squad.alive.some((x) => x.kind === 'boss')), 1500, 'warn');
          break;
        case 'waveClear':
          hud.toast(waveClearText(e.wave), COMBAT.intermission * 1000);
          audio.waveClear(e.wave);
          break;
        case 'lock':
          audio.lock();
          break;
        case 'arrow':
          audio.arrow();
          bursts.spawn(e.position, { count: 6, color: cyan, speed: 9, life: 0.3, size: 1.6, inherit: session.flight.velocity });
          break;
        case 'spark':
          bursts.spawn(e.position, { count: 10, color: cyan, speed: 12, life: 0.4, size: 1.6 });
          break;
        case 'enemyHit':
          if (e.shielded) {
            // 打在護罩上：紅色火花與護罩漣漪，看得出還沒傷到機身
            combat.hitGunshipShield(e.position);
            bursts.spawn(e.position, { count: 30, color: red, speed: 22, life: 0.55, size: 2.4 });
            audio.shieldBlock();
          } else {
            bursts.spawn(e.position, { count: 34, color: gold, speed: 24, life: 0.6, size: 2.6 });
            bursts.spawn(e.position, { count: 14, color: cyan, speed: 14, life: 0.5, size: 2 });
          }
          if (e.by === 'ram') {
            fireballs.explode(e.position, 4, 10);
            impact(0.09, 2.2);
          } else if (!e.shielded) {
            audio.hit();
          }
          break;
        case 'shieldBreak':
          combat.hitGunshipShield(session.flight.position);
          bursts.spawn(e.position, { count: 70, color: red, speed: 58, life: 0.6, size: 3 });
          bursts.spawn(e.position, { count: 36, color: shard, speed: 80, life: 0.45, size: 2 });
          shockwaves.spawn(e.position, 30, red, 0.35);
          audio.shieldBreak();
          impact(0.1, 2.4);
          rig.kickFov(8);
          hud.toast(SHIELD_BREAK_TEXT, 1900, 'warn');
          break;
        case 'enemyDown':
          if (e.kind === 'boss') {
            destroyGunship(e.position);
          } else {
            explode(e.position, explosionScale(e.kind));
            shockwaves.spawn(e.position, 22, ember, 0.45);
          }
          if (e.by === 'ram') {
            impact(0.08, 1.8);
            rig.kickFov(12);
          }
          if (e.combo >= 2) audio.combo(e.combo);
          break;
        case 'tailwind':
          rig.kickFov(13);
          audio.tailwind();
          audio.flap(1);
          hud.toast('順風加速！', 900, 'minor');
          break;
        case 'boltCharge':
          audio.boltWarning();
          break;
        case 'boltFired':
          audio.bolt();
          break;
        case 'playerHit':
          bursts.spawn(e.position, { count: 40, color: red, speed: 20, life: 0.7, size: 2.8 });
          rig.addShake(2);
          audio.shieldHit();
          break;
        case 'treeHit':
          tree.flash();
          audio.treeAlarm(e.hp <= TREE.lowHp);
          break;
        case 'supply':
          bursts.spawn(e.position, { count: 30, color: cyan, speed: 15, life: 0.8, size: 2 });
          audio.orb({ energy: 0, tree: 2, shield: 4 }[e.restored]);
          hud.toast({ energy: '衝刺能量補充', tree: '聖樹回復 5%', shield: '護盾恢復 1 格' }[e.restored], 900, 'minor');
          break;
        case 'bump':
          rig.addShake(0.9);
          audio.collision();
          break;
        case 'collision':
          rig.addShake(1.2);
          audio.collision();
          bursts.spawn(e.position, { count: 18, color: moss, speed: 10, life: 0.7, size: 1.6 });
          break;
        case 'boundary':
          if (e.active && session.phase === 'flying') hud.toast('超出航域，正在引導回航', 1600, 'warn');
          break;
        case 'finish':
          hud.clearMarkers();
          pending = { result: e.result, wait: RESULT_DELAY[e.result.outcome] };
          if (e.result.outcome === 'victory') {
            hud.toast('敵軍全數擊退！', RESULT_DELAY.victory * 1000);
            tree.setMood('bloom');
            chain.push({
              wait: 1.1,
              run: () => {
                bursts.spawn(level.tree.crown, { count: 90, color: cyan, speed: 44, life: 2.8, size: 2.6 });
                bursts.spawn(level.tree.crown, { count: 120, color: petal, speed: 34, life: 3.2, size: 3 });
              },
            });
            audio.victory();
          } else {
            hud.toast(e.result.cause === 'tree' ? '聖樹倒下了⋯' : '護盾耗盡！', RESULT_DELAY.defeat * 1000, 'warn');
            if (e.result.cause === 'tree') tree.setMood('fallen');
            else explode(session.flight.position, 0.8);
            audio.defeat();
          }
          break;
      }
    }
  }

  /** 衝刺撞擊：短暫頓幀、鏡頭震動、重擊聲 */
  function impact(freeze: number, shake: number): void {
    hitStop.trigger(freeze);
    rig.addShake(shake);
    audio.ram();
  }

  // --- 尺寸與畫質 ---
  const resize = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setPixelRatio(pixelRatioFor(quality.value, window.devicePixelRatio || 1, w, h));
    renderer.setSize(w, h, false);
    postfx.setSize(w, h, renderer.getPixelRatio());
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  touch.onChange = () => window.dispatchEvent(new Event('resize'));
  const applyQuality = () => {
    const look = QUALITY[quality.value];
    postfx.setGlow(look.glow);
    clouds.setDetail(look.density, look.cloudSteps);
    skies.setDetail(look.density, look.glow);
    seeds.setDensity(look.density);
    bursts.density = smoke.density = look.density;
    resize();
    // 兩種輸出方式用的著色器不同，換檔時先編譯好，開打後才不會頓一下
    postfx.warmUp();
  };
  quality.onChange = () => {
    // 先留記號再切換：切換的當下就當掉，下次也認得出來
    watchHigh();
    applyQuality();
  };
  const watchHigh = () => touch.active && markHighRunning(quality.value === 'high' && document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', watchHigh);
  window.addEventListener('pageshow', watchHigh);
  window.addEventListener('pagehide', () => markHighRunning(false));
  watchHigh();
  applyQuality();
  // 第一幀鏡頭就定位：電腦較慢時才不會有好幾秒聖樹被開場面板擋住
  rig.updatePreview(0, Infinity);

  // --- 準心、鎖定框與畫面外敵機箭頭 ---
  const view = new Vector3();
  const riderAt = new Vector3();
  const updateMarkers = () => {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    const margin = edgeMargin(w, h, touch.active);
    const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
    const player = session.flight.position;
    camera.updateMatrixWorld();
    hud.setReticle((Math.tan(COMBAT.lockAngle) / tanHalf) * (h / 2), !!session.locked);

    const offScreen: (ThreatMarker & { distance: number })[] = [];
    let lock: Parameters<Hud['setLock']>[0] = null;
    // 騎士從鞍面到頭頂約 2.6 公尺，換算成畫面上的矩形
    ikran.rider.root.getWorldPosition(riderAt).applyMatrix4(camera.matrixWorldInverse);
    const perMetre = h / 2 / (Math.max(1, -riderAt.z) * tanHalf);
    const rider = around(w / 2 + riderAt.x * perMetre, h / 2 - (riderAt.y + 0.8) * perMetre, 2 * perMetre, 3 * perMetre);
    for (const e of session.squad.alive) {
      const distance = e.position.distanceTo(player);
      view.copy(e.position).applyMatrix4(camera.matrixWorldInverse);
      if (e === session.locked) {
        const depth = Math.max(1, -view.z);
        lock = {
          x: (view.x / (depth * tanHalf * camera.aspect) + 1) * (w / 2),
          y: (1 - view.y / (depth * tanHalf)) * (h / 2),
          size: Math.min(180, Math.max(44, ((e.spec.radius * 2.9) / (depth * tanHalf)) * (h / 2))),
          label: lockText(e.spec.label, e.shield, distance),
          rider,
        };
      }
      const indicator = edgeIndicator(view, tanHalf, camera.aspect, margin.x / (w / 2), margin.y / (h / 2));
      if (indicator.onScreen) continue;
      const attackingTree = e.attackingTree;
      offScreen.push({ indicator, distance, attackingTree, label: `${attackingTree ? '攻擊聖樹・' : ''}${Math.round(distance)} 公尺` });
    }
    hud.setLock(lock);
    const overlaps = (a: ThreatMarker, b: ThreatMarker) =>
      Math.abs(a.indicator.x - b.indicator.x) * (w / 2) < EDGE_LABEL_PX.width && Math.abs(a.indicator.y - b.indicator.y) * (h / 2) < EDGE_LABEL_PX.height;
    hud.setThreats(pickThreats(offScreen, overlaps), w, h);
  };

  // --- 主迴圈 ---
  const timer = new Timer();
  timer.connect(document);
  let time = 0;
  let wasBoosting = false;
  /** 順風的視覺強度 0～1，進出氣流時平滑變化 */
  let wind = 0;
  const still = new Vector3();
  let fps = 60;
  const previewPos = new Vector3();
  const previewTan = new Vector3();
  const aim: Aim = { origin: new Vector3(), direction: new Vector3() };
  const speedRange = FLIGHT.burstMaxSpeed - FLIGHT.cruiseSpeed;

  const frame = (timestamp: number) => {
    timer.update(timestamp);
    // 第一幀 rAF 時間戳可能早於 Timer 建立時間，delta 會是負的，必須夾在 0 以上
    const real = Math.max(0, Math.min(timer.getDelta(), 0.1));
    // 繪圖環境中斷時畫面是黑的，戰鬥先停住，恢復後從原地繼續
    if (renderer.getContext().isContextLost()) return;
    if (real > 0) fps += (1 / real - fps) * 0.05;
    const dt = hitStop.apply(real);
    time += dt;
    const pr = renderer.getPixelRatio();
    const { ambience } = skies;

    if (session.phase === 'preview') {
      // 預覽：靈鳥繞著聖樹緩慢滑翔，鏡頭也環繞聖樹
      const u = (((time * 0.012) % 1) + 1) % 1;
      level.route.getPointAt(u, previewPos);
      level.route.getTangentAt(u, previewTan);
      ikran.root.position.copy(previewPos);
      ikran.root.rotation.set(Math.asin(previewTan.y), Math.atan2(-previewTan.x, -previewTan.z), Math.sin(time * 0.5) * 0.25);
      ikran.animate(dt, 0.35, Math.asin(previewTan.y), 0, { speedT: 0.2, bio: ambience.bio, pixelRatio: pr });
      rig.updatePreview(time, dt);
    } else {
      // 瞄準射線 = 畫面正中央：準心圈看到什麼就鎖定什麼
      camera.getWorldPosition(aim.origin);
      camera.getWorldDirection(aim.direction);
      handleEvents(session.update(dt, input.read(), aim));
      const f = session.flight;
      if (f.boosting && !wasBoosting) audio.flap(1);
      wasBoosting = f.boosting;

      ikran.root.position.copy(f.position);
      ikran.root.rotation.set(f.pitch, f.yaw, f.roll);
      const speedT = Math.max(0, Math.min(1, (f.speed - FLIGHT.cruiseSpeed) / speedRange));
      ikran.animate(dt, f.flapIntensity, f.pitch, f.roll, { speedT, boosting: f.boosting || f.tailwind > 0, bio: ambience.bio, pixelRatio: pr });
      if (ikran.downstroke && f.flapIntensity > 0.55 && session.phase === 'flying') audio.flap(f.flapIntensity * 0.8);

      forwardFromAngles(f.yaw, f.pitch, forward);
      rig.updateChase(dt, f.position, forward, f.speed, f.roll, level.colliders);
      audio.update(f.speedKmh, weather.look.rain);

      if (session.phase === 'flying') updateMarkers();
      // 中彈後閃爍無敵：靈鳥明滅，看得出這段時間不會再受傷
      ikran.root.visible = session.hitInvulnerable <= 0 || Math.floor(time * 14) % 2 === 0;
      if (!ikran.root.visible) ikran.glows.points.visible = false;

      hud.update({
        speedKmh: f.speedKmh,
        elapsed: session.elapsed,
        boost: f.boostEnergy,
        boostLocked: f.boostLocked,
        wave: session.wave,
        enemiesLeft: session.enemiesLeft,
        treeHp: session.treeHp,
        treeUnderAttack: session.treeUnderAttack,
        shields: session.shields,
        score: session.score.score,
        combo: session.score.combo,
        comboLeft: session.score.comboLeft,
        damage: Math.max(0, session.hitInvulnerable - COMBAT.hitInvulnerability + 0.6) / 0.6,
        boundary: session.boundaryActive && session.phase === 'flying',
      });

      if (pending) {
        pending.wait -= real;
        if (pending.wait <= 0) {
          hud.showResult(pending.result);
          pending = null;
        }
      }
    }

    for (const c of chain) {
      c.wait -= dt;
      if (c.wait <= 0) c.run();
    }
    chain = chain.filter((c) => c.wait > 0);

    if (weather.update(dt, weatherFor(session.phase, session.wave)).thunder) audio.thunder();
    const riding = session.phase === 'flying' && session.flight.tailwind > 0;
    wind += ((riding ? 1 : 0) - wind) * (1 - Math.exp(-(riding ? 10 : 2.5) * dt));
    skies.update({ time, dt, camera, viewer: session.phase === 'preview' ? still : session.flight.velocity, wind });
    combat.update({ time, dt, pixelRatio: pr });
    tree.update({ time, dt, health: session.treeHp / TREE.maxHp, pixelRatio: pr, ambience, camera: camera.position });
    // 正在對付的敵機和聖樹重疊時，背景的樹光讓位；沒有鎖定時以在場的砲艇為準
    const quarry = session.phase === 'flying' ? (session.locked ?? session.squad.alive.find((e) => e.kind === 'boss')) : null;
    updateFocus(quarry ? { position: quarry.position, radius: quarry.spec.radius } : null, camera, canvas.width, canvas.height, real);
    supplies.update(time, dt, pr);
    tailwinds.update(time, dt, session.phase === 'flying' ? session.tailwinds.inside : -1, ambience);
    islands.update(time, camera, ambience);
    clouds.update(camera.position);
    seeds.update(time, pr, ambience);
    bursts.update(dt, pr);
    smoke.update(dt, pr);
    fireballs.update(dt);
    shockwaves.update(dt);

    postfx.apply(weather.look);
    postfx.render();
  };
  let drawn = -Infinity;
  renderer.setAnimationLoop((timestamp) => {
    if (timestamp - drawn < QUALITY[quality.value].minFrameGap) return;
    drawn = timestamp;
    try {
      frame(timestamp);
    } catch (err) {
      crash(err);
    }
  });

  installDebugApi({
    renderer,
    scene,
    camera,
    postfx,
    session,
    audio,
    input,
    bursts,
    fireballs,
    shockwaves,
    combat,
    weather,
    rig,
    ikran,
    tree,
    quality,
    touch,
    getFps: () => fps,
  });
}

boot().catch(crash);
