/**
 * LCD発車標 デザイン仕様（DOM非依存）
 *
 * 基準：JR九州 博多駅 在来線 LCD発車標の実物写真（鹿児島本線下り・長崎本線の画面）。
 * 写真から読み取った比率を、論理解像度 1920×1080 に換算した値。写真は斜め下から撮影されて
 * いるため、寸法には数％程度の誤差がある。
 *
 * provisional: true の項目は写真で確認できない暫定値（英語表示、異常時表示、上り画面など）。
 * 実物の追加資料が得られた場合は、このファイルの値だけを修正すれば表示に反映される。
 */
export const LCD_W = 1920;
export const LCD_H = 1080;

export const LCD_SPEC = Object.freeze({
  width: LCD_W,
  height: LCD_H,

  colors: Object.freeze({
    background: '#050505',
    /** 見出し帯：淡い黄緑の地に黒字（写真準拠） */
    headingBg: '#e3eeb2',
    headingInk: '#141414',
    /** 行の区切り線：白に近い灰色（写真準拠） */
    separator: '#d6d6d2',
    /** 時刻・行先・のりば・普通（写真準拠） */
    text: '#f4f4f0',
    /** 快速・区間快速（写真準拠の黄緑） */
    rapid: '#d2ec3c',
    /** 特急・列車愛称（写真準拠の橙赤） */
    limited: '#ff5a24',
    /** 異常時の表示色（暫定） */
    alert: '#ff5a24',
    alertSub: '#ffcf3a',
  }),

  /** 書体：端末のゴシック体（太字）。時刻と番線の数字は欧文書体（暫定の近似）。 */
  fonts: Object.freeze({
    ja: '"Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","Noto Sans CJK JP","Yu Gothic","Meiryo","IPAGothic",sans-serif',
    digits: '"Helvetica Neue",Helvetica,Arial,"Hiragino Sans","Noto Sans JP",sans-serif',
  }),

  /** 縦方向：見出し帯 84、列車行 130（写真の比率 見出し:行 ≒ 0.65:1） */
  headingH: 84,
  rowH: 130,
  /** 区切り線の太さ（写真では盤面幅 912px に対し約 2px） */
  separatorW: 4,

  heading: Object.freeze({
    fontSize: 52,
    fontWeight: 500,
    lineX: 32,
    /** 方面表記の開始位置（写真では時刻欄の少し右から始まる） */
    dirX: 800,
    /** 異常時の運行状況表示（暫定） */
    statusX: 1500,
    statusW: 388,
  }),

  /**
   * 列車行の欄（x, w は論理px）。scaleX は文字の横幅の基準倍率（写真の字形の縦横比）。
   * 欄に収まらない場合は、さらに横方向へ縮小する（minScale まで。それでも収まらない場合は縦も縮める）。
   */
  columns: Object.freeze({
    /** 種別：左揃え。2文字種別は字間を空ける（写真「快 速」「特 急」） */
    type: Object.freeze({ x: 36, w: 236, wNoName: 700, fontSize: 74, fontWeight: 800, scaleX: 1, spread2: 0.7 }),
    /** 列車愛称＋号数（特急のみ）。写真では横方向にやや詰めた字形 */
    name: Object.freeze({ x: 282, w: 456, fontSize: 70, fontWeight: 800, scaleX: 0.86 }),
    /** 発車時刻：右揃え（写真では盤面幅の約39〜55％） */
    time: Object.freeze({ x: 744, w: 306, fontSize: 94, fontWeight: 700, scaleX: 1, letterSpacing: 2 }),
    /** 行先：左揃え */
    dest: Object.freeze({ x: 1080, w: 560, wWithRemark: 330, fontSize: 76, fontWeight: 800, scaleX: 1 }),
    /** 異常時の備考（暫定：写真に該当表示なし） */
    remark: Object.freeze({ x: 1420, w: 216, fontSize: 50, fontWeight: 800, scaleX: 0.9, provisional: true }),
    /** のりば：右揃え。数字は時刻と同じ大きさ、「のりば」は横に詰める（写真「6のりば」） */
    platform: Object.freeze({ x: 1660, w: 228, numSize: 96, labelSize: 72, labelScaleX: 0.7, fontWeight: 800 }),
  }),

  /** 併結列車の2段表示（写真「みどり４３号／(リレーかもめ)」「佐世保／(長崎)」） */
  coupled: Object.freeze({
    fontSize: 56,
    lineGap: 2,
    nameScaleX: 1,
    /** 1段目の号数は全角数字（写真準拠） */
    fullWidthDigits: true,
  }),

  /** 横縮小の下限（字形の縦横比）。これより細くなる長い文字列は縦も縮めて欄に収める */
  minScale: 0.45,

  /**
   * 画面構成。sections の rows は列車行数。
   * 画面B：鹿児島本線下り5列車＋長崎本線2列車（写真準拠）。
   * 画面A：鹿児島本線上り（暫定：下りと共通の配色・書体・文字配置で7列車）。
   */
  screens: Object.freeze({
    A: Object.freeze({ id: 'A', label: '鹿児島本線上り', sections: [{ line: 'kagoshima_up', rows: 7 }], provisional: true }),
    B: Object.freeze({
      id: 'B',
      label: '鹿児島本線下り・長崎本線',
      sections: [
        // 見出しの方面表記（写真：日田・由布院方面を含む）から、久大本線直通列車もこの欄に表示する
        { line: 'kagoshima_down', lines: ['kagoshima_down', 'kyudai'], rows: 5 },
        { line: 'nagasaki', rows: 2 },
      ],
    }),
  }),
});

/** 画面の使用高さ（見出し＋行） */
export function screenHeight(screen, spec = LCD_SPEC) {
  return screen.sections.reduce((h, s) => h + spec.headingH + s.rows * spec.rowH, 0);
}

/**
 * 直方駅（JR九州）の LCD 発車標（暫定）。実物の資料が不足しているため、博多駅の仕様（寸法・配色・書体・欄の配置）をそのまま使い、
 * 画面構成だけを直方駅用にする（A：博多方面 7 列車、B：折尾方面 7 列車）。博多駅の LCD_SPEC は変更しない。
 */
export const NOGATA_LCD_SPEC = Object.freeze({
  ...LCD_SPEC,
  provisional: true,
  screens: Object.freeze({
    A: Object.freeze({ id: 'A', label: '福北ゆたか線 博多方面', sections: [{ line: 'nogata_hakata', rows: 7 }], provisional: true }),
    B: Object.freeze({ id: 'B', label: '福北ゆたか線 折尾方面', sections: [{ line: 'nogata_orio', rows: 7 }], provisional: true }),
  }),
});
