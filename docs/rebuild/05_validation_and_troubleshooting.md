# 検証・トラブルシューティング

## 1. 検証項目

### 1.1 ビルド

```bash
node --check src/extension/popup.js
node --check src/extension/background.js
npm run build
```

### 1.2 機能テスト

- ホスト画面
  - ダウンロード開始
  - 進捗表示
  - ダウンロード済み表示
  - 削除ボタン
  - 永続キャッシュON/OFF
- popup
  - A/B/Cの切替
  - Cモードで「国家公務員」が長単位になること
  - 解析結果に読み（カタカナ/ひらがな）が出ること

### 1.3 フォールバック確認

- native message を失敗させた状態で popup を実行
- リモートZIP経路に切り替わること
- Full辞書取得不可時に「解析中止」メッセージを出すこと

## 2. 性能確認

- 初回: 辞書ロード時間が長くなる（想定）
- 2回目以降:
  - background tokenizer 再利用で短縮
  - 永続キャッシュON時は再起動後も辞書ロード短縮

## 3. 既知の警告と意味

### `Invalid call to runtime.sendNativeMessage()`

- Safari環境で native messaging が呼べない経路にいる。
- 主因は host ID 不一致、対象コンテキスト非対応、もしくは実行環境制限。
- 実装上は relay/代替経路へフォールバックする。

### `ZIP終端(EOCD)が見つかりません`

- 取得ファイルがZIPでない、またはダウンロード不完全。
- URL・HTTPステータス・転送サイズを確認。

### `辞書ファイルサイズが不正です`

- 1,000,000 bytes 未満のため破損判定。
- 再ダウンロードし、失敗URLを切り分ける。

## 4. 切り分け順序

1. ホスト画面で辞書状態（exists/path/size）を確認
2. popup で `[実行] WASM(Full辞書)` が出るか確認
3. 警告が出る場合は native -> remote のどこで失敗したかを文面で特定
4. Bundle ID / App Group / host ID / entitlements を照合

## 5. 回帰防止ポイント

- `dictionary_status` のレスポンスキー変更時は JS側の `loadHostDictionaryStatus` を同時更新
- mode 既定値は `C` を維持
- 背景解析経路 (`background.js`) を優先し、popupローカルはフォールバックとして保持
- 永続キャッシュOFF時に古いIndexedDBを残さない
