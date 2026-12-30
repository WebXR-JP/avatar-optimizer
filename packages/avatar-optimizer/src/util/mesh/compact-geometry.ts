import {
  BufferAttribute,
  BufferGeometry,
  InterleavedBufferAttribute,
  Sphere,
  TypedArray,
  Vector3,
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
   * true のとき、元の境界を決めている頂点を、インデックスから参照されなくても残して
   * 先頭に並べる（参照されない頂点は描画されない）。
   */
  preserveBounds?: boolean
}

/** 境界球の縁から、半径のこの割合までの距離にある頂点も境界の頂点として残す */
const BOUNDS_MARGIN_RATIO = 0.05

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
 * @returns 頂点ごとの参照フラグ。範囲外のインデックスを含む場合は null
 */
function markReferencedVertices(
  indexAttr: BufferAttribute,
  vertexCount: number,
): Uint8Array | null {
  const usedFlags = new Uint8Array(vertexCount)

  for (let i = 0; i < indexAttr.count; i++) {
    const vIdx = indexAttr.getX(i)
    if (!Number.isInteger(vIdx) || vIdx < 0 || vIdx >= vertexCount) {
      return null
    }
    usedFlags[vIdx] = 1
  }

  return usedFlags
}

/**
 * 元の境界を決めている頂点の番号を、境界球を広げる順に集める
 *
 * three.js は半透明のメッシュを境界球の中心の奥行きで並べ替える。中心の求め方は 2 通りある。
 *
 * - SkinnedMesh の境界球（WebGLRenderer）: 頂点を先頭から順に見て、はみ出すたびに球を広げる。
 *   結果は並び順にも依存するので、球を広げる頂点を順にすべて集める
 * - ジオメトリの境界球（WebGPURenderer や再読み込み後）: 境界ボックスの中心。
 *   各軸の最小・最大の頂点を集める
 *
 * これらを先頭に並べると、残りの頂点は球を広げない。頂点を共有していたプリミティブ同士は
 * 先頭の並びが等しいので、境界球も等しくなる。ポーズや表情で縁の近くの頂点がはみ出しても
 * 等しいままになるように、縁の近くの頂点も加える。
 */
function collectBoundsVertices(
  position: BufferAttribute | InterleavedBufferAttribute,
): Set<number> {
  const sphere = new Sphere().makeEmpty()
  const vertex = new Vector3()
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  const minVertices = [0, 0, 0]
  const maxVertices = [0, 0, 0]
  const result = new Set<number>()

  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i)
    // 空の球の半径は -1 なので、containsPoint だけでは原点の近くの頂点を含むと判定してしまう
    if (sphere.isEmpty() || !sphere.containsPoint(vertex)) {
      sphere.expandByPoint(vertex)
      result.add(i)
    }
    for (let axis = 0; axis < 3; axis++) {
      const value = vertex.getComponent(axis)
      if (value < min[axis]) {
        min[axis] = value
        minVertices[axis] = i
      }
      if (value > max[axis]) {
        max[axis] = value
        maxVertices[axis] = i
      }
    }
  }

  const innerRadius = sphere.radius * (1 - BOUNDS_MARGIN_RATIO)
  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i)
    if (vertex.distanceTo(sphere.center) > innerRadius) result.add(i)
  }
  for (const i of [...minVertices, ...maxVertices]) result.add(i)

  return result
}

/**
 * コンパクション後に残す頂点の番号を、新しい並び順で返す
 *
 * @returns 新しい頂点番号から元の頂点番号への対応表。範囲外のインデックスを含む場合は null
 */
function listKeptVertices(
  position: BufferAttribute | InterleavedBufferAttribute,
  indexAttr: BufferAttribute,
  preserveBounds: boolean,
): Uint32Array | null {
  const usedFlags = markReferencedVertices(indexAttr, position.count)
  if (!usedFlags) return null

  const boundsVertices = preserveBounds
    ? collectBoundsVertices(position)
    : new Set<number>()
  const newToOld = [...boundsVertices]
  for (let i = 0; i < position.count; i++) {
    if (usedFlags[i] === 1 && !boundsVertices.has(i)) newToOld.push(i)
  }
  return Uint32Array.from(newToOld)
}

/**
 * `compactIndexedGeometry` で取り除ける頂点の数を返す
 *
 * インデックスが無い・空・範囲外を含むジオメトリは、描画範囲を正しく決められないため 0 を返す。
 *
 * @param geometry - 対象のジオメトリ
 * @param options - `compactIndexedGeometry` に渡すものと同じオプション
 */
export function countRemovableVertices(
  geometry: BufferGeometry,
  options: CompactGeometryOptions = {},
): number {
  const position = geometry.getAttribute('position')
  const indexAttr = geometry.index
  if (!position?.count || !indexAttr?.count) return 0

  const kept = listKeptVertices(
    position,
    indexAttr,
    options.preserveBounds === true,
  )
  return kept ? position.count - kept.length : 0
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

  const newToOld = listKeptVertices(
    positionAttr,
    indexAttr,
    options.preserveBounds === true,
  )
  if (!newToOld) {
    // 不正なインデックスが含まれる場合は安全にフォールバック
    return cloneWithMorphOption(geometry, preserveMorphAttributes)
  }

  // 全頂点が使用されている場合でも、InterleavedBufferAttribute を含む場合は
  // 後続のマージ処理に備えて通常の BufferAttribute へ展開しない場合のみ clone を返す。
  // 未使用頂点がないときは clone で十分。
  if (newToOld.length === vertexCount) {
    return cloneWithMorphOption(geometry, preserveMorphAttributes)
  }

  const oldToNew = new Int32Array(vertexCount).fill(-1)
  newToOld.forEach((oldIdx, newIdx) => {
    oldToNew[oldIdx] = newIdx
  })

  const newGeometry = new BufferGeometry()
  newGeometry.name = geometry.name
  newGeometry.userData = { ...geometry.userData }

  // 65535 頂点以下なら最大インデックスは 65534 以下のため Uint16Array に収まる
  const IndexArrayCtor = newToOld.length <= 65535 ? Uint16Array : Uint32Array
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

  if (options.preserveBounds) {
    newGeometry.boundingBox = geometry.boundingBox?.clone() ?? null
    newGeometry.boundingSphere = geometry.boundingSphere?.clone() ?? null
  }

  for (const group of geometry.groups) {
    newGeometry.addGroup(group.start, group.count, group.materialIndex)
  }
  newGeometry.setDrawRange(geometry.drawRange.start, geometry.drawRange.count)

  return newGeometry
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
