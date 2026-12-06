import { BufferAttribute, BufferGeometry, Mesh } from 'three'
import { describe, expect, it } from 'vitest'
import {
  applyDilation,
  buildUVIslandGeometry,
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
