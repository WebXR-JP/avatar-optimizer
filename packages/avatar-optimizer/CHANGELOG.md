# @webxr-jp/avatar-optimizer

## 0.10.2

### Patch Changes

- 4f7a54a: テクスチャの端ちょうど（v = 1 など）を使う部分に、アトラスの黒が混ざって暗い線が出る不具合を修正

  アトラスの中でテクスチャを置く区画（スロット）の端を参照すると、補間で隣の区画の画素が半分混ざる。
  隣が空いていると背景の黒が混ざり、髪の縁などに暗い線が出ていた。
  区画のすぐ外の空いている 2 画素にも、縁の色を延ばすようにした。
  隣の区画で使っている画素は書き換えないので、隣の絵柄が境目まであるときは、これまでどおり混ざる

- f47a6aa: テクスチャを全面に描く区画の端に、隣の区画の色や黒が出ることがある不具合を修正

  UV が 0〜1 を超えるなどでテクスチャを全面に描く区画では、右端か上端が画素の中心ちょうどに来ると、端の 1 列が塗られない。
  そこに隣の区画の色か背景の黒が入っていたので、その区画自身の色で埋めるようにした。
  隣の区画で使われている範囲が境目から 1 画素以内にあるときは、隣の縁に色が混ざらないよう、これまでどおり隣の色にする。
  アトラスを 1024px や 512px にしたときに起きることがあり、既定の 2048px では起きない

## 0.10.1

### Patch Changes

- 03026ab: 輪郭線のある半透明の髪などが濃くなり、奥の眉などが透けなくなる不具合を修正

  半透明の統合メッシュで、輪郭線を本体より先に描いていた。このため半透明の部分に輪郭線の色が透け、
  輪郭線の書いた深度で奥の半透明が消えていた（0.10.0 で、この順が再読み込み後にも保たれるようになって表に出た）。
  three-vrm と同じく、本体 → 輪郭線の順に描くようにした。
  0.10.0 で書き出し済みの VRM は、元の VRM から最適化し直すと直る

## 0.10.0

### Minor Changes

- 03a2292: 表情で使うメッシュから、インデックスで参照されない頂点を取り除いて GPU メモリを減らす

  1 つの顔メッシュがマテリアルごとに複数のプリミティブへ分かれているモデルでは、
  どのプリミティブも顔全体の頂点とモーフを持ち、モーフのテクスチャが GPU 上でプリミティブ数だけ重複していた。
  各プリミティブを自分が描画する頂点だけに絞る。表情はすべて残り、見た目は変わらない。
  Vita / Vivi ではモーフの GPU メモリが 30.7MB から 4.2MB になる

  半透明の眉やまつげの描画順を変えないように、元の境界を決めている頂点は、描画されなくても
  プリミティブごとに残す（Vita / Vivi では 90 個弱）

  最適化後に `mesh.geometry` の頂点番号や頂点数が変わるため、最適化前の頂点番号を保存して使っている場合は注意

- 3c7f0cc: 使われないアトラス画像を作らないようにして、GPU メモリとファイルサイズを削減

  これまでは 9 種類のテクスチャスロットすべてに、中身が単色でもアトラス（既定 2048²）を作っていたため、
  最適化後のほうが GPU メモリを多く使うモデルがあった。次のスロットは合成しないようにした
  - どのマテリアルもテクスチャを持たないスロット
  - 最適化後のマテリアルが参照しないスロット（`matcapTexture` は元のテクスチャをそのまま使い、`outlineWidthMultiplyTexture` は未対応）
  - 先に作ったアトラスと絵柄が同じになるスロット（影色に本体色と同じ画像を指定したモデルなど）。1 枚のテクスチャを共有する

  この変更で、発光色だけを指定して発光テクスチャを持たないモデルは、最適化後も発光色が残るようになる
  （発光テクスチャを持つマテリアルが 1 つでも混ざっているモデルは、これまでどおり発光色が消える）

- f3bb792: `exportVRM` がモーフターゲットを glTF の sparse accessor で書き出すようにして、ファイルを小さくする

  表情のモーフは大半の頂点で差分が 0 なのに、全頂点ぶんの値を書き出していた。
  差分が 0 でない頂点だけを書き出す。値は変わらない（小さくならないモーフは従来の形式のまま）。
  sparse accessor は glTF 2.0 の標準機能で、three.js の GLTFLoader と UniVRM が対応している。

### Patch Changes

- 83e4d40: アトラス上の幅が 1 画素に満たない細い UV の島が、黒いまま残る不具合を修正

  アトラスには UV の島の部分だけを描いているため、画素の中心を 1 つも含まない細い島
  （服の縁取りなど）は何も塗られず、近くに別の島が無いと背景の黒が見えていた。
  細い島が通る画素を見つけ、元のテクスチャの色で塗ってから島の外側を埋めるようにした。
  線や点に潰れた UV の島も同じように塗る。map 以外のスロットと、WebGL / WebGPU のどちらの合成でも直る

- 3ffb379: 一部のマテリアルだけがマットキャップを持つモデルで、最適化後にマットキャップが消える・余分に乗る不具合を修正

  マットキャップはアトラス化されず、統合後のマテリアルには統合グループの先頭のマテリアルのものだけを渡していた。
  このため、先頭が持たないとほかのマテリアルのマットキャップが消え、先頭だけが持つと持たないマテリアルにも乗っていた
  - 統合グループの中で使われているマットキャップを使い、持たないマテリアルには乗らないようにした
  - 異なるマットキャップが混在するときは種類ごとに統合グループを分ける。
    2 種類目からのグループのキーとメッシュ名には `_matcap2` のような接尾辞が付き、
    ドローコールは増えた種類ごとに 1 回（輪郭線があれば 2 回）増える
  - `textureCompression` の指定時に、先頭以外のマテリアルが持つマットキャップも KTX2 に圧縮する。
    既に圧縮済みのものと、縦横が 4 の倍数でないものは、圧縮せず元のまま使う

- a284b4a: KTX2 圧縮オプションの項目を省略すると、Zstandard 超圧縮が効かない不具合を修正

  `textureCompression: {}` のように一部の項目を省略すると、`undefined` が既定値を上書きし、
  超圧縮なしの大きなファイルが出力されていた。省略した項目には既定値が使われるようになる。

  あわせて、`textureCompression.quality` の既定値を `2`（Default）から `0`（Fastest）に改めた。
  ドキュメントの既定値は `2` だったが、同じ不具合により実際には `0` で圧縮されていたため、
  省略していた場合の画質と圧縮時間は変わらない。画質を上げるときは `quality` を指定する
  （`2` では圧縮に数倍以上の時間がかかる）。`compressToKtx2` を直接呼ぶ場合の既定値は `2` のまま

- 44c8415: 初期姿勢がスキンの基準姿勢（inverseBindMatrices）と違うモデルで、最適化後に頂点がずれる不具合を修正

  親指を曲げた状態や首を傾けた状態で保存されたモデルでは、統合の補正行列を先頭のジョイントだけから求めていたため、
  そのボーンに付いた手袋や髪の頂点が基準姿勢へ戻っていた。ジョイント間で補正が一致しないメッシュは、
  頂点ごとに現在の姿勢へ焼き込んでから統合するようにした。

  VRM0→1 マイグレーションでも同じ理由で、統合されないメッシュ（表情付きの顔など）の姿勢が消えていたため、
  モーフターゲットも含めて現在の姿勢へ焼き込んでから変換するようにした。
  補正が一様なモデル（UniVRM の VRM 0.x 出力など）の結果は変わらない

- dd3714f: 半透明のマテリアルが複数の統合メッシュに分かれるモデルで、カメラの向きによって重なり順が入れ替わる不具合を修正

  片面 / 両面やマットキャップの種類で分かれた半透明の統合メッシュは `renderOrder` が同じで、three.js が奥行きで並べ替えていた。
  輪郭線は最適化直後だけ本体より先に描かれ、再読み込み後は本体と同じ値に戻っていた
  - 同じレンダーモードの中で、統合グループごとに違う `renderOrder` を付ける。最後のグループが従来の値（0 / 19）で、
    前のグループほど 1 未満の差で小さくする。深度書き込みありの半透明を、なしのものより先に描く規則は変わらない。
    統合から除外したメッシュにもグループと同じ値を付ける
  - グループの順は、元のモデルの描画順の指定（`renderQueue` など）に従う。指定が同じなら片面 → 両面、マットキャップの種類の順にする
  - 半透明メッシュの `renderOrder` を `XRIFT_mtoon_atlas` 拡張（プリミティブ）に保存し、読み込み時に復元する。
    保存されていない書き出し済みの VRM は、これまでと同じ順で描く。直すには元の VRM から最適化し直す

- Updated dependencies [68a6d5f]
- Updated dependencies [a284b4a]
- Updated dependencies [3c696e9]
- Updated dependencies [dd3714f]
  - @webxr-jp/mtoon-atlas@0.6.7
  - @webxr-jp/texture-compression@0.2.1

## 0.9.1

### Patch Changes

- 0796217: WebGPURenderer で描画したモデルを `optimizeModel` に渡すと、ジオメトリのマージに失敗することがある不具合を修正

  WebGPURenderer は描画したメッシュの `skinIndex` を `Uint32Array` に差し替えるため、
  描画されていないメッシュや簡略化で作り直したメッシュと配列の型が食い違い、`ASSET_ERROR` になっていた。
  次のどちらかの場合に起きる
  - カメラの画角から外れるなどして、一部のメッシュだけが描画されていた
  - `simplify` を指定し、頂点が削減されないメッシュがあった

  マージの前に `skinIndex` を `Uint16Array` に揃えるようにした。
  あわせて、`skinIndex` が `Uint8Array` のメッシュを統合してボーンが 256 本を超えると、
  ボーン番号が桁あふれして別のボーンに追従する不具合も直る

## 0.9.0

### Minor Changes

- 26ad4c2: 未参照 BlendShape 削除時に既定で現在の influence を焼き込む。従来動作は unusedInfluence: 'discard'

## 0.8.2

### Patch Changes

- 0030b09: アトラスへ縮小したとき、UV の継ぎ目（顔の中央など）に線が出る不具合を修正

  テクスチャは UV の島のすぐ外が背景色（黒など）になっていることが多く、
  アトラスへ大きく縮小すると島の縁の画素に背景が混ざっていた。
  アトラスには島の部分だけを描き、島の外側 8px を縁の色で埋める（dilation）ようにした。
  UV が 0〜1 の外にあるメッシュや、UV を持たないメッシュを含むテクスチャは、これまでどおり全面を描く

- caed723: アトラス化で両面表示（doubleSided）が失われ、口の中など裏から見る面が描かれない不具合を修正

  結合後の共有マテリアルは side を 1 値しか持てず、常に FrontSide になっていた。
  統合のグループをレンダーモードに加えて両面表示かどうかでも分け、両面のグループの
  マテリアルを DoubleSide にした。両面のグループは `CombinedMToonMesh_<renderMode>_doubleSided`
  という名前になる。両面と片面が混ざるモデルでは、統合メッシュが 1 つ（アウトラインがあれば 2 つ）増える

- 12ab161: UV を持たないメッシュがあると「UVアトリビュートが存在しません」で最適化が止まる不具合を修正

  テクスチャを使わない（色だけの）マテリアルのメッシュは UV なしで書き出されることがある。
  アトラス化の UV 付け替えで UV を必須にしていたため、最適化がエラーで止まっていた。
  UV が無いメッシュには、アトラス上の自分のスロットの中央を指す UV を足すようにした

- 6852737: VRM0→1 マイグレーションで、位置付きの親ノードの下にある SkinnedMesh が原点側へずれる不具合を修正

  UniVRM 等の VRM0 では、ノードの位置を IBM に焼き込んで書き出す。複数マテリアルのメッシュは
  位置が親の Group に付き、子のメッシュ自身は原点になる。従来はメッシュ自身の position（それも x/z）
  しか見ていなかったため、統合されないメッシュ（表情付きの頭など）は IBM の作り直しで位置が消え、
  足元に落ちていた。メッシュのワールド行列ごと Y180 回して bindMatrix に持たせるようにした

- Updated dependencies [4b0946c]
  - @webxr-jp/mtoon-atlas@0.6.5

## 0.8.1

### Patch Changes

- 3a9d8ca: VRM 0.x → VRM 1.0 マイグレーション時に、マルチプリミティブメッシュなどで複数ジオメトリが同一のモーフターゲット属性を共有している場合に BlendShape が二重反転して壊れる不具合を修正しました。`rotateAllVertexBuffers` で属性単位キャッシュと `editBufferAttribute` を使用し、元の配列を破壊せず 1 回のみ回転しつつ属性共有を維持します。

## 0.8.0

### Minor Changes

- 6b4dbcd: Node でも `loadVRM` → `optimizeModel` → `exportVRM` を実行できるようにしました。`AtlasGenerationOptions.renderer` でアトラス合成に使うレンダラー（WebGLRenderer / WebGPURenderer）を指定でき、Node 向けにはポリフィル（`installNodePolyfills`）と Dawn でアトラス合成用の WebGPURenderer を作る `createNodeAtlasRenderer` を `@webxr-jp/avatar-optimizer/node` から提供します。DOM の無い環境でも VRM 1.0 のサムネイルを保持します。内部のアトラス合成（`composeImagesToAtlas` / `generateAtlasImagesFromPatterns`）は非同期になりましたが、公開 API の `optimizeModel` は従来どおり `ResultAsync` を返します。KTX2 圧縮では `OptimizeModelOptions.ktx2Transcode: false` を指定すると KTX2Loader を使わずにエンコードだけを行い、`exportVRM` で KTX2 を出力できます（Node 向け）。
- f7f7b6c: VRM の表情（`vrm.expressionManager`）から参照されていない BlendShape（MorphTarget）をまとめて削除する機能を追加しました。`OptimizeModelOptions.removeUnusedBlendShapes: true`（既定は `false`）または単体 API `removeUnusedBlendShapes(vrm)` で実行でき、残存 BlendShape に合わせて表情バインドのインデックスを自動でリマップします。削除統計は `CombinedMeshResult.statistics.blendShapes`（`RemoveUnusedBlendShapesStatistics`）に記録されます。

### Patch Changes

- Updated dependencies [6b4dbcd]
- Updated dependencies [f7f7b6c]
- Updated dependencies [6b4dbcd]
  - @webxr-jp/mtoon-atlas@0.6.2
  - @webxr-jp/texture-compression@0.2.0

## 0.7.2

### Patch Changes

- 68f6e3a: `optimizeModel` 実行後に元の VRM リソースへの強参照が残らないよう修正しました。`vrm.materials`・`vrm.firstPerson.meshAnnotations`・`vrm.expressionManager` を最適化後の構成へ更新し、置換済みの元マテリアル（アウトライン含む）・未使用テクスチャ・削除メッシュの非共有ジオメトリ／スケルトン・結合ジオメトリの一時 `userData` 参照・`CombinedMeshResult.materialSlotIndex`、および `migrateVRM0ToVRM1` 時の旧 `meta.texture` を解放します。

## 0.7.1

### Patch Changes

- dc8d29c: メッシュ統合時および簡略化で削減されなかったパスで、共有頂点バッファ由来の未使用頂点をコンパクションするよう修正しました。また、アウトラインメッシュはアウトライン有効なマテリアルに属するメッシュのみから生成して `castShadow` を無効化し、`outlineWidthMode === 'none'` のマテリアルでは `outlineWidth` を 0 としてパックするようにしました。
- Updated dependencies [dc8d29c]
  - @webxr-jp/mtoon-atlas@0.6.1

## 0.7.0

### Minor Changes

- 23022c7: `optimizeModel` に KTX2 テクスチャ圧縮オプション（`textureCompression` / `ktx2Loader` / `ktx2TranscoderPath` / `ktx2Renderer`）を追加しました。最適化時に GPU 向け `CompressedTexture` へトランスコードして差し替えつつ元の KTX2 バイナリをキャッシュするため、ランタイム VRAM を削減でき、後続の `exportVRM` でも再エンコードなしで KTX2 パススルー出力されます。`exportVRM` 側の `textureCompression` オプションは互換維持しつつ `@deprecated` にしました。あわせて、`composeImagesToAtlas` が入力テクスチャの `colorSpace` を復元するよう修正しました。

### Patch Changes

- Updated dependencies [23022c7]
  - @webxr-jp/mtoon-atlas@0.6.0

## 0.6.0

### Minor Changes

- 2086733: アトラス合成処理ごとに `WebGLRenderer`（WebGL コンテキスト）が新規生成・破棄されていた問題を修正し、共有のオフスクリーン `WebGLRenderer` を遅延生成して再利用するようにしました。コンテキストロスト時は自動的に再生成されます。あわせて、共有レンダラーと WebGL コンテキストを明示的に解放する `disposeAtlasRenderer()` を公開します。

## 0.5.0

### Minor Changes

- 8261855: Skeleton の統合・未使用ボーンの除外と、エクスポート時の skin 重複排除を実装しました。あわせて `optimizeSkeletons` と `SkeletonOptimizationStatistics` を公開します。

### Patch Changes

- Updated dependencies [8261855]
  - @webxr-jp/mtoon-atlas@0.5.1

## 0.4.1

### Patch Changes

- 9a9e5d2: `MToonAtlasNodeMaterial`（WebGPURenderer / TSL 版）のパラメータ参照をパラメータテクスチャからマテリアル個別の Uniform Buffer（UBO）へ移行し、シェーダーキャッシュ共有を有効化した。
  - `ParameterBufferDescriptor`・`setParameterBuffer()`・`parameterBuffer` および UBO バケット計算ユーティリティ（`PARAMETER_UBO_BUCKET_SLOTS` / `resolveParameterBucketSlots` / `createPaddedParameterBuffer` / `getMaxParameterUBOSlots`）を追加した。従来の `parameterTexture` / `setParameterTexture()` も内部で UBO バッファへ変換して後方互換を維持する
  - `MToonAtlasNodeMaterial` のアトラステクスチャ参照を `materialReference` へ移行し、`customProgramCacheKey()` から `this.uuid` を削除した。同じ UBO バケットサイズ（8 / 16 / 32 / 64 / 112 スロット）・構成の別マテリアル／別アバター間でシェーダーキャッシュを共有できる
  - UBO 上限（WebGL2 最小保証 16 KB 基準、既定 9 vec4/slot で最大 113 スロット）を超えるスロット数は明示的にエラー（`MToonAtlasNodeMaterial` では `RangeError`、`combineMToonMaterials` では `PARAMETER_TEXTURE_FAILED`）を返すようにした
  - `avatar-optimizer` 側で `packMaterialParameters()`（生 `Float32Array` 生成）を分離し、`MToonAtlasNodeMaterial` の最適化・`MToonAtlasLoaderPlugin` での再読み込み・`MToonAtlasExporterPlugin` での書き出しでパラメータ用の `DataTexture` を生成しないようにした（glTF 拡張 `XRIFT_mtoon_atlas` の保存形式は既存互換を維持）

- Updated dependencies [9a9e5d2]
  - @webxr-jp/mtoon-atlas@0.5.0

## 0.4.0

### Minor Changes

- ef1e7b4: KTX2 の対応形式（ASTC / BC / ETC2 など）を、描画に使うレンダラーで判定できるようにした。`setKtx2Renderer(renderer)` でアプリ全体の既定を、`MToonAtlasLoaderPlugin` / `loadVRM` の `ktx2Renderer` オプションで呼び出しごとに指定できる。WebGPURenderer（`init()` 済み）も渡せる。これまでは常に一時 WebGLRenderer で判定していたため、WebGPURenderer で描画すると WebGPU で扱えない形式が選ばれることがあった。指定しない場合の挙動は従来どおり
- ef1e7b4: `loadVRM` に `mtoonMaterialType` / `mtoonAtlasMaterialType` オプションを追加した。three-vrm の `MToonMaterialLoaderPlugin` の `materialType` にそのまま渡され、`@pixiv/three-vrm/nodes` の `MToonNodeMaterial` を指定すると WebGPURenderer で描画できる VRM として読み込める。最適化済み VRM 向けには `mtoonAtlasMaterialType` を追加し、`@webxr-jp/mtoon-atlas/nodes` の `MToonAtlasNodeMaterial` を渡すと WebGPURenderer で描画できる
- ef1e7b4: `optimizeModel` が three-vrm の `MToonNodeMaterial`（WebGPURenderer 向け）を持つ VRM も最適化できるようにした。統合後のマテリアルは新しい `atlasMaterialType` オプションで選び、`@webxr-jp/mtoon-atlas/nodes` の `MToonAtlasNodeMaterial` を渡すと WebGPURenderer で描画できる。`MToonNodeMaterial` を含むモデルで `atlasMaterialType` を省略した場合は、描画できないマテリアルを黙って作らないよう、モデルを変更せずに `INVALID_PARAMETER` を返す。MToon の判定は instanceof から three-vrm の識別フラグに変えたため、three-vrm が二重に読み込まれた環境でもアトラス化が外れなくなった

### Patch Changes

- ef1e7b4: three.js r187 に対応した。開発・テストに使う three を 0.187 に上げ、`@webxr-jp/avatar-optimizer` の peerDependencies の `three` を `^0.181.1`（0.181.x のみ）から `>=0.181` に広げた（`@webxr-jp/mtoon-atlas` と同じ範囲）

  r187 の WebGPURenderer では、影パスでマルチマテリアルの side が交互に変わるたびにレンダーパイプラインが作り直される不具合が直っている。r186 以前では、MToon の本体（FrontSide）とアウトライン（BackSide）を持つメッシュで毎フレーム大量のパイプラインが作られ、Safari では描画が極端に遅くなる

  `MToonAtlasNodeMaterial` を r187 の型定義（`@types/three` 0.187）でビルドできるようにした。実行時の挙動は変わらない。KTX2 のソースキャッシュは、r186 で `Source` から改名された `TextureSource` を使うようにした

  注意: 2026 年 11 月時点の `@pixiv/three-vrm`（3.5.5 まで）の `@pixiv/three-vrm/nodes` は、r187 で削除された `transformedNormalView` を import しているため、r187 では読み込めない（pixiv/three-vrm#1889）。WebGPURenderer で元の `MToonNodeMaterial` を使う場合は、three-vrm の修正版が出るまで r186 以下を使うか、three-vrm にパッチを当てる必要がある

- ef1e7b4: VRM0→VRM1 スケルトンマイグレーション後に WebGPURenderer でスキニングが更新されない問題を修正した。マイグレーションが `skeleton.computeBoneTexture()` を呼んで `boneMatrices` を WebGL のボーンテクスチャ用の大きさに広げていたため、ボーン数ぶんの uniform バッファへの書き込みが毎フレーム拒否されていた。ボーンテクスチャは WebGLRenderer が描画時に自分で作るので、マイグレーションでは作らないようにした
- Updated dependencies [ef1e7b4]
- Updated dependencies [ef1e7b4]
- Updated dependencies [ef1e7b4]
  - @webxr-jp/mtoon-atlas@0.4.0

## 0.3.2

### Patch Changes

- e364c5f: MToon 以外のマテリアル（KHR_materials_specular などを使う PBR のアクセサリ）を含むアバターをエクスポートすると、`extensionsUsed` から `VRMC_vrm` / `VRMC_springBone` / `XRIFT_mtoon_atlas` / `KHR_texture_basisu` が消え、読み込み直しても VRM として認識されない問題を修正した。GLTFExporter は書き出し時に `writer.extensionsUsed` のキー一覧で `json.extensionsUsed` を上書きするため、プラグインが `json.extensionsUsed` に直接追加した拡張名は、組み込み拡張が 1 つでも使われると失われていた。拡張名を `writer.extensionsUsed` に登録するようにした
- Updated dependencies [e364c5f]
  - @webxr-jp/mtoon-atlas@0.3.2

## 0.3.1

### Patch Changes

- 3358f8f: 半透明マテリアルを深度書き込みの有無で別グループ（transparentZWrite / transparent）に分け、MToon の TransparentWithZWrite を最適化後も保持するようにした。これまでは半透明を一律 depthWrite=false にまとめていたため、髪など TransparentWithZWrite のマテリアルで作者が意図した深度による前後関係（毛束の重なり・アウトラインの隠蔽）が失われていた。あわせて拡張に `transparentWithZWrite` を保存して読み込み時に depthWrite を復元し、ローダーの描画順は three-vrm と同じ規則（深度書き込みなしの半透明を renderOrder 19 で後に描く）に揃えた（#66）
- 0083669: VRM0→VRM1 マイグレーションで、スキンの joint でない末端ノード（`*_end` など Bone でない Object3D）や、Bone でない中間ノード配下のボーンも Y 軸 180° 回転に合わせて補正するようにした。これまでは Bone だけを辿っていたため末端ノードの位置が前後逆になり、SpringBone の静止方向が体の内側を向いてコライダーに押され、胸が背中側へ振れていた（#65）
- Updated dependencies [46cde63]
- Updated dependencies [3358f8f]
  - @webxr-jp/mtoon-atlas@0.3.1

## 0.3.0

### Minor Changes

- 81f2454: アトラス化をスキップした場合に理由を返すようにした (#41)

  `optimizeModel` は MToonMaterial が見つからない場合、アトラス化とマテリアル統合をスキップして正常終了する。仕様どおりの挙動だが、呼び出し側から「スキップされた」ことを知る手段が無く、**最適化を実行したのに何も起きていない状態に気づけなかった**。

  後続の KTX2 テクスチャ圧縮はアトラス化されたマテリアルにしか適用されないため、スキップに気づかないまま圧縮されていない VRM が出力される点も問題だった。

  `CombinedMeshResult` に `atlasSkipped` を追加した。スキップした場合のみ入る。

  ```ts
  const result = await optimizeModel(vrm)
  if (result.isOk() && result.value.atlasSkipped) {
    console.warn(result.value.atlasSkipped.message)
  }
  ```

  理由は 2 種類ある。
  - `ALREADY_OPTIMIZED` … 既にアトラス化済み。アトラス化するとマテリアルは `MToonAtlasMaterial` に置き換わるため、2 回目以降は MToonMaterial が見つからない
  - `NO_MTOON_MATERIAL` … モデルに MToonMaterial が 1 つも無い

  **あわせて重複実行時の破壊を防ぐようにした。** これまで `ALREADY_OPTIMIZED` に該当するケースでも簡略化とマイグレーションは実行されていたが、どちらも冪等ではない。
  - 簡略化は再実行のたびに頂点が減り続ける
  - `migrateSkeletonVRM0ToVRM1` は Y 軸 180 度回転と頂点／bindMatrix の焼き込みを行うが `vrm.meta.metaVersion` を更新しないため、VRM0 モデルでは二重適用されてアバターが後ろ向きになる

  既に最適化済みと判定した場合は、これらも含めて何も行わない。

  `message` は呼び出し側でそのまま表示できる説明文。

  既存フィールドは変更していないため後方互換性は保たれる。あわせて `CombinedMeshResult`（`optimizeModel` の戻り値型）を公開 API に追加した。

- f29f1b9: VRM 0.x のライセンス・権限情報が最適化後に失われる問題を修正しました。

  VRM 0.x と VRM 1.0 では権限フィールドの名前が異なる（`allowedUserName` / `avatarPermission` など）ため、読み替えないと未定義扱いになり、最も制限的な既定値で書き出されていました。「誰でも利用可・商用可」のモデルが「作者のみ・非営利」として記録されます。

  変換規則は UniVRM のリファレンス実装（`MigrationVrmMeta.cs`）に準拠しています。「きつくなる方向は許すが、緩くなる方向は許さない」という方針で、`commercialUssageName: Allow` は `corporation` ではなく `personalProfit` に落とします。

  `licenseName`（CC ライセンス）は権限に反映しません。UniVRM も同様で、CC の条文から権限を推論して緩めることを避けています。そのため CC0 のモデルでも `modification` は `prohibited` のままです。

  VRM 0.x の CC ライセンスは `licenseUrl` ではなく `otherLicenseUrl` に記録します。CC の URL を `licenseUrl` に書くと、three-vrm の `acceptLicenseUrls`（既定は VRM 1.0 の URL のみ）に弾かれ、標準設定のアプリで開けないファイルになるためです。

  あわせて、VRM 0.x / 1.0 を問わず起きていた 2 つの欠落も直しました。
  - `otherLicenseUrl` / `otherPermissionUrl` が常に消えていた（`licenseName: Other` では条文への唯一のリンク）
  - サムネイルが失われていた。仕様上 `meta.thumbnailImage` は `gltf.images` のインデックスですが、`textures` のインデックスを書いていました

  VRM 1.0 のモデルで既に指定済みの権限は変わりません。

### Patch Changes

- c702e7d: `loadVRM` で冗長だった `VRMNodeConstraintLoaderPlugin` の個別登録を削除 (#43)

  傘パッケージ `@pixiv/three-vrm` の `VRMLoaderPlugin` は、`options.nodeConstraintPlugin` が未指定なら内部で `VRMNodeConstraintLoaderPlugin` を生成する。`loadVRM` は `metaPlugin` しか渡していないため、その隣で行っていた個別登録は重複していた。

  VRM が掴む `nodeConstraintManager` は常に傘側が生成したものなので、個別登録したプラグインは manager を二重に作るだけで実際には使われていなかった。挙動の変更はない。

  傘に同梱されたクラスと単体パッケージのクラスは別実体になり、`instanceof` 判定が成立しないという紛らわしさの温床にもなっていた（エクスポート側は #37 でダックタイピング化済み）。

- 4ea142f: VRMC_node_constraint のエクスポート時、spec 外のカスタム制約を rotation 制約として書き出す際に警告を出すようにしました。

  VRMC_node_constraint 1.0 が定義するのは roll / aim / rotation の 3 種のみですが、`VRMNodeConstraint` を直接継承した独自の制約もこの経路に落ちて rotation として出力されます。これまでは無言だったため、再生側で意図しない回転コピーが起きても原因を追えませんでした。

  出力される glTF は変わりません。診断用の `console.warn` が増えるだけです。

## 0.2.1

### Patch Changes

- Updated dependencies [421c88d]
  - @webxr-jp/mtoon-atlas@0.3.0

## 0.2.0

### Minor Changes

- 4f61fb0: KTX2 トランスコーダーの配信元を設定できるようにした (#32)

  これまで jsdelivr の CDN URL がハードコードされており、CDN 障害の影響を受けても利用側で対処できなかった（実際に本番で CORS エラーが発生し、`patch-package` でビルド成果物を書き換えて回避されていた）。また three@0.175.0 固定のため、利用側がインストールしている three とバージョンがずれていた。

  差し替え方法を 3 通り追加した。優先順位は上から順。
  - `MToonAtlasLoaderPlugin(parser, { ktx2Loader })` — 設定済みインスタンスを注入する。GLTFLoader 側と共有すれば二重生成も避けられる
  - `MToonAtlasLoaderPlugin(parser, { ktx2TranscoderPath })` — プラグイン単位でパスを指定する
  - `setKtx2TranscoderPath(path)` — アプリ全体の既定値を変える。起動時に一度呼ぶだけでよく、プラグインを複数箇所で生成している場合に便利

  `loadVRM(source, options)` も同じオプションを受け取るようになった。あわせて、これまで GLTFLoader 用と `MToonAtlasLoaderPlugin` 用に別々の KTX2Loader を生成していたのを、1 つを共有するようにした（初期化用の一時 WebGLRenderer が 2 つ作られなくなる）。

  既定値は従来どおり CDN のままなので、既存の利用者に影響はない。

### Patch Changes

- Updated dependencies [4f61fb0]
  - @webxr-jp/mtoon-atlas@0.2.0

## 0.1.6

### Patch Changes

- 407f83a: NodeConstraint拡張がエクスポートで全件欠落する問題を修正（instanceof によるクラス判定が @pixiv/three-vrm バンドル内のクラス別実体と不成立になるため、プロパティ有無での判定に変更）
- Updated dependencies [8e72ddd]
  - @webxr-jp/texture-compression@0.1.1
  - @webxr-jp/mtoon-atlas@0.1.5

## 0.1.5

### Patch Changes

- 47a60b3: VRM0の装飾メッシュ（Antenna・剣など、IBMにノードtranslationが焼き込まれたSkinnedMesh）が最適化後に原点へ移動する問題を修正
  - メッシュ統合の統一先を「基準メッシュのバインド空間」から「正準なモデル空間」（IBM=ボーンワールドの逆、bindMatrix=identity）に変更。VRM0→VRM1マイグレーションのIBM再計算と整合するようにした
  - SpringBoneのcenterノードに付与される実行時userData（inverseCacheProxy）がglTFのextrasへ直列化され、再インポート時にSpringBone初期化がクラッシュする問題を修正
  - VRM0→VRM1マイグレーションで非ゼロpositionのSkinnedMeshやボーン直下の非Boneメッシュの位置が保持されるように修正

  その他の挙動変更:
  - MToonマテリアルを持たないモデルは `optimizeModel` がエラーではなく成功を返すようになった（アトラス化・マテリアル統合をスキップし、簡略化とマイグレーションのみ実行）
  - 非SkinnedMesh（ボーン直下のリジッドな装飾メッシュ）はボーンペアレント保持のためメッシュ統合・簡略化の対象外になった
  - アトラス生成時、全マテリアルが持たないテクスチャスロットは黒アトラスではなく中立色のダミーテクスチャで埋まるようになった

## 0.1.4

### Patch Changes

- e8e9155: fix: テクスチャなしマテリアルがアトラス統合時に黒くなる問題を修正、デバッグ用console.logを削除
- Updated dependencies [e8e9155]
  - @webxr-jp/mtoon-atlas@0.1.4

## 0.1.3

### Patch Changes

- 8ca8223: NodeConstraint拡張（aim/roll/rotation制約）のロード・エクスポートに対応

## 0.1.2

### Patch Changes

- f783179: Cutoutマテリアルが不透明になる問題を修正
- Updated dependencies [f783179]
  - @webxr-jp/mtoon-atlas@0.1.2

## 0.1.1

### Patch Changes

- cfb6b18: Bug fixes and improvements
- Updated dependencies [cfb6b18]
  - @webxr-jp/mtoon-atlas@0.1.1
