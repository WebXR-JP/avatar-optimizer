import { err, ok, ResultAsync, safeTry } from 'neverthrow'
import {
  BufferGeometry,
  DataTexture,
  Mesh,
  NoColorSpace,
  RGBAFormat,
  Texture,
  UnsignedByteType,
} from 'three'
import { OptimizationError } from '..'
import type { MToonLikeMaterial } from '../types'
import {
  AtlasGenerationOptions,
  AtlasImageMap,
  MTOON_TEXTURE_SLOT_COLOR_SPACES,
  MTOON_TEXTURE_SLOTS,
  MToonTextureSlot,
  OffsetScale,
  PatternMaterialMapping,
} from '../types'
import { composeImagesToAtlas } from '../util/texture/composite'
import {
  buildUVIslandGeometry,
  type DilationPlan,
} from '../util/texture/islands'
import { ImageMatrixPair } from '../util/texture/types'

/** デフォルトのアトラス解像度 */
const DEFAULT_ATLAS_RESOLUTION = 2048

/**
 * テクスチャスロットごとのデフォルト塗りつぶし色（RGBA 0-255）
 *
 * テクスチャを持たないマテリアルがアトラス内で黒(0,0,0,0)にならないよう、
 * 各スロットの「無影響」な中立色でダミーテクスチャを生成する
 */
export const SLOT_DEFAULT_FILL: Record<
  MToonTextureSlot,
  readonly [number, number, number, number]
> = {
  map: [255, 255, 255, 255], // 乗算なので白=無影響
  shadeMultiplyTexture: [255, 255, 255, 255],
  emissiveMap: [0, 0, 0, 255], // 加算なので黒=発光なし
  normalMap: [128, 128, 255, 255], // フラット法線 (0,0,1)
  shadingShiftTexture: [0, 0, 0, 255],
  matcapTexture: [0, 0, 0, 255],
  rimMultiplyTexture: [255, 255, 255, 255],
  outlineWidthMultiplyTexture: [255, 255, 255, 255],
  uvAnimationMaskTexture: [255, 255, 255, 255], // シェーダーが .b チャンネルを使用、デフォルト1.0=アニメーション有効
}

/**
 * 統合後のアトラスマテリアルが参照しないため、アトラスを作らないスロット
 *
 * - matcapTexture: 球面 UV で参照するのでアトラス化できず、元のテクスチャをそのまま使う
 * - outlineWidthMultiplyTexture: アトラスマテリアルが対応していない
 */
const SLOTS_WITHOUT_ATLAS: ReadonlySet<MToonTextureSlot> = new Set([
  'matcapTexture',
  'outlineWidthMultiplyTexture',
])

/**
 * 指定色で塗りつぶされた小さなDataTextureを生成する
 */
export function createSolidColorTexture(
  r: number,
  g: number,
  b: number,
  a: number,
  width = 4,
  height = 4,
): Texture {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r
    data[i * 4 + 1] = g
    data[i * 4 + 2] = b
    data[i * 4 + 3] = a
  }
  const tex = new DataTexture(data, width, height, RGBAFormat, UnsignedByteType)
  tex.needsUpdate = true
  tex.colorSpace = NoColorSpace
  return tex
}

/**
 * スロットのアトラス解像度を取得
 */
function getSlotResolution(
  slot: MToonTextureSlot,
  options?: AtlasGenerationOptions,
): number {
  const defaultRes = options?.defaultResolution ?? DEFAULT_ATLAS_RESOLUTION
  return options?.slotResolutions?.[slot] ?? defaultRes
}

/**
 * パターンの代表マテリアルが指定スロットに持つテクスチャを取得
 */
function getPatternTexture(
  materials: MToonLikeMaterial[],
  mapping: PatternMaterialMapping,
  slot: MToonTextureSlot,
): Texture | null {
  return materials[mapping.materialIndices[0]][slot] ?? null
}

/**
 * 合成結果が同じになるアトラスを見分けるためのキーを作る
 *
 * 配置と UV の島は全スロットで共通なので、解像度・カラースペースと、
 * パターンごとの絵柄（画像とその参照のしかた、無ければ塗りつぶし色）だけで決まる
 *
 * @param imageIds - 画像ごとの通し番号。同じキー同士を比べる間は同じ Map を渡す
 */
function buildAtlasKey(
  textures: Array<Texture | null>,
  slot: MToonTextureSlot,
  resolution: number,
  imageIds: Map<unknown, number>,
): string {
  const layerKeys = textures.map((texture) => {
    if (!texture) return `fill:${SLOT_DEFAULT_FILL[slot].join(',')}`

    const image: unknown = texture.image ?? texture
    const imageId = imageIds.get(image) ?? imageIds.size
    imageIds.set(image, imageId)

    if (texture.matrixAutoUpdate) texture.updateMatrix()
    return [
      `image:${imageId}`,
      texture.channel,
      texture.flipY,
      texture.premultiplyAlpha,
      texture.wrapS,
      texture.wrapT,
      texture.magFilter,
      texture.minFilter,
      texture.matrix.elements.join(','),
    ].join(':')
  })

  return [resolution, MTOON_TEXTURE_SLOT_COLOR_SPACES[slot], ...layerKeys].join(
    '|',
  )
}

/**
 * 指定スロットについて、各パターンのイメージレイヤーを構築する
 * テクスチャがないマテリアルにはSLOT_DEFAULT_FILLに基づくダミーテクスチャを生成
 *
 * @param materials - 全マテリアル配列
 * @param patternMappings - パターンとマテリアルのマッピング
 * @param patternPlacements - パターンごとのUV変換行列
 * @param slot - 処理対象のテクスチャスロット
 * @param patternIslands - パターンごとの UV の島（無いパターンは null で全面を描く）
 */
export function buildLayersForSlot(
  materials: MToonLikeMaterial[],
  patternMappings: PatternMaterialMapping[],
  patternPlacements: OffsetScale[],
  slot: MToonTextureSlot,
  patternIslands: Array<BufferGeometry | null> = [],
): ImageMatrixPair[] {
  const layers: ImageMatrixPair[] = []

  for (let i = 0; i < patternMappings.length; i++) {
    const mapping = patternMappings[i]
    const placement = patternPlacements[i]

    const islands = patternIslands[i] ?? undefined

    const texture = getPatternTexture(materials, mapping, slot)
    if (texture) {
      layers.push({
        image: texture,
        uvTransform: placement,
        islands,
      })
    } else {
      // テクスチャを持たないマテリアルにはデフォルト色のダミーテクスチャを生成
      // アトラスの該当領域が黒(0,0,0,0)のまま残ることを防ぐ
      // 島はテクスチャの有無によらず渡す。単色なので見た目は変わらないが、
      // どのスロットの種類でも島と配置がそろい、島の外側を埋める計画を使い回せる
      const [r, g, b, a] = SLOT_DEFAULT_FILL[slot]
      layers.push({
        image: createSolidColorTexture(r, g, b, a),
        uvTransform: placement,
        islands,
      })
    }
  }

  return layers
}

/**
 * テクスチャ組み合わせパターンに基づいてアトラス画像を生成
 * 各スロットごとに、一意なパターンのテクスチャのみをアトラス化
 *
 * 次のスロットは GPU メモリとファイルサイズを使うだけなので合成しない:
 * - 統合後のマテリアルが参照しないスロット
 * - どのマテリアルもテクスチャを持たないスロット（結果に含まれず、シェーダーの参照も省ける）
 * - 先に合成したスロットと絵柄が同じになるスロット（同じ Texture を共有する。
 *   VRM では影色に本体色と同じ画像を指定したモデルが多い）
 *
 * @param materials - 全マテリアル配列
 * @param patternMappings - パターンとマテリアルのマッピング
 * @param patternPlacements - パターンごとのUV変換行列
 * @param options - アトラス生成オプション（スロットごとの解像度指定など）
 * @param materialMeshes - マテリアルごとのメッシュ。渡すと UV の島だけを描き、
 *   島の外側を縁の色で埋める（縮小で島の外の背景色が混ざらないように）
 * @returns スロット名をキーにしたアトラス画像のマップ（合成は非同期）
 */
export function generateAtlasImagesFromPatterns(
  materials: MToonLikeMaterial[],
  patternMappings: PatternMaterialMapping[],
  patternPlacements: OffsetScale[],
  options?: AtlasGenerationOptions,
  materialMeshes?: Map<MToonLikeMaterial, Mesh[]>,
): ResultAsync<AtlasImageMap, OptimizationError> {
  const patternIslands = materialMeshes
    ? patternMappings.map((mapping) =>
        buildUVIslandGeometry(
          mapping.materialIndices.flatMap(
            (index) => materialMeshes.get(materials[index]) ?? [],
          ),
        ),
      )
    : []
  const disposeIslands = () =>
    patternIslands.forEach((geometry) => geometry?.dispose())
  const dilationPlans = new Map<string, DilationPlan>()

  return safeTry(async function* () {
    // 例外で抜けても島のジオメトリを破棄する
    try {
      if (patternMappings.length !== patternPlacements.length) {
        return err({
          type: 'INVALID_OPERATION' as const,
          message: 'Pattern mappings and placements length mismatch',
        })
      }

      const atlasMap: AtlasImageMap = {}
      const atlasByKey = new Map<string, Texture>()
      const imageIds = new Map<unknown, number>()

      for (const slot of MTOON_TEXTURE_SLOTS) {
        if (SLOTS_WITHOUT_ATLAS.has(slot)) continue

        const textures = patternMappings.map((mapping) =>
          getPatternTexture(materials, mapping, slot),
        )
        if (textures.every((texture) => !texture)) continue

        const resolution = getSlotResolution(slot, options)
        const atlasKey = buildAtlasKey(textures, slot, resolution, imageIds)
        const sharedAtlas = atlasByKey.get(atlasKey)
        if (sharedAtlas) {
          atlasMap[slot] = sharedAtlas
          continue
        }

        const layers = buildLayersForSlot(
          materials,
          patternMappings,
          patternPlacements,
          slot,
          patternIslands,
        )

        const atlas = yield* await composeImagesToAtlas(layers, {
          width: resolution,
          height: resolution,
          colorSpace: MTOON_TEXTURE_SLOT_COLOR_SPACES[slot],
          renderer: options?.renderer,
          dilationPlans,
        })

        atlasMap[slot] = atlas
        atlasByKey.set(atlasKey, atlas)
      }

      return ok(atlasMap)
    } finally {
      disposeIslands()
    }
  })
}
