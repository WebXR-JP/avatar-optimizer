---
"@webxr-jp/mtoon-atlas": patch
---

マットキャップが最初から KTX2 で入っている VRM を、最適化・書き出しできない不具合を修正

マットキャップはアトラス化されず元のテクスチャのまま使われるが、通常の MToon が使う KTX2 は
元のバイナリを記録していなかったため、`optimizeModel`（`textureCompression` 指定時）か `exportVRM` がエラーになっていた。
`MToonAtlasLoaderPlugin` が読み込み時にマットキャップの元のバイナリを記録し、再圧縮せずそのまま書き出すようにした
