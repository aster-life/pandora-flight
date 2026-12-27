import { Color, IcosahedronGeometry, InstancedMesh, Matrix4, MeshBasicMaterial, Group, Quaternion, type Texture, Vector3 } from 'three';
import type { SupplyField } from '../game/supplies';
import { fromScreen } from '../game/tone';
import { GlowPoints } from './effects';

export interface SupplyView {
  group: Group;
  update(time: number, dt: number, pixelRatio: number): void;
}

/** 聖樹補給光點：青綠色的發光果實，被吃掉後縮小消失，重生時慢慢長回來。 */
export function createSupplyView(field: SupplyField, glow: Texture): SupplyView {
  const group = new Group();
  group.name = 'supplies';
  const n = field.positions.length;
  const cores = new InstancedMesh(new IcosahedronGeometry(0.85, 2), new MeshBasicMaterial({ color: fromScreen('#a8f7d6').multiplyScalar(1.15), fog: false }), n);
  cores.name = 'supply-cores';
  cores.frustumCulled = false;
  const halos = new GlowPoints(glow, n, 72);
  halos.points.name = 'supply-halos';
  group.add(cores, halos.points);

  const grown = new Float32Array(n).fill(1);
  const m = new Matrix4();
  const q = new Quaternion();
  const s = new Vector3();
  const p = new Vector3();
  const spin = new Vector3(0.3, 1, 0.2).normalize();
  const tint = new Color('#35d9a6').multiplyScalar(0.85);

  return {
    group,
    update(time, dt, pixelRatio) {
      halos.begin();
      for (let i = 0; i < n; i++) {
        const goal = field.isReady(i) ? 1 : 0;
        grown[i] += (goal - grown[i]) * (1 - Math.exp(-(goal ? 3 : 14) * dt));
        const o = field.positions[i];
        p.set(o.x, o.y + Math.sin(time * 2 + i * 0.7) * 0.8, o.z);
        q.setFromAxisAngle(spin, time * 1.5 + i);
        s.setScalar(grown[i] * (1 + 0.12 * Math.sin(time * 5 + i)));
        cores.setMatrixAt(i, m.compose(p, q, s));
        if (grown[i] > 0.05) halos.add(p, tint, grown[i] * (9 + 2 * Math.sin(time * 3 + i)));
      }
      cores.instanceMatrix.needsUpdate = true;
      halos.end(pixelRatio);
    },
  };
}
