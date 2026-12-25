/**
 * モーフターゲットの差分を glTF の sparse accessor で書き出す GLTFExporter の拡張
 *
 * 表情のモーフは大半の頂点で差分が 0 だが、GLTFExporter は全頂点ぶんの値を書き出す。
 * 差分が 0 でない頂点の番号と値だけを書き出すことで、値を変えずにファイルを小さくする。
 * sparse accessor は glTF 2.0 の標準機能で、three.js の GLTFLoader と UniVRM が読める
 * （UniVRM 自身も同じ「bufferView なし + sparse」の形で書き出す）。
 */

import {
  BufferAttribute,
  type BufferGeometry,
  type InterleavedBufferAttribute,
} from 'three'
import type {
  GLTFExporterPlugin,
  GLTFWriter,
} from 'three/examples/jsm/exporters/GLTFExporter.js'

// glTF の componentType
const COMPONENT_TYPE_UNSIGNED_SHORT = 5123
const COMPONENT_TYPE_UNSIGNED_INT = 5125
const COMPONENT_TYPE_FLOAT = 5126

const BYTES_PER_VEC3 = 12

/**
 * sparse にすると増える JSON（bufferView 1 つと sparse の定義）の目安バイト数。
 * 頂点数の少ないメッシュで、かえって大きくなるのを防ぐ
 */
const SPARSE_JSON_OVERHEAD_BYTES = 128

type AnyBufferAttribute = BufferAttribute | InterleavedBufferAttribute

/** GLTFExporter の writer のうち、この拡張が使う部分（three の型定義には含まれない） */
interface AccessorWriter {
  json: { accessors?: unknown[] }
  processAccessor: (
    attribute: AnyBufferAttribute,
    geometry?: BufferGeometry,
    start?: number,
    count?: number,
  ) => number | null
  processBufferView: (
    attribute: BufferAttribute,
    componentType: number,
    start: number,
    count: number,
  ) => { id: number }
}

/** 差分が 0 でない頂点だけを抜き出したもの */
interface SparseDeltas {
  /** 頂点番号（昇順） */
  indices: Uint16Array | Uint32Array
  /** indices の各頂点の差分（xyz の並び） */
  values: Float32Array
  /** 0 の頂点も含めた、成分ごとの最小値と最大値 */
  min: number[]
  max: number[]
}

/**
 * processAccessor に渡された属性が、モーフターゲットの差分かどうかを判定する
 *
 * GLTFExporter はモーフの差分だけを複製してから渡すので、
 * ジオメトリが持つ属性のどれとも一致しないことで見分けられる。
 */
function isMorphTargetDelta(
  attribute: AnyBufferAttribute,
  geometry: BufferGeometry | undefined,
): geometry is BufferGeometry {
  return (
    geometry !== undefined &&
    Object.keys(geometry.morphAttributes).length > 0 &&
    attribute !== geometry.index &&
    !Object.values(geometry.attributes).includes(attribute) &&
    attribute.itemSize === 3 &&
    attribute.array instanceof Float32Array
  )
}

/**
 * 差分が 0 でない頂点を抜き出す。sparse にしても小さくならない場合は null を返す
 */
function extractSparseDeltas(
  attribute: AnyBufferAttribute,
): SparseDeltas | null {
  const { count } = attribute
  const nonZeroIndices: number[] = []
  for (let i = 0; i < count; i++) {
    if (
      attribute.getX(i) !== 0 ||
      attribute.getY(i) !== 0 ||
      attribute.getZ(i) !== 0
    ) {
      nonZeroIndices.push(i)
    }
  }
  // sparse.count は 1 以上と定められているため、すべて 0 なら先頭の頂点を値 0 で載せる
  if (nonZeroIndices.length === 0) nonZeroIndices.push(0)

  const indices =
    count <= 65535
      ? new Uint16Array(nonZeroIndices)
      : new Uint32Array(nonZeroIndices)
  const sparseBytes =
    indices.byteLength +
    indices.length * BYTES_PER_VEC3 +
    SPARSE_JSON_OVERHEAD_BYTES
  if (sparseBytes >= count * BYTES_PER_VEC3) return null

  // ここまで来れば載せない頂点（差分 0）が必ずあるので、最小値・最大値は 0 から始める
  const min = [0, 0, 0]
  const max = [0, 0, 0]
  const values = new Float32Array(indices.length * 3)
  indices.forEach((vertexIndex, i) => {
    for (let c = 0; c < 3; c++) {
      const value = attribute.getComponent(vertexIndex, c)
      values[i * 3 + c] = value
      min[c] = Math.min(min[c], value)
      max[c] = Math.max(max[c], value)
    }
  })

  return { indices, values, min, max }
}

/**
 * モーフターゲットを sparse accessor で書き出す GLTFExporter プラグインを作る
 *
 * `exporter.register(createSparseMorphTargetPlugin)` で登録する。
 * 差し替えは登録時（書き出しごとに作られる writer に対して）行う。
 * MToonAtlasExporterPlugin が beforeParse で足す accessor の重複排除は、
 * この差し替えの外側に付くため、sparse にした accessor にもそのまま効く。
 *
 * @param writer - GLTFExporter の writer
 */
export function createSparseMorphTargetPlugin(
  writer: GLTFWriter,
): GLTFExporterPlugin {
  const plugin: GLTFExporterPlugin = {}
  const target = writer as unknown as AccessorWriter

  // three の内部メソッドに依存するため、無くなっていたら標準の書き出しに任せる
  if (
    typeof target.processAccessor !== 'function' ||
    typeof target.processBufferView !== 'function'
  ) {
    return plugin
  }

  const processAccessor = target.processAccessor.bind(target)
  target.processAccessor = (attribute, geometry, start, count) => {
    const deltas = isMorphTargetDelta(attribute, geometry)
      ? extractSparseDeltas(attribute)
      : null
    if (!deltas) return processAccessor(attribute, geometry, start, count)

    const { indices, values, min, max } = deltas
    const indexComponentType =
      indices instanceof Uint16Array
        ? COMPONENT_TYPE_UNSIGNED_SHORT
        : COMPONENT_TYPE_UNSIGNED_INT
    const sparseCount = indices.length

    target.json.accessors ??= []
    return (
      target.json.accessors.push({
        componentType: COMPONENT_TYPE_FLOAT,
        count: attribute.count,
        type: 'VEC3',
        min,
        max,
        sparse: {
          count: sparseCount,
          // 仕様上、sparse の bufferView には target を付けてはならない
          indices: {
            bufferView: target.processBufferView(
              new BufferAttribute(indices, 1),
              indexComponentType,
              0,
              sparseCount,
            ).id,
            componentType: indexComponentType,
          },
          values: {
            bufferView: target.processBufferView(
              new BufferAttribute(values, 3),
              COMPONENT_TYPE_FLOAT,
              0,
              sparseCount,
            ).id,
          },
        },
      }) - 1
    )
  }

  return plugin
}
