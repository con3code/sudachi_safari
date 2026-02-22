# システム仕様書

## 1. 目的

Sudachi の形態素解析を JavaScript で利用し、Safari Web Extension の popup から A/B/C モード解析を実行できること。
加えて、iOS/macOS ホストアプリで SudachiDict Full を管理し、拡張へ辞書を供給できること。

## 2. 対応プラットフォーム

- Node.js (CLIデモ)
- Safari Web Extension (Manifest V3)
- iOS/iPadOS 15.4+
- macOS 15.4+

## 3. 機能要件

### FR-01 解析機能

- 入力テキストを Sudachi で解析できること。
- 解析モード `A/B/C` を選択できること（popup デフォルトは `C`）。
- 出力は以下カラムのTSV行であること。
  - `surface`
  - `reading_katakana`
  - `reading_hiragana`
  - `normalized`
  - `part_of_speech`

### FR-02 Full 辞書の管理

- ホストアプリ画面から Full 辞書のダウンロード・削除ができること。
- ダウンロード進捗と状態メッセージを表示できること。
- ダウンロード済みの場合、ボタン表示は「ダウンロード済み」になること。

### FR-03 辞書の供給経路

- 拡張は native messaging で辞書状態を取得できること。
- 辞書実体は `read_dictionary_chunk` で分割取得できること。
- native 経路が使えない場合、リモート配布ZIPを取得・展開して `.dic` を得られること。

### FR-04 高速化

- popup は可能な限り background service worker で解析すること。
- background 側で tokenizer を再利用し、初期化コストを削減すること。
- 永続キャッシュON時は IndexedDB を使って辞書バイト列を再利用すること。

### FR-05 永続キャッシュ切替

- ホストアプリUIのチェックボックスで永続キャッシュを ON/OFF できること。
- ON/OFF状態を native messaging の `dictionary_status` に反映すること。
- OFFに切り替えた際は、拡張の永続キャッシュを削除すること。

## 4. 非機能要件

- 拡張側のCSPは WASM 実行に必要な設定を持つこと。
- 辞書ファイル最小サイズを検証し、不正サイズを拒否すること（1,000,000 bytes 未満は無効）。
- エラー時は popup/ホスト画面でユーザー可読なメッセージを返すこと。

## 5. ストレージ要件

- 共有辞書保存先は App Group コンテナ配下。
  - グループID: `group.com.con3.Sudachi-Safari-Demo`
  - 保存ファイル名: `system_full.dic`
- 拡張の永続キャッシュ（任意）は IndexedDB を使用。

## 6. 外部依存

- npm: `sudachi`, `sudachi-wasm333`, `esbuild`
- 辞書配布元
  - 公式エイリアス: `https://sudachi.s3.ap-northeast-1.amazonaws.com/sudachidict/sudachi-dictionary-latest-full.zip`
  - GitHub Releases API: `WorksApplications/SudachiDict`
