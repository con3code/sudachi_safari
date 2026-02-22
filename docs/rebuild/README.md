# 再構築ドキュメントセット

このディレクトリは、現行コードベースをゼロから再構築するための仕様書セットです。

## 対象

- JavaScript パッケージ (`src/`, `scripts/`)
- Safari Web Extension (`src/extension/`)
- iOS/macOS ホストアプリ + 拡張 (`safari-app/`)

## 読む順番

1. `docs/rebuild/01_system_spec.md`
2. `docs/rebuild/02_architecture.md`
3. `docs/rebuild/03_interface_spec.md`
4. `docs/rebuild/04_build_and_operations.md`
5. `docs/rebuild/05_validation_and_troubleshooting.md`

## 注意

- 本仕様は現行実装準拠です。理想設計ではなく、実装済み挙動を基準にしています。
- 仕様変更時は、必ず `03_interface_spec.md` と `05_validation_and_troubleshooting.md` を同時更新してください。
