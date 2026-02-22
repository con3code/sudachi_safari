# sudachi_js

Sudachi (https://github.com/WorksApplications/Sudachi) を JavaScript で利用するための最小構成です。  
この実装は純粋な書き直しではなく、`sudachi.rs` の WASM 実装を npm パッケージ経由で利用しています。

## できること

- Node.js で Sudachi 形態素解析を実行
- 同じコードを Safari Web Extension の popup で実行

## セットアップ

```bash
npm install
```

## 再構築ドキュメント

- `docs/rebuild/README.md`
- `docs/repository_structure.md`

## Node で試す

```bash
npm run demo:node -- "京都大学で自然言語処理を研究しています。"
```

## Safari 機能拡張をビルド

```bash
npm run build
```

出力先:

- `dist/extension/manifest.json`
- `dist/extension/popup.html`
- `dist/extension/popup.js`

## Safari への取り込み

1. `xcrun safari-web-extension-converter dist/extension --project-location ./safari-app`
2. 生成された Xcode プロジェクトを開く
3. Signing 設定後に実行

## 実装メモ

- トークン化APIは `src/sudachi-adapter.js` に集約
- `tokenize()` の返却型が文字列/配列の両方に対応
- モードは `A/B/C` を選択可能

## 再利用向けモジュール構成

- `src/index.js`: 外部公開用エントリ
- `src/sudachi-adapter.js`: WASM Sudachi の共通ラッパー（トークン化と整形）
- `src/extension/native-bridge.js`: Safari extension からホストアプリへの native messaging 共通処理
- `src/extension/analysis-service.js`: `wasm333` ベースの解析フロー（Full辞書が読めない場合は内蔵WASM辞書へフォールバック）
- `src/extension/popup.js`: popup UI と Full辞書入力解決（Swift辞書バイト優先 + リモート資産フォールバック）
- `src/extension/background.js`: Service Worker側の解析実行と辞書キャッシュ（メモリ + IndexedDB）
- `safari-app/.../Shared (Core)/*`: Swift共通コア（設定・辞書保存・GitHub release解決・zip展開・辞書リポジトリ）
- `safari-app/.../Shared (App)/HostDictionaryManager.swift`: ホストアプリの辞書DL/削除/進捗管理
- `safari-app/.../Shared (App)/ViewController.swift`: ホスト画面のWebViewブリッジ
- `safari-app/.../Shared (Extension)/SudachiNativeMessageRouter.swift`: native messagingアクションのルーティング
- `safari-app/.../Shared (Extension)/SafariWebExtensionHandler.swift`: Safari extensionエントリポイント

## 他プロジェクトでの最小利用例

```js
import { tokenizeSudachi, formatTokenRows } from "sudachi-js-safari";

const tokens = await tokenizeSudachi("京都大学で自然言語処理を研究しています。", { mode: "C" });
console.log(formatTokenRows(tokens).join("\n"));
```

`tokenizeSudachi` は非同期APIです。  
Full辞書WASMを使う場合は `dictionaryURL`（例: `file:///.../system_full.dic`）を渡してください。

`dictionaryBytes`（`Uint8Array`）を渡すと、`wasm333.initialize_from_bytes()` で
Swift側で管理している辞書データを直接利用できます。

Safari拡張でホスト連携を使う場合は、`native-bridge.js` と `analysis-service.js` を流用すると、
通信処理とフォールバックロジックをそのまま再利用できます。

Swift側を別プロジェクトで再利用する場合は、最低限 `Shared (Core)` をコピーし、
用途に応じて `HostDictionaryManager.swift`（ホスト側）または
`SudachiNativeMessageRouter.swift`（拡張側）を組み合わせる構成を推奨します。

## iOS/macOS/iPadOS の Full 辞書動作

- iOS/macOS/iPadOS のホストアプリ画面から Full 辞書のダウンロード / 削除 / 進捗確認ができます。
- ホストアプリ画面の「永続キャッシュを有効化」チェックボックスで、拡張側の IndexedDB 永続キャッシュを ON/OFF できます。
- エンジン切り替えは廃止し、常に `Full辞書 + wasm333` の経路を使用します。
- popup の解析モードは `A/B/C` を切り替え可能で、初期値は `C` です。
- Full辞書が読み込めない場合は、警告を出したうえで内蔵WASM辞書へフォールバックして解析を継続します。
- 辞書入力経路は「Swift側辞書バイト取得（`read_dictionary_chunk`）を最優先」にし、
  利用できない環境ではリモート配布資産（`full.zip` など）から `.dic` を展開して利用します。

## 注意点

- 本リポジトリは Sudachi 辞書データを npm 依存として扱います
- 辞書サイズの都合でバンドルサイズは大きくなります
