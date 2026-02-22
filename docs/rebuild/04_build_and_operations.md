# 構築・運用手順書

## 1. 前提

- Node.js 18+
- npm
- Xcode 15+
- Apple Developer Signing 設定
- App Group: `group.com.con3.Sudachi-Safari-Demo`

## 2. JavaScript 側ビルド

```bash
npm install
npm run build
```

生成物:

- `dist/extension/manifest.json`
- `dist/extension/popup.html`
- `dist/extension/popup.js`
- `dist/extension/background.js`

## 3. Node 動作確認

```bash
npm run demo:node -- "京都大学で自然言語処理を研究しています。"
```

## 4. Safari App/Extension 構築

1. `safari-app/Sudachi Safari Demo/Sudachi Safari Demo.xcodeproj` を開く
2. Team / Bundle Identifier / Signing を設定
3. `Sudachi Safari Demo (macOS)` または `Sudachi Safari Demo (iOS)` を実行
4. Safariで拡張を有効化

## 5. 初期運用手順

1. ホストアプリ画面で Full 辞書をダウンロード
2. 必要に応じて「永続キャッシュを有効化」をON
3. 拡張 popup で mode (`A/B/C`) を選択して解析実行

## 6. ダウンロード仕様（運用観点）

- 第1候補: 公式 latest full ZIP 解決
- 第2候補: GitHub Releases の最新/履歴 assets
- 失敗時は代替URLへ自動再試行

## 7. 主要設定値

- 辞書保存名: `system_full.dic`
- 最小有効サイズ: `1,000,000` bytes
- deployment target: iOS/macOS ともに `15.4`

## 8. 本番向けチェックリスト

- Bundle ID と native host ID が一致している
- App Group が App/Extension 双方に付与されている
- `manifest.json` の CSP/host_permissions が必要ドメインを含む
- Full辞書ダウンロード、削除、再ダウンロードが通る
- popup で mode A/B/C が反映される
