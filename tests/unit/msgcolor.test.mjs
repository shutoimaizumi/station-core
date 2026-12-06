import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Bitmap } from '../../js/led/bitmap.js';
import { composeLine, isWide } from '../../js/led/font.js';
import { buildMessages } from '../../js/core/schedule.js';
import {
  applyColor, normalizeSpans, normalizeMessageSpans, adjustSpans, normalizeText, runsOf,
  toCpIndex, toUtf16Index, hasSpans,
} from '../../js/core/msgcolor.js';
import { migrateState, defaultState } from '../../js/core/store.js';
import { makeBackup, parseBackup } from '../../js/core/backup.js';
import { SCHEMA_VERSION, normalizeTrain } from '../../js/core/model.js';

const fakeRaster = {
  raster(ch, h, scaleX = 1) {
    const wide = isWide(ch);
    const w = Math.max(1, Math.round((wide ? h : 6) * scaleX));
    const bits = new Uint8Array(w * h).fill(ch === ' ' ? 0 : 1);
    return { w, h, bits, advance: w };
  },
};

test('色の指定：範囲の設定・分割・結合・解除', () => {
  let s = applyColor([], 2, 6, 1);
  assert.deepEqual(s, [{ s: 2, e: 6, c: 1 }]);
  s = applyColor(s, 4, 8, 2);
  assert.deepEqual(s, [{ s: 2, e: 4, c: 1 }, { s: 4, e: 8, c: 2 }]);
  s = applyColor(s, 3, 5, 0); // 解除
  assert.deepEqual(s, [{ s: 2, e: 3, c: 1 }, { s: 5, e: 8, c: 2 }]);
  s = applyColor(s, 3, 5, 1);
  assert.deepEqual(s, [{ s: 2, e: 5, c: 1 }, { s: 5, e: 8, c: 2 }]);
  assert.deepEqual(applyColor(s, 5, 5, 3), s);
});

test('色の指定：不正な値は捨てる／切り詰める', () => {
  const t = 'あいうえお';
  assert.deepEqual(normalizeSpans(t, [{ s: -3, e: 99, c: 1 }, { s: 2, e: 2, c: 1 }, { s: 0, e: 1, c: 7 }, null, 'x', { s: 'a', e: 3, c: 1 }]), [{ s: 0, e: 5, c: 1 }]);
  assert.deepEqual(normalizeSpans(t, 'bad'), []);
  assert.deepEqual(normalizeMessageSpans(null), { ja: [], en: [] });
  assert.deepEqual(normalizeMessageSpans({ ja: 'ab', en: 'cd', spans: { ja: [{ s: 0, e: 9, c: 2 }] } }), { ja: [{ s: 0, e: 2, c: 2 }], en: [] });
});

test('色の指定：サロゲートペアは 1 文字として数える', () => {
  const t = 'a𠮷b';
  assert.equal(toCpIndex(t, 3), 2);
  assert.equal(toUtf16Index(t, 2), 3);
  assert.deepEqual(runsOf(t, [{ s: 1, e: 2, c: 1 }], 3).map((r) => r.text), ['a', '𠮷', 'b']);
});

test('編集への追従：挿入・削除で範囲が動く', () => {
  const sp = [{ s: 2, e: 4, c: 1 }];
  assert.deepEqual(adjustSpans('abcdef', 'Xabcdef', sp), [{ s: 3, e: 5, c: 1 }]);
  assert.deepEqual(adjustSpans('abcdef', 'abcdefX', sp), sp);
  assert.deepEqual(adjustSpans('abcdef', 'abcXdef', sp), [{ s: 2, e: 5, c: 1 }]); // 内側に入力すると同色が続く
  assert.deepEqual(adjustSpans('abcdef', 'abef', sp), []);
  assert.deepEqual(adjustSpans('abcdef', 'abdef', sp), [{ s: 2, e: 3, c: 1 }]);
});

test('整形：改行を区切りにしても色の位置が保たれる', () => {
  const r = normalizeText('赤い\n青い', [{ s: 3, e: 5, c: 1 }], '　');
  assert.equal(r.text, '赤い　青い');
  assert.deepEqual(r.spans, [{ s: 3, e: 5, c: 1 }]);
  const r2 = normalizeText('  ab  ', [{ s: 2, e: 4, c: 2 }], ' ');
  assert.equal(r2.text, 'ab');
  assert.deepEqual(r2.spans, [{ s: 0, e: 2, c: 2 }]);
});

test('区間：全体を覆い、範囲外は全体の色', () => {
  const runs = runsOf('abcdef', [{ s: 1, e: 3, c: 1 }], 3);
  assert.deepEqual(runs, [{ text: 'a', color: 3 }, { text: 'bc', color: 1 }, { text: 'def', color: 3 }]);
  assert.deepEqual(runsOf('', [], 3), []);
  assert.equal(hasSpans([]), false);
});

test('表示：色付きでも配置・幅は 1 色のときと同一で、色だけが変わる', () => {
  const text = 'ご案内 Please 注意';
  const plain = composeLine(Bitmap, fakeRaster, [{ text, color: 3 }], 16);
  const runs = runsOf(text, [{ s: 0, e: 3, c: 1 }, { s: 4, e: 10, c: 2 }], 3);
  const colored = composeLine(Bitmap, fakeRaster, [{ text, color: 3, runs }], 16);
  assert.equal(colored.w, plain.w);
  assert.equal(colored.h, plain.h);
  const lit = (b) => Array.from(b.data).map((v) => (v ? 1 : 0));
  assert.deepEqual(lit(colored), lit(plain));
  const colorsUsed = new Set(Array.from(colored.data).filter(Boolean));
  assert.ok(colorsUsed.has(1) && colorsUsed.has(2) && colorsUsed.has(3));
});

test('案内文：部分色は手動の案内文だけに付き、自動案内と併用できる', () => {
  const list = [normalizeTrain({ dep: '10:00', dest: { ja: '小倉', en: 'Kokura' }, platform: '1', cancelled: true })];
  const msg = { enabled: true, ja: '大雨のため注意', en: 'heavy rain', color: 3, spans: { ja: [{ s: 0, e: 3, c: 1 }], en: [] } };
  const ja = buildMessages(list, msg, 'ja', { autoNotices: true });
  const manual = ja.find((m) => m.text === '大雨のため注意');
  assert.ok(manual && manual.runs.length === 2);
  assert.ok(ja.some((m) => m !== manual && !m.runs));
  const en = buildMessages(list, msg, 'en', { autoNotices: false });
  assert.equal(en.length, 1);
  assert.equal(en[0].runs, undefined);
  assert.equal(en[0].color, 3);
});

test('保存：旧版（spans なし）の読み込み・新版の保存と復元', () => {
  assert.equal(SCHEMA_VERSION, 6);
  const old = { schemaVersion: 4, message: { enabled: true, ja: '旧案内', en: 'old', color: 2 } };
  const s = migrateState(old);
  assert.deepEqual(s.message.spans, { ja: [], en: [] });
  assert.equal(s.message.ja, '旧案内');
  assert.equal(s.message.color, 2);
  const st = defaultState();
  st.message = { ...st.message, ja: '大雨です', en: 'Rain', spans: { ja: [{ s: 0, e: 2, c: 1 }], en: [{ s: 0, e: 4, c: 2 }] } };
  const text = JSON.stringify(makeBackup(st, { stationId: 'jrkyushu-hakata' }));
  const r = parseBackup(text, { stationId: 'jrkyushu-hakata' });
  assert.ok(r.ok, r.errors.join(','));
  assert.deepEqual(r.state.message.spans, st.message.spans);
  // 範囲が文字列より長い不正なデータは切り詰められ、文字列は保たれる
  const bad = migrateState({ message: { ja: 'ab', en: '', spans: { ja: [{ s: 0, e: 50, c: 1 }, { s: 0, e: 1, c: '<script>' }] } } });
  assert.deepEqual(bad.message.spans.ja, [{ s: 0, e: 2, c: 1 }]);
});
