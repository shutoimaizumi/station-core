/**
 * 発車標のドット配置（暫定設計）
 *
 * 1 行 = 16 ドット。列車行は横 480 ドット。各欄の位置は表示板の印刷銘板
 * （欄見出し）の配置にも使う。実物の寸法・欄構成を写したものではない。
 */
export const LINE_H = 16;
export const BOARD_W = 480;
export const CLOCK_W = 112;

export const FIELDS = Object.freeze({
  type: { x: 0, w: 64, align: 'center', label: { ja: '種別', en: 'Type' } },
  name: { x: 68, w: 124, align: 'left', label: { ja: '列車名', en: 'Train' } },
  time: { x: 196, w: 42, align: 'center', label: { ja: '発車時刻', en: 'Time' } },
  dest: { x: 244, w: 112, align: 'center', label: { ja: '行先', en: 'For' } },
  platform: { x: 360, w: 28, align: 'center', label: { ja: 'のりば', en: 'Track' } },
  remark: { x: 392, w: 88, align: 'center', label: { ja: '備考', en: 'Remarks' } },
});

export const FIELD_ORDER = ['type', 'name', 'time', 'dest', 'platform', 'remark'];
