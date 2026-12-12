/**
 * VRM の表情（expressionManager）から参照されていない BlendShape（MorphTarget）を
 * シーン内のメッシュからまとめて削除する処理
 */

import type { VRM } from '@pixiv/three-vrm'
import { err, ok, Result } from 'neverthrow'
import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  type InterleavedBufferAttribute,
  Mesh,
  SkinnedMesh,
} from 'three'
import type {
  OptimizationError,
  RemoveUnusedBlendShapesOptions,
  RemoveUnusedBlendShapesStatistics,
} from '../types'

interface MorphTargetBindLike {
  primitives: Mesh[]
  index: number
  weight?: number
  constructor: new (params: {
    primitives: Mesh[]
    index: number
    weight: number
  }) => unknown
}

interface ExpressionLike {
  binds?: unknown[]
  _binds?: unknown[]
  addBind?: (bind: unknown) => void
  deleteBind?: (bind: unknown) => void
}

interface MeshMorphPlan {
  mesh: Mesh
  targetCount: number
  keptOldIndices: number[]
  /** 削除対象のうち現在の influence が厳密に 0 でない [旧インデックス, weight] */
  bakeEntries: Array<[number, number]>
  oldToNew: Map<number, number>
  hasChanges: boolean
  signature: string
}

type MorphAttributeLike = BufferAttribute | InterleavedBufferAttribute

interface PreparedGeometryMorph {
  /** ベイク後の base 属性（ベイク対象のキーだけ。キーは属性名） */
  newBaseAttributes: Map<string, BufferAttribute>
  nextMorphAttributes: BufferGeometry['morphAttributes']
  nextMorphTargetsRelative: boolean
  hasBakedBase: boolean
}

function isMorphTargetBindLike(bind: unknown): bind is MorphTargetBindLike {
  if (typeof bind !== 'object' || bind === null) return false
  const candidate = bind as { primitives?: unknown; index?: unknown }
  return (
    Array.isArray(candidate.primitives) && typeof candidate.index === 'number'
  )
}

function getMorphTargetCount(mesh: Mesh): number {
  const morphAttributes = mesh.geometry?.morphAttributes
  let maxLen = 0
  if (morphAttributes) {
    for (const key of Object.keys(morphAttributes) as Array<
      keyof typeof morphAttributes
    >) {
      const list = morphAttributes[key]
      if (Array.isArray(list) && list.length > maxLen) {
        maxLen = list.length
      }
    }
  }
  if (maxLen > 0) return maxLen
  return mesh.morphTargetInfluences?.length ?? 0
}

function shallowCloneGeometry(geometry: BufferGeometry): BufferGeometry {
  const cloned = new BufferGeometry()
  cloned.name = geometry.name
  cloned.setIndex(geometry.index)

  for (const [name, attr] of Object.entries(geometry.attributes)) {
    cloned.setAttribute(name, attr)
  }

  for (const name of Object.keys(geometry.morphAttributes) as Array<
    keyof typeof geometry.morphAttributes
  >) {
    const morphList = geometry.morphAttributes[name]
    if (morphList) {
      cloned.morphAttributes[name] = [...morphList]
    }
  }
  cloned.morphTargetsRelative = geometry.morphTargetsRelative

  for (const group of geometry.groups) {
    cloned.addGroup(group.start, group.count, group.materialIndex)
  }

  if (geometry.boundingBox) {
    cloned.boundingBox = geometry.boundingBox.clone()
  }
  if (geometry.boundingSphere) {
    cloned.boundingSphere = geometry.boundingSphere.clone()
  }
  cloned.setDrawRange(geometry.drawRange.start, geometry.drawRange.count)
  cloned.userData = { ...geometry.userData }

  return cloned
}

function readAttributeComponent(
  attribute: MorphAttributeLike,
  vertexIndex: number,
  component: number,
): number {
  // getComponent は正規化属性の逆正規化とインターリーブ属性の offset を内包するため、
  // 元配列の型によらず現在の頂点値を取得できる
  return attribute.getComponent(vertexIndex, component)
}

function buildMorphSignature(
  keptOldIndices: number[],
  bakeEntries: Array<[number, number]>,
): string {
  return `kept=${keptOldIndices.join(',')}|bake=${bakeEntries
    .map(([oldIndex, weight]) => `${oldIndex}:${weight}`)
    .join(',')}`
}

function normalizeXyzComponents(
  values: Float32Array,
  itemSize: number,
  count: number,
): void {
  for (let vertexIndex = 0; vertexIndex < count; vertexIndex++) {
    const offset = vertexIndex * itemSize
    const x = values[offset]
    const y = values[offset + 1]
    const z = values[offset + 2]
    const length = Math.sqrt(x * x + y * y + z * z)
    if (length > 0 && Number.isFinite(length)) {
      values[offset] = x / length
      values[offset + 1] = y / length
      values[offset + 2] = z / length
    }
  }
}

function computeBakedBaseAttribute(
  baseAttribute: MorphAttributeLike,
  entries: Array<{ morphAttribute: MorphAttributeLike; weight: number }>,
  morphTargetsRelative: boolean,
  attributeName: string,
): BufferAttribute {
  const { count, itemSize } = baseAttribute
  const values = new Float32Array(count * itemSize)

  for (let vertexIndex = 0; vertexIndex < count; vertexIndex++) {
    for (let component = 0; component < itemSize; component++) {
      values[vertexIndex * itemSize + component] = readAttributeComponent(
        baseAttribute,
        vertexIndex,
        component,
      )
    }
  }

  for (const { morphAttribute, weight } of entries) {
    const vertexLimit = Math.min(count, morphAttribute.count)
    // base と morph で itemSize が異なる場合は共通成分だけ加算し、残りは base のままにする
    const componentLimit = Math.min(itemSize, morphAttribute.itemSize)
    for (let vertexIndex = 0; vertexIndex < vertexLimit; vertexIndex++) {
      for (let component = 0; component < componentLimit; component++) {
        const morphValue = readAttributeComponent(
          morphAttribute,
          vertexIndex,
          component,
        )
        const delta = morphTargetsRelative
          ? morphValue
          : morphValue -
            readAttributeComponent(baseAttribute, vertexIndex, component)
        values[vertexIndex * itemSize + component] += weight * delta
      }
    }
  }

  if (
    (attributeName === 'normal' || attributeName === 'tangent') &&
    itemSize >= 3
  ) {
    // tangent の第 4 成分は正規化の対象外のため、xyz だけを再正規化する
    normalizeXyzComponents(values, itemSize, count)
  }

  const baked = new Float32BufferAttribute(values, itemSize)
  baked.name = baseAttribute.name ?? ''
  return baked
}

function computeRelativeMorphAttribute(
  morphAttribute: MorphAttributeLike,
  baseAttribute: MorphAttributeLike,
): BufferAttribute {
  const { count, itemSize } = morphAttribute
  const values = new Float32Array(count * itemSize)

  for (let vertexIndex = 0; vertexIndex < count; vertexIndex++) {
    for (let component = 0; component < itemSize; component++) {
      const morphValue = readAttributeComponent(
        morphAttribute,
        vertexIndex,
        component,
      )
      const baseValue =
        component < baseAttribute.itemSize && vertexIndex < baseAttribute.count
          ? readAttributeComponent(baseAttribute, vertexIndex, component)
          : 0
      values[vertexIndex * itemSize + component] = morphValue - baseValue
    }
  }

  const converted = new Float32BufferAttribute(values, itemSize)
  converted.name = morphAttribute.name ?? ''
  return converted
}

/**
 * ジオメトリへの適用前に、新しい base 属性と残す morph ターゲットを計算する。
 * 計算は元の属性だけを参照するため、この時点でジオメトリは変更されない。
 */
function prepareGeometryMorph(
  geometry: BufferGeometry,
  keptOldIndices: number[],
  bakeEntries: Array<[number, number]>,
): PreparedGeometryMorph {
  const morphTargetsRelative = geometry.morphTargetsRelative
  const morphAttributes = geometry.morphAttributes as Record<
    string,
    MorphAttributeLike[] | undefined
  >
  const morphKeys = Object.keys(morphAttributes)

  const newBaseAttributes = new Map<string, BufferAttribute>()
  if (bakeEntries.length > 0) {
    for (const key of morphKeys) {
      const baseAttribute = geometry.attributes[key] as
        | MorphAttributeLike
        | undefined
      const morphList = morphAttributes[key]
      if (!baseAttribute || !Array.isArray(morphList)) continue

      const entries: Array<{
        morphAttribute: MorphAttributeLike
        weight: number
      }> = []
      for (const [oldIndex, weight] of bakeEntries) {
        const morphAttribute = morphList[oldIndex]
        if (morphAttribute) {
          entries.push({ morphAttribute, weight })
        }
      }
      if (entries.length === 0) continue

      newBaseAttributes.set(
        key,
        computeBakedBaseAttribute(
          baseAttribute,
          entries,
          morphTargetsRelative,
          key,
        ),
      )
    }
  }

  const hasBakedBase = newBaseAttributes.size > 0
  // 絶対ターゲットはベイク後に base が変わるため、残すターゲットを
  // 旧 base からの差分へ変換して相対形式に統一する
  const convertAbsoluteTargets = !morphTargetsRelative && hasBakedBase

  const nextMorphAttributes: Record<string, MorphAttributeLike[]> = {}
  if (keptOldIndices.length > 0) {
    for (const key of morphKeys) {
      const list = morphAttributes[key]
      if (!Array.isArray(list) || list.length === 0) continue

      const baseAttribute = geometry.attributes[key] as
        | MorphAttributeLike
        | undefined
      // 絶対ターゲットを相対形式へ変換するとき、base 属性が無いキーは
      // 差分へ変換できないため落とす（base が無いモーフは描画に寄与しない）
      if (convertAbsoluteTargets && !baseAttribute) continue
      const filtered: MorphAttributeLike[] = []
      let allPresent = true
      for (const oldIdx of keptOldIndices) {
        const attr = list[oldIdx]
        if (!attr) {
          allPresent = false
          break
        }
        filtered.push(
          convertAbsoluteTargets && baseAttribute
            ? computeRelativeMorphAttribute(attr, baseAttribute)
            : attr,
        )
      }
      if (allPresent && filtered.length > 0) {
        nextMorphAttributes[key] = filtered
      }
    }
  }

  return {
    newBaseAttributes,
    nextMorphAttributes:
      nextMorphAttributes as BufferGeometry['morphAttributes'],
    nextMorphTargetsRelative:
      keptOldIndices.length === 0
        ? false
        : convertAbsoluteTargets
          ? true
          : morphTargetsRelative,
    hasBakedBase,
  }
}

function applyPreparedGeometryMorph(
  geometry: BufferGeometry,
  prepared: PreparedGeometryMorph,
): void {
  if (prepared.hasBakedBase) {
    // base 属性を差し替える前に dispose し、dispose 時点の属性を解放させる
    geometry.dispatchEvent({ type: 'dispose' })
    for (const [name, attribute] of prepared.newBaseAttributes) {
      geometry.setAttribute(name, attribute)
    }
    geometry.morphAttributes = prepared.nextMorphAttributes
    geometry.morphTargetsRelative = prepared.nextMorphTargetsRelative
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    return
  }

  geometry.morphAttributes = prepared.nextMorphAttributes
  geometry.morphTargetsRelative = prepared.nextMorphTargetsRelative
  geometry.dispatchEvent({ type: 'dispose' })
}

function updateMeshMorphTargets(
  mesh: Mesh,
  keptOldIndices: number[],
  oldToNew: Map<number, number>,
): void {
  if (keptOldIndices.length === 0) {
    mesh.morphTargetInfluences = undefined
    mesh.morphTargetDictionary = undefined
    return
  }

  const oldInfluences = mesh.morphTargetInfluences
  mesh.morphTargetInfluences = keptOldIndices.map(
    (oldIdx) => oldInfluences?.[oldIdx] ?? 0,
  )

  const oldDict = mesh.morphTargetDictionary
  if (!oldDict) {
    return
  }

  const newDict: Record<string, number> = {}
  const assignedNewIndices = new Set<number>()

  for (const [name, oldIdx] of Object.entries(oldDict)) {
    const newIdx = oldToNew.get(oldIdx)
    if (newIdx !== undefined) {
      newDict[name] = newIdx
      assignedNewIndices.add(newIdx)
    }
  }

  const dictEntriesCount = Object.keys(newDict).length
  if (dictEntriesCount === 0) {
    mesh.morphTargetDictionary = undefined
    return
  }

  // GLTFExporter は targetNames を構築する際に reverseDictionary[i] を参照する。
  // 一部の保持インデックスに名前が無いと undefined が混入するため、フォールバック名で補完する
  if (assignedNewIndices.size < keptOldIndices.length) {
    for (let newIdx = 0; newIdx < keptOldIndices.length; newIdx++) {
      if (assignedNewIndices.has(newIdx)) continue
      const oldIdx = keptOldIndices[newIdx]
      let fallbackName = String(oldIdx)
      while (fallbackName in newDict) {
        fallbackName = `${fallbackName}_`
      }
      newDict[fallbackName] = newIdx
      assignedNewIndices.add(newIdx)
    }
  }

  mesh.morphTargetDictionary = newDict
}

function removeBindFromExpression(expr: ExpressionLike, bind: unknown): void {
  if (typeof expr.deleteBind === 'function') {
    expr.deleteBind(bind)
    return
  }
  if (Array.isArray(expr.binds)) {
    const idx = expr.binds.indexOf(bind)
    if (idx >= 0) {
      expr.binds.splice(idx, 1)
    }
  }
  if (Array.isArray(expr._binds) && expr._binds !== expr.binds) {
    const idx = expr._binds.indexOf(bind)
    if (idx >= 0) {
      expr._binds.splice(idx, 1)
    }
  }
}

function addBindToExpression(expr: ExpressionLike, bind: unknown): void {
  if (typeof expr.addBind === 'function') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expr.addBind(bind as any)
    return
  }
  if (Array.isArray(expr._binds)) {
    expr._binds.push(bind)
  } else if (Array.isArray(expr.binds)) {
    expr.binds.push(bind)
  }
}

function remapExpressionBindIndices(
  vrm: VRM,
  planByMesh: Map<Mesh, MeshMorphPlan>,
): void {
  const expressions = vrm.expressionManager?.expressions
  if (!expressions) return

  const processedBinds = new Set<object>()

  for (const expression of expressions) {
    const expr = expression as unknown as ExpressionLike
    const binds = [...(expr.binds ?? expr._binds ?? [])]

    for (const bind of binds) {
      if (!isMorphTargetBindLike(bind) || processedBinds.has(bind)) continue
      processedBinds.add(bind)

      const oldIndex = bind.index
      if (bind.primitives.length === 0) continue

      const targetIndexByMesh = new Map<number, Mesh[]>()
      for (const primitive of bind.primitives) {
        const plan = planByMesh.get(primitive)
        const mapped = plan?.oldToNew.get(oldIndex)
        const nextIndex = mapped !== undefined ? mapped : oldIndex
        let list = targetIndexByMesh.get(nextIndex)
        if (!list) {
          list = []
          targetIndexByMesh.set(nextIndex, list)
        }
        list.push(primitive)
      }

      if (targetIndexByMesh.size === 1) {
        const [onlyNewIndex] = targetIndexByMesh.keys()
        if (onlyNewIndex !== oldIndex) {
          bind.index = onlyNewIndex
        }
        continue
      }

      // 1 つの bind が複数メッシュを指し、削除後のインデックスがメッシュごとに異なる場合は分割する
      removeBindFromExpression(expr, bind)
      const BindCtor = bind.constructor
      const weight = typeof bind.weight === 'number' ? bind.weight : 1

      for (const [newIndex, groupPrimitives] of targetIndexByMesh) {
        const splitBind = new BindCtor({
          primitives: groupPrimitives,
          index: newIndex,
          weight,
        })
        processedBinds.add(splitBind as object)
        addBindToExpression(expr, splitBind)
      }
    }
  }
}

/**
 * VRM の表情（`vrm.expressionManager`）から参照されていない BlendShape（MorphTarget）を
 * シーン内のメッシュからまとめて削除し、残った BlendShape に合わせて表情バインドのインデックスを
 * リマップする。
 *
 * - `weight === 0` のバインドであっても、`morphTargetBinds` に登録されていれば参照ありとして保持する
 * - 既定では、削除対象のうち現在の `morphTargetInfluences` が厳密に 0 でない BlendShape の変形を
 *   削除前に base 頂点属性へ焼き込む。`{ unusedInfluence: 'discard' }` の場合は従来どおり破棄する
 * - 共有 `BufferGeometry` でメッシュごとに保持セットやベイク重みが異なる場合は浅い複製を作って独立させる
 * - 変更した `BufferGeometry` には `dispose` イベントを発火し Three.js の MorphTarget キャッシュを無効化する
 *
 * @param vrm - 処理対象の VRM インスタンス
 * @param options - 削除する BlendShape の現在の influence の扱い（既定は焼き込み）
 * @returns 削除前後の統計情報。削除対象に `NaN` / `±Infinity` の influence がある場合は
 *   `INVALID_PARAMETER` を返し、モデルは変更されない
 */
export function removeUnusedBlendShapes(
  vrm: VRM,
  options?: RemoveUnusedBlendShapesOptions,
): Result<RemoveUnusedBlendShapesStatistics, OptimizationError> {
  const unusedInfluence = options?.unusedInfluence ?? 'bake'
  const stats: RemoveUnusedBlendShapesStatistics = {
    processedMeshCount: 0,
    originalBlendShapeCount: 0,
    removedBlendShapeCount: 0,
    remainingBlendShapeCount: 0,
    bakedBlendShapeCount: 0,
    bakedMeshCount: 0,
    discardedNonZeroBlendShapeCount: 0,
  }

  // 1. シーン内の全 Mesh とそれぞれの現在の MorphTarget 数を収集
  const allMeshes: Mesh[] = []
  const targetCountByMesh = new Map<Mesh, number>()
  vrm.scene.traverse((obj) => {
    if (!(obj instanceof Mesh)) return
    allMeshes.push(obj)
    targetCountByMesh.set(obj, getMorphTargetCount(obj))
  })

  // 2. expressionManager から参照されている (mesh, index) を収集
  const usedIndicesByMesh = new Map<Mesh, Set<number>>()
  const expressions = vrm.expressionManager?.expressions ?? []
  for (const expression of expressions) {
    const expr = expression as unknown as ExpressionLike
    const binds = expr.binds ?? expr._binds ?? []
    for (const bind of binds) {
      if (!isMorphTargetBindLike(bind)) continue
      const idx = bind.index
      if (!Number.isInteger(idx) || idx < 0) continue

      for (const primitive of bind.primitives) {
        const targetCount = targetCountByMesh.get(primitive)
        if (targetCount === undefined || idx >= targetCount) continue

        let set = usedIndicesByMesh.get(primitive)
        if (!set) {
          set = new Set<number>()
          usedIndicesByMesh.set(primitive, set)
        }
        set.add(idx)
      }
    }
  }

  // 3. メッシュごとの保持インデックス計画を構築・統計を集計
  const planByMesh = new Map<Mesh, MeshMorphPlan>()
  const signaturesByGeometry = new Map<BufferGeometry, Set<string>>()

  for (const mesh of allMeshes) {
    const targetCount = targetCountByMesh.get(mesh) ?? 0
    let signature = 'ALL'

    if (targetCount > 0) {
      const usedSet = usedIndicesByMesh.get(mesh)
      const keptOldIndices: number[] = []
      const oldToNew = new Map<number, number>()

      for (let i = 0; i < targetCount; i++) {
        if (usedSet?.has(i)) {
          oldToNew.set(i, keptOldIndices.length)
          keptOldIndices.push(i)
        }
      }

      // 削除対象の現在の influence を集める。undefined / 長さ不足 / 0（-0 を含む）は 0 扱いとし、
      // 負値や 1 超は clamp せずそのまま線形に適用する対象として扱う
      const bakeEntries: Array<[number, number]> = []
      let discardedNonZeroCount = 0
      for (let i = 0; i < targetCount; i++) {
        if (usedSet?.has(i)) continue
        const rawInfluence = mesh.morphTargetInfluences?.[i]
        const weight = typeof rawInfluence === 'number' ? rawInfluence : 0
        if (weight === 0) continue
        if (unusedInfluence === 'bake') {
          if (!Number.isFinite(weight)) {
            return err({
              type: 'INVALID_PARAMETER',
              message: `削除対象の BlendShape の influence が有限ではありません (mesh: ${mesh.name || '(unnamed)'}, index: ${i}): ${weight}`,
            })
          }
          bakeEntries.push([i, weight])
        } else {
          discardedNonZeroCount++
        }
      }

      const hasChanges = keptOldIndices.length < targetCount
      signature = buildMorphSignature(keptOldIndices, bakeEntries)

      stats.processedMeshCount++
      stats.originalBlendShapeCount += targetCount
      stats.remainingBlendShapeCount += keptOldIndices.length
      stats.removedBlendShapeCount += targetCount - keptOldIndices.length
      stats.bakedBlendShapeCount += bakeEntries.length
      if (bakeEntries.length > 0) {
        stats.bakedMeshCount++
      }
      stats.discardedNonZeroBlendShapeCount += discardedNonZeroCount

      planByMesh.set(mesh, {
        mesh,
        targetCount,
        keptOldIndices,
        bakeEntries,
        oldToNew,
        hasChanges,
        signature,
      })
    }

    if (mesh.geometry) {
      let sigSet = signaturesByGeometry.get(mesh.geometry)
      if (!sigSet) {
        sigSet = new Set<string>()
        signaturesByGeometry.set(mesh.geometry, sigSet)
      }
      sigSet.add(signature)
    }
  }

  if (stats.removedBlendShapeCount === 0) {
    return ok(stats)
  }

  // 4. 破壊的変更を commit する前に、ジオメトリごとにベイク後の base 属性と
  // 残す morph ターゲットをすべて計算する（共有ジオメトリでは signature ごとに1つ）
  const preparedByGeometry = new Map<
    BufferGeometry,
    Map<string, PreparedGeometryMorph>
  >()
  for (const plan of planByMesh.values()) {
    if (!plan.hasChanges) continue
    const originalGeometry = plan.mesh.geometry
    if (!originalGeometry) continue

    let bySignature = preparedByGeometry.get(originalGeometry)
    if (!bySignature) {
      bySignature = new Map<string, PreparedGeometryMorph>()
      preparedByGeometry.set(originalGeometry, bySignature)
    }
    if (!bySignature.has(plan.signature)) {
      bySignature.set(
        plan.signature,
        prepareGeometryMorph(
          originalGeometry,
          plan.keptOldIndices,
          plan.bakeEntries,
        ),
      )
    }
  }

  // 5. BufferGeometry の morphAttributes を更新（共有関係に配慮）
  const updatedGeometries = new Set<BufferGeometry>()
  const clonedGeometryCache = new Map<
    BufferGeometry,
    Map<string, BufferGeometry>
  >()
  const bakedMeshes = new Set<Mesh>()

  for (const plan of planByMesh.values()) {
    if (!plan.hasChanges) continue
    const originalGeometry = plan.mesh.geometry
    if (!originalGeometry) continue
    const prepared = preparedByGeometry
      .get(originalGeometry)
      ?.get(plan.signature)
    if (!prepared) continue
    if (prepared.hasBakedBase) {
      bakedMeshes.add(plan.mesh)
    }

    const sigSet = signaturesByGeometry.get(originalGeometry)
    if (sigSet && sigSet.size === 1) {
      if (!updatedGeometries.has(originalGeometry)) {
        applyPreparedGeometryMorph(originalGeometry, prepared)
        updatedGeometries.add(originalGeometry)
      }
    } else {
      let sigCache = clonedGeometryCache.get(originalGeometry)
      if (!sigCache) {
        sigCache = new Map<string, BufferGeometry>()
        clonedGeometryCache.set(originalGeometry, sigCache)
      }
      let cloned = sigCache.get(plan.signature)
      if (!cloned) {
        cloned = shallowCloneGeometry(originalGeometry)
        applyPreparedGeometryMorph(cloned, prepared)
        sigCache.set(plan.signature, cloned)
      }
      plan.mesh.geometry = cloned
    }
  }

  // ベイクしたジオメトリを使う SkinnedMesh は、キャッシュ済みの境界計算を破棄する
  for (const mesh of bakedMeshes) {
    if (!(mesh instanceof SkinnedMesh)) continue
    // three の型では非 null だが、実行時の初期値は null で、
    // null は「未計算のため再計算する」ことを表すため null を代入する。
    // 交差型では元の型が残るため、一度 unknown を経由して代入可能な形にする
    const skinnedMesh = mesh as unknown as {
      boundingBox: unknown
      boundingSphere: unknown
    }
    skinnedMesh.boundingBox = null
    skinnedMesh.boundingSphere = null
  }

  // 6. メッシュ側の morphTargetInfluences / morphTargetDictionary を更新
  for (const plan of planByMesh.values()) {
    if (!plan.hasChanges) continue
    updateMeshMorphTargets(plan.mesh, plan.keptOldIndices, plan.oldToNew)
  }

  // 7. expressionManager の MorphTargetBind.index をリマップ
  remapExpressionBindIndices(vrm, planByMesh)

  return ok(stats)
}
