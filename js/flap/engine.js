/**
 * 反転フラップ式表示器の機構エンジン（DOM 非依存）
 *
 * 特定の駅・年代・表示器に固定しない汎用の機構モデル。表示器ごとの違い（寸法・配色・列の構成・回転速度）は
 * 仕様（spec.js）で与える。描画（Canvas 2D・CSS 3D など）と音は、このモデルの状態を読むだけで、機構は持たない。
 *
 * 機構モデル（一般的な反転フラップの構造に基づく暫定のモデル。特定の機器の実測ではない）：
 *   - 1 ユニット＝1 組のスプール。登録された順（faces）に羽根が並ぶ。1 つの面は、羽根の表（下半分）と、
 *     1 枚前の羽根の裏（上半分）を合わせて見せる。
 *   - 変更は 1 枚ずつ羽根が倒れて進む（登録順の次の面が現れる）。目的の面で止まるまで回り続けるので、
 *     目的が遠いほど時間がかかり、途中の面（途中の列車名・行先・種別）が順に見える。
 *   - 1 枚が倒れる間の角度は重力で加速する（0→π）。止まるときは小さく跳ね返る（settle）。
 *   - 起動のタイミングと速度はユニットごとに少しずつ違う（停止のタイミングに差が出る）。
 *   - 目的の面が今と同じユニットは動かない。
 */

/** 疑似乱数（同じ種なら同じ結果。テストと表示の再現のため） */
export function makeRng(seed = 1) {
  let a = seed >>> 0 || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 羽根の面（label は表示する文字列。bg/fg は面ごとの配色。未指定ならユニットの既定） */
export function makeFace(label, style = {}) {
  return { label, bg: style.bg || null, fg: style.fg || null };
}

export const BLANK = '';

/**
 * 1 ユニット
 * @param {{ faces:{label:string}[], mech:object, rng:()=>number, id?:string }} o
 *   mech: { flipSec, speedJitter, settleSec, bounce }
 */
export class FlapUnit {
  constructor({ faces, mech, rng = makeRng(1), id = '' }) {
    if (!faces || faces.length < 2) throw new Error('羽根は 2 枚以上必要です');
    this.id = id;
    this.faces = faces;
    this.mech = mech;
    this.index = 0;
    this.target = 0;
    this.phase = 'idle'; // idle | wait | flip | settle
    this.t = 0; // flip: 0..1、settle: 経過秒
    this.wait = 0;
    this.speed = 1 + (rng() * 2 - 1) * (mech.speedJitter || 0);
    this._rng = rng;
    this.dirty = true; // 描画が必要
    this.flips = 0; // 累計の羽根の枚数（音・統計用）
  }

  /** 登録順で現在から目的までの枚数 */
  distanceTo(idx) {
    const n = this.faces.length;
    return (idx - this.index + n) % n;
  }

  indexOf(label) {
    const i = this.faces.findIndex((f) => f.label === label);
    return i;
  }

  get busy() {
    return this.phase !== 'idle';
  }

  get label() {
    return this.faces[this.index].label;
  }

  /**
   * 目的の面を指定する。同じ面なら何もしない。
   * @param {number} idx 目的の羽根の番号
   * @param {number} delaySec 起動までの待ち（起動のタイミングの差）
   * @returns {boolean} 動き出したか
   */
  setTarget(idx, delaySec = 0) {
    this.target = idx;
    if (this.phase !== 'idle') return true; // 動作中は目的だけ更新する
    if (idx === this.index) return false;
    this.phase = 'wait';
    this.wait = delaySec;
    this.t = 0;
    return true;
  }

  /** @returns {number} この間に倒れ終わった羽根の枚数。onLand(unit, offsetSec) を枚数分呼ぶ */
  step(dt, onLand) {
    let landed = 0;
    let used = 0;
    let guard = 0;
    while (dt > 1e-9 && guard++ < 64) {
      if (this.phase === 'idle') break;
      if (this.phase === 'wait') {
        const d = Math.min(dt, this.wait);
        this.wait -= d;
        dt -= d;
        used += d;
        if (this.wait <= 1e-9) {
          this.phase = this.index === this.target ? 'idle' : 'flip';
          this.t = 0;
        } else break;
        continue;
      }
      if (this.phase === 'flip') {
        const dur = (this.mech.flipSec || 0.06) / this.speed;
        const need = (1 - this.t) * dur;
        if (dt < need) {
          this.t += dt / dur;
          used += dt;
          dt = 0;
          this.dirty = true;
        } else {
          dt -= need;
          used += need;
          this.index = (this.index + 1) % this.faces.length;
          this.t = 0;
          this.flips++;
          landed++;
          this.dirty = true;
          if (onLand) onLand(this, used);
          if (this.index === this.target) {
            this.phase = 'settle';
            this.t = 0;
          }
        }
        continue;
      }
      if (this.phase === 'settle') {
        const dur = this.mech.settleSec || 0;
        const need = dur - this.t;
        if (dt < need) {
          this.t += dt;
          used += dt;
          dt = 0;
          this.dirty = true;
        } else {
          dt -= need;
          used += need;
          this.phase = this.index === this.target ? 'idle' : 'flip';
          this.t = 0;
          this.dirty = true;
        }
      }
    }
    return landed;
  }

  /**
   * 描画用の状態。
   * 倒れている羽根：上半分に cur の上半分（前面）、下半分に next の下半分（背面）。角度 angle は 0（立っている）〜π（倒れ切った）。
   * 静止中は next=cur、angle=0。止まる直前は、倒れた羽根が小さく跳ね返る（angle が π からわずかに戻る）。
   */
  view() {
    const n = this.faces.length;
    const cur = this.faces[this.index];
    if (this.phase === 'flip') {
      const g = this.t * this.t * (1.55 - 0.55 * this.t); // 重力による加速（終わりの手前で最大）
      return { cur, next: this.faces[(this.index + 1) % n], angle: Math.PI * Math.min(1, g), bounce: 0 };
    }
    if (this.phase === 'settle') {
      const s = this.mech.settleSec || 1;
      const k = Math.min(1, this.t / s);
      // 直前に倒れた羽根が跳ね返って落ち着く（cur は倒れ終えた羽根）
      const amp = (this.mech.bounce || 0) * Math.exp(-5 * k) * Math.abs(Math.sin(k * Math.PI * 2.2));
      const prev = this.faces[(this.index - 1 + n) % n];
      return { cur: prev, next: cur, angle: Math.PI - amp, bounce: amp };
    }
    return { cur, next: cur, angle: 0, bounce: 0 };
  }
}

/**
 * 表示盤：行×列のユニットの集まり。列は「項目単位（語の羽根）」か「文字単位」。
 * 配置の寸法は spec.layoutOf() が求め、ここでは機構（目的の面の設定と進行）だけを扱う。
 */
export class FlapBoard {
  /**
   * @param {object} spec 仕様（spec.js の buildSpec の結果）
   * @param {{ seed?:number }} opts
   */
  constructor(spec, { seed = 1 } = {}) {
    this.spec = spec;
    this.rowsCount = spec.rows;
    this.rng = makeRng(seed);
    this.units = [];
    this.rows = []; // rows[r][colId] = FlapUnit[]
    this.warnings = [];
    this.tasks = 0;
    for (let r = 0; r < spec.rows; r++) {
      const row = {};
      for (const col of spec.columns) {
        const arr = [];
        const count = col.mode === 'item' ? 1 : col.chars;
        for (let k = 0; k < count; k++) {
          const u = new FlapUnit({ faces: col.faces, mech: spec.mech, rng: this.rng, id: `${r}.${col.id}.${k}` });
          u.row = r;
          u.col = col.id;
          u.k = k;
          arr.push(u);
          this.units.push(u);
        }
        row[col.id] = arr;
      }
      this.rows.push(row);
    }
  }

  /** 列の値（文字列）を、その列の目的の面へ。未登録の面は空白にして警告を残す */
  _labelsOf(col, value) {
    const text = String(value ?? '');
    if (col.mode === 'item') return [text];
    const chars = [...text].slice(0, col.chars);
    while (chars.length < col.chars) chars.push(col.align === 'right' ? BLANK : BLANK);
    if (col.align === 'right') {
      const pad = col.chars - [...text].length;
      if (pad > 0) return [...Array(pad).fill(BLANK), ...[...text].slice(0, col.chars)];
    }
    return chars;
  }

  /**
   * 行の内容を設定する。変更のあるユニットだけが動く。
   * @param {object[]} rowData 各行 { [colId]: string }（足りない行は空白）
   * @param {{ stagger?:number }} opts stagger: 起動のばらつき（秒）の上限。省略時は仕様の startSpreadSec
   * @returns {{ changed:number, units:number, maxDistance:number }}
   */
  apply(rowData, opts = {}) {
    const spread = opts.stagger ?? this.spec.mech.startSpreadSec ?? 0;
    const order = this.spec.mech.startOrder || 'random'; // random | left | row
    let changed = 0;
    let maxDistance = 0;
    for (let r = 0; r < this.rowsCount; r++) {
      const data = rowData[r] || {};
      this.spec.columns.forEach((col, ci) => {
        const labels = this._labelsOf(col, data[col.id]);
        const units = this.rows[r][col.id];
        labels.forEach((label, k) => {
          const u = units[k];
          let idx = u.indexOf(label);
          if (idx < 0) {
            this.warnings.push(`未登録の羽根: ${col.id}「${label}」`);
            idx = u.indexOf(BLANK);
            if (idx < 0) idx = 0;
          }
          if (idx === u.target && (u.busy ? true : idx === u.index)) return;
          let delay;
          if (order === 'left') delay = (ci * 0.15 + k * 0.06) * spread + this.rng() * 0.03;
          else if (order === 'row') delay = r * 0.05 * spread + this.rng() * 0.05 * spread;
          else delay = this.rng() * spread;
          if (u.setTarget(idx, delay)) {
            changed++;
            maxDistance = Math.max(maxDistance, u.distanceTo(idx));
          }
        });
      });
    }
    return { changed, units: this.units.length, maxDistance };
  }

  get busy() {
    return this.units.some((u) => u.busy);
  }

  get movingCount() {
    let n = 0;
    for (const u of this.units) if (u.busy) n++;
    return n;
  }

  /** @returns {number} この間に倒れた羽根の総数 */
  step(dt, onLand) {
    let total = 0;
    for (const u of this.units) if (u.phase !== 'idle') total += u.step(dt, onLand);
    return total;
  }

  /** 現在の表示（各行の列ごとの文字列。確認・テスト用） */
  text() {
    return this.rows.map((row) => {
      const o = {};
      for (const col of this.spec.columns) o[col.id] = row[col.id].map((u) => u.label).join('');
      return o;
    });
  }

  /** 全ユニットが静止するまで進める（テスト・計測用）。戻り値は経過秒 */
  settle(dt = 1 / 120, limitSec = 120) {
    let t = 0;
    while (this.busy && t < limitSec) {
      this.step(dt);
      t += dt;
    }
    return t;
  }
}
