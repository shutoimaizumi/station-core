/**
 * 時刻表のクイック入力（DOM非依存）
 *
 * 手作業の入力量を減らすための記法。「条件の指定」と「時ごとの分の並び」だけを書くと、1 列車ずつの
 * 時刻表データ（stationcore-timetable 形式の JSON）に変換する。変換結果は、通常の一括登録と同じ
 * プレビュー・検証（parseTimetableImport）を通ってから登録される。この機能は入力の補助であり、
 * データの出どころ（利用許諾・確認方法）の確認は利用者が行う（docs/05・docs/06）。
 * 確認できない値は空欄のままにし、推測で補わない（番線を書かなければ「未確認」）。
 *
 * 記法
 *   # で始まる行・空行は無視する。
 *   @key=value key=value …   以降の列車に共通する条件を指定する（指定したキーだけ更新。値 - でそのキーを空にする）。
 *       line      路線ID（kagoshima_up / kagoshima_down / nagasaki / kyudai / fukuhoku）
 *       type      種別（普通・快速・特急 などの日本語、または local / rapid / ltd_exp …）
 *       dest      行先        dest_en 行先（英語）
 *       platform  番線（空・- は未確認）
 *       days      運転日（毎日・平日・土曜・休日 などを + で連結。例：平日+土曜）
 *       name      愛称        number  号数
 *       source    情報源の記録（空白を含められないので _ は空白に置き換える）
 *       confirmed 確認日 YYYY-MM-DD       valid_from / valid_to  適用期間
 *       prefix    列車IDの接頭辞（既定 Q）
 *   H: m m m …    H 時の分を並べる。例「5: 12 35 52」→ 5:12・5:35・5:52 発。H は 0〜29。
 *   H1-H2: m m …  H1 時から H2 時まで毎時同じ分（規則的な時間帯向け）。例「10-15: 05 35」→ 10〜15 時の毎時 05・35 分（12 本）
 *       分の後ろに /番線 で個別の番線（/- は未確認）、#列車番号 を付けられる。例「5: 12/3#2011M 35/-」
 *   列車IDは「接頭辞-路線-HHMM[-番線][-列車番号]」で自動採番する（同じIDが重なる場合は -2 などを付ける）。
 */
export const MAX_ENTRIES = 3000;

const KEYS = ['line', 'type', 'dest', 'dest_en', 'platform', 'days', 'name', 'name_en', 'number', 'source', 'confirmed', 'valid_from', 'valid_to', 'prefix'];
const HOUR_RE = /^(\d{1,2})(?:\s*[-〜~～]\s*(\d{1,2}))?\s*(?:[:：]|時\s*[:：]?)\s*(.*)$/;
const TOKEN_RE = /^(\d{1,2})(?:\/([0-9A-Za-z]{1,4}|-))?(?:#([0-9A-Za-z]{1,8}))?$/;

/**
 * @param {string} text
 * @param {{ existingIds?: string[] }} [opts]
 * @returns {{ entries: object[], errors: {line:number, message:string}[], warnings: {line:number, message:string}[], summary: {total:number, groups:number} }}
 */
export function parseQuickEntry(text, { existingIds = [] } = {}) {
  const errors = [];
  const warnings = [];
  const entries = [];
  const used = new Set(existingIds);
  let cur = { prefix: 'Q' };
  let groups = 0;
  const lines = String(text || '').split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const no = idx + 1;
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    if (line.startsWith('@')) {
      groups += 1;
      const rest = line.slice(1).trim();
      if (!rest) {
        errors.push({ line: no, message: '@ の後に key=value を指定してください' });
        return;
      }
      for (const tok of rest.split(/\s+/)) {
        const eq = tok.indexOf('=');
        const k = (eq > 0 ? tok.slice(0, eq) : tok).trim();
        const v = eq > 0 ? tok.slice(eq + 1) : '';
        if (eq <= 0 || !KEYS.includes(k)) {
          errors.push({ line: no, message: `条件「${tok}」を解釈できません（使える項目：${KEYS.join('・')}）` });
          continue;
        }
        if (v === '-' || v === '') delete cur[k];
        else cur[k] = k === 'source' ? v.replace(/_/g, ' ') : v;
      }
      return;
    }
    const m = HOUR_RE.exec(line);
    if (!m) {
      errors.push({ line: no, message: `行を解釈できません：「${line.slice(0, 30)}」（「5: 12 35 52」のように 時: 分 分 … と書きます）` });
      return;
    }
    const hour0 = Number(m[1]);
    const hour1 = m[2] !== undefined ? Number(m[2]) : hour0;
    if (hour0 > 29 || hour1 > 29) {
      errors.push({ line: no, message: `時「${m[2] !== undefined ? `${m[1]}-${m[2]}` : m[1]}」は 0〜29 で指定してください` });
      return;
    }
    if (hour1 < hour0) {
      errors.push({ line: no, message: `時の範囲「${m[1]}-${m[2]}」は 小さい時から大きい時の順に書いてください` });
      return;
    }
    const missing = ['line', 'type', 'dest', 'days'].filter((k) => !cur[k]);
    if (missing.length) {
      errors.push({ line: no, message: `先に @ で条件を指定してください（未指定：${missing.join('・')}）` });
      return;
    }
    const toks = m[3].split(/[\s,、]+/).filter(Boolean);
    if (!toks.length) {
      warnings.push({ line: no, message: `${hour0} 時に分の指定がありません` });
      return;
    }
    // 「10-15: 05 35」は 10 時から 15 時まで毎時 05 分・35 分（規則的な時間帯を 1 行で書ける）
    for (let hour = hour0; hour <= hour1; hour++) for (const tok of toks) {
      const t = TOKEN_RE.exec(tok);
      if (!t || Number(t[1]) > 59) {
        errors.push({ line: no, message: `「${tok}」を解釈できません（分は 0〜59。番線は /3、列車番号は #2011M）` });
        continue;
      }
      if (t[1].length !== 2 && !/^\d$/.test(t[1])) {
        errors.push({ line: no, message: `分「${t[1]}」は 2 桁以内で指定してください` });
        continue;
      }
      const dep = `${String(hour).padStart(2, '0')}:${String(Number(t[1])).padStart(2, '0')}`;
      const platform = t[2] !== undefined ? (t[2] === '-' ? '' : t[2]) : cur.platform && cur.platform !== '-' ? cur.platform : '';
      const trainNo = t[3] ? t[3].toUpperCase() : '';
      const base = `${cur.prefix || 'Q'}-${cur.line}-${dep.replace(':', '')}${platform ? `-${platform}` : ''}${trainNo ? `-${trainNo}` : ''}`;
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      used.add(id);
      if (entries.length >= MAX_ENTRIES) {
        errors.push({ line: no, message: `一度に変換できるのは ${MAX_ENTRIES} 本までです` });
        return;
      }
      entries.push({
        id,
        trainNo,
        type: cur.type,
        name: { ja: cur.name || '', en: cur.name_en || '' },
        number: cur.number ? Number(cur.number) : null,
        dep,
        dest: { ja: cur.dest, en: cur.dest_en || '' },
        platform,
        line: cur.line,
        days: cur.days,
        source: cur.source || '',
        confirmedAt: cur.confirmed || null,
        validFrom: cur.valid_from || null,
        validTo: cur.valid_to || null,
      });
    }
  });
  return { entries, errors, warnings, summary: { total: entries.length, groups } };
}

/** 変換結果を、一括登録欄に入れる JSON 文字列にする */
export function quickEntryToJson(entries) {
  return JSON.stringify({ format: 'stationcore-timetable', entries }, null, 1);
}

/** 入力例（架空。実在の時刻・番線ではない） */
export const QUICK_ENTRY_EXAMPLE = `# 入力例（架空のデータ。実在の時刻・番線ではありません）
@line=kagoshima_down type=普通 dest=試験駅A platform=3 days=平日 source=E2E架空データ confirmed=2026-12-01
5: 12 35 52
6: 05 20 41/4
@days=休日
5: 20 48
7: 02#9001
`;
