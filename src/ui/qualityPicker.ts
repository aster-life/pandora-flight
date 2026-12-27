import { loadQuality, type Quality, saveQuality } from './quality';

/**
 * 畫質切換：開場面板與兩個結算面板各有一組兩顆按鈕，戰鬥中是右上角的一顆，選擇互相同步。
 * 玩家自己選過就記住；沒選過就用依裝置判斷的預設值，而且不會存起來，換了裝置會重新判斷。
 */
export class QualityPicker {
  value: Quality;
  onChange: (quality: Quality) => void = () => {};
  private readonly groups: HTMLElement[];
  private readonly now = document.getElementById('quality-now')!;

  constructor(suggested: Quality) {
    const template = document.getElementById('quality')!;
    const clones = [...document.querySelectorAll<HTMLElement>('[data-quality-slot]')].map((slot, i) => {
      const copy = template.cloneNode(true) as HTMLElement;
      copy.removeAttribute('id');
      const label = copy.querySelector('.quality-label')!;
      label.id = `quality-label-next-${i}`;
      copy.setAttribute('aria-labelledby', label.id);
      slot.replaceWith(copy);
      return copy;
    });
    this.groups = [template, ...clones];
    this.value = loadQuality() ?? suggested;
    this.show();
    for (const group of this.groups) {
      group.addEventListener('click', (e) => {
        const picked = (e.target as Element).closest<HTMLElement>('button[data-quality]')?.dataset.quality as Quality | undefined;
        if (picked) this.pick(picked);
      });
    }
  }

  /** 換成另一檔（戰鬥中的那顆按鈕） */
  toggle(): void {
    this.pick(this.value === 'high' ? 'saver' : 'high');
  }

  private pick(picked: Quality): void {
    saveQuality(picked);
    if (picked === this.value) return;
    this.value = picked;
    this.show();
    this.onChange(picked);
  }

  private show(): void {
    this.now.textContent = this.value === 'high' ? '高' : '省電';
    for (const b of this.groups.flatMap((g) => [...g.querySelectorAll<HTMLElement>('button[data-quality]')])) b.setAttribute('aria-pressed', String(b.dataset.quality === this.value));
  }
}
