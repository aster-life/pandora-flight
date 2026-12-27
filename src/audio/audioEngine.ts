import { BGM_LOOP, SampleBank, type SampleName } from './samples';

/**
 * 動態音效引擎：配樂、振翅、射箭、爆炸、勝利用實體音檔（見 samples.ts），
 * 其餘短促提示音用 Web Audio API 即時合成；音檔不能用時，同一個音效也退回合成版。
 * 必須在使用者手勢（點「開始迎戰」）中呼叫 unlock() 才會建立 AudioContext。
 */

/** 配樂音量：襯底但不蓋過風聲與提示音 */
const BGM_GAIN = 0.4;
/** 雨聲音量：聽得出在下雨，但蓋不過提示音 */
const RAIN_GAIN = 0.085;

/** D 大調五聲音階（半音） */
export const PENTATONIC = [0, 2, 4, 7, 9] as const;
const ORB_BASE_HZ = 587.33; // D5

/** 軟性限幅：0.7 以內原樣輸出，超過就平滑壓住、永遠小於 1，多架同時爆炸也不會破音 */
const KNEE = 0.7;
const HEADROOM = 0.27;
export function softLimit(x: number): number {
  const a = Math.abs(x);
  return a <= KNEE ? x : Math.sign(x) * (KNEE + HEADROOM * Math.tanh((a - KNEE) / HEADROOM));
}
/** WaveShaper 的輸入只看 ±1，先縮小這個倍數再查表 */
const LIMIT_RANGE = 4;

/** 音階步進 → 頻率，五聲音階逐級遞升，最多兩個八度 */
export function orbFrequency(step: number): number {
  const s = Math.max(0, Math.min(step, PENTATONIC.length * 2));
  const octave = Math.floor(s / PENTATONIC.length);
  const semis = PENTATONIC[s % PENTATONIC.length] + 12 * octave;
  return ORB_BASE_HZ * Math.pow(2, semis / 12);
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private duck!: GainNode;
  private sfx!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private rainGain!: GainNode;
  private noise!: AudioBuffer;
  private bgmGain!: GainNode;
  private bgm: AudioBufferSourceNode | null = null;
  private fanfare: AudioBufferSourceNode | null = null;
  private readonly samples = new SampleBank();
  private muted = false;
  private readonly lastPlayed = new Map<string, number>();

  get isMuted(): boolean {
    return this.muted;
  }

  get state(): AudioContextState | 'locked' {
    return this.ctx ? this.ctx.state : 'locked';
  }

  /** 已解碼、可以播放的音檔 */
  get readySamples(): SampleName[] {
    return this.samples.ready;
  }

  /** 配樂是否正在循環播放 */
  get musicPlaying(): boolean {
    return !!this.bgm;
  }

  /** 開場就先下載音檔，按下開始時才不必等 */
  preload(): void {
    this.samples.preload();
  }

  /** 在使用者手勢內呼叫；重複呼叫安全。 */
  async unlock(): Promise<void> {
    if (!this.ctx) {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.build(this.ctx);
    }
    // iPhone 被來電或鎖定畫面打斷時狀態是 interrupted，一樣要重新啟動
    if (this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {
        /* 瀏覽器拒絕時保持靜音，不影響遊戲 */
      }
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(muted ? 0 : 0.85, this.ctx.currentTime, 0.05);
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  private build(ctx: AudioContext): void {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 4;
    // 壓縮器來不及擋住爆炸的瞬間峰值，最後再過一道軟性限幅
    const scale = ctx.createGain();
    scale.gain.value = 1 / LIMIT_RANGE;
    const limiter = ctx.createWaveShaper();
    const size = 4097;
    limiter.curve = Float32Array.from({ length: size }, (_, i) => softLimit(((i / (size - 1)) * 2 - 1) * LIMIT_RANGE));
    compressor.connect(scale).connect(limiter).connect(ctx.destination);

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.85;
    this.master.connect(compressor);

    // ducking 只壓背景（風聲＋環境墊音），音效不受影響
    this.duck = ctx.createGain();
    this.duck.connect(this.master);
    this.sfx = ctx.createGain();
    this.sfx.gain.value = 0.9;
    this.sfx.connect(this.master);

    // 白噪音緩衝（風聲、振翅、撞擊共用）
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

    // 風聲：噪音 → 帶通 → 音量，隨速度改變
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 500;
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.05;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.duck);
    wind.start();

    // 雨聲：同一段噪音濾成沙沙的高頻，平時音量為 0
    const rain = ctx.createBufferSource();
    rain.buffer = this.noise;
    rain.loop = true;
    rain.playbackRate.value = 0.83;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 2600;
    rainFilter.Q.value = 0.45;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rain.connect(rainFilter).connect(this.rainGain).connect(this.duck);
    rain.start();

    // 配樂跟風聲一起走 duck，爆炸與警報時會讓出空間
    this.bgmGain = ctx.createGain();
    this.bgmGain.gain.value = 0;
    this.bgmGain.connect(this.duck);
    void this.samples.decode(ctx, (name, ok) => {
      if (name !== 'bgm') return;
      if (ok) this.startMusic(ctx);
      else this.buildAmbientPad(ctx);
    });

    // 切到別的分頁時遊戲會停住，音樂也要跟著停
    document.addEventListener('visibilitychange', () => {
      void (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => undefined);
    });
    // 手機切回來時，瀏覽器可能要等玩家再碰一下畫面才准發聲
    window.addEventListener('pointerup', () => void this.unlock());
  }

  private startMusic(ctx: AudioContext): void {
    const src = ctx.createBufferSource();
    src.buffer = this.samples.get('bgm')!;
    src.loop = true;
    src.loopStart = BGM_LOOP.start;
    src.loopEnd = BGM_LOOP.end;
    src.connect(this.bgmGain);
    src.start(ctx.currentTime, BGM_LOOP.start);
    this.bgmGain.gain.setTargetAtTime(BGM_GAIN, ctx.currentTime, 0.4);
    this.bgm = src;
  }

  /** 播放一次音檔；還沒載好或載入失敗時回傳 null，由呼叫端改用合成音 */
  private play(name: SampleName, gain: number, rate = 1): AudioBufferSourceNode | null {
    const buffer = this.samples.get(name);
    if (!this.ctx || !buffer) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(this.sfx);
    src.start();
    return src;
  }

  /** 配樂音檔不能用時的替代：柔和的合成墊音，Dmaj9 和弦、慢速濾波器呼吸 */
  private buildAmbientPad(ctx: AudioContext): void {
    const pad = ctx.createGain();
    pad.gain.value = 0.055;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    filter.Q.value = 0.5;
    filter.connect(pad).connect(this.duck);

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.06;
    const lfoAmt = ctx.createGain();
    lfoAmt.gain.value = 450;
    lfo.connect(lfoAmt).connect(filter.frequency);
    lfo.start();

    const notes = [146.83, 220.0, 329.63, 369.99, 440.0]; // D3 A3 E4 F#4 A4
    notes.forEach((f, i) => {
      for (const detune of [-7, 7]) {
        const osc = ctx.createOscillator();
        osc.type = i < 2 ? 'sawtooth' : 'triangle';
        osc.frequency.value = f;
        osc.detune.value = detune;
        const g = ctx.createGain();
        g.gain.value = i < 2 ? 0.25 : 0.35;
        osc.connect(g).connect(filter);
        osc.start();
      }
    });
  }

  /** 每幀呼叫：風聲音量與濾波頻率跟著速度變化；rain：雨勢 0～1 */
  update(speedKmh: number, rain = 0): void {
    if (!this.ctx) return;
    const t = Math.max(0, Math.min(1, (speedKmh - 60) / 320));
    const now = this.ctx.currentTime;
    this.windGain.gain.setTargetAtTime(0.03 + 0.32 * t * t + 0.04 * t, now, 0.1);
    this.windFilter.frequency.setTargetAtTime(320 + 1700 * t, now, 0.1);
    this.rainGain.gain.setTargetAtTime(RAIN_GAIN * rain, now, 0.2);
  }

  /** 低頻振翅聲（衝刺／爬升時觸發） */
  flap(intensity: number): void {
    const ctx = this.ctx;
    if (!ctx || intensity < 0.05) return;
    const now = ctx.currentTime;
    const v = Math.min(1, intensity);
    // 每一下音高略有不同，連續拍翅才不會像機關槍
    if (this.play('flap', 0.75 * v, 0.9 + Math.random() * 0.2)) return;

    const thump = ctx.createOscillator();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(95, now);
    thump.frequency.exponentialRampToValueAtTime(42, now + 0.22);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, now);
    tg.gain.exponentialRampToValueAtTime(0.5 * v, now + 0.02);
    tg.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    thump.connect(tg).connect(this.sfx);
    thump.start(now);
    thump.stop(now + 0.3);

    const whoosh = ctx.createBufferSource();
    whoosh.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(700, now);
    lp.frequency.exponentialRampToValueAtTime(180, now + 0.25);
    const wg = ctx.createGain();
    wg.gain.setValueAtTime(0.0001, now);
    wg.gain.exponentialRampToValueAtTime(0.28 * v, now + 0.03);
    wg.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    whoosh.connect(lp).connect(wg).connect(this.sfx);
    whoosh.start(now, Math.random());
    whoosh.stop(now + 0.32);
  }

  /** 單顆振盪器音：頻率可滑動，指數起音與衰減 */
  private tone(at: number, o: { type: OscillatorType; from: number; to?: number; peak: number; attack?: number; decay: number }): void {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = o.type;
    osc.frequency.setValueAtTime(o.from, at);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, at + o.decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(o.peak, at + (o.attack ?? 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, at + o.decay);
    osc.connect(g).connect(this.sfx);
    osc.start(at);
    osc.stop(at + o.decay + 0.05);
  }

  /** 一段濾波噪音：濾波頻率可滑動 */
  private burst(at: number, o: { type: BiquadFilterType; from: number; to?: number; q?: number; peak: number; attack?: number; decay: number }): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.type;
    f.Q.value = o.q ?? 0.8;
    f.frequency.setValueAtTime(o.from, at);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, at + o.decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(o.peak, at + (o.attack ?? 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, at + o.decay);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(at, Math.random());
    src.stop(at + o.decay + 0.05);
  }

  /** 同類音效的最短間隔，避免連續觸發疊成噪音 */
  private throttled(key: string, seconds: number): boolean {
    const now = this.ctx!.currentTime;
    if (now - (this.lastPlayed.get(key) ?? -99) < seconds) return true;
    this.lastPlayed.set(key, now);
    return false;
  }

  /** 短暫壓低背景音，讓重要音效突出 */
  private duckFor(seconds: number, depth: number): void {
    const now = this.ctx!.currentTime;
    this.duck.gain.cancelScheduledValues(now);
    this.duck.gain.setTargetAtTime(depth, now, 0.03);
    this.duck.gain.setTargetAtTime(1, now + seconds, 0.35);
  }

  /** 和弦琶音 */
  private chord(root: number, ratios: readonly number[], gap: number, peak: number, decay: number): void {
    const now = this.ctx!.currentTime;
    ratios.forEach((ratio, i) => this.tone(now + i * gap, { type: i % 2 ? 'sine' : 'triangle', from: root * ratio, peak, attack: 0.02, decay }));
  }

  /** 鎖定敵機：兩聲短促上揚的提示 */
  lock(): void {
    if (!this.ctx || this.throttled('lock', 0.18)) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'square', from: 1320, peak: 0.05, decay: 0.07 });
    this.tone(now + 0.08, { type: 'square', from: 1760, peak: 0.06, decay: 0.1 });
  }

  /** 射出能量箭：弓弦彈響＋破空聲 */
  arrow(): void {
    if (!this.ctx || this.play('arrow', 0.55, 0.96 + Math.random() * 0.08)) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'triangle', from: 420, to: 140, peak: 0.2, decay: 0.12 });
    this.tone(now, { type: 'sine', from: 1900, to: 700, peak: 0.07, decay: 0.2 });
    this.burst(now, { type: 'bandpass', from: 3400, to: 900, q: 1.1, peak: 0.22, decay: 0.24 });
  }

  /** 命中但沒擊毀：金屬撞擊聲 */
  hit(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'square', from: 520, to: 180, peak: 0.12, decay: 0.12 });
    this.burst(now, { type: 'highpass', from: 2600, peak: 0.16, decay: 0.12 });
  }

  /** 爆炸轟鳴；scale 越大越低沉、越長（砲艇約 2） */
  explosion(scale = 1): void {
    if (!this.ctx) return;
    this.duckFor(0.35 * scale, 0.45);
    if (this.play('explosion', Math.min(1.1, 0.7 + 0.2 * scale), Math.pow(scale, -0.4))) return;
    const now = this.ctx.currentTime;
    const decay = 0.7 + 0.55 * scale;
    this.tone(now, { type: 'sine', from: 120 / Math.sqrt(scale), to: 28, peak: 0.75, decay });
    this.burst(now, { type: 'lowpass', from: 2200, to: 90, peak: 0.7, decay });
    this.burst(now + 0.05, { type: 'bandpass', from: 700, to: 160, q: 0.6, peak: 0.3, decay: decay * 1.3 });
  }

  /** 衝刺撞擊：沉重的一擊 */
  ram(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'sine', from: 170, to: 34, peak: 0.9, decay: 0.38 });
    this.tone(now, { type: 'square', from: 90, to: 40, peak: 0.16, decay: 0.2 });
    this.burst(now, { type: 'lowpass', from: 1500, to: 200, peak: 0.6, decay: 0.3 });
  }

  /** 遠方雷聲：一聲悶響接著長長的低頻滾動 */
  thunder(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'sine', from: 74, to: 27, peak: 0.42, attack: 0.06, decay: 1.7 });
    this.burst(now, { type: 'lowpass', from: 420, to: 60, peak: 0.55, attack: 0.09, decay: 1.5 });
    // 滾動：幾段前後錯開的低頻噪音，一段比一段輕
    for (let i = 0; i < 4; i++) {
      this.burst(now + 0.35 + i * 0.42 + Math.random() * 0.15, { type: 'lowpass', from: 190 - i * 22, to: 48, peak: 0.34 - i * 0.06, attack: 0.2, decay: 1.3 });
    }
  }

  /** 飛進順風氣流：由低往高的呼嘯聲 */
  tailwind(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.burst(now, { type: 'bandpass', from: 320, to: 3400, q: 1.6, peak: 0.55, attack: 0.28, decay: 1.25 });
    this.burst(now + 0.12, { type: 'highpass', from: 2200, to: 5200, peak: 0.1, attack: 0.3, decay: 1.1 });
    this.tone(now, { type: 'sine', from: 220, to: 660, peak: 0.09, attack: 0.18, decay: 0.8 });
  }

  /** 砲艇護罩擋下攻擊：帶電的悶響 */
  shieldBlock(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'sawtooth', from: 210, to: 95, peak: 0.13, decay: 0.24 });
    this.tone(now, { type: 'sine', from: 960, to: 640, peak: 0.1, decay: 0.3 });
  }

  /** 砲艇護罩破碎：重擊，接著一片玻璃碎裂般往下掉的高音 */
  shieldBreak(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.duckFor(0.9, 0.3);
    this.tone(now, { type: 'sine', from: 210, to: 38, peak: 0.7, decay: 0.6 });
    this.burst(now, { type: 'highpass', from: 5200, to: 1400, peak: 0.4, decay: 0.75 });
    for (let i = 0; i < 9; i++) {
      const f = 3300 * Math.pow(0.84, i) * (0.94 + Math.random() * 0.12);
      this.tone(now + 0.02 + i * 0.045, { type: 'triangle', from: f, to: f * 0.8, peak: 0.1, decay: 0.32 });
    }
  }

  /** 連段：n 越高音越高的兩聲提示 */
  combo(n: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tone(now + 0.06, { type: 'triangle', from: orbFrequency(n - 1), peak: 0.16, decay: 0.22 });
    this.tone(now + 0.15, { type: 'triangle', from: orbFrequency(n + 1), peak: 0.18, decay: 0.42 });
  }

  /** 敵機瞄準玩家的預警 */
  boltWarning(): void {
    if (!this.ctx || this.throttled('warning', 0.4)) return;
    this.tone(this.ctx.currentTime, { type: 'sawtooth', from: 260, to: 620, peak: 0.055, attack: 0.3, decay: 0.75 });
  }

  /** 敵方能量彈發射 */
  bolt(): void {
    if (!this.ctx || this.throttled('bolt', 0.05)) return;
    this.tone(this.ctx.currentTime, { type: 'sawtooth', from: 880, to: 160, peak: 0.12, decay: 0.26 });
  }

  /** 聖樹受攻擊：雙音警報，持續受擊時每 1.6 秒響一次 */
  treeAlarm(urgent = false): void {
    if (!this.ctx || this.throttled('alarm', urgent ? 1 : 1.6)) return;
    const now = this.ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      this.tone(now + i * 0.24, { type: 'triangle', from: urgent ? 740 : 620, peak: 0.13, attack: 0.02, decay: 0.2 });
      this.tone(now + i * 0.24 + 0.11, { type: 'triangle', from: urgent ? 554 : 465, peak: 0.13, attack: 0.02, decay: 0.2 });
    }
    this.duckFor(0.5, 0.5);
  }

  /** 玩家護盾被打中 */
  shieldHit(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.tone(now, { type: 'sawtooth', from: 340, to: 70, peak: 0.26, decay: 0.42 });
    this.tone(now, { type: 'sine', from: 1400, to: 380, peak: 0.12, decay: 0.3 });
    this.burst(now, { type: 'bandpass', from: 1800, to: 300, peak: 0.4, decay: 0.35 });
    this.duckFor(0.35, 0.5);
  }

  /** 擊退一波：上行和弦，每一波升一個全音 */
  waveClear(wave: number): void {
    if (!this.ctx) return;
    this.chord(293.66 * Math.pow(2, (wave * 2) / 12), [1, 1.25, 1.5, 2, 2.5], 0.07, 0.15, 1.4);
    this.duckFor(0.7, 0.35);
  }

  /** 重新開局：上一局的勝利號角不能留到下一局 */
  restart(): void {
    if (!this.ctx) return;
    this.fanfare?.stop();
    this.fanfare = null;
    this.duckFor(0, 1);
  }

  /** 勝利號角；合成版是三段和弦推到高點，尾端拖一片明亮長音 */
  victory(): void {
    if (!this.ctx) return;
    this.fanfare = this.play('victory', 0.9);
    if (this.fanfare) {
      this.duckFor(4.5, 0.1);
      return;
    }
    const now = this.ctx.currentTime;
    [
      [293.66, 0],
      [392, 0.42],
      [440, 0.84],
      [587.33, 1.26],
    ].forEach(([root, at], i) => {
      for (const ratio of [1, 1.25, 1.5, 2]) {
        this.tone(now + at, { type: i === 3 ? 'triangle' : 'sine', from: root * ratio, peak: i === 3 ? 0.15 : 0.1, attack: 0.03, decay: i === 3 ? 3.4 : 0.9 });
      }
    });
    this.burst(now + 1.2, { type: 'bandpass', from: 500, to: 5200, q: 1.3, peak: 0.2, attack: 0.5, decay: 2 });
    this.duckFor(2.6, 0.3);
  }

  /** 落敗：低沉下行 */
  defeat(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [293.66, 246.94, 207.65, 146.83].forEach((f, i) => {
      this.tone(now + i * 0.32, { type: 'triangle', from: f, to: f * 0.97, peak: 0.18, attack: 0.04, decay: i === 3 ? 2.4 : 0.8 });
      this.tone(now + i * 0.32, { type: 'sine', from: f / 2, peak: 0.16, attack: 0.04, decay: i === 3 ? 2.4 : 0.8 });
    });
    this.duckFor(2, 0.4);
  }

  /** 吃到補給：五聲音階清脆鈴聲，step 越大音越高 */
  orb(step: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const f = orbFrequency(step);
    this.tone(now, { type: 'sine', from: f, peak: 0.22, decay: 0.55 });
    this.tone(now, { type: 'sine', from: f * 2.76, peak: 0.06, decay: 0.25 });
    this.tone(now, { type: 'sine', from: f * 2, peak: 0.05, decay: 0.35 });
  }

  /** 撞到岩壁：短促悶響 */
  collision(): void {
    if (!this.ctx) return;
    this.burst(this.ctx.currentTime, { type: 'lowpass', from: 240, peak: 0.6, attack: 0.01, decay: 0.35 });
  }
}
