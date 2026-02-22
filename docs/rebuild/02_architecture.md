# アーキテクチャ仕様

## 1. 全体構成

- JSライブラリ
  - `src/sudachi-adapter.js`: Sudachi WASM/legacy 呼び出し統合
  - `src/index.js`: 外部公開エントリ
- 拡張 (WebExtension)
  - `src/extension/popup.js`: UI制御と解析起動
  - `src/extension/background.js`: 解析本体、辞書キャッシュ、native relay
  - `src/extension/native-bridge.js`: native messaging通信・辞書chunk取得
  - `src/extension/analysis-service.js`: popupローカル解析フロー
- Swiftホスト/拡張
  - `Shared (App)/ViewController.swift`: ホスト画面ブリッジ
  - `Shared (App)/HostDictionaryManager.swift`: DL進捗管理
  - `Shared (Core)/*`: 辞書URL解決、保存、展開、設定保存
  - `Shared (Extension)/SafariWebExtensionHandler.swift`: native message入口
  - `Shared (Extension)/SudachiNativeMessageRouter.swift`: actionルーティング

## 2. 解析フロー

1. popup 初期化時に `sudachi-background-prepare` を送信。
2. background が辞書準備 (`ensurePreparedDictionary`) を実行。
3. 解析ボタンクリック時に popup が `sudachi-background-analyze` を送信。
4. background が `SudachiStateless.tokenize_raw` を実行し結果文字列を返却。
5. background が利用不可の場合のみ popup ローカル解析へフォールバック。

## 3. 辞書解決フロー

### 優先順位

1. native messaging 経由で Swift 保持辞書を chunk 取得
2. GitHub Releases から最適資産URL解決（`.dic` 優先、次に `.zip`）
3. 公式 latest full ZIP URL

### ZIP処理

- popup 側: `DecompressionStream("deflate-raw")` で展開
- Swift 側: 
  - macOS: `/usr/bin/ditto`
  - iOS: zlib を使うポータブルZIP展開

## 4. キャッシュ戦略

### メモリキャッシュ

- popup: `fullWasmDictionaryCache`, `remoteFullArchiveDictionaryCache`
- background: `preparedDictionary`, `backgroundTokenizer`
- native-bridge: `dictionaryBytesCache`

### 永続キャッシュ（ON/OFF対象）

- 実体: background の IndexedDB
  - DB名: `sudachi-dictionary-cache`
  - store: `dictionary`
  - record id: `active`
- キー: `path|size|updated_at`
- ON: 読み込み/書き込み有効
- OFF: 永続レコード削除（以降は永続参照しない）

## 5. 設定伝播

1. ホストUIチェックボックス変更
2. `set-persistent-cache` を WebView ブリッジ送信
3. `SudachiSettingsStore` に保存
4. `dictionary_status` に `persistent_cache_enabled` を含めて返却
5. background が次回準備時に反映
