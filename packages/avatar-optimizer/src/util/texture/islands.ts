/**
 * UV の島（テクスチャのうちメッシュが実際に使う範囲）を扱う
 *
 * テクスチャは島のすぐ外が背景色（黒など）になっていることが多い。元の解像度では
 * 島の縁を参照しても背景は混ざらないが、アトラスへ大きく縮小すると縁の画素に
 * 背景が混ざり、UV の継ぎ目（顔の中央など）に線が出る。
 * そこでアトラスには島の部分だけを描き、島の外側を縁の色で埋める（dilation）
 */
import { BufferAttribute, BufferGeometry, Mesh } from 'three'

/** UV を 0〜1 の内側とみなす許容誤差 */
const UV_EPSILON = 1e-3

/**
 * メッシュ群の UV の三角形を、合成用の板と同じ座標（-0.5〜0.5）に並べたジオメトリを作る
 *
 * position = (u - 0.5, v - 0.5, 0)、uv = (u, v)。合成では全面の板と同じ変換で置けば、
 * 島の部分だけがテクスチャを貼った状態で描かれる。
 *
 * 次の場合は null を返す（呼び出し側は全面を描く）。
 * - UV が 0〜1 の外にある（テクスチャの繰り返しを使う）メッシュがある: 島を 1 枚に収められない
 * - UV を持たないメッシュがある: アトラス化の際にスロットの中央を指す UV が足されるが、
 *   そこが島の外になりうる（色だけのマテリアルの口の中などが黒くなる）
 * - メッシュが 1 つも無い
 *
 * @param meshes - 同じテクスチャを使うメッシュ群
 * @returns UV 空間の三角形のジオメトリ。使えない場合は null
 */
export function buildUVIslandGeometry(meshes: Mesh[]): BufferGeometry | null {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const seen = new Set<BufferGeometry>()

  for (const mesh of meshes) {
    const geometry = mesh.geometry
    if (!(geometry instanceof BufferGeometry) || seen.has(geometry)) continue
    seen.add(geometry)

    const uv = geometry.getAttribute('uv')
    if (!uv) return null

    const base = positions.length / 3
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i)
      const v = uv.getY(i)
      if (
        u < -UV_EPSILON ||
        u > 1 + UV_EPSILON ||
        v < -UV_EPSILON ||
        v > 1 + UV_EPSILON
      ) {
        return null
      }
      positions.push(u - 0.5, v - 0.5, 0)
      uvs.push(u, v)
    }

    const index = geometry.getIndex()
    if (index) {
      for (let i = 0; i < index.count; i++) indices.push(base + index.getX(i))
    } else {
      for (let i = 0; i < uv.count; i++) indices.push(base + i)
    }
  }

  if (indices.length === 0) return null

  const result = new BufferGeometry()
  result.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(positions), 3),
  )
  result.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2))
  result.setIndex(
    new BufferAttribute(
      positions.length / 3 > 65535
        ? new Uint32Array(indices)
        : new Uint16Array(indices),
      1,
    ),
  )
  return result
}

/**
 * 島の外側を埋める計画（どの画素を、どの画素の平均で埋めるか）
 *
 * 計画は島と配置だけで決まり、テクスチャの種類（map・normalMap など）に
 * よらないので、同じ解像度のアトラスでは 1 回作って使い回す
 */
export interface DilationPlan {
  /** 埋める画素（埋める順） */
  targets: Int32Array
  /** targets[i] の色の取り元は sources[sourceStart[i] .. sourceStart[i + 1]) */
  sourceStart: Int32Array
  /** 色の取り元の画素 */
  sources: Int32Array
}

/**
 * 島の外側を埋める計画を作る
 *
 * covered が 0 で region が 0 以上の画素を、同じ region の埋まっている
 * 上下左右・斜めの隣の平均色で埋める。これを iterations 回くり返すので、
 * 島の縁から iterations 画素ぶん外側まで縁の色が広がる。
 * region が異なる画素（隣のスロット）からは色を取らない。
 * 各回の取り元はその回より前に埋まった画素だけなので、targets の順に
 * 書き込めば「1 回分を全部求めてから書く」のと同じ結果になる
 *
 * @param width - 幅
 * @param height - 高さ
 * @param covered - 画素ごとに島の内側なら 1（その場で書き換える）
 * @param region - 画素ごとの所属（スロットの番号）。-1 は対象外
 * @param iterations - 広げる画素数
 */
export function planDilation(
  width: number,
  height: number,
  covered: Uint8Array,
  region: Int32Array,
  iterations: number,
): DilationPlan {
  const targets: number[] = []
  const sourceStart: number[] = [0]
  const sources: number[] = []

  // 1 回目は全画素を候補にし、2 回目からは前の回に埋めた画素の隣だけを見る
  // （埋まる可能性があるのはそこだけなので、毎回全体を走査しなくてよい）
  // 候補は数百万になりうる（2048px のアトラス）ので型付き配列で持つ
  let candidateCount = 0
  for (let index = 0; index < width * height; index++) {
    if (!covered[index] && region[index] >= 0) candidateCount++
  }
  let candidates: ArrayLike<number> = new Int32Array(candidateCount)
  {
    let k = 0
    for (let index = 0; index < width * height; index++) {
      if (!covered[index] && region[index] >= 0) {
        ;(candidates as Int32Array)[k++] = index
      }
    }
  }
  const stamp = new Int32Array(width * height).fill(-1)

  for (let iteration = 0; iteration < iterations; iteration++) {
    const filledThisRound: number[] = []

    for (let c = 0; c < candidates.length; c++) {
      const index = candidates[c]
      if (covered[index]) continue
      const r = region[index]
      const x = index % width
      const y = (index - x) / width

      const before = sources.length
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          const nx = x + dx
          if (nx < 0 || nx >= width) continue
          const neighbor = ny * width + nx
          if (covered[neighbor] && region[neighbor] === r) {
            sources.push(neighbor)
          }
        }
      }
      if (sources.length === before) continue

      targets.push(index)
      sourceStart.push(sources.length)
      filledThisRound.push(index)
    }

    if (filledThisRound.length === 0) break
    for (const index of filledThisRound) covered[index] = 1

    // 次の回の候補: 今回埋めた画素の隣で、まだ埋まっていない対象の画素
    const next: number[] = []
    for (const index of filledThisRound) {
      const x = index % width
      const y = (index - x) / width
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= width) continue
          const neighbor = ny * width + nx
          if (
            covered[neighbor] ||
            region[neighbor] < 0 ||
            stamp[neighbor] === iteration
          ) {
            continue
          }
          stamp[neighbor] = iteration
          next.push(neighbor)
        }
      }
    }
    // 走査順（行順）をそろえ、結果が候補の集め方によらないようにする
    candidates = Int32Array.from(next).sort()
  }

  return {
    targets: Int32Array.from(targets),
    sourceStart: Int32Array.from(sourceStart),
    sources: Int32Array.from(sources),
  }
}

/**
 * 計画に従って島の外側の画素を埋める
 *
 * @param pixels - RGBA の画素（その場で書き換える）
 * @param plan - planDilation の結果
 */
export function applyDilation(pixels: Uint8Array, plan: DilationPlan): void {
  const { targets, sourceStart, sources } = plan
  for (let i = 0; i < targets.length; i++) {
    const begin = sourceStart[i]
    const end = sourceStart[i + 1]
    let sumR = 0
    let sumG = 0
    let sumB = 0
    let sumA = 0
    for (let k = begin; k < end; k++) {
      const p = sources[k] * 4
      sumR += pixels[p]
      sumG += pixels[p + 1]
      sumB += pixels[p + 2]
      sumA += pixels[p + 3]
    }
    const count = end - begin
    const p = targets[i] * 4
    pixels[p] = Math.round(sumR / count)
    pixels[p + 1] = Math.round(sumG / count)
    pixels[p + 2] = Math.round(sumB / count)
    pixels[p + 3] = Math.round(sumA / count)
  }
}
