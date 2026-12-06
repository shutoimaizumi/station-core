/**
 * 反転フラップの動作音（羽根の動作と同期）
 *
 * 機構エンジンの「羽根が倒れ終わった」イベントごとに、利用者が登録した音源（MP3・WAV）を短く鳴らす。
 * 標準の生成音（合成のパタパタ音）は使わない。音源が未登録・読込に失敗したときは無音。
 * - 打音は、描画の 1 コマの間に起きた枚数 n に応じて最大 MAX_PER_FRAME 個まで、コマ内の発生時刻に合わせて予約する。
 * - 同時に鳴る数に上限を設け、数が多いときは 1 つあたりの音量を下げる（音割れ・負荷の抑制）。
 * - 描画との時間差は端末ごとに違うため、同期の補正（ミリ秒）を設定できる。
 * 音は利用者の操作（ボタン）の後でのみ有効になる（自動再生の制限）。既定は OFF。
 */
export const MAX_PER_FRAME = 10;
export const MAX_VOICES = 48;

import { currentFactor, watchRemote } from '../audio/remote-gain.js';

export class FlapSound {
  constructor() {
    this.ctx = null;
    this.buf = null;
    this.userBuf = null;
    this.master = null;
    this.enabled = false;
    this.volume = 0.6;
    this.syncMs = 0;
    this.voices = 0;
    this.played = 0;
    this.skipped = 0;
  }

  get supported() {
    return typeof (window.AudioContext || window.webkitAudioContext) === 'function';
  }

  /** 利用者の操作の中で呼ぶ */
  enable() {
    if (!this.supported) return false;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.master.gain.value = currentFactor(); // 遠隔操作による端末ごとの消音・音量
      watchRemote(() => {
        this.master.gain.value = currentFactor();
      });
    }
    this.buf = this.userBuf; // 登録音源だけ（なければ null＝無音）
    if (this.ctx.state !== 'running') {
      const r = this.ctx.resume();
      if (r && r.catch) r.catch(() => {});
    }
    this.enabled = true;
    return true;
  }

  disable() {
    this.enabled = false;
  }

  /** 登録音源（デコード済み）を動作音にする。null で解除 */
  setUserBuffer(buf) {
    this.userBuf = buf || null;
    this.buf = this.userBuf;
  }

  /**
   * 1 コマの間に倒れた羽根のイベントを音にする。
   * @param {number[]} offsets コマの先頭からの経過秒（倒れ終わった時刻）
   * @param {number} frameSec コマの長さ（秒）
   */
  play(offsets, frameSec) {
    if (!this.enabled || !this.ctx || !this.buf || this.ctx.state !== 'running' || !offsets.length) return;
    const n = offsets.length;
    const use = Math.min(n, MAX_PER_FRAME);
    this.skipped += n - use;
    const t0 = this.ctx.currentTime + Math.max(0, 0.02 + this.syncMs / 1000);
    const gain = (this.volume * 0.9) / Math.sqrt(Math.max(1, use));
    const step = n / use;
    for (let i = 0; i < use; i++) {
      if (this.voices >= MAX_VOICES) {
        this.skipped++;
        continue;
      }
      const off = offsets[Math.min(n - 1, Math.floor(i * step))];
      const src = this.ctx.createBufferSource();
      src.buffer = this.buf;
      src.playbackRate.value = 0.92 + ((i * 37 + n * 13) % 17) / 17 * 0.2;
      const g = this.ctx.createGain();
      g.gain.value = gain * (0.75 + (((i * 53) % 11) / 11) * 0.25);
      src.connect(g);
      g.connect(this.master);
      this.voices++;
      src.onended = () => {
        this.voices--;
        src.disconnect();
        g.disconnect();
      };
      src.start(t0 + Math.min(off, frameSec));
      this.played++;
    }
  }

  stats() {
    return { played: this.played, skipped: this.skipped, voices: this.voices, state: this.ctx ? this.ctx.state : 'none' };
  }
}
