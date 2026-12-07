# CLAUDE.md — STATION CORE 開発方針

本ファイルは、本リポジトリで作業する開発者（人・AI）向けの方針・制約・品質基準です。作業前に必ず読んでください。

## 開発状況：Ver.1.0 RC1（2026-12-07・初期開発完了）

- v19 の公開をもって初期開発を完了。試験運用版を **Ver.1.0 RC1** として管理し、以降は店舗での実機試験に移行する。
- **開発凍結**：重大な不具合の修正を除き、新機能開発・追加調査・デザイン変更はしない（所有者の指示）。再開は所有者の指示があったときだけ。状態と再開手順は `docs/09`、実ダイヤは `docs/13`。

## プロジェクトの性格

- STATION CORE は **非公式の趣味用シミュレーター**。実際の鉄道運行・旅客案内・保安装置の制御に使える、または公式仕様であるかのような表現をしない。
- 実物の仕様が確認できない箇所は「暫定」と明記して実装する。推測を事実として docs・コード・UI に書かない。
- サンプルデータ（ダイヤ等）は **架空** と明記する（`meta.fictional: true` と注記）。
- 実在事業者のロゴ・商標画像・公式書体などを同梱しない。

## 技術的制約

- HTML5 / CSS3 / Vanilla JavaScript（ES Modules）。**ビルド工程・フレームワーク・実行時の外部依存を追加しない。**
- GitHub Pages（静的配信）で動作すること。有料 API・有料ライブラリ・外部サーバーを使わない。CDN からの読み込みもしない。
- 保存は LocalStorage。駅ごとにキー `stationcore:v2:station:<駅ID>`（`js/stations/registry.js` の `stationStorageKey`）。旧キー `stationcore:v1:state` は博多駅へ複写して引き継ぐ（削除しない）。スキーマ変更時は `schemaVersion` を上げ、`js/core/store.js` の `migrateState` に移行処理を書く（現行 6）。年代ごとの保存先は `...:<駅ID>@<年代ID>`。
- 主要対象は **iPad Safari 横画面**（iPadOS 15.4 以降を想定）。Safari 非対応の API（例：Canvas の `ctx.filter`）を使わない。タッチ対象は 44px 以上、入力欄の文字は 16px 以上（自動拡大防止）。
- 依存パッケージ（devDependencies を含む）は原則追加しない。テストは `node:test`、ブラウザテストは環境にある Playwright を使う。

## 設計方針

- `js/core/`（`timetable.js`・`holidays.js`・`backup.js` を含む）と `js/led/bitmap.js`・`digits.js`、`js/display/board.js`・`layout.js`、`js/lcd/spec.js`・`content.js`、`js/board/rotation.js`、`js/stations/`、`js/core/interior.js`、`js/audio/` の `config.js`・`scheduler.js`・`queue.js`・`texts.js`・`reading.js`・`synth.js`・`leader.js`、`js/core/quickentry.js`・`js/flap/` の `hakata1974.js`・`board-model.js`・`prefs.js`・`seed.js` は **DOM 非依存** を保ち、単体テストで検証する。
- LCD発車標の寸法・配色・書体は `js/lcd/spec.js` だけに置く。写真で確認できない値には `provisional: true` を付ける。
- 複数駅：駅ごとの設定は駅プロファイル（`js/stations/`）と駅ごとの状態に置く。準備中の駅には設備仕様（路線・のりば・表示器構成）を作らない（JR九州 直方駅は利用可能。LCD は暫定仕様。駅ごとの路線集合は `setActiveLineIds`）。
- 音声・夜間輝度・スリープ抑止などは初期設定ですべて OFF。表示の生成・更新は音声設定を参照しない。音声の外部 API・有料サービスを使わない（音声合成・標準の生成音は一切使わない。再生は利用者登録の MP3・WAV のみで、未登録・読込失敗は無音）。実在事業者の放送音源・チャイム・既存の駅音源を同梱しない（利用者が登録する方式。`docs/04_音響機能設計方針.md`）。
- 表示内容の生成（`schedule.js` / `board.js`）と描画（`led/renderer.js`）を分ける。新しい表示器はこの分離に従って追加する。
- 状態変更は必ず `store.update()` を経由する。表示画面は状態を書き込まない。
- 列車状態の変更は `model.setStatus()`、番線変更は `model.changePlatform()` を入口とする（将来の連動装置・CTC・模型連携からも同じ入口を使う）。
- 時刻比較は営業日区切りを考慮した `toServiceSec()` を使う。時刻・日付は日本標準時で扱う（`jstParts` / `jstMs` / `serviceDateOf`）。端末のタイムゾーン・`new Date()` の地方時を使わない。
- 実ダイヤ：表示・操作の列車は `timetable.js` の `boardTrains()` / `activeTrains()` から取り、係員操作は `updateActiveTrain()` を通す（実ダイヤでは営業日ごとの上書き）。`state.trains` を直接読むのは試験用ダイヤの管理だけにする。
- **実ダイヤ（実在の時刻表データ）をリポジトリに収録しない**。利用許諾（公開再配布の範囲）が確認できるまで保留（`docs/05_情報源と利用条件.md`）。博多・直方の実ダイヤは所有者が端末へ取り込む方式（変換ツール `tools/build-real-timetable.mjs`、`local-data/` は .gitignore。`docs/13`）。時刻表サイトの自動取得機能を作らない。テストデータは架空にする。
- 新しい JS ファイルを追加したら `sw.js` の保存対象に加える（単体テストで確認している）。

## デザイン品質基準

- 一般的な Web ダッシュボード風・既製テンプレート風の UI にしない。
- 過剰な角丸（2px を超える）、グラデーションの多用、装飾目的の絵文字、不要なアニメーションを使わない（LED の「接近」点滅とスクロールは機能上必要なもの）。
- 発車案内表示と操作卓は別ページとして明確に分離する。
- LED 表示は、ドットピッチを装置ピクセルの整数に揃える、消灯ドットを描く、字間・ドット間隔を一定に保つ、欄からはみ出さない（横縮小）こと。
- 操作卓は業務用端末としての視認性（高コントラスト、等幅数字、状態の色分け）と操作性（大きなボタン、破壊的操作の確認）を優先する。

## 年代・反転フラップ・同期（Phase 4〜5 の要点。同期は凍結）

- 年代（edition）：博多駅は `current`（LCD・LED）と `jnr1974`（1974年・国鉄・反転フラップ式・暫定）。保存先は `...:<駅ID>` と `...:<駅ID>@jnr1974` で独立。表示器の種類は年代の `display`（未指定は LCD）。`menu: false` の年代はメニューに載せない（デザイン承認まで。確認用 `index.html?preview=1`）。
- 歴史考証（docs/08）：確認(A)／未確認(U)／暫定(P)を区別する。番線・停車・外観は未確認。時刻は架空。**事実でないことを事実として書かない。**
- 反転フラップの表示設定（区画・行数・速度・動作音）は端末ごとの `stationcore:flap:prefs:v1`（`js/flap/prefs.js`）。操作卓と発車標が共用し、storage イベントで反映する。
- **音響**：標準の生成音・ブラウザの音声合成は使わない（`js/audio/synth.js` は削除済み。単体テストが禁止 API を静的に検査する）。再生は利用者登録の MP3・WAV のみ。未登録・失敗は無音。音源ファイルは通信・書き出しに載せない。
- **同期（Phase 5）は凍結中**（2026-12-06 方針変更）：通信・遠隔操作は行わず、各端末が GitHub Pages の URL を開いて表示する運用を維持する。同期の試験実装（`js/sync/`・`tools/relay.mjs`・端末管理・店舗内 LAN 方式の途中）は **本番（main）に含めず**、作業ブランチ `claude/phase5b-device-management`（設計・暗号・セッションは `claude/phase5-sync-design`）に保存。再開は所有者の指示があったときだけ（docs/10）。外部サービス登録・サーバー構築・課金は引き続き不要。
- 開発状況・保留事項・再開手順は `docs/09_開発状況と再開手順.md`。新しいセッションは CLAUDE.md → docs/09 → docs/10 の順に読む。

## テスト

```bash
npm test            # 単体テスト
npm run test:e2e    # ブラウザテスト（Playwright/Chromium。Phase 1: run.cjs、Phase 2: phase2.cjs、Phase 2B: phase2b.cjs、Phase 3: phase3.cjs・phase3b.cjs。Phase 4: flap-board.cjs・flap-sound.cjs・flap-console.cjs・flap-stability.cjs・flap-operations.cjs。他に msgcolor・clock・clock-audio・random-audio・quickentry-coverage・flap-lab・always-on・trial-run。長時間稼働の計測は `npm run test:soak`。tests/e2e/output にスクリーンショット。E2E_BASE=<URL> で公開サイトに対して実行）
```

- 機能追加・不具合修正時は単体テストを追加し、両テストが通ることを確認してからコミットする。
- 表示に関わる変更はスクリーンショットで目視確認する。

## 文書

- `docs/01_基本設計書.md`、`docs/02_機能仕様書.md`、`docs/03_データ構造定義書.md`、`docs/04_音響機能設計方針.md` を実装と同期させる（日本語）。`docs/08`（1974年の歴史考証）、`docs/09`（開発状況・再開手順）、`docs/10`（Phase 5 の調査と設計）も更新する。
- 変更は `CHANGELOG.md` に記録する。

## ブランチ運用

- 作業は作業ブランチで行い、`main` へのマージは所有者の承認を得てから行う。

## 今後の拡張予定（参考）

電子連動装置、CTC、PRC（自動進路制御）、駅放送、鉄道模型との連携、複数端末間の連動（現状は同一ブラウザ内のみ。設計は docs/10）。
