/**
 * 操作卓：実ダイヤ（時刻表ベース）タブ
 * - 表示に使うダイヤの切替（試験用・手動 ⇔ 実ダイヤ）
 * - 時刻表の一括登録（CSV / JSON）：解析 → プレビュー（検証・重複検出）→ 登録（置換／統合）
 * - 暦（曜日区分の個別指定）と本日の営業日の確認
 * - 駅データのバックアップ・復元
 * 状態の変更はすべて store.update() を経由する。
 */
import { coverageReport } from '../core/coverage.js';
import { parseDate, serviceDateOf, jstParts, addDays, weekdayOf } from '../core/time.js';
import { holidayName } from '../core/holidays.js';
import { findLine, findType, lineIdsInUse } from '../core/masters.js';
import {
  DAY_TYPES,
  CSV_COLUMNS,
  parseTimetableImport,
  mergeEntries,
  storableEntry,
  entriesToCsv,
  dayTypeOf,
  timetableSummary,
  normalizeTimetable,
} from '../core/timetable.js';
import { backupText, parseBackup } from '../core/backup.js';
import { parseQuickEntry, quickEntryToJson, QUICK_ENTRY_EXAMPLE } from '../core/quickentry.js';

const DAY_JA = Object.fromEntries(DAY_TYPES.map((d) => [d.id, d.ja]));
const WEEK_JA = ['日', '月', '火', '水', '木', '金', '土'];

function download(text, name, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function stamp(ms) {
  const p = jstParts(ms);
  const z = (n) => String(n).padStart(2, '0');
  return `${p.year}${z(p.month)}${z(p.day)}-${z(p.hour)}${z(p.minute)}`;
}

function daysLabel(e) {
  if (e.runDates.length) return `指定日 ${e.runDates.length}日`;
  if (e.days.length === 4) return '毎日';
  return e.days.map((d) => DAY_JA[d]).join('・');
}

export function initTimetablePanel({ store, station, nowMs, log, esc, onModeChange }) {
  const $ = (id) => document.getElementById(id);
  let pending = null; // 解析済みで未登録のデータ
  let pendingRestore = null;

  const stationId = station.id || '';
  const edition = station.editionId || '';

  function dayStartSec() {
    return (store.state.settings.dayStartHour ?? 4) * 3600;
  }

  /* ---------- 表示ダイヤの切替 ---------- */
  $('datamode-seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (!b || b.dataset.mode === store.state.dataMode) return;
    const toReal = b.dataset.mode === 'real';
    const msg = toReal
      ? '発車標の表示を「実ダイヤ（時刻表ベース）」に切り替えます。試験用ダイヤのデータは削除されません。よろしいですか。'
      : '発車標の表示を「試験用・手動ダイヤ（架空）」に切り替えます。登録済みの実ダイヤは削除されません。よろしいですか。';
    if (!confirm(msg)) return;
    store.update((s) => void (s.dataMode = toReal ? 'real' : 'sample'));
    onModeChange();
    log('tt-log', toReal ? '実ダイヤ（時刻表ベース）に切り替えました。' : '試験用・手動ダイヤ（架空）に切り替えました。');
  });

  /* ---------- 一括登録 ---------- */
  function analyze(text, label) {
    const r = parseTimetableImport(text);
    pending = { ...r, label };
    renderPreview();
    if (r.fileErrors.length) log('tt-log', `${label}：読み込めません。${r.fileErrors.join(' ／ ')}`, 'err');
    else if (r.summary.errorRows) log('tt-log', `${label}：エラーのある行が ${r.summary.errorRows} 行あります。修正してから登録してください。`, 'err');
    else log('tt-log', `${label}：${r.summary.total} 本を確認しました。内容を確かめて登録してください。`, r.summary.warningRows ? 'warn' : 'ok');
    if (r.meta) {
      if (r.meta.revisionDate) $('tt-revision').value = r.meta.revisionDate;
      if (r.meta.confirmedAt) $('tt-confirmed').value = r.meta.confirmedAt;
      const src = Array.isArray(r.meta.sources) && r.meta.sources[0];
      if (src && src.name) $('tt-source').value = src.name;
    }
  }

  $('tt-file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const text = await f.text();
    $('tt-area').value = text.length > 200000 ? '' : text;
    analyze(text, `ファイル「${f.name}」`);
    e.target.value = '';
  });
  $('btn-tt-check').addEventListener('click', () => analyze($('tt-area').value, '入力欄'));

  /* ---------- クイック入力（時ごとの分をまとめて入力）→ 一括登録欄へ変換 ---------- */
  $('btn-qe-example').addEventListener('click', () => {
    $('qe-area').value = QUICK_ENTRY_EXAMPLE;
    log('qe-log', '架空の入力例を入れました。「変換して確認欄へ」を押してください。');
  });
  $('btn-qe-convert').addEventListener('click', () => {
    const r = parseQuickEntry($('qe-area').value);
    $('qe-errors').innerHTML = [...r.errors.map((e) => `<li>${e.line} 行目：${esc(e.message)}</li>`)].join('');
    if (r.errors.length) {
      log('qe-log', `エラーが ${r.errors.length} 件あります。直してからもう一度変換してください（変換していません）。`, 'error');
      return;
    }
    if (!r.entries.length) {
      log('qe-log', '変換する列車がありません。', 'warn');
      return;
    }
    $('tt-area').value = quickEntryToJson(r.entries);
    analyze($('tt-area').value, 'クイック入力');
    log('qe-log', `${r.entries.length} 本に変換し、下の一括登録の確認欄に入れました（登録はまだ行っていません。内容を確認して登録してください）。`);
  });
  $('tt-only-issues').addEventListener('change', renderPreview);
  $('btn-tt-discard').addEventListener('click', () => {
    pending = null;
    renderPreview();
    log('tt-log', '登録を取り消しました。');
  });

  function renderPreview() {
    const box = $('tt-preview');
    box.hidden = !pending;
    if (!pending) return;
    const { rows, summary, fileErrors, format } = pending;
    const byLine = Object.entries(summary.byLine)
      .map(([id, n]) => `${(findLine(id) || { ja: id }).ja} ${n}`)
      .join('／');
    $('tt-preview-sum').textContent =
      `${format.toUpperCase()}　${summary.total} 本（エラー ${summary.errorRows} 行・警告のみ ${summary.warningRows} 行）　${byLine}`;
    $('tt-file-errors').innerHTML = fileErrors.map((x) => `<li>${esc(x)}</li>`).join('');
    const only = $('tt-only-issues').checked;
    const html = [];
    // 問題のある行だけ表示する場合は、エラー → 警告の順に並べる
    const list = only ? [...rows.filter((r) => r.errors.length), ...rows.filter((r) => !r.errors.length && r.warnings.length)] : rows;
    for (const r of list) {
      if (only && !r.errors.length && !r.warnings.length) continue;
      if (html.length >= 1000) break; // 描画量の上限（登録対象は全行）
      const e = r.entry;
      const type = findType(e.type);
      const issues = [...r.errors.map((x) => `<li class="err">${esc(x)}</li>`), ...r.warnings.map((x) => `<li class="warn">${esc(x)}</li>`)];
      html.push(
        `<tr class="${r.errors.length ? 'row-err' : r.warnings.length ? 'row-warn' : ''}">` +
          `<td class="num">${r.line}</td><td>${esc(e.id)}</td><td class="num">${esc(e.dep)}</td>` +
          `<td>${esc((findLine(e.line) || { short: e.line }).short || e.line)}</td><td>${esc(type ? type.ja : e.type)}</td>` +
          `<td class="num">${esc(e.trainNo)}</td><td>${esc(e.name.ja)}${e.number ? `${e.number}号` : ''}${e.coupled ? `＋${esc(e.coupled.name.ja)}` : ''}</td>` +
          `<td>${esc(e.dest.ja)}${e.coupled ? `／${esc(e.coupled.dest.ja)}` : ''}</td><td class="num">${e.platform ? esc(e.platform) + (e.platformEst ? '（推定）' : '') : '未確認'}</td>` +
          `<td>${esc(daysLabel(e))}${e.provDays && e.provDays.length ? `（暫定：${esc(e.provDays.map((d) => (DAY_TYPES.find((x) => x.id === d) || { ja: d }).ja).join('・'))}）` : ''}${e.exceptDates.length ? `（運休日 ${e.exceptDates.length}）` : ''}</td>` +
          `<td>${issues.length ? `<ul class="issues">${issues.join('')}</ul>` : 'OK'}</td></tr>`,
      );
    }
    $('tt-preview-tbody').innerHTML = html.join('');
    const blocked = Boolean(fileErrors.length || summary.errorRows || !summary.total);
    $('btn-tt-replace').disabled = blocked;
    $('btn-tt-merge').disabled = blocked;
  }

  function metaFromForm(prev) {
    const rev = $('tt-revision').value.trim();
    const conf = $('tt-confirmed').value.trim();
    const src = $('tt-source').value.trim();
    const errs = [];
    if (rev && !parseDate(rev)) errs.push('改正日は YYYY-MM-DD で入力してください');
    if (conf && !parseDate(conf)) errs.push('データ確認日は YYYY-MM-DD で入力してください');
    const fileMeta = (pending && pending.meta) || {};
    const meta = {
      ...prev,
      ...fileMeta,
      stationId,
      edition,
      revisionDate: rev || null,
      confirmedAt: conf || null,
      sources: src ? [{ name: src, url: '', terms: '' }] : Array.isArray(fileMeta.sources) ? fileMeta.sources : prev.sources,
      registeredAt: Date.now(),
    };
    return { meta, errs };
  }

  function register(merge) {
    if (!pending || pending.fileErrors.length || pending.summary.errorRows) return;
    const st = store.state;
    const { meta, errs } = metaFromForm(st.timetable.meta);
    if (errs.length) {
      log('tt-log', errs.join(' ／ '), 'err');
      return;
    }
    const incoming = pending.rows.map((r) => storableEntry(r.entry));
    const cur = st.timetable.entries.length;
    if (!merge && cur && !confirm(`登録済みの時刻表（${cur} 本）を、${pending.label}の内容（${incoming.length} 本）に置き換えます。よろしいですか。`)) return;
    let result;
    try {
      store.update((s) => {
        if (merge) {
          result = mergeEntries(s.timetable.entries, incoming);
          s.timetable = normalizeTimetable({ meta, entries: result.entries });
        } else {
          result = { added: incoming.length, updated: 0 };
          s.timetable = normalizeTimetable({ meta, entries: incoming });
          s.overrides = {}; // 置き換え時は係員操作をリセット
        }
        if ($('tt-use-real').checked) s.dataMode = 'real';
      });
    } catch (err) {
      log('tt-log', `保存できませんでした（${err.name === 'QuotaExceededError' ? 'ブラウザの保存容量を超えています' : err.message}）。`, 'err');
      return;
    }
    pending = null;
    renderPreview();
    $('tt-area').value = '';
    log('tt-log', `時刻表を${merge ? '統合' : '置き換えて'}登録しました：追加 ${result.added} 本・更新 ${result.updated} 本（計 ${store.state.timetable.entries.length} 本）。${store.state.dataMode === 'real' ? '' : '表示に使うには「実ダイヤ（時刻表ベース）」に切り替えてください。'}`);
  }
  $('btn-tt-replace').addEventListener('click', () => register(false));
  $('btn-tt-merge').addEventListener('click', () => register(true));

  $('btn-tt-clear').addEventListener('click', () => {
    const n = store.state.timetable.entries.length;
    if (!n) {
      log('tt-log', '登録済みの時刻表はありません。');
      return;
    }
    if (!confirm(`登録済みの時刻表（${n} 本）と、実ダイヤへの係員操作を削除します。よろしいですか。`)) return;
    store.update((s) => {
      s.timetable = normalizeTimetable(null);
      s.overrides = {};
    });
    log('tt-log', `時刻表 ${n} 本を削除しました。`);
  });

  $('btn-tt-template').addEventListener('click', () => {
    // ひな形は見出し行のみ（時刻表の例は架空でも収録しない：実在と誤認されないため）
    download(`﻿${CSV_COLUMNS.join(',')}\r\n`, 'station-core-timetable-template.csv', 'text/csv');
    log('tt-log', 'CSV ひな形（見出し行のみ）を保存しました。列の意味は docs/03_データ構造定義書.md を参照してください。');
  });
  $('btn-tt-export-csv').addEventListener('click', () => {
    const tt = store.state.timetable;
    if (!tt.entries.length) {
      log('tt-log', '登録済みの時刻表はありません。');
      return;
    }
    download(`﻿${entriesToCsv(tt.entries)}`, `station-core-timetable-${stationId}-${stamp(Date.now())}.csv`, 'text/csv');
    log('tt-log', `登録済みの時刻表 ${tt.entries.length} 本を CSV で保存しました。`);
  });

  /* ---------- 暦 ---------- */
  $('btn-cal-set').addEventListener('click', () => {
    const d = $('cal-date').value.trim();
    if (!parseDate(d)) {
      log('cal-log', '日付は YYYY-MM-DD で入力してください。', 'err');
      return;
    }
    const v = $('cal-type').value;
    store.update((s) => {
      if (v) s.calendar.dayTypeOverrides[d] = v;
      else delete s.calendar.dayTypeOverrides[d];
    });
    log('cal-log', v ? `${d} を「${DAY_JA[v]}」ダイヤで運転する指定にしました。` : `${d} の指定を解除しました（暦どおり）。`);
  });
  $('cal-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cal-del]');
    if (!b) return;
    const d = b.dataset.calDel;
    store.update((s) => void delete s.calendar.dayTypeOverrides[d]);
    log('cal-log', `${d} の指定を解除しました（暦どおり）。`);
  });

  /* ---------- バックアップ・復元 ---------- */
  $('btn-backup').addEventListener('click', () => {
    download(backupText(store.state, { stationId, edition }), `station-core-backup-${stationId}${edition ? `-${edition}` : ''}-${stamp(Date.now())}.json`, 'application/json');
    log('backup-log', 'この駅・年代のデータをバックアップしました。');
  });
  $('restore-file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const r = parseBackup(await f.text(), { stationId, edition });
    if (!r.ok) {
      pendingRestore = null;
      $('restore-preview').hidden = true;
      log('backup-log', `復元できません：${r.errors.join(' ／ ')}`, 'err');
      return;
    }
    pendingRestore = r;
    const s = r.summary;
    const rows = [
      ['ファイル', f.name],
      ['書出し元', `${r.source.stationId || '-'}${r.source.edition ? `（${r.source.edition}）` : ''}　${r.source.exportedAt || ''}`],
      ['表示に使うダイヤ', s.dataMode === 'real' ? '実ダイヤ' : '試験用・手動ダイヤ'],
      ['試験用ダイヤ', `${s.sampleTrains} 本`],
      ['実ダイヤ', `${s.timetableEntries} 本（改正日 ${s.revisionDate || '未設定'}・確認日 ${s.confirmedAt || '未設定'}）`],
      ['暦の個別指定', `${s.calendarOverrides} 日`],
    ];
    for (const w of r.warnings) rows.push(['注意', w]);
    $('restore-sum').innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
    $('restore-preview').hidden = false;
    log('backup-log', '内容を確認して「この内容で復元」を押してください。現在のデータは置き換えられます。', r.warnings.length ? 'warn' : 'ok');
  });
  $('btn-restore-cancel').addEventListener('click', () => {
    pendingRestore = null;
    $('restore-preview').hidden = true;
    log('backup-log', '復元を取り消しました。');
  });
  $('btn-restore-apply').addEventListener('click', () => {
    if (!pendingRestore) return;
    if (!confirm('この駅・年代の現在のデータを、バックアップの内容に置き換えます。よろしいですか。')) return;
    const restored = pendingRestore.state;
    try {
      store.update((s) => ({ ...restored, clock: s.clock }));
    } catch (err) {
      log('backup-log', `復元できませんでした（${err.message}）。`, 'err');
      return;
    }
    pendingRestore = null;
    $('restore-preview').hidden = true;
    onModeChange();
    log('backup-log', 'バックアップから復元しました。');
  });

  /* ---------- 描画 ---------- */
  function render() {
    const st = store.state;
    for (const b of $('datamode-seg').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.mode === st.dataMode));
    const now = nowMs();
    const date = serviceDateOf(now, dayStartSec());
    const sum = timetableSummary(st.timetable, date, st.calendar);
    const m = st.timetable.meta;
    $('tt-mode-now').textContent = st.dataMode === 'real' ? '発車標は実ダイヤ（時刻表ベース）で表示中' : '発車標は試験用・手動ダイヤ（架空）で表示中';
    const byLine = lineIdsInUse().map((id) => `${findLine(id).short} ${sum.byLine[id] || 0}`).join('／');
    const rows = [
      ['登録本数', `${sum.total} 本（${byLine}）`],
      ['本日の運転本数', `${sum.today} 本（営業日 ${date}・${DAY_JA[sum.dayType]}ダイヤ）`],
      ['改正日', m.revisionDate || '未設定'],
      ['データ確認日', m.confirmedAt || '未設定'],
      ['情報取得元', m.sources.map((x) => x.name).join('、') || '未設定'],
    ];
    if (sum.total) {
      // 収録状況の点検（欠けている情報を補うものではない。入力漏れ・確認不足の発見用）
      const cv = coverageReport(st.timetable.entries);
      const DAYJ = { weekday: '平日', saturday: '土曜', sunday: '日曜', holiday: '祝日', dated: '運転日指定' };
      const perDay = lineIdsInUse().filter((id) => cv.byLineDay[id])
        .map((id) => `${findLine(id).short}：${Object.entries(cv.byLineDay[id]).map(([d, n]) => `${DAYJ[d] || d} ${n}`).join('・')}`)
        .join('／');
      rows.push(['路線×曜日の本数', perDay || '—']);
      rows.push(['未記入', `番線 ${cv.noPlatform} 本・情報取得元 ${cv.noSource} 本・確認日 ${cv.noConfirmed} 本`]);
      rows.push(['臨時・期間限定', `運転日指定 ${cv.dated} 本・適用期間つき ${cv.periodic} 本`]);
      const gp = Object.entries(cv.gaps).map(([k, hs]) => `${findLine(k.split('|')[0]).short}・${DAYJ[k.split('|')[1]]} ${hs.join('・')} 時`);
      rows.push(['本数 0 の時間帯（入力漏れの疑い）', gp.length ? gp.join('／') : 'なし']);
    }
    $('tt-summary').innerHTML = rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('');
    if (document.activeElement !== $('tt-revision') && !$('tt-revision').value && m.revisionDate) $('tt-revision').value = m.revisionDate;
    if (document.activeElement !== $('tt-confirmed') && !$('tt-confirmed').value && m.confirmedAt) $('tt-confirmed').value = m.confirmedAt;
    if (document.activeElement !== $('tt-source') && !$('tt-source').value && m.sources[0]) $('tt-source').value = m.sources[0].name;

    // 暦：本日から7営業日
    const p = jstParts(now);
    const calRows = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(date, i);
      const w = weekdayOf(d);
      const hol = holidayName(d);
      const ov = st.calendar.dayTypeOverrides[d];
      calRows.push(
        `<tr><th>${esc(d)}（${WEEK_JA[w]}）${i === 0 ? ' 本日（営業日）' : ''}</th><td>${esc(DAY_JA[dayTypeOf(d, st.calendar)])}ダイヤ${hol ? `　${esc(hol)}` : ''}${ov ? '　（個別指定）' : ''}</td></tr>`,
      );
    }
    $('cal-now').innerHTML = `<tr><th>現在（日本時間）</th><td>${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}</td></tr>${calRows.join('')}`;
    const ovs = Object.entries(st.calendar.dayTypeOverrides).sort(([a], [b]) => a.localeCompare(b));
    $('cal-list').innerHTML = ovs.length
      ? ovs.map(([d, v]) => `<tr><th>${esc(d)}</th><td>${esc(DAY_JA[v] || v)}ダイヤ <button type="button" class="btn btn-sm" data-cal-del="${esc(d)}">解除</button></td></tr>`).join('')
      : '<tr><th>個別指定</th><td>なし</td></tr>';
  }

  return { render };
}
