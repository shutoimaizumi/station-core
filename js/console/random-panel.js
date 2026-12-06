/**
 * 簡易ランダム再生モードの操作（音響タブ）
 * 登録済みの音源を「放送用」「チャイム用」に分類し、頻度・音量・ON/OFF を設定する。音源の再登録は不要。
 * 描画は textContent / 値の設定のみ（HTML は組み立てない）。
 */
import { RANDOM_LIMITS, pickSound, randomSummary } from '../audio/random.js';
import { MANUAL_PRIORITY } from '../audio/queue.js';

export function initRandomPanel({ store, audio, log }) {
  const $ = (id) => document.getElementById(id);
  let sounds = [];
  let lastTrial = { announce: null, chime: null };

  const patchRandom = (fn) =>
    store.update((s) => {
      s.audio.random = s.audio.random || {};
      fn(s.audio.random);
    });

  function groupOf(rnd, id) {
    if (rnd.announce.ids.includes(id)) return 'announce';
    if (rnd.chime.ids.includes(id)) return 'chime';
    return '';
  }

  function render() {
    const a = store.state.audio;
    const rnd = a.random;
    const simple = rnd.enabled === true;
    document.body.dataset.auSimple = simple ? '1' : '';
    for (const b of $('au-rmode').querySelectorAll('button')) b.setAttribute('aria-pressed', String((b.dataset.v === 'simple') === simple));
    $('au-simple').hidden = !simple;
    if (!simple) return;
    $('au-rempty').hidden = sounds.length > 0;
    // 音源の一覧（登録済みの音源のみ。標準音は出さない）
    const tbl = $('au-rsounds');
    const active = document.activeElement;
    if (!(active && tbl.contains(active))) {
      tbl.textContent = '';
      const head = tbl.createTHead().insertRow();
      for (const h of ['音源', '長さ', '用途', '']) head.appendChild(document.createElement('th')).textContent = h;
      const body = tbl.createTBody();
      for (const s of sounds) {
        const tr = body.insertRow();
        tr.dataset.id = s.id;
        tr.insertCell().textContent = s.name;
        const d = tr.insertCell();
        d.className = 'num';
        d.textContent = `${s.duration} 秒`;
        const sel = document.createElement('select');
        sel.dataset.rsel = s.id;
        sel.setAttribute('aria-label', `${s.name} の用途`);
        for (const [v, t] of [['', '使わない'], ['announce', '放送用'], ['chime', 'チャイム用']]) {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = t;
          sel.appendChild(o);
        }
        sel.value = groupOf(rnd, s.id);
        tr.insertCell().appendChild(sel);
        const pv = document.createElement('button');
        pv.type = 'button';
        pv.className = 'btn';
        pv.dataset.rpreview = s.id;
        pv.textContent = '試聴';
        tr.insertCell().appendChild(pv);
      }
    } else {
      for (const sel of tbl.querySelectorAll('select[data-rsel]')) sel.value = groupOf(rnd, sel.dataset.rsel);
    }
    for (const g of ['announce', 'chime']) {
      for (const el of document.querySelectorAll(`[data-rg="${g}"]`)) {
        if (document.activeElement === el) continue;
        const v = rnd[g][el.dataset.k];
        if (el.type === 'checkbox') el.checked = v === true;
        else el.value = String(v);
      }
      const out = document.querySelector(`[data-rv="${g}"]`);
      if (g === 'announce') out.textContent = `${rnd.announce.volume}%`;
    }
    document.querySelector('[data-rv="chime"]').textContent = `${rnd.chime.volume}%`;
    const sum = randomSummary(rnd, sounds.map((s) => s.id));
    const parts = [`放送用 ${sum.announce} 件`, `チャイム用 ${sum.chime} 件`];
    const warn = [];
    if (!a.master) warn.push('音響全体が OFF です');
    if (rnd.announce.enabled && !sum.announce) warn.push('放送用の音源がないため、放送は無音です');
    if (rnd.chime.enabled && !sum.chime) warn.push('チャイム用の音源がないため、チャイムは無音です');
    $('au-rlog').textContent = `${parts.join('・')}${warn.length ? `　注意：${warn.join('／')}` : ''}`;
    $('au-rlog').dataset.kind = warn.length ? 'warn' : 'ok';
  }

  /** 登録済み音源の 1 件を、簡易モードの音量で鳴らす（試聴） */
  function playTrial(soundId, volume, label) {
    const r = audio.manual({ key: `random-trial|${Date.now()}`, kind: 'random-trial', channel: 'random', priority: MANUAL_PRIORITY, maxWaitSec: 30, soundId, volume, label });
    const ja = { play: '鳴らしています', preempt: '鳴らしています', queued: '順番待ちに入れました', sent: '発車標の画面へ送りました（音声出力が許可されている場合に鳴ります）', locked: 'この画面ではまだ音を出せません。「音響の全体設定」で、この操作卓で音を出せるようにしてください', disabled: '音響全体が OFF です', duplicate: 'すでに鳴動中です', dropped: '省略しました' };
    log('au-rlog', `試聴：${label}（${ja[r] || r}）`, r === 'disabled' || r === 'locked' ? 'warn' : 'ok');
  }

  const root = $('au-random-panel');
  root.addEventListener('click', (e) => {
    const m = e.target.closest('#au-rmode [data-v]');
    if (m) {
      patchRandom((r) => (r.enabled = m.dataset.v === 'simple'));
      return;
    }
    const pv = e.target.closest('[data-rpreview]');
    if (pv) {
      const s = sounds.find((x) => x.id === pv.dataset.rpreview);
      if (s) playTrial(s.id, 70, s.name);
      return;
    }
    const tr = e.target.closest('[data-rtrial]');
    if (tr) {
      const g = tr.dataset.rtrial;
      const grp = store.state.audio.random[g];
      const id = pickSound(grp.ids, sounds.map((x) => x.id), lastTrial[g]);
      if (!id) {
        log('au-rlog', `${g === 'announce' ? '放送用' : 'チャイム用'}の音源がありません（無音です）。上の一覧で用途を選んでください。`, 'warn');
        return;
      }
      lastTrial[g] = id;
      playTrial(id, grp.volume, sounds.find((x) => x.id === id).name);
    }
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-rsel]');
    if (sel) {
      const id = sel.dataset.rsel;
      patchRandom((r) => {
        r.announce.ids = r.announce.ids.filter((x) => x !== id);
        r.chime.ids = r.chime.ids.filter((x) => x !== id);
        if (sel.value === 'announce') r.announce.ids.push(id);
        if (sel.value === 'chime') r.chime.ids.push(id);
      });
      return;
    }
    const el = e.target.closest('[data-rg]');
    if (!el) return;
    const g = el.dataset.rg;
    const k = el.dataset.k;
    patchRandom((r) => {
      if (el.type === 'checkbox') r[g][k] = el.checked;
      else {
        const [min, max] = RANDOM_LIMITS[k] || [0, 100];
        const n = Math.round(Number(el.value));
        if (Number.isFinite(n) && el.value !== '') r[g][k] = Math.max(min, Math.min(max, n));
      }
    });
  });
  root.addEventListener('input', (e) => {
    const el = e.target.closest('input[type=range][data-rg]');
    if (el) {
      const out = document.querySelector(`[data-rv="${el.dataset.rg}"]`);
      if (out) out.textContent = `${el.value}%`;
    }
  });

  return {
    setSounds(list) {
      sounds = list;
      render();
    },
    /** 音源を削除したとき、グループからも外す */
    forget(id) {
      patchRandom((r) => {
        r.announce.ids = r.announce.ids.filter((x) => x !== id);
        r.chime.ids = r.chime.ids.filter((x) => x !== id);
      });
    },
    render,
    playTrial,
  };
}
