import { BufferAttribute, BufferGeometry, CircleGeometry, Color, Vector3 } from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import type { EnemyKind } from '../game/config';

/** 由程式產生外觀的敵機 */
export type ProceduralKind = Exclude<EnemyKind, 'boss'>;

/**
 * 地球軍旋翼機（全部朝 -Z）；指揮砲艇改用匯入的 GLB，見 importedModels.ts。每架只有兩個幾何：
 * - body：機身與所有掛件，頂點帶顏色與表面質感（aFinish：粗糙、金屬、發光）；
 * - rotors：所有旋翼的旋轉盤（由著色器畫出轉動的葉片殘影），合併成一個 draw call。
 */
export interface EnemyModel {
  body: BufferGeometry;
  rotors: BufferGeometry;
  /** 紅色砲口、航行燈與機尾噴口（機體座標）；第一個是砲口 */
  lights: { at: Vector3; size: number }[];
}

/** 表面：[顏色, 粗糙度, 金屬感, 自發光] */
const FINISH = {
  hull: ['#828ca6', 0.46, 0.4, 0],
  plate: ['#5b647d', 0.52, 0.4, 0],
  dark: ['#363c50', 0.6, 0.35, 0],
  steel: ['#b4bccb', 0.26, 0.6, 0],
  trim: ['#e0622f', 0.48, 0.15, 0.06],
  mark: ['#e9e3d6', 0.6, 0.05, 0.03],
  glass: ['#a83c1c', 0.08, 0.25, 0.3],
  lamp: ['#ff3a20', 0.5, 0, 1.7],
} as const;
type Finish = keyof typeof FINISH;

type V3 = readonly [x: number, y: number, z: number];
/** 機身截面：z 位置、半寬、底、頂；finish 從這一圈起生效，直到下一次指定 */
type Rib = readonly [z: number, half: number, bottom: number, top: number, finish?: Finish];
/** 旋成體的一圈：沿軸距離、半徑；距離可以往回走，做出中空的噴口與砲管 */
type Turn = readonly [along: number, radius: number, finish?: Finish];

const v = ([x, y, z]: V3) => new Vector3(x, y, z);
const Z = new Vector3(0, 0, 1);

/** 一圈接一圈蒙皮，拼出整架飛機的零件 */
class Kit {
  private readonly pos: number[] = [];
  private readonly paint: Finish[] = [];

  /** 把同樣點數的截面依序接起來；paint 的 band = 第幾圈到下一圈，兩端封口沿用頭尾兩圈的表面 */
  skin(rings: Vector3[][], paint: (band: number, side: number) => Finish, loop = false): void {
    const start = this.pos.length;
    const tri = (a: Vector3, b: Vector3, c: Vector3, f: Finish) => {
      this.pos.push(...a.toArray(), ...b.toArray(), ...c.toArray());
      this.paint.push(f);
    };
    const n = rings[0].length;
    for (let i = 0; i < rings.length - (loop ? 0 : 1); i++) {
      const a = rings[i];
      const b = rings[(i + 1) % rings.length];
      for (let j = 0; j < n; j++) {
        const k = (j + 1) % n;
        tri(a[j], a[k], b[k], paint(i, j));
        tri(a[j], b[k], b[j], paint(i, j));
      }
    }
    if (!loop) {
      for (const [ring, band] of [[rings[0], 0], [rings[rings.length - 1], rings.length - 1]] as const) {
        const mid = ring.reduce((m, p) => m.add(p), new Vector3()).divideScalar(n);
        for (let j = 0; j < n; j++) {
          const k = (j + 1) % n;
          if (band === 0) tri(mid, ring[k], ring[j], paint(band, j));
          else tri(mid, ring[j], ring[k], paint(band, j));
        }
      }
    }
    // 左右鏡射或反向排列的零件會把面翻過來：體積算出負值就整件翻正
    let volume = 0;
    const p = this.pos;
    for (let i = start; i < p.length; i += 9) {
      volume += p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) + p[i + 1] * (p[i + 5] * p[i + 6] - p[i + 3] * p[i + 8]) + p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6]);
    }
    if (volume < 0) {
      for (let i = start; i < p.length; i += 9) for (let c = 0; c < 3; c++) [p[i + 3 + c], p[i + 6 + c]] = [p[i + 6 + c], p[i + 3 + c]];
    }
  }

  /** 沿 z 走的機身：圓角方形截面；belly 另外指定機腹的表面 */
  hull(ribs: readonly Rib[], { x = 0, square = 3.4, sides = 16, belly }: { x?: number; square?: number; sides?: number; belly?: Finish } = {}): void {
    const finish = carry(ribs.map((r) => r[4]));
    const round = (c: number) => Math.sign(c) * Math.abs(c) ** (2 / square);
    this.skin(
      ribs.map(([z, half, bottom, top]) =>
        Array.from({ length: sides }, (_, j) => {
          const a = (j / sides) * Math.PI * 2;
          return new Vector3(x + half * round(Math.cos(a)), (top + bottom) / 2 + ((top - bottom) / 2) * round(Math.sin(a)), z);
        }),
      ),
      (band, side) => (belly && Math.sin(((side + 0.5) / sides) * Math.PI * 2) < -0.55 ? belly : finish[band]),
    );
  }

  /** 繞著 dir 方向的旋成體：砲管、引擎艙、飛彈、旋翼轂 */
  turn(at: V3, dir: V3, rings: readonly Turn[], sides = 12): void {
    const axis = v(dir).normalize();
    const side = new Vector3().crossVectors(axis, Math.abs(axis.y) > 0.9 ? Z : new Vector3(0, 1, 0)).normalize();
    const up = new Vector3().crossVectors(side, axis);
    const finish = carry(rings.map((r) => r[2]));
    this.skin(
      rings.map(([along, radius]) =>
        Array.from({ length: sides }, (_, j) => {
          const a = ((j + 0.5) / sides) * Math.PI * 2;
          return v(at).addScaledVector(axis, along).addScaledVector(side, Math.cos(a) * radius).addScaledVector(up, Math.sin(a) * radius);
        }),
      ),
      (band) => finish[band],
    );
  }

  rod(from: V3, to: V3, radius: number, finish: Finish, sides = 6): void {
    this.turn(from, [to[0] - from[0], to[1] - from[1], to[2] - from[2]], [[0, radius, finish], [v(from).distanceTo(v(to)), radius]], sides);
  }

  ball(at: V3, radius: number, finish: Finish, sides = 12): void {
    this.turn(at, [0, 0, -1], [-0.98, -0.8, -0.45, 0, 0.45, 0.8, 0.98].map((t) => [t * radius, Math.sqrt(1 - t * t) * radius, finish] as Turn), sides);
  }

  /** 削了邊的方樑，兩端可以不一樣粗；size = [寬, 高] */
  beam(from: V3, to: V3, a: readonly [number, number], b: readonly [number, number], finish: Finish): void {
    const axis = v(to).sub(v(from));
    const len = axis.length();
    axis.divideScalar(len);
    const side = new Vector3().crossVectors(axis, Math.abs(axis.y) > 0.9 ? Z : new Vector3(0, 1, 0)).normalize();
    const up = new Vector3().crossVectors(side, axis);
    const cut = Math.min(0.3, 0.06 / len);
    const ring = (t: number, inset: number) => {
      const w = (a[0] + (b[0] - a[0]) * t) / 2;
      const h = (a[1] + (b[1] - a[1]) * t) / 2;
      const c = Math.min(w, h) * 0.45;
      return [[w - c, h], [w, h - c], [w, c - h], [w - c, -h], [c - w, -h], [-w, c - h], [-w, h - c], [c - w, h]].map(([x, y]) =>
        v(from).addScaledVector(axis, t * len).addScaledVector(side, x * inset).addScaledVector(up, y * inset),
      );
    };
    this.skin([ring(0, 0.8), ring(cut, 1), ring(1 - cut, 1), ring(1, 0.8)], () => finish);
  }

  block(size: V3, at: V3, finish: Finish): void {
    this.beam([at[0], at[1], at[2] - size[2] / 2], [at[0], at[1], at[2] + size[2] / 2], [size[0], size[1]], [size[0], size[1]], finish);
  }

  /** 翼面與尾翼：前緣薄、中段厚；弦沿 z，tip 相對 root 的 z 就是後掠量。末端一截可以換色 */
  fin(root: V3, tip: V3, chord: readonly [number, number], thick: readonly [number, number], finish: Finish, end: Finish = finish): void {
    const span = v(tip).sub(v(root));
    const up = new Vector3().crossVectors(Z, span).normalize();
    const at = (t: number) =>
      [[-0.5, 0], [-0.36, 0.38], [0.02, 0.5], [0.5, 0.12], [0.5, -0.12], [0.02, -0.5], [-0.36, -0.38]].map(([c, h]) =>
        v(root)
          .addScaledVector(span, t)
          .addScaledVector(Z, c * (chord[0] + (chord[1] - chord[0]) * t))
          .addScaledVector(up, h * (thick[0] + (thick[1] - thick[0]) * t)),
      );
    // 後緣留一截深色的可動舵面
    this.skin([at(0), at(0.12), at(0.74), at(0.8), at(1)], (band, side) => (band >= 3 ? end : band === 2 ? 'dark' : side === 3 ? 'dark' : finish));
  }

  /** 涵道：一圈有厚度、上緣外翻的機翼形圓環；paint 依角度分段上色 */
  duct([x, y, z]: V3, inner: number, wall: number, depth: number, paint: (turn: number) => Finish, segments = 30): void {
    const profile: [number, number, boolean][] = [[0, -0.5, false], [0, 0.2, false], [0.18, 0.46, false], [0.5, 0.5, true], [0.88, 0.3, true], [1, -0.05, true], [0.7, -0.42, true], [0.3, -0.5, false]];
    this.skin(
      profile.map(([w, h]) =>
        Array.from({ length: segments }, (_, j) => {
          const a = (j / segments) * Math.PI * 2;
          const r = inner + w * wall;
          return new Vector3(x + Math.cos(a) * r, y + h * depth, z + Math.sin(a) * r);
        }),
      ),
      (band, side) => (band === 3 || band === 4 ? paint((side + 0.5) / segments) : profile[band][2] ? 'hull' : 'dark'),
      true,
    );
  }

  /** 旋翼轂、支撐葉與涵道一起做；spokes 根支撐從軸心連到環壁 */
  fan(at: V3, inner: number, wall: number, depth: number, hub: number, spokes: number, paint: (turn: number) => Finish): void {
    const [x, y, z] = at;
    this.duct(at, inner, wall, depth, paint);
    this.turn([x, y - depth * 0.62, z], [0, 1, 0], [[0, hub * 0.4, 'dark'], [depth * 0.2, hub], [depth * 0.62, hub, 'trim'], [depth * 0.76, hub, 'dark'], [depth * 0.86, hub * 0.72, 'steel'], [depth * 1.2, hub * 0.16]], 12);
    for (let i = 0; i < spokes; i++) {
      const a = ((i + 0.5) / spokes) * Math.PI * 2;
      const h = y - depth * 0.3;
      this.beam([x + Math.cos(a) * hub * 0.7, h, z + Math.sin(a) * hub * 0.7], [x + Math.cos(a) * (inner + 0.05), h, z + Math.sin(a) * (inner + 0.05)], [0.09, depth * 0.34], [0.07, depth * 0.26], 'plate');
    }
  }

  missile([x, y, z]: V3, length: number, radius: number): void {
    this.turn([x, y, z], [0, 0, -1], [[0, radius * 0.7, 'dark'], [0.06, radius, 'mark'], [length * 0.62, radius, 'dark'], [length * 0.68, radius, 'mark'], [length * 0.8, radius, 'trim'], [length * 0.93, radius * 0.6], [length, radius * 0.12]], 10);
    for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      this.fin([x + dx * radius * 0.6, y + dy * radius * 0.6, z - 0.16], [x + dx * radius * 2, y + dy * radius * 2, z - 0.1], [0.3, 0.16], [0.03, 0.02], 'dark');
    }
  }

  /** 往後噴的引擎：外殼、亮鋼噴口，裡面一圈紅光圍著深色尾錐 */
  exhaust(at: V3, radius: number, length: number, dir: V3 = [0, 0, 1]): void {
    this.turn(at, dir, [[0, radius * 0.92, 'dark'], [length * 0.55, radius * 1.04, 'plate'], [length * 0.62, radius * 0.98, 'steel'], [length, radius * 0.86], [length + 0.01, radius * 0.7, 'dark'], [length * 0.72, radius * 0.66, 'lamp'], [length * 0.66, radius * 0.36, 'dark'], [length * 0.96, radius * 0.06]], 14);
  }

  build(scale: number): BufferGeometry {
    const geo = new BufferGeometry();
    const count = this.pos.length / 3;
    const colors = new Float32Array(count * 3);
    const finish = new Float32Array(count * 3);
    const c = new Color();
    this.paint.forEach((name, t) => {
      const [color, rough, metal, glow] = FINISH[name];
      c.set(color);
      for (let i = t * 9; i < t * 9 + 9; i += 3) {
        c.toArray(colors, i);
        finish.set([rough, metal, glow], i);
      }
    });
    geo.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    geo.setAttribute('color', new BufferAttribute(colors, 3));
    geo.setAttribute('aFinish', new BufferAttribute(finish, 3));
    geo.scale(scale, scale, scale);
    // 曲面平滑、折角保留銳利的稜線
    return toCreasedNormals(geo, 0.62, 1e-3);
  }
}

/** 沒寫表面的圈沿用前一圈的 */
function carry(list: readonly (Finish | undefined)[]): Finish[] {
  let last: Finish = 'hull';
  return list.map((f) => (last = f ?? last));
}

const SIDES = [-1, 1] as const;

function discs(list: readonly V3[], radius: number, scale: number): BufferGeometry {
  return mergeGeometries(list.map(([x, y, z]) => new CircleGeometry(radius, 36).rotateX(-Math.PI / 2).translate(x, y, z)))!.scale(scale, scale, scale);
}

const lamp = (at: V3, size: number) => ({ at: v(at), size });

/** 偵察無人機：小型四旋翼，正面一顆紅色感測眼 */
function scout(kit: Kit): Omit<EnemyModel, 'body'> {
  kit.hull(
    [[-2.72, 0.5, -0.5, 0.26, 'dark'], [-2.3, 0.92, -0.68, 0.54, 'hull'], [-1.3, 1.34, -0.84, 0.86], [-1.16, 1.36, -0.85, 0.89, 'trim'], [-0.96, 1.4, -0.86, 0.92, 'hull'], [0.3, 1.44, -0.88, 1], [1.3, 1.2, -0.76, 0.94, 'plate'], [2.05, 0.86, -0.54, 0.7, 'dark'], [2.3, 0.7, -0.42, 0.56]],
    { belly: 'dark' },
  );
  // 背脊裝甲、散熱格柵與感測桅杆
  kit.block([1.15, 0.22, 1.7], [0, 0.98, -0.35], 'plate');
  for (let i = 0; i < 4; i++) kit.block([0.8, 0.1, 0.12], [0, 1.03, 0.98 + i * 0.22], 'dark');
  kit.turn([0, 0.98, 0.4], [0, 1, 0], [[0, 0.36, 'dark'], [0.14, 0.27], [0.2, 0.19, 'trim'], [0.5, 0.19, 'steel'], [0.56, 0.1], [0.68, 0.1, 'lamp'], [0.78, 0.05]], 10);
  // 感測眼：外框、亮鋼環與發光鏡片
  kit.ball([0, -0.22, -2.66], 0.56, 'dark', 14);
  kit.turn([0, -0.22, -2.95], [0, 0, -1], [[0, 0.44, 'plate'], [0.2, 0.44, 'steel'], [0.27, 0.36], [0.2, 0.31, 'glass'], [0.27, 0.19, 'lamp'], [0.31, 0.07]], 16);
  // 腹部雙管機槍與掛座
  kit.block([0.62, 0.3, 1.1], [0, -0.92, -1.2], 'plate');
  for (const s of SIDES) {
    kit.turn([s * 0.2, -0.98, -1.4], [0, 0, -1], [[0, 0.12, 'dark'], [0.5, 0.12, 'steel'], [0.52, 0.065], [1.45, 0.065, 'dark'], [1.46, 0.1], [1.75, 0.1]], 8);
    kit.turn([s * 0.66, 0.1, -2.38], [s * 0.25, 0, -1], [[0, 0.17, 'dark'], [0.14, 0.17, 'lamp'], [0.17, 0.09]], 10);
    // 側面進氣口：外框往前、開口往內縮
    kit.hull([[-0.6, 0.12, -0.2, 0.36, 'dark'], [-0.95, 0.16, -0.28, 0.44, 'steel'], [-0.86, 0.22, -0.34, 0.5, 'plate'], [0.5, 0.22, -0.3, 0.48], [1.2, 0.1, -0.1, 0.34]], { x: s * 1.42, sides: 12 });
    kit.exhaust([s * 0.38, 0.06, 2.05], 0.36, 0.62);
    kit.fin([s * 0.72, 0.56, 1.72], [s * 1.12, 1.56, 2.4], [1, 0.45], [0.16, 0.07], 'hull', 'trim');
    // 起落橇
    kit.rod([s * 0.74, -1.18, -1.1], [s * 0.74, -1.18, 1.5], 0.06, 'steel');
    for (const z of [-0.6, 0.9]) kit.rod([s * 0.62, -0.7, z], [s * 0.74, -1.18, z], 0.05, 'dark');
  }
  const rotors: V3[] = [];
  for (const sx of SIDES) {
    for (const sz of SIDES) {
      const [x, z] = [sx * 2.9, sz * 2.6];
      kit.beam([sx * 0.95, 0.12, sz * 0.78], [x, 0.3, z], [0.5, 0.36], [0.26, 0.2], 'plate');
      kit.rod([sx * 1.05, 0.44, sz * 0.7], [x * 0.78, 0.5, z * 0.78], 0.05, 'steel');
      kit.fan([x, 0.5, z], 1.32, 0.36, 0.5, 0.3, 3, (t) => (sz < 0 ? (Math.floor(t * 15) % 2 ? 'trim' : 'dark') : 'hull'));
      kit.ball([x + sx * 1.62, 0.5, z], 0.1, 'lamp', 8);
      rotors.push([x, 0.62, z]);
    }
  }
  return { rotors: discs(rotors, 1.32, 1.05), lights: [lamp([0, -0.3, -3.2], 9), lamp([0, 1.9, 0.4], 6), lamp([0, 0, 2.6], 9)] };
}

/** 武裝旋翼機：雙涵道旋翼、短翼掛載火箭莢艙與飛彈 */
function rotor(kit: Kit): Omit<EnemyModel, 'body'> {
  kit.hull(
    [[-5.1, 0.34, -0.62, -0.08, 'dark'], [-4.8, 0.62, -0.84, 0.16, 'plate'], [-3.9, 1, -1.08, 0.5, 'hull'], [-2.6, 1.24, -1.18, 0.8], [-0.9, 1.32, -1.18, 1.06], [-0.72, 1.32, -1.18, 1.08, 'trim'], [-0.5, 1.32, -1.18, 1.1, 'hull'], [1.2, 1.28, -1.1, 1.14, 'plate'], [2.6, 1, -0.74, 1.08, 'hull'], [3.6, 0.56, -0.12, 0.94], [5.1, 0.4, 0.1, 0.86, 'mark'], [5.34, 0.38, 0.12, 0.85, 'trim'], [5.58, 0.36, 0.14, 0.84, 'plate'], [7, 0.27, 0.28, 0.76, 'dark'], [7.3, 0.2, 0.36, 0.68]],
    { belly: 'dark' },
  );
  // 前後座艙：玻璃罩與兩道窗框
  kit.hull([[-4.35, 0.26, 0.1, 0.3, 'dark'], [-4.2, 0.36, 0.1, 0.46, 'glass'], [-3.5, 0.66, 0.2, 1.06], [-3.05, 0.76, 0.3, 1.3, 'dark'], [-2.88, 0.78, 0.3, 1.36, 'glass'], [-2.1, 0.78, 0.4, 1.6], [-1.5, 0.7, 0.5, 1.62, 'dark'], [-1.3, 0.62, 0.5, 1.56], [-0.7, 0.4, 0.6, 1.2]], { square: 2.6, sides: 14 });
  // 背部變速箱、天線與散熱片
  kit.hull([[-0.9, 0.34, 0.8, 1.2, 'plate'], [-0.2, 0.62, 0.9, 1.72], [1.9, 0.56, 0.9, 1.68, 'dark'], [3.2, 0.24, 0.8, 1.12]], { square: 4 });
  for (let i = 0; i < 5; i++) kit.block([0.9, 0.09, 0.13], [0, 1.72, 0.1 + i * 0.3], 'dark');
  kit.fin([0, 1.5, 2], [0, 2.3, 2.5], [0.6, 0.24], [0.07, 0.04], 'dark');
  // 機鼻砲塔：兩根砲管
  kit.ball([0, -1.06, -4.05], 0.46, 'dark', 14);
  kit.block([0.66, 0.34, 0.6], [0, -1.12, -4.3], 'plate');
  const rotors: V3[] = [];
  for (const s of SIDES) {
    kit.turn([s * 0.17, -1.14, -4.4], [0, 0, -1], [[0, 0.12, 'dark'], [0.28, 0.12, 'steel'], [0.3, 0.07], [0.8, 0.07, 'dark'], [0.81, 0.11], [1, 0.11]], 8);
    // 引擎艙：前端進氣口中空，後端噴口發紅光
    kit.turn([s * 1.36, 0.98, -0.5], [0, 0, 1], [[0.4, 0.2, 'dark'], [0.36, 0.34], [0, 0.42, 'steel'], [0.08, 0.52, 'hull'], [1.1, 0.58, 'trim'], [1.28, 0.58, 'plate'], [2.5, 0.52]], 16);
    kit.exhaust([s * 1.36, 0.98, 1.95], 0.5, 1);
    // 短翼、斜撐與涵道
    kit.fin([s * 1.1, 0.35, 0.4], [s * 2.8, 0.55, 0.4], [2.2, 1.5], [0.42, 0.32], 'hull');
    kit.rod([s * 1.1, -0.6, 0.1], [s * 2.75, 0.3, 0.3], 0.09, 'steel', 8);
    kit.fan([s * 5.1, 0.6, 0.4], 2.3, 0.6, 0.95, 0.5, 5, (t) => (Math.cos((t - (s > 0 ? 0 : 0.5)) * Math.PI * 2) > 0.55 ? (Math.floor(t * 30) % 2 ? 'trim' : 'dark') : 'hull'));
    kit.ball([s * 7.95, 0.6, 0.4], 0.14, 'lamp', 8);
    rotors.push([s * 5.1, 0.78, 0.4]);
    // 內側火箭莢艙：一圈發射管
    kit.fin([s * 1.95, 0.3, 0.1], [s * 1.95, -0.56, -0.3], [1.5, 1.1], [0.2, 0.16], 'plate');
    kit.turn([s * 1.95, -0.98, 0.9], [0, 0, -1], [[0, 0.22, 'dark'], [0.3, 0.44, 'plate'], [2.2, 0.46, 'trim'], [2.36, 0.46, 'plate'], [2.7, 0.46, 'steel'], [2.76, 0.4], [2.7, 0.38, 'dark']], 16);
    for (let i = 0; i < 7; i++) {
      const a = (i / 6) * Math.PI * 2;
      const r = i === 6 ? 0 : 0.24;
      kit.turn([s * 1.95 + Math.cos(a) * r, -0.98 + Math.sin(a) * r, -1.75], [0, 0, -1], [[0, 0.085, 'steel'], [0.09, 0.085], [0.05, 0.055, 'dark']], 7);
    }
    // 外側飛彈
    kit.block([0.12, 0.22, 1.3], [s * 2.72, 0.2, 0.2], 'dark');
    for (const dx of [-0.2, 0.2]) kit.missile([s * 2.72 + dx, -0.02, 1.2], 2.3, 0.12);
    // 起落橇
    kit.rod([s * 1.05, -1.6, -2.6], [s * 1.05, -1.6, 1.6], 0.08, 'steel', 8);
    kit.rod([s * 1.05, -1.6, -2.6], [s * 1.05, -1.42, -2.95], 0.08, 'steel', 8);
    for (const z of [-1.9, 0.9]) kit.rod([s * 0.8, -1, z], [s * 1.05, -1.6, z], 0.07, 'dark');
    // 水平尾翼與兩端立板
    kit.fin([s * 0.2, 0.62, 6.6], [s * 1.6, 0.66, 6.85], [1.1, 0.7], [0.16, 0.09], 'hull');
    kit.fin([s * 1.6, 0.25, 6.85], [s * 1.6, 1.3, 7.05], [0.86, 0.5], [0.09, 0.05], 'plate', 'trim');
  }
  kit.fin([0, 0.7, 6.35], [0, 2.66, 7.1], [1.7, 0.8], [0.22, 0.1], 'hull', 'trim');
  kit.fin([0, 0.4, 6.7], [0, -0.45, 7], [1, 0.5], [0.14, 0.07], 'plate');
  kit.turn([0, 0.52, 7.25], [0, 0, 1], [[0, 0.2, 'steel'], [0.14, 0.2, 'lamp'], [0.22, 0.1]], 10);
  return {
    rotors: discs(rotors, 2.3, 0.86),
    lights: [lamp([0, -1.1, -5.2], 9), lamp([-7.4, 0.7, 0.4], 4.5), lamp([7.4, 0.7, 0.4], 4.5), lamp([0, 0.6, 7.8], 10)],
  };
}

/** 護衛機：單主旋翼、前掠翼的攔截機 */
function escort(kit: Kit): Omit<EnemyModel, 'body'> {
  kit.hull(
    [[-5.5, 0.1, -0.28, -0.04, 'steel'], [-5.25, 0.24, -0.38, 0.08, 'trim'], [-4.1, 0.66, -0.74, 0.4, 'mark'], [-3.94, 0.7, -0.77, 0.44, 'dark'], [-2.9, 0.9, -0.92, 0.66, 'plate'], [-1.2, 1.02, -0.98, 0.86], [0.8, 1.05, -0.95, 0.96, 'dark'], [2.2, 0.86, -0.7, 0.92, 'hull'], [3.4, 0.5, -0.24, 0.76], [5, 0.38, -0.04, 0.66, 'trim'], [5.22, 0.37, -0.02, 0.65, 'dark'], [6.9, 0.3, 0.04, 0.56]],
    { belly: 'dark' },
  );
  // 水滴形座艙罩
  kit.hull([[-4, 0.2, 0.2, 0.42, 'dark'], [-3.88, 0.28, 0.2, 0.52, 'glass'], [-3.1, 0.52, 0.3, 1.02], [-2.4, 0.6, 0.4, 1.3, 'dark'], [-2.24, 0.6, 0.4, 1.34, 'glass'], [-1.2, 0.56, 0.5, 1.42], [-0.8, 0.5, 0.5, 1.38, 'dark'], [0, 0.32, 0.6, 1.1]], { square: 2.4, sides: 14 });
  // 旋翼主軸：整流罩、控制盤與轂
  kit.hull([[-0.5, 0.2, 0.8, 1.08, 'plate'], [0.2, 0.46, 0.8, 1.7], [1.5, 0.42, 0.8, 1.66, 'dark'], [2.7, 0.16, 0.8, 1.06]], { square: 3 });
  kit.turn([0, 1.6, 0.8], [0, 1, 0], [[0, 0.32, 'dark'], [0.24, 0.24, 'steel'], [0.42, 0.24, 'dark'], [0.46, 0.5], [0.56, 0.5, 'trim'], [0.62, 0.5, 'steel'], [0.68, 0.26], [0.84, 0.26, 'dark'], [0.88, 0.6], [1, 0.62, 'steel'], [1.08, 0.5, 'dark'], [1.18, 0.12]], 16);
  for (let i = 0; i < 4; i++) {
    const a = ((i + 0.5) / 4) * Math.PI * 2;
    kit.rod([Math.cos(a) * 0.44, 2.18, 0.8 + Math.sin(a) * 0.44], [Math.cos(a) * 0.5, 2.5, 0.8 + Math.sin(a) * 0.5], 0.045, 'steel');
  }
  // 機腹感測球
  kit.turn([0, -0.62, -3.5], [0, -1, 0], [[0, 0.34, 'plate'], [0.2, 0.34, 'dark'], [0.36, 0.26], [0.44, 0.1]], 12);
  for (const s of SIDES) {
    // 進氣道：中空的方口、後段收進機身，末端是引擎噴口
    kit.hull([[-1, 0.14, -0.28, 0.32, 'dark'], [-1.5, 0.24, -0.42, 0.46, 'steel'], [-1.38, 0.32, -0.5, 0.54, 'hull'], [0.4, 0.36, -0.5, 0.56, 'plate'], [1.9, 0.34, -0.34, 0.5]], { x: s * 1.2, square: 5 });
    kit.exhaust([s * 1.16, 0.08, 1.7], 0.38, 1.05, [s * 0.1, 0.02, 1]);
    // 前掠翼、翼尖小翼與翼尖機砲
    kit.fin([s * 1, -0.16, 0.5], [s * 4.72, -0.3, -0.75], [2.4, 1.2], [0.38, 0.18], 'hull', 'trim');
    kit.fin([s * 4.85, -0.2, -0.5], [s * 5.08, 0.62, -0.1], [1.1, 0.5], [0.12, 0.06], 'dark', 'trim');
    kit.turn([s * 4.88, -0.34, 0.5], [0, 0, -1], [[0, 0.12, 'dark'], [0.3, 0.29], [1.6, 0.33, 'trim'], [1.8, 0.33, 'plate'], [2.4, 0.26, 'steel'], [2.5, 0.09], [3.5, 0.09, 'dark'], [3.52, 0.14], [3.9, 0.14], [3.91, 0.07]], 12);
    kit.ball([s * 5.2, -0.3, -0.4], 0.09, 'lamp', 8);
    for (const [x, z] of [[2.3, 0.95], [3.45, 0.6]]) {
      kit.block([0.1, 0.26, 1], [s * x, -0.42, z - 0.8], 'dark');
      kit.missile([s * x, -0.66, z + 0.25], 2.2, 0.14);
    }
    // 外傾雙尾翼與平尾
    kit.fin([s * 0.28, 0.46, 6.1], [s * 1.08, 2.22, 6.95], [1.7, 0.75], [0.2, 0.08], 'hull', 'trim');
    kit.fin([s * 0.28, 0.22, 6.35], [s * 1.9, 0.08, 6.8], [1.2, 0.6], [0.15, 0.07], 'plate');
    kit.rod([s * 0.42, 0.7, 2.6], [s * 0.3, 0.6, 5.6], 0.05, 'steel');
  }
  kit.fin([0, 0.05, 6.1], [0, -0.75, 6.6], [1.1, 0.5], [0.14, 0.07], 'plate');
  kit.exhaust([0, 0.3, 6.75], 0.36, 0.75);
  return {
    rotors: discs([[0, 2.6, 0.8]], 5.2, 0.95),
    lights: [lamp([0, -0.9, -5.4], 9), lamp([-4.9, -0.3, -3.4], 4.5), lamp([4.9, -0.3, -3.4], 4.5), lamp([0, 0.3, 7.8], 10)],
  };
}

const BUILDERS: Record<ProceduralKind, (kit: Kit) => Omit<EnemyModel, 'body'>> = { scout, rotor, escort };

/** 讓看得到的機身大小與命中／碰撞半徑相稱，不會「穿過旋翼卻沒撞到」 */
const SCALE: Record<ProceduralKind, number> = { scout: 1.05, rotor: 0.86, escort: 0.95 };

export function buildEnemyModel(kind: ProceduralKind): EnemyModel {
  const kit = new Kit();
  const { rotors, lights } = BUILDERS[kind](kit);
  lights.forEach((l) => l.at.multiplyScalar(SCALE[kind]));
  return { body: kit.build(SCALE[kind]), rotors, lights };
}
