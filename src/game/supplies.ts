import { Vector3 } from 'three';
import { SUPPLY } from './config';
import { segmentPointDistance } from './collision';

/** 聖樹補給光點：吃掉後隔一段時間在原地重生。 */
export class SupplyField {
  /** 剩餘重生秒數；0 = 現在就能吃 */
  private readonly cooldown: number[];

  constructor(readonly positions: readonly Vector3[]) {
    this.cooldown = positions.map(() => 0);
  }

  isReady(i: number): boolean {
    return this.cooldown[i] <= 0;
  }

  get readyCount(): number {
    return this.cooldown.filter((c) => c <= 0).length;
  }

  reset(): void {
    this.cooldown.fill(0);
  }

  /** 推進重生時間，並以這一步的移動線段判定吃到哪些光點。 */
  step(dt: number, prev: Vector3, curr: Vector3): number[] {
    const picked: number[] = [];
    for (let i = 0; i < this.positions.length; i++) {
      if (this.cooldown[i] > 0) {
        this.cooldown[i] = Math.max(0, this.cooldown[i] - dt);
        continue;
      }
      if (segmentPointDistance(prev, curr, this.positions[i]) > SUPPLY.pickupRadius) continue;
      this.cooldown[i] = SUPPLY.respawnSeconds;
      picked.push(i);
    }
    return picked;
  }
}
