/**
 * Core atlas builder
 *
 * マテリアル記述子とテクスチャスロットごとのアトラス画像、
 * そしてマテリアル単位の UV 変換行列を生成する責務を持つ。
 */

import { getMToonRenderOrder } from '@webxr-jp/mtoon-atlas'
import { err, ok, Result } from 'neverthrow'
import { DoubleSide, Mesh, Object3D } from 'three'
import {
  AtlasImageMap,
  MToonLikeMaterial,
  OptimizationError,
} from '../../types'
import type {
  MaterialInfo,
  MaterialInfoGroup,
  MeshGroupKey,
  RenderMode,
} from './types'

// マテリアル結合のエクスポート
export { combineMToonMaterials } from './combine'
export type {
  CombinedMeshResult,
  CombineMaterialOptions,
  MaterialInfo,
  MaterialSlotInfo,
  MeshGroup,
  MeshGroupKey,
  OutlineWidthMode,
  RenderMode,
} from './types'

/**
 * MToonMaterialのレンダーモードを判定
 * - transparent: true かつ depthWrite: true → 'transparentZWrite'
 *   （three-vrm は MToon の transparentWithZWrite を depthWrite=true に写す）
 * - transparent: true → 'transparent'
 * - alphaTest > 0 → 'alphaTest'
 * - それ以外 → 'opaque'
 */
export function getRenderMode(
  material: MToonLikeMaterial,
): import('./types').RenderMode {
  if (material.transparent) {
    return material.depthWrite ? 'transparentZWrite' : 'transparent'
  }
  if (material.alphaTest > 0) return 'alphaTest'
  return 'opaque'
}

/**
 * マテリアルが両面表示か
 */
export function isDoubleSidedMaterial(material: MToonLikeMaterial): boolean {
  return material.side === DoubleSide
}

/**
 * レンダーモードの処理順序（描画順に影響）
 * three-vrm と同じく、深度書き込みありの半透明を深度書き込みなしより先に描く
 */
const RENDER_MODE_ORDER: readonly RenderMode[] = [
  'opaque',
  'alphaTest',
  'transparentZWrite',
  'transparent',
]

/**
 * 統合メッシュのグループのキーを作る
 *
 * @param matcapIndex - 同じレンダーモード・両面表示の中で何種類目のマットキャップか（0 始まり）
 */
function getMeshGroupKey(
  renderMode: RenderMode,
  doubleSided: boolean,
  matcapIndex: number,
): MeshGroupKey {
  const key = doubleSided ? (`${renderMode}_doubleSided` as const) : renderMode
  return matcapIndex === 0 ? key : `${key}_matcap${matcapIndex + 1}`
}

/**
 * マテリアルをマットキャップの種類ごとに分ける
 *
 * マットキャップは球面 UV で参照するためアトラス化できず、統合マテリアルに 1 枚しか持てない。
 * 持たないマテリアルはどのグループにも入れられる（パラメータの matcapColor が黒になる）ので、
 * ドローコールを増やさず、半透明の描画順も変わりにくいよう直前のマテリアルと同じグループに入れる
 */
function groupByMatcap(
  materialInfos: MaterialInfo[],
): Array<Pick<MaterialInfoGroup, 'matcapTexture' | 'materialInfos'>> {
  const groups: Array<
    Pick<MaterialInfoGroup, 'matcapTexture' | 'materialInfos'>
  > = []
  let current: (typeof groups)[number] | undefined

  for (const info of materialInfos) {
    const matcap = info.material.matcapTexture ?? null
    if (matcap) {
      // Texture が別でも画像（Source）が同じなら同じ種類として扱う。
      // まだマットキャップの決まっていないグループがあれば、そこに入れる
      current = groups.find(
        ({ matcapTexture }) =>
          !matcapTexture || matcapTexture.source === matcap.source,
      )
    }
    if (!current) {
      current = { matcapTexture: null, materialInfos: [] }
      groups.push(current)
    }
    current.matcapTexture ??= matcap
    current.materialInfos.push(info)
  }

  return groups
}

/**
 * マテリアルを、1 つの統合メッシュにまとめられるグループに分ける
 *
 * レンダーモード・両面表示・マットキャップは統合マテリアルに 1 つしか持てないため、
 * これらが異なるマテリアルは別のグループにする
 *
 * @param materialInfos - マテリアル情報の配列
 * @returns 描画順に並べたグループの配列（空のグループは含まない）
 */
export function groupMaterialInfos(
  materialInfos: MaterialInfo[],
): MaterialInfoGroup[] {
  return RENDER_MODE_ORDER.flatMap((renderMode) =>
    [false, true]
      .flatMap((doubleSided) =>
        groupByMatcap(
          materialInfos.filter(
            (info) =>
              info.renderMode === renderMode &&
              isDoubleSidedMaterial(info.material) === doubleSided,
          ),
        ).map((group, matcapIndex) => ({
          ...group,
          key: getMeshGroupKey(renderMode, doubleSided, matcapIndex),
          renderMode,
          doubleSided,
        })),
      )
      // 作者の指定した順を優先し、同じ値なら 片面 → 両面、マットキャップの順のままにする
      .sort(
        (a, b) =>
          getSourceRenderOrder(a.materialInfos) -
          getSourceRenderOrder(b.materialInfos),
      )
      .map((group, groupIndex, groups) => ({
        ...group,
        ...getGroupRenderOrders(
          renderMode,
          groupIndex,
          groups.length,
          group.materialInfos.some((info) => info.hasOutline),
        ),
      })),
  )
}

/**
 * 統合前のメッシュに付いている renderOrder のうち、最も小さい値
 *
 * three-vrm は作者の指定（VRM0 の renderQueue、VRM1 の renderQueueOffsetNumber）を
 * メッシュの renderOrder に写すので、グループどうしの順を決めるのに使う
 */
function getSourceRenderOrder(materialInfos: MaterialInfo[]): number {
  const renderOrders = materialInfos.flatMap((info) =>
    info.meshes.map((mesh) => mesh.renderOrder),
  )
  return renderOrders.length > 0 ? Math.min(...renderOrders) : 0
}

/**
 * グループの本体と輪郭線のメッシュに付ける renderOrder
 *
 * 半透明は renderOrder が同じだと three.js が奥行きで並べ替え、カメラの向きで
 * 重なり順が入れ替わる。そこで同じレンダーモードの中ではグループの順に値を増やす。
 *
 * - グループの中は、three-vrm と同じく本体 → 輪郭線の順に描く。輪郭線を先に描くと、
 *   半透明の部分（髪の毛先など）に輪郭線の色が透け、輪郭線の書いた深度で
 *   奥の半透明（眉など）が消える
 * - 最後のグループを起点の値に置き、前のグループほど小さくする。起点より大きくすると、
 *   手前にあるガラスなど renderOrder が 0 の半透明より後に描かれ、
 *   それが書いた深度に隠れてアバターの一部が消える。輪郭線があるグループでは
 *   輪郭線をその値に置き、本体を次に小さい値との中間に置く
 * - 差は 1 未満なので、深度書き込みあり → なしの順はグループの数によらず保たれる
 *
 * 不透明は深度で前後が決まるので、本体は 0 のまま、輪郭線を先に描く
 *
 * @param groupIndex - 同じレンダーモードの中で何番目のグループか（0 始まり）
 * @param groupCount - 同じレンダーモードのグループの数
 * @param hasOutline - グループに輪郭線を持つマテリアルがあるか
 */
function getGroupRenderOrders(
  renderMode: RenderMode,
  groupIndex: number,
  groupCount: number,
  hasOutline: boolean,
): Pick<MaterialInfoGroup, 'renderOrder' | 'outlineRenderOrder'> {
  const base = getRenderOrderForMode(renderMode)
  if (renderMode !== 'transparent' && renderMode !== 'transparentZWrite') {
    return { renderOrder: base, outlineRenderOrder: base - 1 }
  }
  const last = base - (groupCount - 1 - groupIndex) / groupCount
  return {
    renderOrder: hasOutline ? last - 0.5 / groupCount : last,
    outlineRenderOrder: last,
  }
}

/**
 * レンダーモードに対応する renderOrder の起点（three-vrm と同じ規則）
 */
export function getRenderOrderForMode(
  renderMode: import('./types').RenderMode,
): number {
  return getMToonRenderOrder({
    transparent:
      renderMode === 'transparent' || renderMode === 'transparentZWrite',
    depthWrite: renderMode !== 'transparent',
  })
}

/**
 * アトラス化したテクスチャ群をマテリアルにアサインする
 *
 * @param material 対象のマテリアル
 * @param atlasMap
 */
export function assignAtlasTexturesToMaterial(
  material: MToonLikeMaterial,
  atlasMap: AtlasImageMap,
): void {
  if (atlasMap.map) material.map = atlasMap.map
  if (atlasMap.normalMap) material.normalMap = atlasMap.normalMap
  if (atlasMap.emissiveMap) material.emissiveMap = atlasMap.emissiveMap
  if (atlasMap.shadeMultiplyTexture)
    material.shadeMultiplyTexture = atlasMap.shadeMultiplyTexture
  if (atlasMap.shadingShiftTexture)
    material.shadingShiftTexture = atlasMap.shadingShiftTexture
  // MatCapはUV非依存なのでスキップ（統合時に元のテクスチャをそのまま使う）
  if (atlasMap.rimMultiplyTexture)
    material.rimMultiplyTexture = atlasMap.rimMultiplyTexture
  if (atlasMap.outlineWidthMultiplyTexture)
    material.outlineWidthMultiplyTexture = atlasMap.outlineWidthMultiplyTexture
  if (atlasMap.uvAnimationMaskTexture)
    material.uvAnimationMaskTexture = atlasMap.uvAnimationMaskTexture
}

/**
 * Three.jsのノードを再帰的に探索してMeshを検索し
 * マテリアルとそれに対応するメッシュのMapを返す
 *
 * @param rootNode 探索を開始するNode
 * @returns マテリアルをキー、メッシュの配列を値とするMap
 * @deprecated getMToonMaterialInfoFromObject3Dを使用してください
 */
export function getMToonMaterialsWithMeshesFromObject3D(
  rootNode: Object3D,
): Result<Map<MToonLikeMaterial, Mesh[]>, OptimizationError> {
  const result = getMToonMaterialInfoFromObject3D(rootNode)
  if (result.isErr()) return err(result.error)

  const materialMeshMap = new Map<MToonLikeMaterial, Mesh[]>()
  for (const info of result.value) {
    materialMeshMap.set(info.material, info.meshes)
  }
  return ok(materialMeshMap)
}

/**
 * MToon マテリアル（WebGL 用 MToonLikeMaterial / TSL 用 MToonNodeMaterial）かどうか
 *
 * instanceof ではなく three-vrm が持つ識別フラグで判定する。
 * MToonNodeMaterial を実行時に import せずに済み、three-vrm が二重に
 * 読み込まれた場合（dual package hazard）にも判定が外れない
 *
 * @param material - 判定するマテリアル
 */
export function isMToonLikeMaterial(
  material: unknown,
): material is MToonLikeMaterial {
  const m = material as
    | { isMToonMaterial?: boolean; isMToonNodeMaterial?: boolean }
    | null
    | undefined
  return m?.isMToonMaterial === true || m?.isMToonNodeMaterial === true
}

/**
 * Three.jsのノードを再帰的に探索してMeshを検索し
 * マテリアル情報（アウトライン情報を含む）のリストを返す
 *
 * @param rootNode 探索を開始するNode
 * @returns マテリアル情報の配列
 */
export function getMToonMaterialInfoFromObject3D(
  rootNode: Object3D,
): Result<import('./types').MaterialInfo[], OptimizationError> {
  const meshes: Mesh[] = []
  rootNode.traverse((obj) => {
    if (obj instanceof Mesh) {
      meshes.push(obj)
    }
  })

  // マテリアルごとの情報を収集
  const materialInfoMap = new Map<
    MToonLikeMaterial,
    {
      meshes: Mesh[]
      hasOutline: boolean
      outlineWidthMode: import('./types').OutlineWidthMode
      renderMode: import('./types').RenderMode
    }
  >()

  for (const mesh of meshes) {
    if (Array.isArray(mesh.material)) {
      // three-vrmで読み込んだモデルのMToonにおいてMaterialが配列になるのはOutlineMeshのみ
      // [0]が通常マテリアル、[1]がアウトライン用マテリアル（isOutline=true）
      if (mesh.material.length === 0) continue
      const material = mesh.material[0]
      if (!isMToonLikeMaterial(material)) continue

      // アウトライン情報を取得
      const hasOutline = material.outlineWidthMode !== 'none'
      const outlineWidthMode =
        material.outlineWidthMode as import('./types').OutlineWidthMode

      if (!materialInfoMap.has(material)) {
        materialInfoMap.set(material, {
          meshes: [],
          hasOutline,
          outlineWidthMode,
          renderMode: getRenderMode(material),
        })
      }
      materialInfoMap.get(material)!.meshes.push(mesh)
    } else if (isMToonLikeMaterial(mesh.material)) {
      const material = mesh.material

      // アウトライン情報を取得
      const hasOutline = material.outlineWidthMode !== 'none'
      const outlineWidthMode =
        material.outlineWidthMode as import('./types').OutlineWidthMode

      if (!materialInfoMap.has(material)) {
        materialInfoMap.set(material, {
          meshes: [],
          hasOutline,
          outlineWidthMode,
          renderMode: getRenderMode(material),
        })
      }
      materialInfoMap.get(material)!.meshes.push(mesh)
    }
  }

  if (materialInfoMap.size === 0) {
    return err({
      type: 'ASSET_ERROR',
      message: 'MToonMaterialがありません',
    })
  }

  // MaterialInfo配列に変換
  const result: import('./types').MaterialInfo[] = []
  for (const [material, info] of materialInfoMap) {
    result.push({
      material,
      meshes: info.meshes,
      hasOutline: info.hasOutline,
      outlineWidthMode: info.outlineWidthMode,
      renderMode: info.renderMode,
    })
  }

  return ok(result)
}
