import { assetUrl } from '../assetUrl';

/**
 * 外部音檔（public/assets/audio）。檔案在開場時就下載，等玩家按下「開始迎戰」、
 * 瀏覽器允許發聲後才解碼。單一檔案失敗時該音效改用即時合成，不影響遊戲。
 */
export const AUDIO_FILES = {
  bgm: 'bgm-pandora.mp3',
  flap: 'sfx-wingflap.mp3',
  arrow: 'sfx-arrow.mp3',
  explosion: 'sfx-explosion.mp3',
  victory: 'sfx-victory.mp3',
} as const;

export type SampleName = keyof typeof AUDIO_FILES;

/**
 * 配樂的循環區間（秒）：120 BPM、16 小節剛好 32 秒。
 * 檔案前後各多錄半秒「自己的另一端」，MP3 編碼器補的空白不會落在循環點上。
 */
export const BGM_LOOP = { start: 0.5, end: 32.5 } as const;

export const audioUrl = (name: SampleName): string => assetUrl(`audio/${AUDIO_FILES[name]}`);

export class SampleBank {
  private readonly raw = new Map<SampleName, Promise<ArrayBuffer | null>>();
  private readonly buffers = new Map<SampleName, AudioBuffer>();

  /** 開始下載全部音檔；重複呼叫安全 */
  preload(): void {
    for (const name of Object.keys(AUDIO_FILES) as SampleName[]) {
      if (!this.raw.has(name)) this.raw.set(name, this.download(name));
    }
  }

  private async download(name: SampleName): Promise<ArrayBuffer | null> {
    try {
      const res = await fetch(audioUrl(name));
      // 開發伺服器找不到檔案時會回 200 的首頁 HTML，所以要連內容類型一起看
      if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('audio/')) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } catch (err) {
      console.warn(`音檔 ${AUDIO_FILES[name]} 載入失敗，改用合成音效`, err);
      return null;
    }
  }

  /** 解碼全部音檔；每完成一個就能播放 */
  async decode(ctx: BaseAudioContext, onReady: (name: SampleName, ok: boolean) => void): Promise<void> {
    this.preload();
    await Promise.all(
      [...this.raw].map(async ([name, pending]) => {
        const data = await pending;
        if (data) {
          try {
            this.buffers.set(name, await ctx.decodeAudioData(data));
          } catch (err) {
            console.warn(`音檔 ${AUDIO_FILES[name]} 無法解碼，改用合成音效`, err);
          }
        }
        onReady(name, this.buffers.has(name));
      }),
    );
  }

  get(name: SampleName): AudioBuffer | undefined {
    return this.buffers.get(name);
  }

  /** 已經可以播放的音檔 */
  get ready(): SampleName[] {
    return [...this.buffers.keys()];
  }
}
