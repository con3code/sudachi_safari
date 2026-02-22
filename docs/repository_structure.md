# Repository Structure

GitHub公開時の推奨管理対象を明確にするための構成ガイドです。

## Top-level

- `src/`:
  - JavaScript実装本体（ライブラリ + Safari extension ソース）
- `safari-app/`:
  - iOS/macOS ホストアプリ + Safari拡張のXcodeプロジェクト
- `scripts/`:
  - ビルドスクリプト
- `examples/`:
  - Node.js実行サンプル
- `docs/`:
  - 仕様書・運用ドキュメント

## Commit対象（含める）

- `src/**`
- `safari-app/**`（`xcuserdata` などのユーザー依存ファイルは除外）
- `scripts/**`
- `examples/**`
- `docs/**`
- `package.json`, `package-lock.json`, `README.md`, `.gitignore`

## Commit対象外（除外）

- `node_modules/`
- `dist/`
- `.deriveddata/`, `.deriveddata_local/`, `DerivedData/`, `build/`
- `.DS_Store`
- `.xcodebuild.log`

## 公開前チェック

1. `npm install`
2. `npm run build`
3. ホストアプリと拡張の起動確認
4. 不要生成物が作業ディレクトリに残っていないことを確認
