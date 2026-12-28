import { BufferAttribute, BufferGeometry, Mesh, Vector2 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  applyDilation,
  buildUVIslandGeometry,
  findThinIslandPixels,
  planDilation,
} from '../../../src/util/texture/islands'

function createMesh(uvs: number[] | null, index?: number[]): Mesh {
  const geometry = new BufferGeometry()
  const count = uvs ? uvs.length / 2 : 3
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(count * 3), 3),
  )
  if (uvs)
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2))
  if (index) geometry.setIndex(index)
  return new Mesh(geometry)
}

describe('buildUVIslandGeometry', () => {
  it('UV の三角形を -0.5〜0.5 の板の座標に並べ、uv はそのまま持つ', () => {
    const mesh = createMesh([0, 0, 1, 0, 0, 1])
    const geometry = buildUVIslandGeometry([mesh])!
    const position = geometry.getAttribute('position')
    const uv = geometry.getAttribute('uv')
    expect(Array.from(position.array)).toEqual([
      -0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0,
    ])
    expect(Array.from(uv.array)).toEqual([0, 0, 1, 0, 0, 1])
    expect(Array.from(geometry.getIndex()!.array)).toEqual([0, 1, 2])
  })

  it('複数メッシュのインデックスを頂点の通し番号へずらし、共有ジオメトリは 1 回だけ数える', () => {
    const a = createMesh([0, 0, 1, 0, 0, 1, 1, 1], [0, 1, 2, 1, 3, 2])
    const shared = new Mesh(a.geometry)
    const b = createMesh([0.5, 0.5, 0.6, 0.5, 0.5, 0.6])
    const geometry = buildUVIslandGeometry([a, shared, b])!
    expect(geometry.getAttribute('position').count).toBe(7)
    expect(Array.from(geometry.getIndex()!.array)).toEqual([
      0, 1, 2, 1, 3, 2, 4, 5, 6,
    ])
  })

  it('UV が 0〜1 の外にある（繰り返しを使う）メッシュがあると null を返す', () => {
    expect(buildUVIslandGeometry([createMesh([0, 0, 1.5, 0, 0, 1])])).toBeNull()
  })

  it('UV を持たないメッシュがあると null を返す（スロット中央を指す UV が島の外になりうるため）', () => {
    const withUV = createMesh([0, 0, 1, 0, 0, 1])
    expect(buildUVIslandGeometry([withUV, createMesh(null)])).toBeNull()
  })

  it('メッシュが無いと null を返す', () => {
    expect(buildUVIslandGeometry([])).toBeNull()
  })
})

describe('findThinIslandPixels', () => {
  const SIZE = 16
  const fullSlot = { offset: new Vector2(0, 0), scale: new Vector2(1, 1) }

  /** 三角形（アトラスの画素単位の座標）が通る、塗られない画素を [x, y, 参照位置の x, y] で返す */
  function find(
    triangles: number[],
    coveredPixels: Array<[number, number]> = [],
    slot = fullSlot,
  ) {
    const uvs = triangles.map((value, i) => {
      const axis = i % 2 === 0 ? 'x' : 'y'
      return (value / SIZE - slot.offset[axis]) / slot.scale[axis]
    })
    const covered = new Uint8Array(SIZE * SIZE)
    for (const [x, y] of coveredPixels) covered[y * SIZE + x] = 1
    const thin = findThinIslandPixels(
      buildUVIslandGeometry([createMesh(uvs)])!,
      slot,
      SIZE,
      SIZE,
      covered,
    )
    return Array.from(thin.pixels, (pixel, i) => [
      pixel % SIZE,
      Math.floor(pixel / SIZE),
      (slot.offset.x + slot.scale.x * thin.uvs[i * 2]) * SIZE,
      (slot.offset.y + slot.scale.y * thin.uvs[i * 2 + 1]) * SIZE,
    ])
  }

  it('1 画素に収まる三角形は、その画素を三角形の重心の色で塗る', () => {
    const found = find([3.6, 5.6, 3.9, 5.6, 3.6, 5.9])
    expect(found).toHaveLength(1)
    const [x, y, sampleX, sampleY] = found[0]
    expect([x, y]).toEqual([3, 5])
    expect(sampleX).toBeCloseTo(3.7, 4)
    expect(sampleY).toBeCloseTo(5.7, 4)
  })

  it('細長い三角形は通る画素をすべて塗り、参照位置は各画素の中かつ三角形の内側になる', () => {
    // y = 5.6〜5.9 に収まる、x = 2〜7.9 の細長い三角形
    const found = find([2, 5.6, 7.9, 5.6, 2, 5.9])
    expect(found.map(([x, y]) => [x, y])).toEqual(
      [2, 3, 4, 5, 6, 7].map((x) => [x, 5]),
    )
    for (const [x, , sampleX, sampleY] of found) {
      expect(sampleX).toBeGreaterThan(x)
      expect(sampleX).toBeLessThan(x + 1)
      expect(sampleY).toBeGreaterThan(5.6)
      // 斜辺の下側
      expect(sampleY).toBeLessThan(5.9 - (0.3 / 5.9) * (sampleX - 2))
    }
  })

  it('塗られた画素と、その隣の画素は対象にしない（縁の色で埋まるため）', () => {
    const found = find([2, 5.6, 7.9, 5.6, 2, 5.9], [[4, 5]])
    expect(found.map(([x]) => x)).toEqual([2, 6, 7])
  })

  it('同じ画素を通る三角形が複数あれば、画素に入る面積が大きい方を使う', () => {
    const small = [3.1, 5.1, 3.2, 5.1, 3.1, 5.2]
    const large = [3.6, 5.6, 3.9, 5.6, 3.6, 5.9]
    for (const triangles of [
      [...small, ...large],
      [...large, ...small],
    ]) {
      const found = find(triangles)
      expect(found).toHaveLength(1)
      expect(found[0][2]).toBeCloseTo(3.7, 4)
    }
  })

  it('スロットの端ちょうどにある島は、隣のスロットではなく自分のスロットの画素を塗る', () => {
    const slot = { offset: new Vector2(0, 0), scale: new Vector2(0.5, 0.5) }
    // スロットは 0〜8。y = 8 の線は画素としては隣のスロットの行 8 にあたる
    const found = find([3.2, 8, 3.8, 8, 3.5, 8], [], slot)
    expect(found.map(([x, y]) => [x, y])).toEqual([[3, 7]])
  })

  it('画素の中心を 1 つも含まない小さなスロットでは、隣のスロットの画素を塗らない', () => {
    // スロットは x = 4.6〜4.9、y = 4.6〜4.9
    const slot = {
      offset: new Vector2(4.6 / SIZE, 4.6 / SIZE),
      scale: new Vector2(0.3 / SIZE, 0.3 / SIZE),
    }
    expect(find([4.6, 4.6, 4.9, 4.6, 4.6, 4.9], [], slot)).toEqual([])
  })

  it('隣のスロットが塗られていても、自分のスロットの画素は塗る', () => {
    const slot = { offset: new Vector2(0, 0), scale: new Vector2(0.5, 0.5) }
    const found = find([7.6, 3.6, 7.9, 3.6, 7.6, 3.9], [[8, 3]], slot)
    expect(found.map(([x, y]) => [x, y])).toEqual([[7, 3]])
  })
})

describe('planDilation / applyDilation', () => {
  /** 幅 w・高さ 1 の画素列。color の位置だけ色を塗って埋まっている扱いにする */
  function row(width: number, filled: Record<number, number>) {
    const pixels = new Uint8Array(width * 4)
    const covered = new Uint8Array(width)
    for (const [x, value] of Object.entries(filled)) {
      const i = Number(x)
      pixels.set([value, value, value, 255], i * 4)
      covered[i] = 1
    }
    return { pixels, covered }
  }

  it('島の縁の色を iterations 画素ぶん外側へ広げ、それより先は触らない', () => {
    const { pixels, covered } = row(6, { 0: 200 })
    const region = new Int32Array(6).fill(0)
    applyDilation(pixels, planDilation(6, 1, covered, region, 3))
    const r = Array.from({ length: 6 }, (_, i) => pixels[i * 4])
    expect(r).toEqual([200, 200, 200, 200, 0, 0])
  })

  it('隣のスロット（region が違う画素）からは色を取らない', () => {
    const { pixels, covered } = row(4, { 0: 200, 3: 50 })
    const region = new Int32Array([0, 0, 1, 1])
    applyDilation(pixels, planDilation(4, 1, covered, region, 2))
    const r = Array.from({ length: 4 }, (_, i) => pixels[i * 4])
    expect(r).toEqual([200, 200, 50, 50])
  })

  it('対象外（region = -1）の画素は埋めない', () => {
    const { pixels, covered } = row(3, { 0: 200 })
    const region = new Int32Array([0, -1, 0])
    applyDilation(pixels, planDilation(3, 1, covered, region, 2))
    expect([pixels[4], pixels[8]]).toEqual([0, 0])
  })

  it('複数の隣が埋まっていれば平均色にする', () => {
    const { pixels, covered } = row(3, { 0: 100, 2: 200 })
    const region = new Int32Array(3).fill(0)
    applyDilation(pixels, planDilation(3, 1, covered, region, 1))
    expect(pixels[4]).toBe(150)
  })

  it('計画は使い回せる（別の色の画像にも同じ埋め方をする）', () => {
    const covered = new Uint8Array([1, 0, 0])
    const region = new Int32Array(3).fill(0)
    const plan = planDilation(3, 1, covered, region, 2)
    const a = new Uint8Array([10, 10, 10, 255, 0, 0, 0, 0, 0, 0, 0, 0])
    const b = new Uint8Array([90, 90, 90, 255, 0, 0, 0, 0, 0, 0, 0, 0])
    applyDilation(a, plan)
    applyDilation(b, plan)
    expect([a[4], a[8]]).toEqual([10, 10])
    expect([b[4], b[8]]).toEqual([90, 90])
  })
})
