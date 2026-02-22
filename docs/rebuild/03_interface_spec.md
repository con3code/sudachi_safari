# インターフェース仕様書

## 1. JS公開API (`src/index.js`)

### `tokenizeSudachi(text, options)`

- 入力
  - `text: string`
  - `options.mode: "A" | "B" | "C"`（省略時 `C`）
  - `options.dictionaryURL?: string`
  - `options.dictionaryPath?: string` (Node)
  - `options.dictionaryBytes?: Uint8Array`
  - `options.dictionaryKey?: string`
- 出力
  - token 配列（実体は sudachi/sudachi-wasm333 の token）

### `formatTokenRows(tokens)`

- 入力: token配列
- 出力: `string[]`（TSV行）

## 2. popup ⇔ background (`runtime.sendMessage`)

### 2.1 `sudachi-background-prepare`

- request
```json
{ "type": "sudachi-background-prepare" }
```
- response
```json
{ "ok": true, "dictionary_key": "..." }
```

### 2.2 `sudachi-background-analyze`

- request
```json
{ "type": "sudachi-background-analyze", "text": "国家公務員", "mode": "C" }
```
- response
```json
{ "ok": true, "output": "[実行] WASM(Full辞書) mode=C\n..." }
```

### 2.3 native relay (`sudachi-native-relay`)

- request
```json
{ "type": "sudachi-native-relay", "hostId": "...", "payload": { "action": "dictionary_status" } }
```
- response
```json
{ "ok": true, "result": { "ok": true, "action": "dictionary_status", "dictionary": { "exists": true } } }
```

## 3. Extension JS ⇔ Swift Native Message

### 3.1 `ping`
- request: `{ "action": "ping" }`
- response: `{ "ok": true, "action": "ping" }`

### 3.2 `ensure_dictionary`
- request: `{ "action": "ensure_dictionary" }`
- response: `{ "ok": true, "action": "ensure_dictionary", "dictionary": { ... } }`

### 3.3 `dictionary_status`
- request: `{ "action": "dictionary_status" }`
- response:
```json
{
  "ok": true,
  "action": "dictionary_status",
  "dictionary": {
    "exists": true,
    "path": ".../system_full.dic",
    "size": 123456789,
    "source": "local",
    "updated_at": "2026-02-22T..."
  },
  "preferred_engine": "full",
  "persistent_cache_enabled": true
}
```

### 3.4 `read_dictionary_chunk`
- request: `{ "action": "read_dictionary_chunk", "offset": 0, "length": 524288 }`
- response:
```json
{
  "ok": true,
  "action": "read_dictionary_chunk",
  "offset": 0,
  "next_offset": 524288,
  "total_size": 123456789,
  "bytes_read": 524288,
  "chunk_base64": "...",
  "eof": false
}
```

## 4. Host WebView JS ⇔ ViewController

### 4.1 ホスト画面から送る action

- `open-preferences`
- `host-init`
- `download-full-dictionary`
- `delete-full-dictionary`
- `poll-dictionary-progress`
- `set-persistent-cache`（`enabled: Bool` 必須）

### 4.2 ホストから画面へ返す payload (`window.__sudachiHostUpdate`)

```json
{
  "preferred_engine": "full",
  "dictionary": { "exists": true, "path": "...", "size": 0, "downloaded_at": "..." },
  "download": { "is_downloading": false, "progress": 1.0, "message": "ダウンロード完了" },
  "persistent_cache_enabled": true,
  "extension_enabled": true
}
```

## 5. エラー仕様

- native経路不可（Safari MV3制限/ホスト不一致等）の場合、JS側は警告文を返しフォールバック経路を試行。
- Full辞書を最終的に取得できない場合、警告を返しつつ内蔵WASM辞書で解析を継続（必要に応じて mode=C 再解析フォールバック）。
