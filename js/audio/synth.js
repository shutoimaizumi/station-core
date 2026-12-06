/**
 * 自作の標準音（合成音）の波形生成（DOM非依存）
 *
 * 音源ファイルを同梱せず、プログラムで波形を計算して作る。いずれも本プロジェクトで作成した単純な音で、
 * 実在の駅の発車メロディー・ベル・チャイムを模したものではない。
 * 戻り値は -1〜1 の Float32Array（モノラル）。再生側（engine.js）で AudioBuffer に入れる。
 */

const TAU = Math.PI * 2;

/** 決まった値を返す疑似乱数（テストで結果を再現できるように） */
export function prng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

function normalize(buf, peak = 0.8) {
  let max = 0;
  for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i]));
  if (max > 0) {
    const g = peak / max;
    for (let i = 0; i < buf.length; i++) buf[i] *= g;
  }
  return buf;
}

function fade(buf, sr, inSec = 0.005, outSec = 0.05) {
  const a = Math.min(buf.length, Math.floor(inSec * sr));
  const b = Math.min(buf.length, Math.floor(outSec * sr));
  for (let i = 0; i < a; i++) buf[i] *= i / a;
  for (let i = 0; i < b; i++) buf[buf.length - 1 - i] *= i / b;
  return buf;
}

/**
 * 電子ベル：一定の間隔で打鍵される金属的な音（打鍵ごとに減衰する非整数倍音の和）
 * @param {number} durationSec 鳴動時間
 */
export function synthBell(sr, durationSec = 10) {
  const n = Math.max(1, Math.floor(sr * durationSec));
  const buf = new Float32Array(n);
  const strikeHz = 17;
  const f0 = 1150;
  const partials = [
    [1, 1],
    [2.37, 0.45],
    [4.13, 0.2],
  ];
  const decay = Math.exp(-1 / (0.09 * sr));
  const strikeEvery = sr / strikeHz;
  let env = 0;
  let nextStrike = 0;
  for (let i = 0; i < n; i++) {
    if (i >= nextStrike) {
      env += 1;
      nextStrike += strikeEvery;
    }
    env *= decay;
    const t = i / sr;
    let s = 0;
    for (const [m, a] of partials) s += a * Math.sin(TAU * f0 * m * t);
    buf[i] = s * env;
  }
  return fade(normalize(buf, 0.7), sr, 0.005, 0.08);
}

/** 音符の列を、減衰する音色（基音＋倍音）で鳴らす */
function notes(sr, seq, { decaySec = 0.6, tail = 1.2, harmonics = [[1, 1], [2, 0.25], [4, 0.06]] } = {}) {
  const total = seq.reduce((m, x) => Math.max(m, x.at + (x.len || 0) + tail), 0);
  const buf = new Float32Array(Math.ceil(total * sr));
  for (const x of seq) {
    const start = Math.floor(x.at * sr);
    const len = Math.floor(((x.len || 0) + tail) * sr);
    const d = x.decay || decaySec;
    for (let i = 0; i < len && start + i < buf.length; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.004) * Math.exp(-t / d);
      let s = 0;
      for (const [m, a] of harmonics) s += a * Math.sin(TAU * x.f * m * t);
      buf[start + i] += s * env * (x.gain || 1);
    }
  }
  return fade(normalize(buf, 0.7), sr, 0.002, 0.1);
}

const NOTE = { C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, G5: 783.99, A5: 880, B5: 987.77, C6: 1046.5, D6: 1174.66, E6: 1318.51 };

/** 放送前チャイム：上昇する 3 音（自作） */
export function synthChime(sr) {
  return notes(sr, [
    { f: NOTE.G5, at: 0 },
    { f: NOTE.B5, at: 0.32 },
    { f: NOTE.D6, at: 0.64, decay: 0.9 },
  ], { decaySec: 0.7, tail: 1.6 });
}

/** 簡易メロディー：長調の分散和音による短い旋律（自作、約 6 秒、ワンコーラス） */
export function synthMelody(sr) {
  const seq = ['E5', 'G5', 'C6', 'G5', 'A5', 'C6', 'E6', 'D6', 'C6', 'A5', 'G5', 'E5', 'F5', 'A5', 'G5', 'D5', 'E5', 'G5', 'C6'];
  const beat = 0.3;
  return notes(
    sr,
    seq.map((k, i) => ({ f: NOTE[k], at: i * beat, gain: i === seq.length - 1 ? 1.1 : 0.9, decay: i === seq.length - 1 ? 1.0 : 0.35 })),
    { tail: 1.4, harmonics: [[1, 1], [3, 0.12], [4.2, 0.05]] },
  );
}

/**
 * 反転フラップ式発車標の動作音：板が次々にめくれる乾いた打音（雑音の短い破裂＋低い衝撃音）
 * @param {number} flips めくれる回数
 */
export function synthFlap(sr, flips = 14, seed = 7) {
  const rnd = prng(seed);
  const gap = 0.055;
  const total = flips * gap + 0.15;
  const buf = new Float32Array(Math.ceil(total * sr));
  let at = 0.01;
  for (let k = 0; k < flips; k++) {
    const start = Math.floor(at * sr);
    const len = Math.floor(0.03 * sr);
    const thump = 140 + rnd() * 60;
    const g = 0.7 + rnd() * 0.3;
    let prev = 0;
    for (let i = 0; i < len && start + i < buf.length; i++) {
      const t = i / sr;
      const white = rnd() * 2 - 1;
      // 1 次の高域強調（差分）で乾いた音にする
      const click = (white - prev) * Math.exp(-t / 0.0025);
      prev = white;
      const body = Math.sin(TAU * thump * t) * Math.exp(-t / 0.008) * 0.6;
      buf[start + i] += (click + body) * g;
    }
    at += gap * (0.85 + rnd() * 0.3);
  }
  return fade(normalize(buf, 0.6), sr, 0.001, 0.02);
}

/** 標準音の ID から波形を作る */
export function synthesize(id, sr, opts = {}) {
  switch (id) {
    case 'builtin:bell':
      return synthBell(sr, opts.durationSec || 10);
    case 'builtin:melody':
      return synthMelody(sr);
    case 'builtin:chime':
      return synthChime(sr);
    case 'builtin:flap':
      return synthFlap(sr, opts.flips || 14);
    default:
      return null;
  }
}
