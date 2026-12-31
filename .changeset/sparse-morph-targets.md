---
"@webxr-jp/avatar-optimizer": minor
---

`exportVRM` がモーフターゲットを glTF の sparse accessor で書き出すようにして、ファイルを小さくする

表情のモーフは大半の頂点で差分が 0 なのに、全頂点ぶんの値を書き出していた。
差分が 0 でない頂点だけを書き出す。値は変わらない（小さくならないモーフは従来の形式のまま）。
sparse accessor は glTF 2.0 の標準機能で、three.js の GLTFLoader と UniVRM が対応している。
