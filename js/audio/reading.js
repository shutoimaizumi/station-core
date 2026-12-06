/**
 * 読み仮名辞書（DOM非依存）
 *
 * 音声合成は、地名・列車愛称・鉄道用語を誤って読むことがある（例：「直方」を「ちょくほう」と読むなど）。
 * そのため、表示する文字列（列車データ・画面の表示）とは独立に、読み上げ用の読みを管理する。
 *   - 標準辞書（BUILTIN_READINGS）：博多駅在来線の行先・列車愛称・列車種別・基本的な語。一般的な読みを記載した暫定のもので、
 *     事業者が公式に定める読みを確認したものではない。利用者が確認し、違う場合は利用者辞書で上書きする。
 *   - 利用者辞書（audio.announce.readings）：表記 → 読みの対応。標準辞書より優先する。駅・年代ごとの状態に保存される。
 * 置き換えは放送文の読み上げ用の文字列にだけ行い、表示用の文字列は変えない。
 */

/** 標準辞書（暫定）。表記 → 読み（ひらがな） */
export const BUILTIN_READINGS = Object.freeze({
  // 行先・駅名（js/core/masters.js の DESTINATIONS）
  門司港: 'もじこう',
  小倉: 'こくら',
  折尾: 'おりお',
  赤間: 'あかま',
  福間: 'ふくま',
  香椎: 'かしい',
  直方: 'のおがた',
  新飯塚: 'しんいいづか',
  桂川: 'けいせん',
  篠栗: 'ささぐり',
  吉塚: 'よしづか',
  南福岡: 'みなみふくおか',
  二日市: 'ふつかいち',
  原田: 'はるだ',
  鳥栖: 'とす',
  羽犬塚: 'はいぬづか',
  久留米: 'くるめ',
  荒木: 'あらき',
  大牟田: 'おおむた',
  荒尾: 'あらお',
  銀水: 'ぎんすい',
  肥前大浦: 'ひぜんおおうら',
  佐賀: 'さが',
  江北: 'こうほく',
  武雄温泉: 'たけおおんせん',
  佐世保: 'させぼ',
  長崎: 'ながさき',
  大分: 'おおいた',
  別府: 'べっぷ',
  由布院: 'ゆふいん',
  日田: 'ひた',
  中津: 'なかつ',
  行橋: 'ゆくはし',
  博多: 'はかた',
  // 列車愛称（漢字を含むもの。ほかの愛称は仮名・カタカナ表記のため辞書は不要）
  ゆふいんの森: 'ゆふいんのもり',
  // 列車種別
  区間快速: 'くかんかいそく',
  快速: 'かいそく',
  特急: 'とっきゅう',
  臨時: 'りんじ',
  普通: 'ふつう',
  // 路線
  鹿児島本線: 'かごしまほんせん',
  長崎本線: 'ながさきほんせん',
  久大本線: 'きゅうだいほんせん',
  福北ゆたか線: 'ふくほくゆたかせん',
  // 基本的な語
  黄色い線: 'きいろいせん',
});

export const READING_LIMITS = Object.freeze({ entries: 300, surface: 24, reading: 48 });

/** 読みとして使える文字（ひらがな・カタカナ・長音・中黒・読点・英数字・空白・句読点）か */
export function validReading(text) {
  return /^[ぁ-ゖァ-ヺー・・、。,.\sA-Za-z0-9０-９ａ-ｚＡ-Ｚ]+$/.test(String(text || ''));
}

/** 利用者辞書を正規化する。不正な項目は捨てる */
export function normalizeReadings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(raw)) {
    const surface = String(k).trim().slice(0, READING_LIMITS.surface);
    const reading = String(v ?? '').trim().slice(0, READING_LIMITS.reading);
    if (!surface || !reading || !validReading(reading)) continue;
    out[surface] = reading;
    if (++n >= READING_LIMITS.entries) break;
  }
  return out;
}

/** 有効な辞書（利用者辞書が標準辞書より優先） */
export function effectiveReadings(user, useBuiltin = true) {
  return { ...(useBuiltin ? BUILTIN_READINGS : {}), ...normalizeReadings(user) };
}

/**
 * 文字列の中の表記を読みに置き換える。長い表記を優先し、置き換えた部分は再度置き換えない。
 * @returns {string}
 */
export function applyReadings(text, dict) {
  const s = String(text ?? '');
  const keys = Object.keys(dict || {}).sort((a, b) => b.length - a.length);
  if (!keys.length) return s;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const k = keys.find((key) => s.startsWith(key, i));
    if (k) {
      out += dict[k];
      i += k.length;
    } else {
      out += s[i];
      i += 1;
    }
  }
  return out;
}

/** 文章中に辞書にある表記が何個あるか（確認表示用）。{ 表記: 回数 } */
export function findHits(text, dict) {
  const hits = {};
  const s = String(text ?? '');
  const keys = Object.keys(dict || {}).sort((a, b) => b.length - a.length);
  let i = 0;
  while (i < s.length) {
    const k = keys.find((key) => s.startsWith(key, i));
    if (k) {
      hits[k] = (hits[k] || 0) + 1;
      i += k.length;
    } else i += 1;
  }
  return hits;
}
