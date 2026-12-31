/**
 * @webxr-jp/mtoon-atlas
 *
 * MToon shader atlas optimization material for three-vrm WebGL applications.
 * WebGPURenderer 向けの TSL 版は `@webxr-jp/mtoon-atlas/nodes` から読み込む。
 *
 * Provides MToonAtlasMaterial that consumes atlas + packed parameter textures
 * produced by @webxr-jp/avatar-optimizer.
 */

// クラスエクスポート
export { MToonAtlasMaterial } from './MToonAtlasMaterial'
export type { DebugMode } from './MToonAtlasMaterial'

// 型定義エクスポート
export type {
  ParameterSemanticId,
  ParameterSemantic,
  ParameterBufferDescriptor,
  ParameterTextureDescriptor,
  AtlasedTextureSet,
  MaterialSlotAttributeConfig,
  MToonAtlasOptions,
  MToonAtlasMaterialLike,
  MToonAtlasMaterialConstructor,
} from './types'
// パラメータテクスチャの既定レイアウト（GLSL 版・TSL 版・avatar-optimizer で共通）
export { DEFAULT_PARAMETER_LAYOUT } from './types'
// UBO パラメータバッファユーティリティ（TSL 版・avatar-optimizer で共通）
export {
  MAX_PARAMETER_UBO_BYTES,
  DEFAULT_TEXELS_PER_SLOT,
  PARAMETER_UBO_BUCKET_SLOTS,
  getMaxParameterUBOSlots,
  resolveParameterBucketSlots,
  createPaddedParameterBuffer,
  extractParameterBufferFromTexture,
} from './parameter-buffer'

// GLTF拡張プラグイン
export { MToonAtlasLoaderPlugin } from './extensions/MToonAtlasLoaderPlugin'
export type { MToonAtlasLoaderPluginOptions } from './extensions/MToonAtlasLoaderPlugin'
// アトラステクスチャの colorSpace 決定ロジック（独自ローダー実装向け）
export { applyAtlasTextureColorSpace } from './extensions/MToonAtlasLoaderPlugin'
// KTX2 トランスコーダーの配信元設定（CDN 依存を外して自己ホストする場合に使う）
export {
  setKtx2TranscoderPath,
  getKtx2TranscoderPath,
  resolveKtx2Loader,
  clearKtx2LoaderCache,
  setKtx2Renderer,
  getKtx2Renderer,
  DEFAULT_KTX2_TRANSCODER_PATH,
} from './extensions/ktx2-loader'
export type { Ktx2SupportRenderer } from './extensions/ktx2-loader'
export { MToonAtlasExporterPlugin } from './extensions/MToonAtlasExporterPlugin'
// 半透明メッシュの renderOrder（three-vrm と同じ規則。最適化側と読み込み側で共有）
export {
  getMToonRenderOrder,
  MTOON_TRANSPARENT_RENDER_ORDER,
  MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
} from './render-order'
// 独自ローダーで KTX2 テクスチャを読み込む場合に、再エクスポート可能にするための登録・判定関数
export {
  rememberKtx2Source,
  getKtx2Source,
  isCompressedTexture,
} from './extensions/ktx2-source-cache'
export { extractRgbaData } from './extensions/extract-rgba-data'
export type { TextureCompressionOptions } from './extensions/MToonAtlasExporterPlugin'
export { MTOON_ATLAS_EXTENSION_NAME } from './extensions/types'
export type {
  MToonAtlasExtensionSchema,
  MToonAtlasPrimitiveExtensionSchema,
} from './extensions/types'
