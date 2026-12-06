import test from 'node:test';
import assert from 'node:assert/strict';
import { baseTrains1974, trains1974, SECTIONS_1974, DESTS_1974, TYPE_LABEL, sectionOf, flapSectionDefs, PLATFORM_PROVISIONAL } from '../../js/flap/hakata1974.js';
import { defaultState } from '../../js/core/store.js';
import { trainsBySection, shownTime, rowOfTrain } from '../../js/flap/board-model.js';
import { jstMs } from '../../js/core/time.js';
import { FlapBoard } from '../../js/flap/engine.js';
import { buildRefSpec, refRowData } from '../../js/flap/ref-spec.js';

const HAKATA_ARRIVAL_ONLY = ['博多'];

test('博多発の行先に博多はなく、すべて区画の行先に含まれる（上りに博多行きは存在しない）', () => {
  for (const b of baseTrains1974()) {
    assert.ok(!HAKATA_ARRIVAL_ONLY.includes(b.dest), `${b.id} ${b.dest}`);
    assert.ok(DESTS_1974[b.sec].includes(b.dest), `${b.id} ${b.dest} は区画 ${b.sec} の行先にない`);
  }
});

test('区画ごとの上り・下りの整合：下りは鳥栖・久留米・熊本方面、上りは小倉・東京方面', () => {
  const down = new Set(['西鹿児島', '熊本', '長崎', '佐世保', '大牟田', '久留米', '鳥栖', '二日市', '荒尾']);
  const up = new Set(['東京', '大阪', '京都', '岡山', '門司港', '小倉', '宮崎', '折尾', '黒崎', '戸畑', '赤間']);
  for (const b of baseTrains1974()) {
    if (b.sec === 'kdx' || b.sec === 'kdl') assert.ok(down.has(b.dest), `${b.id} ${b.dest}`);
    if (b.sec === 'kux' || b.sec === 'kul') assert.ok(up.has(b.dest), `${b.id} ${b.dest}`);
  }
});

test('愛称と運転区間の整合（docs/08 の確認項目）：日豊本線の彗星・富士は博多発に出ない／にちりんは上り宮崎行き', () => {
  const names = new Set(baseTrains1974().map((b) => b.name));
  assert.ok(!names.has('彗星') && !names.has('富士'));
  for (const b of baseTrains1974().filter((x) => x.name === 'にちりん')) {
    assert.equal(b.sec, 'kux');
    assert.equal(b.dest, '宮崎');
  }
  for (const b of baseTrains1974().filter((x) => x.name === 'かもめ' && x.sec === 'kdx')) assert.equal(b.dest, '長崎');
  assert.ok(baseTrains1974().filter((x) => x.name === 'はやぶさ' && x.sec === 'kux').every((x) => x.dest === '東京'));
});

test('確認できない列車は basis U（暫定）で、それ以外は A。資料にない種別は寝台特急・特急・急行・特別快速・快速・普通だけ', () => {
  for (const b of baseTrains1974()) {
    assert.ok(['A', 'U'].includes(b.basis));
    assert.ok(TYPE_LABEL[b.type], b.type);
  }
  assert.ok(baseTrains1974().some((b) => b.basis === 'U'));
});

test('番線は暫定の割当表から求まり、差し替えられる', () => {
  const t = baseTrains1974({ ...PLATFORM_PROVISIONAL, kdx: ['9'] });
  assert.ok(t.filter((b) => b.sec === 'kdx').every((b) => b.plat === '9'));
});

test('保存用の列車は正規化済みで、区画を id から引ける', () => {
  const ts = trains1974();
  assert.ok(ts.length > 150);
  for (const t of ts) {
    assert.ok(SECTIONS_1974.some((s) => s.id === sectionOf(t)));
    assert.match(t.dep, /^\d\d:\d\d$/);
  }
  assert.equal(sectionOf({ id: 'h74-kux-03@2026-12-07' }), 'kux');
});

function stateAt() {
  const s = defaultState();
  s.trains = trains1974();
  return s;
}

test('区画ごとの表示列車：現在時刻以降・行数分・区画の取り違えなし', () => {
  const st = stateAt();
  const now = jstMs(2026, 12, 7, 9, 0, 0);
  const r = trainsBySection(st, now, ['kdx', 'kux'], 4);
  assert.equal(r.kdx.length, 4);
  assert.equal(r.kux.length, 4);
  assert.ok(r.kdx.every((x) => x.id.startsWith('h74-kdx-')));
  assert.equal(r.kdx[0].dep, '9:12'); // 09:12 有明
  assert.equal(r.kux[0].dep, '9:35');
});

test('遅延・運休・番線変更・行先変更が表示に反映される', () => {
  const st = stateAt();
  const now = jstMs(2026, 12, 7, 9, 0, 0);
  const t = st.trains.find((x) => x.id === 'h74-kdx-05'); // 09:12 有明
  t.delay = 5;
  assert.equal(shownTime(t), '9:17');
  assert.equal(rowOfTrain({ ...t, cancelled: true }).dest, '運休');
  assert.equal(rowOfTrain({ ...t, platform: '5' }).plat, '5');
});

test('営業日切替：終電後は翌営業日の始発から続けて表示する', () => {
  const st = stateAt();
  const now = jstMs(2026, 12, 7, 23, 50, 0);
  const r = trainsBySection(st, now, ['kdl'], 4);
  assert.equal(r.kdl.length, 4);
  assert.ok(r.kdl.some((x) => x.id.includes('@')));
});

test('フラップの羽根に表示内容が必ず登録されている（未登録の羽根の警告なし）', () => {
  const st = stateAt();
  const ids = SECTIONS_1974.map((s) => s.id);
  const spec = buildRefSpec({ sections: flapSectionDefs(ids), rows: 4 });
  const b = new FlapBoard(spec, { seed: 1 });
  for (const hour of [5, 9, 13, 18, 22, 23]) {
    const rows = trainsBySection(st, jstMs(2026, 12, 7, hour, 0, 0), ids, 4);
    b.apply(refRowData(spec, rows), { stagger: 0 });
    b.settle();
  }
  assert.deepEqual(b.warnings, []);
});

test('複数列車の同時更新：変化のあるユニットだけが動く', () => {
  const st = stateAt();
  const ids = ['kdx'];
  const spec = buildRefSpec({ sections: flapSectionDefs(ids), rows: 4 });
  const b = new FlapBoard(spec, { seed: 1 });
  const rows = trainsBySection(st, jstMs(2026, 12, 7, 9, 0, 0), ids, 4);
  b.apply(refRowData(spec, rows), { stagger: 0 });
  b.settle();
  const r2 = b.apply(refRowData(spec, rows), { stagger: 0 });
  assert.equal(r2.changed, 0);
  const rows2 = trainsBySection(st, jstMs(2026, 12, 7, 9, 13, 0), ids, 4); // 先頭が発車して繰り上がる
  const r3 = b.apply(refRowData(spec, rows2), { stagger: 0 });
  assert.ok(r3.changed > 0 && r3.changed < r3.units);
});
