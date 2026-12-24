import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  InterleavedBufferAttribute,
  TypedArray,
} from 'three'

/**
 * ジオメトリコンパクションのオプション
 */
export interface CompactGeometryOptions {
  /** morphAttributes を保持するか（既定: true） */
  preserveMorphAttributes?: boolean
  /**
   * 元のジオメトリの境界を保つか（既定: false）
   *
   * true のとき、元の境界ボックスの隅に置いた `BOUNDS_VERTEX_COUNT` 個の頂点を先頭へ追加する
   * （インデックスからは参照しないので描画されない）。
   */
  preserveBounds?: boolean
}

/** `preserveBounds` で追加する頂点数（境界ボックスの最小の隅と最大の隅） */
export const BOUNDS_VERTEX_COUNT = 2

/**
 * TypedArray のコンストラクタを使って空配列を作成し、指定インデックスの要素を詰めてコピーする。
 *
 * `BufferAttribute.getComponent` は `normalized: true` の整数属性を [0, 1] に正規化して返すため、
 * Uint8/Uint16 配列へ書き戻すと値が 0/1 に潰れてしまう。生のバッファ配列から直接要素をコピーすることで
 * 正規化フラグと元の整数値を維持する。
 */
function remapBufferAttribute(
  attr: BufferAttribute | InterleavedBufferAttribute,
  newToOld: Uint32Array,
): BufferAttribute {
  const newCount = newToOld.length
  const itemSize = attr.itemSize
  const normalized = attr.normalized

  const isInterleaved = attr instanceof InterleavedBufferAttribute
  const srcArray = isInterleaved ? attr.data.array : attr.array
  const TypedArrayCtor = srcArray.constructor as new (
    length: number,
  ) => TypedArray
  const newArray = new TypedArrayCtor(newCount * itemSize)

  if (isInterleaved) {
    const stride = attr.data.stride
    const offset = attr.offset
    for (let newIdx = 0; newIdx < newCount; newIdx++) {
      const oldBase = newToOld[newIdx] * stride + offset
      const newBase = newIdx * itemSize
      for (let j = 0; j < itemSize; j++) {
        newArray[newBase + j] = srcArray[oldBase + j]
      }
    }
  } else {
    for (let newIdx = 0; newIdx < newCount; newIdx++) {
      const oldBase = newToOld[newIdx] * itemSize
      const newBase = newIdx * itemSize
      for (let j = 0; j < itemSize; j++) {
        newArray[newBase + j] = srcArray[oldBase + j]
      }
    }
  }

  return new BufferAttribute(newArray, itemSize, normalized)
}

/**
 * インデックスから参照されている頂点をマークする（O(indexCount + vertexCount)）
 *
 * @returns 頂点ごとの参照フラグと参照されている頂点数。範囲外のインデックスを含む場合は null
 */
function markReferencedVertices(
  indexAttr: BufferAttribute,
  vertexCount: number,
): { usedFlags: Uint8Array; usedCount: number } | null {
  const usedFlags = new Uint8Array(vertexCount)
  let usedCount = 0

  for (let i = 0; i < indexAttr.count; i++) {
    const vIdx = indexAttr.getX(i)
    if (!Number.isInteger(vIdx) || vIdx < 0 || vIdx >= vertexCount) {
      return null
    }
    if (usedFlags[vIdx] === 0) {
      usedFlags[vIdx] = 1
      usedCount++
    }
  }

  return { usedFlags, usedCount }
}

/**
 * インデックスから参照されない頂点（`compactIndexedGeometry` で取り除ける頂点）の数を返す
 *
 * インデックスが無い・空・範囲外を含むジオメトリは、描画範囲を正しく決められないため 0 を返す。
 *
 * @param geometry - 対象のジオメトリ
 */
export function countUnreferencedVertices(geometry: BufferGeometry): number {
  const vertexCount = geometry.getAttribute('position')?.count ?? 0
  const indexAttr = geometry.index
  if (!indexAttr || indexAttr.count === 0 || vertexCount === 0) return 0

  const referenced = markReferencedVertices(indexAttr, vertexCount)
  return referenced ? vertexCount - referenced.usedCount : 0
}

/**
 * インデックスから参照されていない頂点を除去し、属性配列をコンパクションした新しい BufferGeometry を返す。
 *
 * UniVRM 0.x / VRoid Studio 出力モデルのように、同一 glTF mesh 内の複数プリミティブが
 * 共有の POSITION バッファを持ち、indices だけで描画範囲を分けている場合、
 * そのまま mergeGeometries すると未使用頂点がプリミティブ数倍に増殖するのを防ぐ。
 *
 * @param geometry - 対象のジオメトリ（元のインスタンスは変更しない）
 * @param options - コンパクションオプション
 * @returns コンパクション済みの新しい BufferGeometry
 */
export function compactIndexedGeometry(
  geometry: BufferGeometry,
  options: CompactGeometryOptions = {},
): BufferGeometry {
  const preserveMorphAttributes = options.preserveMorphAttributes !== false
  const positionAttr = geometry.getAttribute('position')
  const indexAttr = geometry.index

  if (!positionAttr || !indexAttr) {
    return cloneWithMorphOption(geometry, preserveMorphAttributes)
  }

  const vertexCount = positionAttr.count
  const indexCount = indexAttr.count

  if (vertexCount === 0) {
    return cloneWithMorphOption(geometry, preserveMorphAttributes)
  }

  if (indexCount === 0) {
    return createEmptyCompactedGeometry(geometry, preserveMorphAttributes)
  }

  const referenced = markReferencedVertices(indexAttr, vertexCount)
  if (!referenced) {
    // 不正なインデックスが含まれる場合は安全にフォールバック
    return cloneWithMorphOption(geometry, preserveMorphAttributes)
  }
  const { usedFlags, usedCount } = referenced

  // 全頂点が使用されている場合でも、InterleavedBufferAttribute を含む場合は
  // 後続のマージ処理に備えて通常の BufferAttribute へ展開しない場合のみ clone を返す。
  // 未使用頂点がないときは clone で十分。
  if (usedCount === vertexCount) {
    return cloneWithMorphOption(geometry, preserveMorphAttributes)
  }

  // 元の頂点順を保ったまま旧→新・新→旧の対応表を構築
  const oldToNew = new Int32Array(vertexCount).fill(-1)
  // 境界用の頂点は、位置以外の属性（スキンウェイト等）を元の頂点 0 から写す。
  // 属性を共有するプリミティブ同士なら、どれも同じ値になる
  const boundsVertexCount = options.preserveBounds ? BOUNDS_VERTEX_COUNT : 0
  const newVertexCount = boundsVertexCount + usedCount
  const newToOld = new Uint32Array(newVertexCount)
  let nextNewIdx = boundsVertexCount
  for (let oldIdx = 0; oldIdx < vertexCount; oldIdx++) {
    if (usedFlags[oldIdx] === 1) {
      oldToNew[oldIdx] = nextNewIdx
      newToOld[nextNewIdx] = oldIdx
      nextNewIdx++
    }
  }

  const newGeometry = new BufferGeometry()
  newGeometry.name = geometry.name
  newGeometry.userData = { ...geometry.userData }

  // 65535 頂点以下なら最大インデックスは 65534 以下のため Uint16Array に収まる
  const IndexArrayCtor = newVertexCount <= 65535 ? Uint16Array : Uint32Array
  const remappedIndices = new IndexArrayCtor(indexCount)
  for (let i = 0; i < indexCount; i++) {
    remappedIndices[i] = oldToNew[indexAttr.getX(i)]
  }
  newGeometry.setIndex(new BufferAttribute(remappedIndices, 1))

  for (const name of Object.keys(geometry.attributes)) {
    const attr = geometry.getAttribute(name)
    if (attr) {
      newGeometry.setAttribute(name, remapBufferAttribute(attr, newToOld))
    }
  }

  applyMorphAttributes(geometry, newGeometry, newToOld, preserveMorphAttributes)

  if (options.preserveBounds) applyBounds(geometry, newGeometry)

  for (const group of geometry.groups) {
    newGeometry.addGroup(group.start, group.count, group.materialIndex)
  }
  newGeometry.setDrawRange(geometry.drawRange.start, geometry.drawRange.count)

  return newGeometry
}

/**
 * 先頭の `BOUNDS_VERTEX_COUNT` 頂点を元の境界ボックスの隅へ置き、計算済みの境界も引き継ぐ
 *
 * 隅の頂点はモーフで動かさない。
 */
function applyBounds(source: BufferGeometry, target: BufferGeometry): void {
  const { min, max } = new Box3().setFromBufferAttribute(
    source.getAttribute('position') as BufferAttribute,
  )
  const placeAtCorners = (
    position: BufferAttribute | InterleavedBufferAttribute,
  ) => {
    position.setXYZ(0, min.x, min.y, min.z)
    position.setXYZ(1, max.x, max.y, max.z)
  }

  placeAtCorners(target.getAttribute('position'))
  if (target.morphTargetsRelative) {
    for (const morphList of Object.values(target.morphAttributes)) {
      for (const { array, itemSize } of morphList) {
        array.fill(0, 0, BOUNDS_VERTEX_COUNT * itemSize)
      }
    }
  } else {
    target.morphAttributes.position?.forEach(placeAtCorners)
  }

  target.boundingBox = source.boundingBox?.clone() ?? null
  target.boundingSphere = source.boundingSphere?.clone() ?? null
}

function applyMorphAttributes(
  source: BufferGeometry,
  target: BufferGeometry,
  newToOld: Uint32Array,
  preserveMorphAttributes: boolean,
): void {
  if (!preserveMorphAttributes) {
    target.morphAttributes = {}
    target.morphTargetsRelative = false
    return
  }

  target.morphTargetsRelative = source.morphTargetsRelative
  for (const morphName of Object.keys(source.morphAttributes) as Array<
    keyof typeof source.morphAttributes
  >) {
    const morphList = source.morphAttributes[morphName]
    if (morphList && morphList.length > 0) {
      target.morphAttributes[morphName] = morphList.map((attr) =>
        remapBufferAttribute(attr, newToOld),
      )
    }
  }
}

function cloneWithMorphOption(
  geometry: BufferGeometry,
  preserveMorphAttributes: boolean,
): BufferGeometry {
  const cloned = geometry.clone()
  if (!preserveMorphAttributes) {
    cloned.morphAttributes = {}
    cloned.morphTargetsRelative = false
  }
  return cloned
}

function createEmptyCompactedGeometry(
  geometry: BufferGeometry,
  preserveMorphAttributes: boolean,
): BufferGeometry {
  const emptyGeometry = new BufferGeometry()
  emptyGeometry.name = geometry.name
  emptyGeometry.userData = { ...geometry.userData }
  emptyGeometry.setIndex(new BufferAttribute(new Uint16Array(0), 1))

  const emptyMap = new Uint32Array(0)
  for (const name of Object.keys(geometry.attributes)) {
    const attr = geometry.getAttribute(name)
    if (attr) {
      emptyGeometry.setAttribute(name, remapBufferAttribute(attr, emptyMap))
    }
  }

  applyMorphAttributes(
    geometry,
    emptyGeometry,
    emptyMap,
    preserveMorphAttributes,
  )

  return emptyGeometry
}
