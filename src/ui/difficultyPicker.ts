import { DEFAULT_DIFFICULTY, DIFFICULTIES, type DifficultyId } from '../game/difficulty';

/**
 * 難度選擇：開場面板與兩個結算面板各有一組三顆按鈕，選擇互相同步。
 * 開場面板的那一組寫在 index.html，素材還在下載時就能先選；結算面板的由它複製。
 */
export class DifficultyPicker {
  value: DifficultyId = DEFAULT_DIFFICULTY;
  private readonly groups: HTMLElement[];

  constructor() {
    const template = document.getElementById('difficulty')!;
    const clones = [...document.querySelectorAll<HTMLElement>('[data-difficulty-slot]')].map((slot, i) => {
      const copy = template.cloneNode(true) as HTMLElement;
      copy.removeAttribute('id');
      const label = copy.querySelector('.difficulty-label')!;
      label.id = `difficulty-label-next-${i}`;
      label.textContent = '下一局難度';
      copy.setAttribute('aria-labelledby', label.id);
      slot.replaceWith(copy);
      return copy;
    });
    this.groups = [template, ...clones];
    for (const group of this.groups) {
      group.addEventListener('click', (e) => {
        const button = (e.target as Element).closest<HTMLButtonElement>('button[data-difficulty]');
        if (!button) return;
        this.select(button.dataset.difficulty as DifficultyId);
        // 用滑鼠選完，焦點交給主要按鈕：接著按 Enter 就能開打。用鍵盤選的則留在原處
        if (e.detail > 0) group.closest('.panel')!.querySelector<HTMLButtonElement>('.primary')!.focus({ preventScroll: true });
      });
    }
    this.select(this.value);
  }

  private select(id: DifficultyId): void {
    this.value = id;
    for (const group of this.groups) {
      for (const b of group.querySelectorAll<HTMLButtonElement>('button[data-difficulty]')) {
        b.setAttribute('aria-pressed', String(b.dataset.difficulty === id));
      }
      group.querySelector('.difficulty-summary')!.textContent = DIFFICULTIES[id].summary;
    }
  }
}
