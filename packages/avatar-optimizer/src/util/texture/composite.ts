/**
 * 複数のテクスチャを 1 枚のアトラス画像へ合成する。
 *
 * 各レイヤーを独立した PlaneGeometry として正射影カメラの前に並べ、
 * オフスクリーンのレンダーターゲットに描画して読み戻した RGBA から DataTexture を作る。
 *
 * レンダラーは次の順で決まる:
 * - `options.renderer` に WebGPURenderer を渡した場合: それを使う（Node + Dawn など WebGL の無い環境向け）
 * - `options.renderer` に WebGLRenderer を渡した場合: それを使う
 * - 省略時: モジュール内で共有するオフスクリーン WebGLRenderer（OffscreenCanvas が必要）
 *
 * WebGPU の読み戻しは非同期のみのため、戻り値は ResultAsync で統一している。
 * 出力の行順はどのレンダラーでも WebGL の readRenderTargetPixels と同じ「行 0 = v=0」に揃える。
 */
import { err, errAsync, ok, Result, ResultAsync } from 'neverthrow'
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  ColorSpace,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  NoBlending,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import type { AtlasRenderer, OptimizationError } from '../../types'
import {
  applyDilation,
  findThinIslandPixels,
  getSlotPixelRect,
  type IslandPlan,
  type PixelRect,
  planDilation,
  planSlotEdges,
  type ThinIslandPixels,
} from './islands'
import { ImageMatrixPair } from './types'

/** 合成時のオプション */
export interface ComposeImageOptions {
  width: number
  height: number
  /** 出力テクスチャのカラースペース（デフォルト: SRGBColorSpace） */
  colorSpace?: ColorSpace
  /** 合成に使うレンダラー。省略時は共有のオフスクリーン WebGLRenderer */
  renderer?: AtlasRenderer
  /**
   * 細い島を塗り、島の外側を埋める計画の置き場（キーは解像度）
   *
   * 同じ配置・同じ島でスロットの種類ごとに何度も合成するとき、同じ Map を渡すと
   * 島の範囲の描画と計画づくりを 1 回で済ませられる
   */
  dilationPlans?: Map<string, IslandPlan>
}

/** アトラス合成処理で共有するオフスクリーン WebGLRenderer */
let sharedRenderer: WebGLRenderer | null = null

/**
 * 共有オフスクリーン WebGLRenderer を取得（未生成またはコンテキストロスト時は生成）する
 */
function getSharedRenderer(): WebGLRenderer {
  if (sharedRenderer) {
    if (!sharedRenderer.getContext().isContextLost()) {
      return sharedRenderer
    }
    sharedRenderer.dispose()
    sharedRenderer = null
  }

  sharedRenderer = createRenderer()
  return sharedRenderer
}

/**
 * アトラス合成用に保持している共有 WebGLRenderer と WebGL コンテキストを解放する
 * （`options.renderer` で渡されたレンダラーは呼び出し側の所有物なので対象外）
 */
export function disposeAtlasRenderer(): void {
  if (!sharedRenderer) {
    return
  }

  const renderer = sharedRenderer
  sharedRenderer = null

  const gl = renderer.getContext()
  renderer.dispose()
  // dispose() により Three.js の webglcontextlost リスナーが解除されてからコンテキストを解放する
  if (!gl.isContextLost()) {
    renderer.forceContextLoss()
  }
}

/**
 * Three.jsのQuadメッシュと平行投影カメラを使用してImageを合成する
 *
 * @param layers - テクスチャとUV変換行列のペア配列（入力テクスチャは合成後に dispose される）
 * @param options - 幅・高さ・カラースペース・使用するレンダラー
 * @returns 合成されたアトラステクスチャ
 */
export function composeImagesToAtlas(
  layers: ImageMatrixPair[],
  options: ComposeImageOptions,
): ResultAsync<Texture, OptimizationError> {
  const { width, height, renderer } = options

  if (width <= 0 || height <= 0) {
    return errAsync({
      type: 'INVALID_PARAMETER',
      message: 'width, heightは正の値にしてください',
    })
  }

  if (renderer && isWebGPURenderer(renderer)) {
    return composeWithWebGPU(renderer, layers, options)
  }

  // WebGL は同期で描画・読み戻しできるので、結果だけ ResultAsync に包む
  return new ResultAsync(
    Promise.resolve(composeWithWebGL(renderer ?? null, layers, options)),
  )
}

/**
 * WebGLRenderer で合成する（同期）
 *
 * @param providedRenderer - 呼び出し側のレンダラー。null なら共有レンダラーを使う
 */
function composeWithWebGL(
  providedRenderer: WebGLRenderer | null,
  layers: ImageMatrixPair[],
  options: ComposeImageOptions,
): Result<Texture, OptimizationError> {
  const { width, height, colorSpace = SRGBColorSpace } = options

  if (!providedRenderer && typeof OffscreenCanvas === 'undefined') {
    disposeLayers(layers)
    return err({
      type: 'INVALID_OPERATION',
      message:
        'アトラス合成用の WebGL を利用できない環境です。' +
        'Node などでは atlas.renderer に初期化済みの WebGPURenderer を指定してください',
    })
  }

  // 1. レンダラーを決定
  let renderer: WebGLRenderer
  try {
    renderer = providedRenderer ?? getSharedRenderer()
  } catch (error) {
    disposeLayers(layers)
    return err({
      type: 'INTERNAL_ERROR',
      message: `アトラス用WebGLRendererの初期化に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    })
  }

  // 2. シーン・カメラ・共有ジオメトリ・オフスクリーンレンダーターゲットをセットアップ
  const { scene, camera, quad, geometries, restoreColorSpaces } =
    setupScene(layers)
  const renderTarget = new WebGLRenderTarget(width, height)
  const restoreState = saveRendererState(renderer)

  try {
    renderer.setRenderTarget(renderTarget)
    // 透明背景でクリア（alpha = 0）
    renderer.setClearColor(0x000000, 0)

    // 描画してピクセルデータを読み取る（WebGL は行 0 = 下端 = v0）
    const renderPixels = (target: Scene): Uint8Array => {
      renderer.clear()
      renderer.render(target, camera)
      const pixels = new Uint8Array(width * height * 4)
      renderer.readRenderTargetPixels(renderTarget, 0, 0, width, height, pixels)
      return pixels
    }

    // 3. UV の島だけ描くレイヤーがあれば、塗られない細い島と島の外側を埋める計画を作る
    let plan: IslandPlan | undefined
    if (hasIslandLayers(layers)) {
      const planKey = `${width}x${height}`
      plan = options.dilationPlans?.get(planKey)
      if (!plan) {
        const maskScene = createMaskScene(layers, quad)
        const mask = renderPixels(maskScene)
        disposeMaskScene(maskScene)
        plan = planIslands(mask, layers, width, height)
        options.dilationPlans?.set(planKey, plan)
      }
      geometries.push(...addThinIslandMeshes(scene, plan, width, height))
    }

    // 4. 描画してテクスチャを作成し、島の外側を縁の色で埋める
    const pixels = renderPixels(scene)
    plan?.dilations.forEach((dilation) => applyDilation(pixels, dilation))

    return ok(createAtlasTexture(pixels, width, height, colorSpace))
  } catch (error) {
    return err({
      type: 'INTERNAL_ERROR',
      message: `アトラス画像の合成に失敗しました: ${error instanceof Error ? error.message : String(error)}`,
    })
  } finally {
    // 5. 呼び出し単位のリソース解放（共有レンダラー自体は再利用するため破棄しない）
    if (renderer.getContext().isContextLost()) {
      if (sharedRenderer === renderer) {
        disposeAtlasRenderer()
      }
    } else {
      restoreState()
    }

    disposeScene(scene, geometries)
    renderTarget.dispose()
    restoreColorSpaces()
    disposeLayers(layers)
  }
}

/**
 * WebGPURenderer で合成する（非同期）
 *
 * WebGPU バックエンドの読み戻しは行 0 = 上端なので、WebGL と同じ行順へ反転する。
 * WebGL2 フォールバックのバックエンドで動いている場合は反転しない。
 */
function composeWithWebGPU(
  renderer: WebGPURenderer,
  layers: ImageMatrixPair[],
  options: ComposeImageOptions,
): ResultAsync<Texture, OptimizationError> {
  const { width, height, colorSpace = SRGBColorSpace } = options

  return ResultAsync.fromPromise(
    renderer.init().then(async () => {
      // WebGPU に直接アップロードできない画像（Node のポリフィルが作る
      // RGBA 配列付きの画像など）は DataTexture に包み直す
      const uploadable = layers.map((layer) => ({
        ...layer,
        image: toUploadableTexture(layer.image),
      }))
      const wrappers = uploadable
        .map((layer, i) =>
          layer.image !== layers[i].image ? layer.image : null,
        )
        .filter((tex): tex is Texture => tex !== null)

      const { scene, camera, quad, geometries, restoreColorSpaces } =
        setupScene(uploadable)
      const renderTarget = new RenderTarget(width, height)

      try {
        const isWebGPUBackend =
          (renderer.backend as { isWebGPUBackend?: boolean })
            .isWebGPUBackend === true

        // 描画してピクセルデータを読み取り、WebGL と同じ行順（行 0 = v0）にそろえる。
        // 読み戻しを待つ間にアプリの描画ループが同じレンダラーを使うことがあるので、
        // 描画先とクリア色は描画のたびに設定し、待つ前に元へ戻す
        const renderPixels = async (target: Scene): Promise<Uint8Array> => {
          const restoreState = saveRendererState(renderer)
          try {
            renderer.setRenderTarget(renderTarget)
            renderer.setClearColor(0x000000, 0)
            renderer.clear()
            renderer.render(target, camera)
          } finally {
            restoreState()
          }
          const data = (await renderer.readRenderTargetPixelsAsync(
            renderTarget,
            0,
            0,
            width,
            height,
          )) as Uint8Array
          return isWebGPUBackend
            ? flipRows(data, width, height)
            : new Uint8Array(data.buffer, data.byteOffset, width * height * 4)
        }

        // UV の島だけ描くレイヤーがあれば、塗られない細い島と島の外側を埋める計画を作る
        let plan: IslandPlan | undefined
        if (hasIslandLayers(uploadable)) {
          const planKey = `${width}x${height}`
          plan = options.dilationPlans?.get(planKey)
          if (!plan) {
            const maskScene = createMaskScene(uploadable, quad)
            const mask = await renderPixels(maskScene)
            disposeMaskScene(maskScene)
            plan = planIslands(mask, uploadable, width, height)
            options.dilationPlans?.set(planKey, plan)
          }
          geometries.push(...addThinIslandMeshes(scene, plan, width, height))
        }

        const pixels = await renderPixels(scene)
        plan?.dilations.forEach((dilation) => applyDilation(pixels, dilation))

        return createAtlasTexture(pixels, width, height, colorSpace)
      } finally {
        disposeScene(scene, geometries)
        renderTarget.dispose()
        restoreColorSpaces()
        wrappers.forEach((tex) => tex.dispose())
      }
    }),
    (error): OptimizationError => ({
      type: 'INTERNAL_ERROR',
      message: `アトラス画像の合成に失敗しました（WebGPU）: ${error instanceof Error ? error.message : String(error)}`,
    }),
  )
    .andTee(() => disposeLayers(layers))
    .orTee(() => disposeLayers(layers))
}

/** WebGPURenderer かどうか（three/webgpu を実行時に読み込まずに判定する） */
function isWebGPURenderer(renderer: AtlasRenderer): renderer is WebGPURenderer {
  return (renderer as { isWebGPURenderer?: boolean }).isWebGPURenderer === true
}

/**
 * WebGPU にアップロードできる形のテクスチャを返す
 *
 * DataTexture や ImageBitmap などはそのまま返す。
 * `image.data` に RGBA の配列を持つだけの画像（Node 用ポリフィルの ImageBitmap など）は
 * WebGPU の copyExternalImageToTexture に渡せないため、同じピクセルを参照する DataTexture に包む。
 */
function toUploadableTexture(texture: Texture): Texture {
  if ((texture as DataTexture).isDataTexture) {
    return texture
  }
  const image = texture.image as {
    width?: number
    height?: number
    data?: ArrayBufferView
  } | null
  if (!image?.data || !image.width || !image.height) {
    return texture
  }

  const { buffer, byteOffset, byteLength } = image.data
  const wrapper = new DataTexture(
    new Uint8Array(buffer, byteOffset, byteLength),
    image.width,
    image.height,
    RGBAFormat,
    UnsignedByteType,
  )
  wrapper.flipY = texture.flipY
  wrapper.colorSpace = texture.colorSpace
  wrapper.magFilter = LinearFilter
  wrapper.minFilter = LinearFilter
  wrapper.needsUpdate = true
  return wrapper
}

/**
 * レイヤーを並べたシーンを作る
 *
 * 入力テクスチャの colorSpace は描画中だけ NoColorSpace に切り替え、
 * 戻り値の restoreColorSpaces で元に戻す
 */
function setupScene(layers: ImageMatrixPair[]) {
  const scene = new Scene()

  // 空き領域は不透明の黒
  scene.background = new Color(0, 0, 0)

  // 平行投影カメラ: ピクセルパーフェクトな座標系
  const camera = new OrthographicCamera(0, 1, 1, 0, 0.1, 1000)
  camera.position.z = 10

  const quad = new PlaneGeometry()

  const originalColorSpaces = new Map<Texture, string>()
  for (const layer of layers) {
    if (!originalColorSpaces.has(layer.image)) {
      originalColorSpaces.set(layer.image, layer.image.colorSpace)
    }
  }

  // scene.children はレイヤーと同じ並びになる（addThinIslandMeshes が前提にする）
  for (const layer of layers) {
    scene.add(createLayerMesh(layer, quad))
  }

  const restoreColorSpaces = () => {
    for (const [texture, colorSpace] of originalColorSpaces) {
      texture.colorSpace = colorSpace
    }
  }

  // 合成後に破棄するジオメトリ（layer.islands は呼び出し側の所有物なので含めない）
  const geometries: BufferGeometry[] = [quad]

  return { scene, camera, quad, geometries, restoreColorSpaces }
}

/** シーン内のレイヤー用マテリアルと、合成のために作ったジオメトリを破棄する */
function disposeScene(scene: Scene, geometries: BufferGeometry[]): void {
  scene.traverse((obj) => {
    if (obj instanceof Mesh && obj.material instanceof MeshBasicMaterial) {
      obj.material.dispose()
    }
  })
  geometries.forEach((geometry) => geometry.dispose())
}

/** 入力レイヤーのテクスチャを破棄する（GPU 上のコピーを解放する） */
function disposeLayers(layers: ImageMatrixPair[]): void {
  layers.forEach((layer) => layer.image.dispose())
}

/**
 * 合成で書き換えるレンダラーの状態（レンダーターゲット・クリア色）を退避し、
 * 元に戻す関数を返す。呼び出し側から渡されたレンダラーの状態を壊さないため
 */
function saveRendererState(renderer: AtlasRenderer): () => void {
  const renderTarget = renderer.getRenderTarget()
  const clearColor = new Color()
  renderer.getClearColor(clearColor)
  const clearAlpha = renderer.getClearAlpha()
  return () => {
    // WebGLRenderer / WebGPURenderer で RenderTarget の型が異なるだけで、どちらも元の値に戻す
    ;(renderer as { setRenderTarget(target: unknown): void }).setRenderTarget(
      renderTarget,
    )
    renderer.setClearColor(clearColor, clearAlpha)
  }
}

/** 読み戻したピクセルの行を上下反転する */
function flipRows(src: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = width * 4
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    out.set(
      src.subarray(y * rowBytes, (y + 1) * rowBytes),
      (height - 1 - y) * rowBytes,
    )
  }
  return out
}

/** 合成結果の RGBA からアトラス用 DataTexture を作る */
function createAtlasTexture(
  pixels: Uint8Array,
  width: number,
  height: number,
  colorSpace: ColorSpace,
): DataTexture {
  const tex = new DataTexture(
    pixels,
    width,
    height,
    RGBAFormat,
    UnsignedByteType,
  )
  tex.needsUpdate = true
  tex.magFilter = LinearFilter
  tex.minFilter = LinearFilter
  tex.wrapS = RepeatWrapping
  tex.wrapT = RepeatWrapping
  tex.colorSpace = colorSpace
  return tex
}

/**
 * WebGL レンダラーを作成する（オフスクリーン描画用）
 * outputColorSpace を LinearSRGBColorSpace に設定し、
 * 色空間変換を行わずピクセルデータをそのまま出力する
 */
function createRenderer(): WebGLRenderer {
  const canvas = new OffscreenCanvas(1, 1) // ダミーキャンバス
  const renderer = new WebGLRenderer({
    canvas: canvas as unknown as HTMLCanvasElement,
    antialias: false,
    alpha: true,
    // premultipliedAlpha を無効化してアルファ値をそのまま保持
    premultipliedAlpha: false,
  })
  // ガンマ補正を無効化（ソーステクスチャのデータをそのまま保持）
  renderer.outputColorSpace = LinearSRGBColorSpace
  return renderer
}

/**
 * UV 変換を PlaneGeometry のワールド変換に適用したメッシュを作成
 *
 * @param layer - テクスチャと UV 変換行列
 * @param geometry - レイヤー間で共有する PlaneGeometry
 * @returns メッシュオブジェクト
 */
function createLayerMesh(
  layer: ImageMatrixPair,
  geometry: PlaneGeometry,
): Mesh {
  const texture = layer.image
  const uvTransform = layer.uvTransform

  // 色空間変換を無効化（ピクセルデータをそのまま合成）
  texture.colorSpace = NoColorSpace

  // マテリアル: テクスチャを割り当て
  // アトラスでは各テクスチャが重ならない領域に配置されるため、
  // NoBlendingでソースのRGBA値をそのまま書き込む（ブレンドなし）
  const material = new MeshBasicMaterial({
    map: texture,
    side: DoubleSide,
    blending: NoBlending,
  })

  // UV の島が分かっていれば、全面ではなく島の部分だけを描く
  const mesh = new Mesh(layer.islands ?? geometry, material)

  // ワールド座標での位置・スケール・回転を設定
  mesh.position.x = uvTransform.offset.x + uvTransform.scale.x * 0.5
  mesh.position.y = uvTransform.offset.y + uvTransform.scale.y * 0.5
  mesh.position.z = 0

  mesh.scale.x = uvTransform.scale.x
  mesh.scale.y = uvTransform.scale.y
  mesh.scale.z = 1

  return mesh
}

/** 島の外側へ縁の色を広げる画素数。KTX2 の 4×4 ブロックとバイリニア補間に足りる幅 */
const ISLAND_DILATION_PIXELS = 8

/**
 * スロットの外へ縁の色を延ばす画素数
 *
 * バイリニア補間には 1 画素で足りる。書き出した VRM は 1/2 に縮小した
 * ミップマップも参照するので、その 1 画素ぶんにあたる 2 画素にする
 */
const SLOT_EDGE_PIXELS = 2

function hasIslandLayers(layers: ImageMatrixPair[]): boolean {
  return layers.some((layer) => layer.islands)
}

/**
 * どの画素が塗られるかを調べるシーンを作る
 *
 * 赤に島、緑に全レイヤー（島と、島の無いレイヤーの全面）を描く。
 * レイヤーの端が画素の中心ちょうどに来ると、塗られるかどうかは GPU の規則で決まり
 * 計算では求めきれないので、合成と同じ変換で描いて調べる。
 * 加算で描き、レイヤー同士が同じ画素を塗っても互いの結果を消さないようにする
 *
 * @param quad - 島の無いレイヤーに使う全面の板
 */
function createMaskScene(
  layers: ImageMatrixPair[],
  quad: PlaneGeometry,
): Scene {
  const scene = new Scene()
  scene.background = new Color(0, 0, 0)
  for (const layer of layers) {
    const material = new MeshBasicMaterial({
      color: layer.islands ? 0xffff00 : 0x00ff00,
      side: DoubleSide,
      blending: AdditiveBlending,
    })
    const mesh = new Mesh(layer.islands ?? quad, material)
    const { offset, scale } = layer.uvTransform
    mesh.position.set(offset.x + scale.x * 0.5, offset.y + scale.y * 0.5, 0)
    mesh.scale.set(scale.x, scale.y, 1)
    scene.add(mesh)
  }
  return scene
}

function disposeMaskScene(scene: Scene): void {
  scene.traverse((obj) => {
    if (obj instanceof Mesh && obj.material instanceof MeshBasicMaterial) {
      obj.material.dispose()
    }
  })
}

/**
 * 細い島が通る画素を塗るメッシュを、レイヤーと同じマテリアルでシーンに足す
 *
 * @param scene - setupScene で作ったシーン（子の並びはレイヤーと同じ）
 * @returns 足したメッシュのジオメトリ（呼び出し側で破棄する）
 */
function addThinIslandMeshes(
  scene: Scene,
  plan: IslandPlan,
  width: number,
  height: number,
): BufferGeometry[] {
  const layerMeshes = scene.children as Mesh[]
  const thinMeshes = plan.thinPixels.flatMap((thinPixels, layerIndex) =>
    thinPixels && thinPixels.pixels.length > 0
      ? new Mesh(
          createThinPixelGeometry(thinPixels, width, height),
          layerMeshes[layerIndex].material,
        )
      : [],
  )
  thinMeshes.forEach((mesh) => scene.add(mesh))
  return thinMeshes.map((mesh) => mesh.geometry)
}

/**
 * 画素ごとに、その画素だけを覆う板を並べたジオメトリを作る
 *
 * 板の 4 頂点の UV は同じ位置にする。UV の変化が無いのでミップマップは最も細かい
 * 段が使われ、縮小で島の外の背景色が混ざらない
 */
function createThinPixelGeometry(
  { pixels, uvs }: ThinIslandPixels,
  width: number,
  height: number,
): BufferGeometry {
  const positions = new Float32Array(pixels.length * 4 * 3)
  const cornerUvs = new Float32Array(pixels.length * 4 * 2)
  const indices = new Uint32Array(pixels.length * 6)
  pixels.forEach((pixel, i) => {
    const x = pixel % width
    const y = (pixel - x) / width
    for (let corner = 0; corner < 4; corner++) {
      const vertex = i * 4 + corner
      positions[vertex * 3] = (x + (corner & 1)) / width
      positions[vertex * 3 + 1] = (y + (corner >> 1)) / height
      cornerUvs[vertex * 2] = uvs[i * 2]
      cornerUvs[vertex * 2 + 1] = uvs[i * 2 + 1]
    }
    indices.set(
      [0, 1, 2, 1, 3, 2].map((corner) => i * 4 + corner),
      i * 6,
    )
  })

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new BufferAttribute(cornerUvs, 2))
  geometry.setIndex(new BufferAttribute(indices, 1))
  return geometry
}

/**
 * 島の無いレイヤーの塗られていない画素のうち、隣のスロットの島に接するものを
 * region から外す
 *
 * 島の縁の色には、バイリニア補間ですぐ外の 1 画素が混ざる。そこを島の無いレイヤーの
 * 色で埋めると隣の島の縁に色が出るので、空けておき、planSlotEdges が島の側の色を
 * 延ばせるようにする。両方が必要とする画素は 1 つの色しか持てないので、このときは
 * 島の無いレイヤーの端に隣の色が残る
 *
 * @param covered - 画素ごとに描画で塗られていれば 1
 * @param thinPixels - レイヤーごとの、描画だけでは塗られない細い島の画素
 * @param region - 画素が属するレイヤーの番号（その場で書き換える）
 */
function excludeIslandBorderPixels(
  layers: ImageMatrixPair[],
  slots: PixelRect[],
  width: number,
  height: number,
  covered: Uint8Array,
  thinPixels: (ThinIslandPixels | null)[],
  region: Int32Array,
): void {
  const thin = new Set(thinPixels.flatMap((t) => (t ? [...t.pixels] : [])))
  const isIsland = (x: number, y: number): boolean => {
    if (x < 0 || x >= width || y < 0 || y >= height) return false
    const i = y * width + x
    return (
      region[i] >= 0 &&
      layers[region[i]].islands !== undefined &&
      (covered[i] === 1 || thin.has(i))
    )
  }
  const offsets = [-1, 0, 1]

  layers.forEach((layer, layerIndex) => {
    if (layer.islands) return
    const { x0, x1, y0, y1 } = slots[layerIndex]
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (covered[y * width + x]) continue
        if (
          offsets.some((dy) => offsets.some((dx) => isIsland(x + dx, y + dy)))
        ) {
          region[y * width + x] = -1
        }
      }
    }
  })
}

/**
 * 描画だけでは塗られない細い島の画素と、島とスロットの外側の画素を
 * 縁の色で埋める計画を作る
 *
 * @param mask - createMaskScene を描いた結果（行 0 = v=0）
 */
function planIslands(
  mask: Uint8Array,
  layers: ImageMatrixPair[],
  width: number,
  height: number,
): IslandPlan {
  const slots = layers.map((layer) =>
    getSlotPixelRect(layer.uvTransform, width, height),
  )
  // 島の無いレイヤーも対象にする。全面を描いても、端が画素の中心ちょうどに来ると
  // 端の 1 列が塗られないことがあり、そこも自分の色で埋めないと隣の色か黒が見える
  const region = new Int32Array(width * height).fill(-1)
  const covered = new Uint8Array(width * height)
  layers.forEach((layer, layerIndex) => {
    const { x0, x1, y0, y1 } = slots[layerIndex]
    // createMaskScene は、島を赤、島の無いレイヤーを緑だけで描く
    const channel = layer.islands ? 0 : 1
    for (let y = y0; y < y1; y++) {
      for (let i = y * width + x0; i < y * width + x1; i++) {
        region[i] = layerIndex
        covered[i] = mask[i * 4 + channel] > 127 ? 1 : 0
      }
    }
  })

  const thinPixels = layers.map((layer) =>
    layer.islands
      ? findThinIslandPixels(
          layer.islands,
          layer.uvTransform,
          width,
          height,
          covered,
        )
      : null,
  )
  excludeIslandBorderPixels(
    layers,
    slots,
    width,
    height,
    covered,
    thinPixels,
    region,
  )

  // 描画で塗られた島のすぐ外の 1 画素は、バイリニア補間で島の縁の色に混ざる。
  // 近くの細い島の色が入らないよう、ここだけ先に埋める
  // （細い島の画素は塗られた画素と隣り合わないので、この範囲には無い）
  const rim = planDilation(width, height, covered, region, 1)
  // 残りは細い島の画素も塗られた扱いにして、そこからも外側へ色を広げる
  for (const thin of thinPixels) {
    thin?.pixels.forEach((pixel) => {
      covered[pixel] = 1
    })
  }
  const outer = planDilation(
    width,
    height,
    covered,
    region,
    ISLAND_DILATION_PIXELS - 1,
  )
  // スロットの外は、ほかのレイヤーがはみ出して塗った画素も避けて埋める
  for (let i = 0; i < covered.length; i++) {
    if (mask[i * 4 + 1] > 127) covered[i] = 1
  }
  const edges = planSlotEdges(slots, width, height, covered, SLOT_EDGE_PIXELS)

  return { thinPixels, dilations: [rim, outer, edges] }
}
