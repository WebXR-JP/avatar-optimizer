---
"@webxr-jp/texture-compression": patch
"@webxr-jp/mtoon-atlas": patch
"@webxr-jp/avatar-optimizer": patch
---

KTX2 圧縮オプションの項目を省略すると、Zstandard 超圧縮が効かない不具合を修正

`textureCompression: {}` のように一部の項目を省略すると、`undefined` が既定値を上書きし、
超圧縮なしの大きなファイルが出力されていた。省略した項目には既定値が使われるようになる。

あわせて、`textureCompression.quality` の既定値を `2`（Default）から `0`（Fastest）に改めた。
ドキュメントの既定値は `2` だったが、同じ不具合により実際には `0` で圧縮されていたため、
省略していた場合の画質と圧縮時間は変わらない。画質を上げるときは `quality` を指定する
（`2` では圧縮に数倍以上の時間がかかる）。`compressToKtx2` を直接呼ぶ場合の既定値は `2` のまま
