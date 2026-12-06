/**
 * 音声の再生（Web Audio API とブラウザ内蔵の音声合成 speechSynthesis）
 *
 * - 有料の音声 API・外部サーバーは使わない。音声合成は端末に入っている日本語の声を使う（端末により声・読み方が異なる）。
 * - ブラウザの自動再生制限：利用者の操作（タップ・クリック・キー入力）の中で unlock() を呼ぶまで音を出さない。
 *   iPad では画面を切り替えた後などに再生が止められる（interrupted）ことがあるため、次の操作で再開する。
 * - 放送・発車音響は js/audio/queue.js の順番待ち・優先順位に従って 1 つずつ鳴らす。フラップ動作音は重ねて鳴らす。
 * - 長時間稼働：作った音声データは件数を限って保持し（古いものから破棄）、鳴動が終わった音源ノードは切り離す。
 */
import { synthesize } from './synth.js';
import { getSoundData } from './library.js';
import { resolveSound, channelEnabled } from './config.js';
import { announcementPlan } from './texts.js';
import { createQueue, admit, finish, clear } from './queue.js';

const CACHE_MAX = 8;
const FLAP_MIN_INTERVAL_MS = 1200;

function decode(ctx, data) {
  return new Promise((resolve, reject) => {
    const p = ctx.decodeAudioData(data, resolve, reject);
    if (p && p.then) p.then(resolve, reject);
  });
}

export class AudioEngine {
  /**
   * @param {{ getAudio:()=>object, onStatus?:(s:object)=>void, now?:()=>number }} opts
   */
  constructor({ getAudio, onStatus = () => {}, now = () => Date.now() }) {
    this.getAudio = getAudio;
    this.onStatus = onStatus;
    this.now = now;
    this.ctx = null;
    this.gains = {};
    this.cache = new Map();
    this.queue = createQueue();
    this.handle = null;
    this.lastFlap = 0;
    this.lastError = '';
    this.playing = null;
    this.tts = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined' ? speechSynthesis : null;
    if (this.tts && this.tts.addEventListener) this.tts.addEventListener('voiceschanged', () => this.emit());
  }

  get supported() {
    return Boolean(globalThis.AudioContext || globalThis.webkitAudioContext);
  }

  get unlocked() {
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  status() {
    const v = this.voice();
    return {
      supported: this.supported,
      unlocked: this.unlocked,
      tts: Boolean(this.tts),
      voice: v ? v.name : '',
      playing: this.playing,
      waiting: this.queue.waiting.length,
      lastError: this.lastError,
    };
  }

  emit() {
    try {
      this.onStatus(this.status());
    } catch {
      /* 何もしない */
    }
  }

  ensureCtx() {
    if (this.ctx) return this.ctx;
    const C = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!C) return null;
    this.ctx = new C();
    const master = this.ctx.createGain();
    master.connect(this.ctx.destination);
    for (const id of ['announcement', 'melody', 'flapSound', 'random']) {
      const g = this.ctx.createGain();
      g.connect(master);
      this.gains[id] = g;
    }
    this.ctx.onstatechange = () => this.emit();
    return this.ctx;
  }

  /** 利用者の操作の中で呼ぶ。音声の出力を許可された状態にする */
  unlock() {
    const ctx = this.ensureCtx();
    if (!ctx) return false;
    try {
      if (ctx.state !== 'running') {
        const r = ctx.resume();
        if (r && r.then) r.then(() => this.emit(), () => {});
      }
      // 無音を 1 サンプル鳴らす（iOS の古い版で必要）
      const b = ctx.createBuffer(1, 1, ctx.sampleRate);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      s.start(0);
      if (this.tts && !this.ttsPrimed) {
        // iOS Safari：最初の読み上げは操作の中で行う必要がある
        const u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        u.lang = 'ja-JP';
        this.tts.speak(u);
        this.ttsPrimed = true;
      }
    } catch (e) {
      this.lastError = String(e && e.message ? e.message : e);
    }
    this.emit();
    return true;
  }

  voice() {
    if (!this.tts) return null;
    const voices = this.tts.getVoices ? this.tts.getVoices() : [];
    const ja = voices.filter((v) => /^ja(-|_|$)/i.test(v.lang));
    const want = this.getAudio().announce.voice;
    return (want && ja.find((v) => v.voiceURI === want)) || ja.find((v) => v.default) || ja[0] || null;
  }

  japaneseVoices() {
    if (!this.tts || !this.tts.getVoices) return [];
    return this.tts.getVoices().filter((v) => /^ja(-|_|$)/i.test(v.lang));
  }

  setVolumes() {
    const a = this.getAudio();
    // 簡易ランダム再生（channel 'random'）の音量は、1 回ごとの指定（グループの音量）で決める
    for (const id of Object.keys(this.gains)) this.gains[id].gain.value = id === 'random' ? 1 : (a.channels[id] ? a.channels[id].volume : 0) / 100;
  }

  /** 音源（標準音または登録音源）の AudioBuffer。見つからなければ標準音で代替する */
  async buffer(soundId, kind, opts = {}) {
    const ctx = this.ensureCtx();
    const key = `${soundId}|${opts.durationSec || ''}`;
    if (this.cache.has(key)) {
      const b = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, b);
      return b;
    }
    let buf = null;
    if (String(soundId).startsWith('builtin:')) {
      const data = synthesize(soundId, ctx.sampleRate, opts);
      if (data) {
        buf = ctx.createBuffer(1, data.length, ctx.sampleRate);
        buf.getChannelData(0).set(data);
      }
    } else if (soundId) {
      try {
        const data = await getSoundData(soundId);
        if (data) buf = await decode(ctx, data.slice(0));
      } catch (e) {
        this.lastError = `音源を読み込めませんでした（${soundId}）`;
      }
      if (!buf) return this.buffer(`builtin:${kind}`, kind, opts);
    }
    if (buf) {
      this.cache.set(key, buf);
      while (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    }
    return buf;
  }

  /**
   * 利用者が登録した音源だけを読み込む（簡易ランダム再生用）。標準音・音声合成には代替しない。
   * 見つからない・読み込めないときは null（無音）。
   */
  async userBuffer(soundId) {
    const id = String(soundId || '');
    if (!id || id.startsWith('builtin:')) return null;
    const ctx = this.ensureCtx();
    if (!ctx) return null;
    const key = `${id}|`;
    if (this.cache.has(key)) {
      const b = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, b);
      return b;
    }
    let buf = null;
    try {
      const data = await getSoundData(id);
      if (data) buf = await decode(ctx, data.slice(0));
    } catch (e) {
      this.lastError = `音源を読み込めませんでした（${id}）`;
    }
    if (buf) {
      this.cache.set(key, buf);
      while (this.cache.size > CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    }
    return buf;
  }

  /** 登録時の再生確認 */
  async decodeCheck(data) {
    const ctx = this.ensureCtx();
    if (!ctx) throw new Error('この端末のブラウザは Web Audio API に対応していません');
    const b = await decode(ctx, data);
    return { duration: b.duration };
  }

  /** AudioBuffer を鳴らす。終わったら解決する Promise と停止関数を返す */
  playBuffer(buf, channel, { offset = 0, end = 0, loopFor = 0, gain = 1 } = {}) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(this.gains[channel]);
    let done;
    const finished = new Promise((r) => (done = r));
    let ended = false;
    const cleanup = () => {
      if (ended) return;
      ended = true;
      try {
        src.disconnect();
        g.disconnect();
      } catch {
        /* 何もしない */
      }
      done();
    };
    src.onended = cleanup;
    const t0 = ctx.currentTime + 0.02;
    if (loopFor > 0) {
      src.loop = buf.duration < loopFor;
      src.start(t0, 0);
      const stopAt = t0 + loopFor;
      g.gain.setValueAtTime(1, Math.max(t0, stopAt - 0.08));
      g.gain.linearRampToValueAtTime(0, stopAt);
      src.stop(stopAt + 0.01);
    } else {
      const off = Math.max(0, Math.min(offset, buf.duration - 0.05));
      const dur = end > off ? end - off : undefined;
      if (dur) src.start(t0, off, dur);
      else src.start(t0, off);
    }
    // onended が届かない場合に備える
    const limit = (loopFor || (end > offset ? end - offset : buf.duration - offset)) * 1000 + 1500;
    const timer = setTimeout(cleanup, limit);
    finished.then(() => clearTimeout(timer));
    return {
      finished,
      stop: () => {
        try {
          src.stop();
        } catch {
          /* 何もしない */
        }
        cleanup();
      },
    };
  }

  speak(text, volume) {
    const v = this.voice();
    if (!this.tts || !v || !text) {
      if (this.tts && !v) this.lastError = 'この端末に日本語の音声合成の声がありません';
      return { finished: Promise.resolve(), stop: () => {} };
    }
    const a = this.getAudio();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = v;
    u.lang = v.lang || 'ja-JP';
    u.rate = a.announce.rate || 1;
    u.pitch = a.announce.pitch || 1;
    u.volume = Math.max(0, Math.min(1, volume));
    let done;
    const finished = new Promise((r) => (done = r));
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      done();
    };
    u.onend = end;
    u.onerror = end;
    // 終了の通知が届かない端末に備えた上限（文字数から見積もる）
    const timer = setTimeout(end, (text.length * 0.32) / (u.rate || 1) * 1000 + 4000);
    this.tts.cancel();
    this.tts.speak(u);
    return {
      finished,
      stop: () => {
        this.tts.cancel();
        end();
      },
    };
  }

  /**
   * 区切りごとに別の発話として読み上げ、その間に待ち時間（gapSec）を入れる。
   * @param {{text:string, gapSec:number}[]} segments
   */
  speakSegments(segments, volume) {
    let stopped = false;
    let cur = null;
    let wake = null;
    let timer = 0;
    let done;
    const finished = new Promise((r) => (done = r));
    (async () => {
      for (const seg of segments) {
        if (stopped) break;
        cur = this.speak(seg.text, volume);
        await cur.finished;
        if (stopped) break;
        if (seg.gapSec > 0) {
          await new Promise((r) => {
            wake = r;
            timer = setTimeout(r, seg.gapSec * 1000);
          });
          wake = null;
        }
      }
      done();
    })();
    return {
      finished,
      stop: () => {
        stopped = true;
        clearTimeout(timer);
        if (cur) cur.stop();
        if (wake) wake();
        done();
      },
    };
  }

  /** 放送・発車音響を順番待ちに入れる */
  enqueue(item) {
    const r = admit(this.queue, item, this.now());
    if (r === 'play') this.run(item);
    else if (r === 'preempt') {
      if (this.handle) this.handle.stop();
      this.run(item);
    }
    this.emit();
    return r;
  }

  async run(item) {
    this.playing = item.label || item.kind;
    this.emit();
    try {
      await this.perform(item);
    } catch (e) {
      this.lastError = String(e && e.message ? e.message : e);
    }
    if (this.queue.current && this.queue.current.key !== item.key) return; // 割り込まれた（後の音が再生中）
    this.handle = null;
    this.playing = null;
    const { next } = finish(this.queue, this.now(), item.key);
    this.emit();
    if (next) this.run(next);
  }

  async step(h) {
    this.handle = h;
    await h.finished;
    return this.handle === h;
  }

  async perform(item) {
    if (!this.unlocked) return;
    this.setVolumes();
    const a = this.getAudio();
    const myKey = item.key;
    const alive = () => this.queue.current && this.queue.current.key === myKey;
    if (item.channel === 'random') {
      // 簡易ランダム再生：登録音源のみ。音源がなければ無音（標準音・音声合成へは代替しない）
      const buf = await this.userBuffer(item.soundId);
      if (buf && alive()) await this.step(this.playBuffer(buf, 'random', { gain: Math.max(0, Math.min(100, Number(item.volume) || 0)) / 100 }));
      return;
    }
    if (item.channel === 'melody') {
      if (item.kind === 'test') {
        const buf = await this.buffer(item.soundId, item.soundKind, { durationSec: a.departure.bellDurationSec });
        if (buf && alive()) await this.step(this.playBuffer(buf, 'melody', { offset: item.startSec || 0, end: item.endSec || 0, loopFor: item.soundKind === 'bell' ? a.departure.bellDurationSec : 0 }));
        return;
      }
      const mode = item.mode || a.departure.mode;
      if (mode === 'off') return;
      const s = resolveSound(a.rules, mode, item.train);
      const buf = await this.buffer(s.soundId, mode, { durationSec: a.departure.bellDurationSec });
      if (!buf || !alive()) return;
      const opt = mode === 'bell' ? { loopFor: a.departure.bellDurationSec } : { offset: s.startSec, end: s.endSec };
      await this.step(this.playBuffer(buf, 'melody', opt));
      return;
    }
    // 放送：チャイム → 音声合成
    if (a.announce.chime && item.kind !== 'chime-test') {
      const s = resolveSound(a.rules, 'chime', item.train);
      const buf = await this.buffer(s.soundId, 'chime');
      if (buf && alive()) {
        const ok = await this.step(this.playBuffer(buf, 'announcement', { offset: s.startSec, end: s.endSec }));
        if (!ok || !alive()) return;
      }
    }
    const segments = item.segments || (item.train ? announcementPlan(item.kind, item.train, a.announce).segments : item.text ? [{ text: item.text, gapSec: 0 }] : []);
    if (segments.length && alive()) await this.step(this.speakSegments(segments, a.channels.announcement.volume / 100));
  }

  /** フラップ動作音（順番待ちに入れず、重ねて鳴らす） */
  async flap() {
    const a = this.getAudio();
    if (!channelEnabled(a, 'flapSound') || !this.unlocked) return false;
    const now = this.now();
    if (now - this.lastFlap < FLAP_MIN_INTERVAL_MS) return false;
    this.lastFlap = now;
    this.setVolumes();
    const s = resolveSound(a.rules, 'flap', null);
    const buf = await this.buffer(s.soundId, 'flap');
    if (buf) this.playBuffer(buf, 'flapSound', { offset: s.startSec, end: s.endSec });
    return true;
  }

  /** 順番待ちの状況（長時間稼働の確認用） */
  queueStats() {
    return { waiting: this.queue.waiting.length, playing: Boolean(this.queue.current), cache: this.cache.size };
  }

  stopAll() {
    clear(this.queue);
    if (this.handle) this.handle.stop();
    if (this.tts) this.tts.cancel();
    this.handle = null;
    this.playing = null;
    this.emit();
  }
}
