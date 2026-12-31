/**
 * Core type definitions for TexTransCoreTS
 * テクスチャアトラス化とモデル編集に必要な型を集約
 */

import type {
  MToonAtlasMaterialConstructor,
  MToonAtlasMaterialLike,
} from '@webxr-jp/mtoon-atlas'
import { Matrix3, Mesh, Texture } from 'three'
import type { SimplifyStatistics } from '../../process/simplify'
import type {
  MToonLikeMaterial,
  OffsetScale,
  RemoveUnusedBlendShapesStatistics,
  SkeletonOptimizationStatistics,
} from '../../types'

/**
 * テクスチャパッキングの結果
 */
export interface PackingLayouts {
  /** パックされたテクスチャ情報 */
  packed: OffsetScale[]
}

/**
 * テクスチャ画像データ
 */
export interface TextureImageData {
  width: number
  height: number
  data: Uint8ClampedArray
}

/**
 * スロットごとに生成されたアトラス画像
 */
export interface SlotAtlasImage {
  /** アトラス PNG などのバイナリバッファ */
  atlasImage: Uint8Array
  /** アトラス幅 */
  atlasWidth: number
  /** アトラス高さ */
  atlasHeight: number
}

/**
 * マテリアル単位で適用する UV 変換行列
 * 3x3 行列を一次元配列で保持 (列優先/行優先は利用側と合意)
 */
export interface MaterialPlacement {
  /** 3x3 変換行列（9 要素） */
  uvTransform: Matrix3
}

/**
 * アトラス生成結果（ドキュメント非依存のメタデータのみ）
 */
export interface AtlasBuildResult {
  /** スロットごとに生成されたアトラス画像 */
  atlases: SlotAtlasImage[]
  /** 各マテリアルに適用する UV 変換行列 */
  placements: MaterialPlacement[]
}

/**
 * UV座標マッピング情報
 */
export interface UVMapping {
  /** プリミティティブのインデックス */
  primitiveIndex: number
  /** マテリアルのテクスチャスロット */
  textureSlot: string
  /** オリジナルのテクスチャインデックス */
  originalTextureIndex: number
  /** アトラス内のノーマライズされたUV座標（min） */
  uvMin: { u: number; v: number }
  /** アトラス内のノーマライズされたUV座標（max） */
  uvMax: { u: number; v: number }
}

/**
 * テクスチャアトラス化の結果
 */
export interface AtlasResult {
  /** アトラス化されたドキュメント */
  document: Document
  /** UV座標マッピング情報 */
  mapping: UVMapping[]
  /** アトラス画像のメタデータ */
  atlasMetadata: {
    width: number
    height: number
    textureCount: number
    packingEfficiency: number
  }
}

/**
 * マテリアル結合のオプション
 */
export interface CombineMaterialOptions {
  /** アトラスサイズ（デフォルト: 2048） */
  atlasSize?: number
  /** スロット属性名（デフォルト: 'mtoonMaterialSlot'） */
  slotAttributeName?: string
  /** パラメータテクスチャのテクセル数（デフォルト: 8） */
  texelsPerSlot?: number
  /** 生成するアトラスマテリアルのクラス（デフォルト: MToonAtlasMaterial） */
  materialType?: MToonAtlasMaterialConstructor
}

/**
 * アウトライン幅モード
 */
export type OutlineWidthMode = 'none' | 'worldCoordinates' | 'screenCoordinates'

/**
 * レンダーモード（透過分離用）
 * - opaque: 不透明（transparent === false && alphaTest === 0）
 * - alphaTest: MASKモード（alphaTest > 0）
 * - transparentZWrite: 半透明かつ深度書き込みあり（MToon の TransparentWithZWrite）
 * - transparent: 半透明で深度書き込みなし（transparent === true && depthWrite === false）
 *
 * 半透明を depthWrite で分けるのは、結合後の共有マテリアルが depthWrite を
 * 1 値しか持てないため。髪など TransparentWithZWrite のマテリアルを
 * depthWrite=false の半透明と同じグループにまとめると、作者が意図した
 * 深度による前後関係（毛束の重なり・アウトラインの隠蔽）が失われる
 */
export type RenderMode =
  | 'opaque'
  | 'alphaTest'
  | 'transparentZWrite'
  | 'transparent'

/**
 * 統合メッシュのグループのキー（レンダーモード × 両面表示 × マットキャップ）
 *
 * 片面のマテリアルはレンダーモード名そのまま、両面表示（side === DoubleSide）の
 * マテリアルは `_doubleSided` を付ける。結合後の共有マテリアルは side を
 * 1 値しか持てないため、両面と片面を同じグループにまとめると、口の中など
 * 裏から見る面が描かれなくなる（または片面の裏が見えてしまう）
 *
 * マットキャップも共有マテリアルに 1 枚しか持てないため、異なる画像が混在するときは
 * 種類ごとに分け、2 種類目から `_matcap2`、`_matcap3` … を付ける
 */
export type MeshGroupKey =
  | SidedRenderModeKey
  | `${SidedRenderModeKey}_matcap${number}`

type SidedRenderModeKey = RenderMode | `${RenderMode}_doubleSided`

/**
 * 1 つの統合メッシュ・統合マテリアルにまとめるマテリアルの集まり
 */
export interface MaterialInfoGroup {
  /** グループのキー */
  key: MeshGroupKey
  /** レンダーモード */
  renderMode: RenderMode
  /** 両面表示か */
  doubleSided: boolean
  /** グループで使うマットキャップ（どのマテリアルも持たなければ null） */
  matcapTexture: Texture | null
  /** グループに属するマテリアルの情報 */
  materialInfos: MaterialInfo[]
  /** グループの本体メッシュに付ける renderOrder */
  renderOrder: number
  /** グループの輪郭線のメッシュに付ける renderOrder */
  outlineRenderOrder: number
}

/**
 * マテリアル情報（アウトライン情報を含む）
 */
export interface MaterialInfo {
  /** マテリアル */
  material: MToonLikeMaterial
  /** このマテリアルを使用しているメッシュ */
  meshes: Mesh[]
  /** アウトラインが有効かどうか */
  hasOutline: boolean
  /** アウトライン幅モード */
  outlineWidthMode: OutlineWidthMode
  /** レンダーモード */
  renderMode: RenderMode
}

/**
 * メッシュグループ（レンダーモードごとの結合結果）
 * meshがnullの場合はexcludedMeshes専用グループ（結合メッシュなし、マテリアルのみ）
 */
export interface MeshGroup {
  /** 結合されたメッシュ（excludedMeshesのみの場合はnull） */
  mesh: Mesh | null
  /** 使用されたMToonAtlasMaterial */
  material: MToonAtlasMaterialLike
  /** アウトライン用メッシュ */
  outlineMesh?: Mesh
  /** アウトライン用MToonAtlasMaterial */
  outlineMaterial?: MToonAtlasMaterialLike
  /** 本体メッシュに付ける renderOrder（統合から除外したメッシュにも同じ値を付ける） */
  renderOrder: number
}

/**
 * マテリアルスロット情報
 */
export interface MaterialSlotInfo {
  /** レンダーモード */
  renderMode: RenderMode
  /** 両面表示か */
  doubleSided: boolean
  /** 所属するグループのキー */
  groupKey: MeshGroupKey
  /** グループ内でのスロットインデックス */
  slotIndex: number
}

/**
 * アトラス化・マテリアル統合をスキップした理由
 *
 * `ALREADY_OPTIMIZED`: 既に最適化済みだった。アトラス化するとマテリアルは
 *   MToonAtlasMaterialLike に置き換わるため、2 回目以降は MToonLikeMaterial が
 *   見つからない。この場合は簡略化・マイグレーションも含めて何も行わない
 *   （いずれも冪等ではなく、再適用するとモデルが劣化・破壊されるため）。
 * `NO_MTOON_MATERIAL`: モデルに MToonLikeMaterial が 1 つも無かった。
 *   最適化対象が存在しないため、簡略化とマイグレーションのみ実行される。
 */
export type AtlasSkipReason = 'ALREADY_OPTIMIZED' | 'NO_MTOON_MATERIAL'

export interface AtlasSkipped {
  reason: AtlasSkipReason
  /** 呼び出し側でそのまま表示できる説明文 */
  message: string
}

/**
 * マテリアル結合の結果
 */
export interface CombinedMeshResult {
  /**
   * アトラス化・マテリアル統合をスキップした場合に理由が入る。
   *
   * スキップしても `optimizeModel` はエラーにならず、簡略化と
   * マイグレーションだけを実行して正常終了する。呼び出し側からは
   * 「最適化したのに何も起きていない」ように見えるため、
   * 気づけるようにここへ理由を残す。
   *
   * 後続の KTX2 テクスチャ圧縮はアトラス化されたマテリアルにしか
   * 適用されないので、スキップに気づかないまま圧縮されていない
   * VRM が出力される点に注意。
   */
  atlasSkipped?: AtlasSkipped
  /** レンダーモード × 両面表示 × マットキャップごとのメッシュグループ */
  groups: Map<MeshGroupKey, MeshGroup>
  /**
   * マテリアルからスロット情報へのマッピング
   *
   * `optimizeModel` は元マテリアルへの強参照を残さないよう処理後にこのマップをクリアする
   */
  materialSlotIndex: Map<MToonLikeMaterial, MaterialSlotInfo>
  /** 統計情報 */
  statistics: {
    /** 元のメッシュ数 */
    originalMeshCount: number
    /** 元のマテリアル数（重複排除後） */
    originalMaterialCount: number
    /** 削減されたドローコール数 */
    reducedDrawCalls: number
    /** メッシュ簡略化の統計（簡略化を実行した場合のみ） */
    simplify?: SimplifyStatistics
    /** 未使用 BlendShape 削除の統計（実行した場合のみ） */
    blendShapes?: RemoveUnusedBlendShapesStatistics
    /** スケルトン最適化の統計（実行した場合のみ） */
    skeleton?: SkeletonOptimizationStatistics
  }
}
