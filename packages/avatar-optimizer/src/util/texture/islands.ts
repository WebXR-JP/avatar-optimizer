/**
 * UV の島（テクスチャのうちメッシュが実際に使う範囲）を扱う
 *
 * テクスチャは島のすぐ外が背景色（黒など）になっていることが多い。元の解像度では
 * 島の縁を参照しても背景は混ざらないが、アトラスへ大きく縮小すると縁の画素に
 * 背景が混ざり、UV の継ぎ目（顔の中央など）に線が出る。
 * そこでアトラスには島の部分だけを描き、島の外側を縁の色で埋める（dilation）
 *
 * 島だけを描くと、アトラス上の幅が 1 画素に満たない細い島は画素の中心を 1 つも
 * 含まず、何も塗られないことがある。そのままだと埋める色の取り元が無く背景の黒が
 * 残るので、そうした島が通る画素は別に見つけて元テクスチャの色で塗る（thin pixels）
 *
 * スロットの端ちょうど（v = 1 など）にある島は、参照時の補間で隣のスロットの画素が
 * 半分混ざる。そこで、空いている画素に限り、スロットのすぐ外にも縁の色を延ばす
 */
import { BufferAttribute, BufferGeometry, Mesh } from 'three'
import type { OffsetScale } from '../../types'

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

/** 画素の範囲。x0 と y0 は含み、x1 と y1 は含まない */
export interface PixelRect {
  x0: number
  x1: number
  y0: number
  y1: number
}

/**
 * スロットに属する画素（中心がスロットに入る画素）の範囲を求める
 *
 * 両端とも round にして、隣のスロットと境目の列が重ならないようにする
 */
export function getSlotPixelRect(
  { offset, scale }: OffsetScale,
  width: number,
  height: number,
): PixelRect {
  return {
    x0: Math.max(0, Math.round(offset.x * width)),
    x1: Math.min(width, Math.round((offset.x + scale.x) * width)),
    y0: Math.max(0, Math.round(offset.y * height)),
    y1: Math.min(height, Math.round((offset.y + scale.y) * height)),
  }
}

/** 細い島が通るのに塗られない画素と、そこへ塗る色の元テクスチャ上の位置 */
export interface ThinIslandPixels {
  /** 塗る画素（行 0 = v=0） */
  pixels: Int32Array
  /** pixels[i] の色を取る UV。uvs[i * 2] が u、uvs[i * 2 + 1] が v */
  uvs: Float32Array
}

/**
 * 島の三角形が通るのに、自分も隣も塗られていない画素を見つける
 *
 * 描画で塗られるのは中心が三角形に入る画素だけなので、1 画素より細い島は抜け落ちる。
 * 隣が塗られている画素は島の外側を埋める処理（planDilation）で縁の色になるため対象にしない。
 * 普通の大きさの島の縁までここで塗ると、元テクスチャの背景色を拾って
 * UV の継ぎ目に線が出るおそれがある。
 *
 * 色を取る位置は、三角形のうちその画素に入る部分の重心にする。必ず三角形の内側に
 * なるので、島の外の背景色を拾いにくい。複数の三角形が通る画素では、
 * 画素に入る面積が最も大きい三角形を使う。
 *
 * @param islands - buildUVIslandGeometry の結果
 * @param uvTransform - スロットの配置
 * @param width - アトラスの幅
 * @param height - アトラスの高さ
 * @param covered - 画素ごとに描画で塗られていれば 1
 */
export function findThinIslandPixels(
  islands: BufferGeometry,
  uvTransform: OffsetScale,
  width: number,
  height: number,
  covered: Uint8Array,
): ThinIslandPixels {
  const { offset, scale } = uvTransform
  const slot = getSlotPixelRect(uvTransform, width, height)
  // スロット自体が 1 画素に満たず、属する画素が無い
  if (slot.x0 >= slot.x1 || slot.y0 >= slot.y1) {
    return { pixels: new Int32Array(0), uvs: new Float32Array(0) }
  }

  const uv = islands.getAttribute('uv')
  const index = islands.getIndex()
  const triangleVertexCount = index ? index.count : uv.count

  /** (x, y) も、スロット内の周囲 8 画素も塗られていないか */
  const isIsolated = (x: number, y: number): boolean => {
    if (covered[y * width + x]) return false
    const endY = Math.min(slot.y1 - 1, y + 1)
    const endX = Math.min(slot.x1 - 1, x + 1)
    for (let ny = Math.max(slot.y0, y - 1); ny <= endY; ny++) {
      for (let nx = Math.max(slot.x0, x - 1); nx <= endX; nx++) {
        if (covered[ny * width + nx]) return false
      }
    }
    return true
  }

  const found = new Map<number, { area: number; u: number; v: number }>()

  for (let t = 0; t + 2 < triangleVertexCount; t += 3) {
    // 三角形をアトラスの画素単位の座標 [x0, y0, x1, y1, x2, y2] にする。
    // スロットの端（v = 1 など）にある島も拾えるよう、スロットの画素の範囲に収める
    const triangle: number[] = []
    for (let k = 0; k < 3; k++) {
      const vertex = index ? index.getX(t + k) : t + k
      triangle.push(
        clamp((offset.x + scale.x * uv.getX(vertex)) * width, slot.x0, slot.x1),
        clamp(
          (offset.y + scale.y * uv.getY(vertex)) * height,
          slot.y0,
          slot.y1,
        ),
      )
    }

    const [minX, maxX] = pixelRange(triangle, 0, slot.x0, slot.x1)
    const [minY, maxY] = pixelRange(triangle, 1, slot.y0, slot.y1)
    for (let y = minY; y <= maxY; y++) {
      // 三角形をこの行で切り取った多角形。必要になるまで作らない
      let row: number[] | null = null
      let rowMinX = minX
      let rowMaxX = maxX
      for (let x = minX; x <= rowMaxX; x++) {
        if (x < rowMinX || !isIsolated(x, y)) continue
        if (!row) {
          row = clipPolygon(triangle, 1, y, y + 1)
          ;[rowMinX, rowMaxX] = pixelRange(row, 0, slot.x0, slot.x1)
          if (x < rowMinX || x > rowMaxX) continue
        }

        const cell = clipPolygon(row, 0, x, x + 1)
        if (cell.length === 0) continue
        const { area, centerX, centerY } = measurePolygon(cell)
        const pixel = y * width + x
        const best = found.get(pixel)
        if (best && best.area >= area) continue
        found.set(pixel, {
          area,
          u: (centerX / width - offset.x) / scale.x,
          v: (centerY / height - offset.y) / scale.y,
        })
      }
    }
  }

  return {
    pixels: Int32Array.from(found.keys()),
    uvs: Float32Array.from([...found.values()].flatMap(({ u, v }) => [u, v])),
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 多角形が通る画素の範囲 [最初, 最後]（どちらも含む）
 *
 * @param polygon - 頂点 [x0, y0, x1, y1, ...]。start〜end の中にあること
 * @param axis - 0 なら x、1 なら y
 * @param start - 対象の画素の始まり（含む）
 * @param end - 対象の画素の終わり（含まない）
 */
function pixelRange(
  polygon: number[],
  axis: 0 | 1,
  start: number,
  end: number,
): [number, number] {
  let min = Infinity
  let max = -Infinity
  for (let i = axis; i < polygon.length; i += 2) {
    min = Math.min(min, polygon[i])
    max = Math.max(max, polygon[i])
  }
  return [
    clamp(Math.floor(min), start, end - 1),
    clamp(Math.floor(max), start, end - 1),
  ]
}

/** 多角形を、指定した軸の min〜max の範囲で切り取る。線や点に潰れた多角形も扱う */
function clipPolygon(
  polygon: number[],
  axis: 0 | 1,
  min: number,
  max: number,
): number[] {
  return clipHalfPlane(clipHalfPlane(polygon, axis, min, 1), axis, max, -1)
}

/** 多角形のうち (座標 - limit) * sign >= 0 の側を残す */
function clipHalfPlane(
  polygon: number[],
  axis: 0 | 1,
  limit: number,
  sign: 1 | -1,
): number[] {
  const result: number[] = []
  for (let i = 0; i < polygon.length; i += 2) {
    const next = (i + 2) % polygon.length
    const distance = (polygon[i + axis] - limit) * sign
    const nextDistance = (polygon[next + axis] - limit) * sign
    if (distance >= 0) result.push(polygon[i], polygon[i + 1])
    if (distance * nextDistance < 0) {
      const t = distance / (distance - nextDistance)
      result.push(
        polygon[i] + (polygon[next] - polygon[i]) * t,
        polygon[i + 1] + (polygon[next + 1] - polygon[i + 1]) * t,
      )
    }
  }
  return result
}

/** 多角形の面積と重心。線や点に潰れていれば頂点の平均を重心とする */
function measurePolygon(polygon: number[]): {
  area: number
  centerX: number
  centerY: number
} {
  const [originX, originY] = polygon
  const count = polygon.length / 2
  let doubleArea = 0
  let momentX = 0
  let momentY = 0
  let sumX = 0
  let sumY = 0
  for (let i = 0; i < polygon.length; i += 2) {
    const next = (i + 2) % polygon.length
    const ax = polygon[i] - originX
    const ay = polygon[i + 1] - originY
    const bx = polygon[next] - originX
    const by = polygon[next + 1] - originY
    const cross = ax * by - bx * ay
    doubleArea += cross
    momentX += (ax + bx) * cross
    momentY += (ay + by) * cross
    sumX += ax
    sumY += ay
  }
  // 面積（1 画素 = 1）がほぼ 0 だと、重心の割り算の誤差が大きくなる
  const isDegenerate = Math.abs(doubleArea) < 1e-9
  return {
    area: Math.abs(doubleArea) / 2,
    centerX:
      originX + (isDegenerate ? sumX / count : momentX / (3 * doubleArea)),
    centerY:
      originY + (isDegenerate ? sumY / count : momentY / (3 * doubleArea)),
  }
}

/**
 * 島だけを描いたアトラスを仕上げる計画
 *
 * 島と配置だけで決まり、テクスチャの種類（map・normalMap など）によらない
 */
export interface IslandPlan {
  /** 描画だけでは塗られない細い島の画素（レイヤーと同じ並び。島の無いレイヤーは null） */
  thinPixels: Array<ThinIslandPixels | null>
  /** 島の外側を埋める計画。thinPixels を塗った後に、この順で使う */
  dilations: DilationPlan[]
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
 * スロットのすぐ外の空いている画素へ、縁の画素の色を延ばす計画を作る
 *
 * スロットの端ちょうどを参照すると、バイリニア補間で外側の 1 画素が半分混ざる。
 * planDilation はスロットの中しか埋めないので、隣が空いていると背景の黒が混ざる。
 *
 * 埋めるのは covered が 0 の画素だけで、隣のスロットの島やその外側を埋めた色は
 * 書き換えない。アトラスは繰り返し参照（RepeatWrapping）なので、外周の外は反対側の
 * 画素とみなす。複数のスロットが同じ画素に接するときは、辺で接するスロットを
 * 角だけで接するスロットより優先し、それも同じなら先のスロットの色にする
 *
 * @param slots - スロットの画素の範囲
 * @param width - アトラスの幅
 * @param height - アトラスの高さ
 * @param covered - 画素ごとに、塗られていれば 1（スロットからはみ出して塗られた画素も含む）
 * @param margin - 延ばす画素数
 */
export function planSlotEdges(
  slots: PixelRect[],
  width: number,
  height: number,
  covered: Uint8Array,
  margin: number,
): DilationPlan {
  /** 埋める画素 → 色の取り元の画素 */
  const sourceByTarget = new Map<number, number>()
  const extend = (slot: PixelRect, x: number, y: number): void => {
    const target = ((y + height) % height) * width + ((x + width) % width)
    const source =
      clamp(y, slot.y0, slot.y1 - 1) * width + clamp(x, slot.x0, slot.x1 - 1)
    if (covered[target] || !covered[source] || sourceByTarget.has(target)) {
      return
    }
    sourceByTarget.set(target, source)
  }

  const validSlots = slots.filter(({ x0, x1, y0, y1 }) => x0 < x1 && y0 < y1)
  // 辺の外側。近い画素から順に埋める
  for (let distance = 1; distance <= margin; distance++) {
    for (const slot of validSlots) {
      for (let x = slot.x0; x < slot.x1; x++) {
        extend(slot, x, slot.y0 - distance)
        extend(slot, x, slot.y1 - 1 + distance)
      }
      for (let y = slot.y0; y < slot.y1; y++) {
        extend(slot, slot.x0 - distance, y)
        extend(slot, slot.x1 - 1 + distance, y)
      }
    }
  }
  // 角の外側
  for (const slot of validSlots) {
    for (let dy = 1; dy <= margin; dy++) {
      for (let dx = 1; dx <= margin; dx++) {
        for (const y of [slot.y0 - dy, slot.y1 - 1 + dy]) {
          extend(slot, slot.x0 - dx, y)
          extend(slot, slot.x1 - 1 + dx, y)
        }
      }
    }
  }

  return {
    targets: Int32Array.from(sourceByTarget.keys()),
    sourceStart: Int32Array.from(
      { length: sourceByTarget.size + 1 },
      (_, i) => i,
    ),
    sources: Int32Array.from(sourceByTarget.values()),
  }
}

/**
 * 計画に従って島の外側の画素を埋める
 *
 * @param pixels - RGBA の画素（その場で書き換える）
 * @param plan - planDilation か planSlotEdges の結果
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
