import type { Material, Texture, BufferAttribute, BufferGeometry, InterleavedBufferAttribute } from 'three'

export const MTOON_ATLAS_EXTENSION_NAME = 'XRIFT_mtoon_atlas'

/**
 * GLTF Extension Schema for XRIFT_mtoon_atlas
 */
/**
 * アウトライン幅モード
 */
export type OutlineWidthMode = 'none' | 'worldCoordinates' | 'screenCoordinates'

export interface MToonAtlasExtensionSchema
{
  version: string
  parameterTexture: {
    index: number
    texelsPerSlot: number
    slotCount: number
  }
  slotAttributeName: string
  atlasedTextures: {
    baseColor?: { index: number }
    shade?: { index: number }
    shadingShift?: { index: number }
    normal?: { index: number }
    emissive?: { index: number }
    matcap?: { index: number }
    rim?: { index: number }
    uvAnimationMask?: { index: number }
  }
  /**
   * 半透明（alphaMode: BLEND）で深度書き込みを行うか
   * MToon の transparentWithZWrite に相当する。glTF 標準の alphaMode には
   * 深度書き込みの有無が無いため、ここに保存して読み込み時に depthWrite を復元する
   */
  transparentWithZWrite?: boolean
  /**
   * アウトラインマテリアルかどうか
   * true の場合、このマテリアルはアウトライン描画用
   */
  isOutline?: boolean
  /**
   * アウトライン幅モード
   * - 'none': アウトラインなし
   * - 'worldCoordinates': ワールド座標系での固定幅
   * - 'screenCoordinates': スクリーン座標系での固定幅
   */
  outlineWidthMode?: OutlineWidthMode
}

/**
 * メッシュのプリミティブに付ける XRIFT_mtoon_atlas のスキーマ
 */
export interface MToonAtlasPrimitiveExtensionSchema
{
  /**
   * 半透明メッシュの renderOrder
   * glTF 標準には描画順が無いため、ここに保存して読み込み時に復元する。
   * 無い場合（以前のバージョンで書き出したファイル）は透過設定から決める
   */
  renderOrder?: number
}

/**
 * Type definition for GLTF parser/writer context
 * This is a partial definition of GLTFParser/GLTFWriter from three/examples/jsm/loaders/GLTFLoader
 */
export interface GLTFParser
{
  json: any
  associations: Map<any, any>
  getDependency: (type: string, index: number) => Promise<any>
  loadBufferView: (bufferViewIndex: number) => Promise<ArrayBuffer>
  loadTexture: (index: number) => Promise<Texture>
}

export interface GLTFWriter
{
  json: any
  // 書き出し時に json.extensionsUsed はこのキー一覧で上書きされる
  extensionsUsed: { [name: string]: boolean }
  nodeMap: Map<any, number>
  pending: Promise<void>[]
  byteOffset: number
  processTexture: (texture: Texture) => number
  processAccessor: (attribute: BufferAttribute | InterleavedBufferAttribute, geometry?: BufferGeometry, start?: number, count?: number) => number
  processBuffer: (buffer: ArrayBuffer) => number
  processBufferViewImage: (blob: Blob) => Promise<number>
  // GLTFExporter 標準のマテリアル変換（MeshStandardMaterial 前提）
  processMaterialAsync: (material: Material) => Promise<number | null>

  // 内部キャッシュ（morphAttributes最適化に使用）
  cache: {
    meshes: Map<any, any>
    attributes: Map<number, number>
    attributesNormalized: Map<any, any>
    materials: Map<any, any>
    textures: Map<any, any>
    images: Map<any, any>
  }
  uids: Map<any, Map<boolean, number>>
  uid: number
  getUID: (attribute: BufferAttribute | InterleavedBufferAttribute, isRelativeCopy?: boolean) => number
}
