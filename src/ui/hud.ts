import { SCORE, TOTAL_ENEMIES, TREE, WAVES } from '../game/config';
import { DIFFICULTIES, type Difficulty } from '../game/difficulty';
import { goalText, MAX_THREAT_ARROWS, type EdgeIndicator } from '../game/guide';
import type { BattleResult } from '../game/session';
import { formatScore, formatTime } from './format';
import { around, type LabelSide, placeLabel, type Rect, sidestep } from './layout';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`HUD 找不到元素 #${id}`);
  return node as T;
}

/** 圖示＋文字的按鈕；手機上只看得到圖示，文字留給螢幕閱讀器 */
function caption(button: HTMLElement, icon: string, text: string): void {
  const words = document.createElement('span');
  words.className = 'toggle-text';
  words.textContent = text;
  button.replaceChildren(`${icon} `, words);
}

export interface HudFrame {
  speedKmh: number;
  elapsed: number;
  boost: number;
  boostLocked: boolean;
  /** 目前波次（1 起算） */
  wave: number;
  enemiesLeft: number;
  treeHp: number;
  treeUnderAttack: boolean;
  shields: number;
  score: number;
  combo: number;
  /** 連段還剩幾秒 */
  comboLeft: number;
  /** 剛中彈的程度 0..1：控制畫面紅邊 */
  damage: number;
  boundary: boolean;
}

export interface LockMarker {
  /** 畫面像素座標與方框邊長 */
  x: number;
  y: number;
  size: number;
  label: string;
  /** 騎士在畫面上的位置：標籤不能蓋住 */
  rider: Rect;
}

/** 一支箭頭連同標籤佔的大小（像素） */
export const EDGE_LABEL_PX = { width: 150, height: 74 } as const;

export interface ThreatMarker {
  indicator: EdgeIndicator;
  label: string;
  attackingTree: boolean;
}

interface EdgeNodes {
  root: HTMLElement;
  arrow: SVGSVGElement;
  label: HTMLElement;
}

/** 結算面板出現後多久才能按按鈕：避免還在連按射擊鍵（Enter／左鍵）時誤觸重來 */
const PANEL_ARM_MS = 700;

/** 抬頭顯示：只在數值改變時寫 DOM，避免每幀重排。 */
export class Hud {
  private readonly root = el('hud');
  private readonly speed = el('hud-speed');
  private readonly time = el('hud-time');
  private readonly wave = el('hud-wave');
  private readonly enemies = el('hud-enemies');
  private readonly boost = el('hud-boost');
  private readonly tree = el('hud-tree');
  private readonly treeHp = el('hud-tree-hp');
  private readonly treeBar = el('hud-tree-bar');
  private readonly treeAlert = el('hud-tree-alert');
  private readonly shields = el('hud-shields');
  private readonly difficulty = el('hud-difficulty');
  private readonly score = el('hud-score');
  private readonly combo = el('hud-combo');
  private readonly comboCount = el('hud-combo-count');
  private readonly comboBar = el('hud-combo-bar');
  private readonly damage = el('hud-damage');
  private readonly reticle = el('hud-reticle');
  private readonly lock = el('hud-lock');
  private readonly lockLabel = el('hud-lock-label');
  private readonly lockLeader = el('hud-lock-leader');
  private readonly toastEl = el('hud-toast');
  private readonly boundary = el('hud-boundary');
  private readonly edges: EdgeNodes[];
  private readonly startPanel = el('start-panel');
  private readonly victoryPanel = el('victory-panel');
  private readonly defeatPanel = el('defeat-panel');
  private readonly muteBtn = el<HTMLButtonElement>('btn-mute');
  private readonly invertBtn = el<HTMLButtonElement>('btn-invert');
  private readonly cache = new Map<Element, string>();
  /** 會擋到標籤的面板與提示；版面有變動時才重新量 */
  private readonly blocks: HTMLElement[];
  private blockRects: Rect[] | null = null;
  private labelSize = { chars: 0, width: 0, height: 0 };
  private labelSide: LabelSide | undefined;
  private toastTimer = 0;
  private armTimer = 0;

  constructor() {
    el('hud-goal').textContent = goalText(WAVES.length, TOTAL_ENEMIES);
    this.blocks = [this.toastEl, this.treeAlert, this.boundary, ...this.root.querySelectorAll<HTMLElement>('.hud-stats, .goal-line, .tree-meter, .score-line, .combo, .pilot, .keys, .stick-base, .touch-button')];
    window.addEventListener('resize', () => this.relayout());
    const template = el('hud-edge');
    this.edges = Array.from({ length: MAX_THREAT_ARROWS }, (_, i) => {
      const root = i === 0 ? template : (template.cloneNode(true) as HTMLElement);
      if (i > 0) {
        root.removeAttribute('id');
        template.parentElement!.append(root);
      }
      return { root, arrow: root.querySelector('svg')!, label: root.querySelector('.edge-label')! };
    });
  }

  private set(node: HTMLElement, text: string): void {
    if (this.cache.get(node) === text) return;
    this.cache.set(node, text);
    node.textContent = text;
  }

  private transform(node: HTMLElement | SVGElement, value: string): void {
    if (this.cache.get(node) === value) return;
    this.cache.set(node, value);
    node.style.transform = value;
  }

  private toggle(node: HTMLElement, show: boolean): void {
    if (node.hidden !== show) return;
    node.hidden = !show;
    this.relayout();
  }

  private relayout(): void {
    this.blockRects = null;
    this.labelSize.chars = 0;
  }

  /** 目前畫面上的面板與提示佔了哪些地方 */
  private keepClear(): Rect[] {
    this.blockRects ??= this.blocks.filter((n) => !n.hidden && (n !== this.toastEl || n.classList.contains('show'))).map((n) => n.getBoundingClientRect()).filter((r) => r.width > 0);
    return this.blockRects;
  }

  showPreview(): void {
    this.root.hidden = true;
    this.startPanel.hidden = false;
    this.hideResults();
  }

  /** 開始一局：護盾格數跟著難度走 */
  showFlying(difficulty: Difficulty): void {
    this.difficulty.textContent = difficulty.label;
    this.shields.replaceChildren(
      ...Array.from({ length: difficulty.playerShields }, () => {
        const pip = document.createElement('span');
        pip.className = 'pip';
        return pip;
      }),
    );
    this.cache.delete(this.shields);
    this.root.hidden = false;
    this.startPanel.hidden = true;
    this.hideResults();
    this.toastEl.classList.remove('show');
    this.clearMarkers();
  }

  private hideResults(): void {
    window.clearTimeout(this.armTimer);
    this.victoryPanel.hidden = true;
    this.defeatPanel.hidden = true;
  }

  /** 收起準心、鎖定框與敵機箭頭（結算時） */
  clearMarkers(): void {
    this.setLock(null);
    this.setThreats([], 0, 0);
    this.setReticle(0, false);
  }

  showResult(r: BattleResult): void {
    const won = r.outcome === 'victory';
    const panel = won ? this.victoryPanel : this.defeatPanel;
    const prefix = won ? 'win' : 'lose';
    el(`${prefix}-score`).textContent = formatScore(r.score);
    el(`${prefix}-difficulty`).textContent = DIFFICULTIES[r.difficulty].label;
    el(`${prefix}-combo`).textContent = r.bestCombo >= 2 ? `×${r.bestCombo}` : '—';
    if (won) {
      el('win-time').textContent = formatTime(r.timeSeconds);
      el('win-tree').textContent = `${Math.max(1, Math.round(r.treeHp))}%`;
      el('win-kills').textContent = `${r.kills} 架`;
      el('win-rams').textContent = `${r.rams} 次`;
    } else {
      el('defeat-title').textContent = r.cause === 'tree' ? '靈魂聖樹倒下了' : '靈鳥護盾耗盡';
      el('lose-wave').textContent = `第 ${r.wave}／${WAVES.length} 波`;
      el('lose-kills').textContent = `${r.kills} 架`;
    }
    // 戰鬥讀數整組退場，結算畫面只留還能操作的東西
    this.root.hidden = true;
    panel.hidden = false;
    // 跳出來的那一刻玩家可能還在連點射箭，面板上的按鈕先不收，免得按到難度或畫質
    panel.inert = true;
    const btn = panel.querySelector<HTMLButtonElement>('.primary')!;
    btn.disabled = true;
    window.clearTimeout(this.armTimer);
    this.armTimer = window.setTimeout(() => {
      panel.inert = false;
      btn.disabled = false;
      btn.focus({ preventScroll: true });
    }, PANEL_ARM_MS);
  }

  /** 準心圈：半徑（像素）跟著視角縮放，和實際鎖定範圍一致；0 = 隱藏 */
  setReticle(radius: number, locked: boolean): void {
    this.toggle(this.reticle, radius > 0);
    if (radius <= 0) return;
    const size = `${Math.round(radius * 2)}px`;
    if (this.cache.get(this.reticle) !== size) {
      this.cache.set(this.reticle, size);
      this.reticle.style.width = this.reticle.style.height = size;
    }
    this.reticle.classList.toggle('locked', locked);
  }

  setLock(marker: LockMarker | null): void {
    this.toggle(this.lock, !!marker);
    if (!marker) {
      this.labelSide = undefined;
      return;
    }
    const size = Math.round(marker.size);
    this.transform(this.lock, `translate(${Math.round(marker.x)}px, ${Math.round(marker.y)}px) translate(-50%, -50%)`);
    this.lock.style.width = this.lock.style.height = `${size}px`;
    this.set(this.lockLabel, marker.label);
    // 數字等寬，字數沒變寬度就不變，不必每幀重量
    if (this.labelSize.chars !== marker.label.length) this.labelSize = { chars: marker.label.length, width: this.lockLabel.offsetWidth, height: this.lockLabel.offsetHeight };
    const frame = around(marker.x, marker.y, size, size);
    const screen = { width: window.innerWidth, height: window.innerHeight };
    const spot = placeLabel(frame, this.labelSize, [marker.rider, ...this.keepClear()], screen, this.labelSide);
    this.labelSide = spot.side;
    this.transform(this.lockLabel, `translate(-50%, -50%) translate(${Math.round(spot.x - marker.x)}px, ${Math.round(spot.y - marker.y)}px)`);
    if (this.lockLeader.dataset.side !== spot.side) this.lockLeader.dataset.side = spot.side;
  }

  /** 畫面外的敵機：紅色邊緣箭頭與距離。indicator 的 x／y 為 NDC，這裡換算成像素。 */
  setThreats(threats: readonly ThreatMarker[], width: number, height: number): void {
    this.edges.forEach((nodes, i) => {
      const t = threats[i];
      this.toggle(nodes.root, !!t);
      if (!t) return;
      const py = Math.round(((1 - t.indicator.y) / 2) * height);
      const px = Math.round(sidestep(((t.indicator.x + 1) / 2) * width, py, EDGE_LABEL_PX, this.keepClear(), width));
      this.transform(nodes.root, `translate(${px}px, ${py}px) translate(-50%, -50%)`);
      this.transform(nodes.arrow, `rotate(${t.indicator.angle.toFixed(3)}rad)`);
      nodes.root.classList.toggle('urgent', t.attackingTree);
      this.set(nodes.label, t.label);
    });
  }

  update(f: HudFrame): void {
    this.set(this.speed, String(Math.round(f.speedKmh)));
    this.set(this.time, formatTime(f.elapsed));
    this.set(this.wave, `第 ${f.wave}／${WAVES.length} 波`);
    this.set(this.enemies, `${f.enemiesLeft} 架`);
    // 還活著就不顯示 0%
    const hp = f.treeHp > 0 ? Math.max(1, Math.round((f.treeHp / TREE.maxHp) * 100)) : 0;
    this.set(this.treeHp, `${hp}%`);
    if (this.tree.getAttribute('aria-valuenow') !== String(hp)) this.tree.setAttribute('aria-valuenow', String(hp));
    this.transform(this.treeBar, `scaleX(${Math.max(0, Math.min(1, f.treeHp / TREE.maxHp)).toFixed(3)})`);
    this.tree.classList.toggle('low', f.treeHp <= TREE.lowHp);
    this.tree.classList.toggle('attacked', f.treeUnderAttack);
    this.toggle(this.treeAlert, f.treeUnderAttack);
    this.transform(this.boost, `scaleX(${Math.max(0, Math.min(1, f.boost)).toFixed(3)})`);
    this.boost.classList.toggle('locked', f.boostLocked);
    const pips = `${f.shields}`;
    if (this.cache.get(this.shields) !== pips) {
      this.cache.set(this.shields, pips);
      this.shields.setAttribute('aria-label', `護盾剩 ${f.shields} 格`);
      [...this.shields.children].forEach((pip, i) => pip.classList.toggle('empty', i >= f.shields));
    }
    this.set(this.score, formatScore(f.score));
    this.toggle(this.combo, f.combo >= 2);
    if (f.combo >= 2) {
      const text = `×${f.combo}`;
      if (this.cache.get(this.comboCount) !== text) {
        this.set(this.comboCount, text);
        // 每次連段增加都重新彈一下
        this.combo.classList.remove('pop');
        void this.combo.offsetWidth;
        this.combo.classList.add('pop');
      }
      this.transform(this.comboBar, `scaleX(${Math.max(0, Math.min(1, f.comboLeft / SCORE.comboWindow)).toFixed(3)})`);
    } else {
      this.cache.delete(this.comboCount);
    }
    const red = f.damage.toFixed(2);
    if (this.cache.get(this.damage) !== red) {
      this.cache.set(this.damage, red);
      this.damage.style.opacity = red;
    }
    this.toggle(this.boundary, f.boundary);
  }

  /** minor：補給、順風這類小提示，不會蓋掉正在顯示的警告 */
  toast(text: string, ms = 1300, tone: 'normal' | 'warn' | 'minor' = 'normal'): void {
    if (tone === 'minor' && this.toastEl.matches('.show.warn')) return;
    this.toastEl.textContent = text;
    this.toastEl.classList.toggle('warn', tone === 'warn');
    this.toastEl.classList.add('show');
    this.relayout();
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('show');
      this.relayout();
    }, ms);
  }

  setMuted(muted: boolean): void {
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    caption(this.muteBtn, muted ? '🔇' : '🔊', muted ? '已靜音' : '音效開');
  }

  setInverted(inverted: boolean): void {
    this.invertBtn.setAttribute('aria-pressed', String(inverted));
    caption(this.invertBtn, '⇅', inverted ? '上下：反轉' : '上下：一般');
  }
}
