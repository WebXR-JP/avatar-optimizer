# @webxr-jp/texture-compression

## 0.2.1

### Patch Changes

- a284b4a: KTX2 圧縮オプションの項目を省略すると、Zstandard 超圧縮が効かない不具合を修正

  `textureCompression: {}` のように一部の項目を省略すると、`undefined` が既定値を上書きし、
  超圧縮なしの大きなファイルが出力されていた。省略した項目には既定値が使われるようになる。

  あわせて、`textureCompression.quality` の既定値を `2`（Default）から `0`（Fastest）に改めた。
  ドキュメントの既定値は `2` だったが、同じ不具合により実際には `0` で圧縮されていたため、
  省略していた場合の画質と圧縮時間は変わらない。画質を上げるときは `quality` を指定する
  （`2` では圧縮に数倍以上の時間がかかる）。`compressToKtx2` を直接呼ぶ場合の既定値は `2` のまま

## 0.2.0

### Minor Changes

- 6b4dbcd: Basis エンコーダーの WASM を再ビルドし、入力画像の上限を 6,291,456 ピクセル（2048×3072）から 4096×4096 に引き上げました。これまで失敗していた 4096px テクスチャの KTX2 圧縮（ミップマップあり / なし）ができます。再ビルド手順は `scripts/build-wasm.sh`（`build:wasm`）にまとめています。あわせて Node 向けビルド（`exports` の `node` 条件）を追加し、Node では WASM をファイルから読み込むため Vite の `?url` import に依存せず `initBasisEncoder` / `compressToKtx2` を使えるようにしました。ブラウザ / バンドラー向けの読み込み方法は変わりません。

## 0.1.1

### Patch Changes

- 8e72ddd: KTX2圧縮でsRGB転送関数が指定されず、カラーテクスチャがリニア扱いになり表示が白く浮く問題を修正。`Ktx2CompressionOptions`に`srgb`オプションを追加し、`MToonAtlasExporterPlugin`はテクスチャの`colorSpace`から自動判定して渡す
