---
"@webxr-jp/avatar-optimizer": patch
---

WebGPURenderer で描画したモデルを `optimizeModel` に渡すと、ジオメトリのマージに失敗することがある不具合を修正

WebGPURenderer は描画したメッシュの `skinIndex` を `Uint32Array` に差し替えるため、
描画されていないメッシュや簡略化で作り直したメッシュと配列の型が食い違い、`ASSET_ERROR` になっていた。
次のどちらかの場合に起きる

- カメラの画角から外れるなどして、一部のメッシュだけが描画されていた
- `simplify` を指定し、頂点が削減されないメッシュがあった

マージの前に `skinIndex` を `Uint16Array` に揃えるようにした。
あわせて、`skinIndex` が `Uint8Array` のメッシュを統合してボーンが 256 本を超えると、
ボーン番号が桁あふれして別のボーンに追従する不具合も直る
