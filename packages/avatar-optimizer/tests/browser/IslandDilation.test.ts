import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Mesh,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
} from 'three'
import { describe, expect, it } from 'vitest'
import { composeImagesToAtlas } from '../../src/util/texture/composite'
import type { IslandPlan } from '../../src/util/texture/islands'
import { buildUVIslandGeometry } from '../../src/util/texture/islands'

/**
 * UV の島だけを描いて外側を埋める合成の確認
 *
 * テクスチャ（64px）は左下 1/4（u < 0.5, v < 0.5）だけが赤で、残りは黒。
 * メッシュの UV も左下 1/4 だけを使う。32px のアトラスへ縮小して、
 * 島のすぐ外が黒くならない（縁の赤で埋まる）こと、8px より先は触らないこと、
 * 上下の向きが合っていることを確かめる
 */
const TEXTURE_SIZE = 64
const ATLAS_SIZE = 32

function createTexture(): DataTexture {
  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4)
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const i = (y * TEXTURE_SIZE + x) * 4
      const inIsland = x < TEXTURE_SIZE / 2 && y < TEXTURE_SIZE / 2
      data.set(inIsland ? [255, 0, 0, 255] : [0, 0, 0, 255], i)
    }
  }
  const texture = new DataTexture(
    data,
    TEXTURE_SIZE,
    TEXTURE_SIZE,
    RGBAFormat,
    UnsignedByteType,
  )
  texture.needsUpdate = true
  return texture
}

function createIslandMesh(): Mesh {
  const geometry = new BufferGeometry()
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(4 * 3), 3),
  )
  geometry.setAttribute(
    'uv',
    new BufferAttribute(new Float32Array([0, 0, 0.5, 0, 0, 0.5, 0.5, 0.5]), 2),
  )
  geometry.setIndex([0, 1, 2, 1, 3, 2])
  return new Mesh(geometry)
}

async function compose(
  withIslands: boolean,
  dilationPlans?: Map<string, IslandPlan>,
  extraMeshes: Mesh[] = [],
): Promise<Uint8Array> {
  const islands = withIslands
    ? (buildUVIslandGeometry([createIslandMesh(), ...extraMeshes]) ?? undefined)
    : undefined
  const result = await composeImagesToAtlas(
    [
      {
        image: createTexture(),
        uvTransform: { offset: new Vector2(0, 0), scale: new Vector2(1, 1) },
        islands,
      },
    ],
    { width: ATLAS_SIZE, height: ATLAS_SIZE, dilationPlans },
  )
  islands?.dispose()
  if (result.isErr()) throw new Error(result.error.message)
  return (result.value.image as { data: Uint8Array }).data
}

/** (x, y) の赤の値（行 0 = v=0） */
function red(pixels: Uint8Array, x: number, y: number): number {
  return pixels[(y * ATLAS_SIZE + x) * 4]
}

describe('UV の島だけを描いて外側を埋める合成', () => {
  it('島の内側は元の色のまま', async () => {
    const pixels = await compose(true)
    expect(red(pixels, 4, 4)).toBeGreaterThan(200)
  })

  it('島のすぐ外を縁の色で埋める（島を使わないと黒）', async () => {
    const plain = await compose(false)
    const dilated = await compose(true)
    // 島の右の縁の 1 つ外（x = 16）と上の縁の 1 つ外（y = 16）
    expect(red(plain, 16, 4)).toBeLessThan(50)
    expect(red(dilated, 16, 4)).toBeGreaterThan(200)
    expect(red(plain, 4, 16)).toBeLessThan(50)
    expect(red(dilated, 4, 16)).toBeGreaterThan(200)
  })

  it('8px より先は触らず、上下の向きも合っている', async () => {
    const pixels = await compose(true)
    // 島は v < 0.5（行 0〜15）。行 22 は 7px 外、行 28 は 13px 外
    expect(red(pixels, 4, 22)).toBeGreaterThan(200)
    expect(red(pixels, 4, 28)).toBeLessThan(50)
  })

  it('近くに 1 画素より細い島があっても、普通の島のすぐ外は縁の色のまま', async () => {
    // 島（x < 16）の右の縁から 1 画素あけた x = 17 の画素に収まる島。テクスチャは黒
    const thinMesh = new Mesh(
      new BufferGeometry()
        .setAttribute(
          'position',
          new BufferAttribute(new Float32Array(3 * 3), 3),
        )
        .setAttribute(
          'uv',
          new BufferAttribute(
            new Float32Array(
              [17.6, 4.6, 17.9, 4.6, 17.6, 4.9].map((v) => v / ATLAS_SIZE),
            ),
            2,
          ),
        ),
    )
    const pixels = await compose(true, undefined, [thinMesh])
    expect(red(pixels, 17, 4)).toBeLessThan(50)
    expect(red(pixels, 16, 4)).toBeGreaterThan(200)
  })

  it('島の無いレイヤーが塗った画素は、端が画素の中心ちょうどに来ても書き換えない', async () => {
    // 左端の x = 14.5 は画素 14 の中心。範囲の計算では画素 15 からになるが、GPU は画素 14 も塗る
    const composeTiled = async (withIslandLayer: boolean) => {
      const gradient = new Uint8Array(16 * 16 * 4)
      for (let i = 0; i < 16 * 16; i++) {
        gradient.set([60 + (i % 16) * 12, 200, 100, 255], i * 4)
      }
      const image = new DataTexture(gradient, 16, 16)
      image.needsUpdate = true
      const tiled = {
        image,
        uvTransform: {
          offset: new Vector2(14.5 / ATLAS_SIZE, 0),
          scale: new Vector2(0.5, 1),
        },
      }
      const islands = buildUVIslandGeometry([createIslandMesh()])!
      const islandLayer = {
        image: createTexture(),
        uvTransform: {
          offset: new Vector2(0, 0),
          scale: new Vector2(4 / ATLAS_SIZE, 1),
        },
        islands,
      }
      const result = await composeImagesToAtlas(
        withIslandLayer ? [tiled, islandLayer] : [tiled],
        { width: ATLAS_SIZE, height: ATLAS_SIZE },
      )
      islands.dispose()
      if (result.isErr()) throw new Error(result.error.message)
      return (result.value.image as { data: Uint8Array }).data
    }

    const alone = await composeTiled(false)
    const withIslands = await composeTiled(true)
    const painted = Array.from({ length: ATLAS_SIZE ** 2 }, (_, i) => i).filter(
      (i) => alone[i * 4] > 0,
    )
    expect(painted.length).toBeGreaterThan(0)
    const read = (pixels: Uint8Array) =>
      painted.map((i) => Array.from(pixels.subarray(i * 4, i * 4 + 4)))
    expect(read(withIslands)).toEqual(read(alone))
  })

  describe('島の無いレイヤーの端が画素の中心ちょうどに来るとき', () => {
    const TILED = [200, 0, 0]
    const NEIGHBOR = [0, 200, 0]
    /** 境目。画素 14 の中心で、範囲の計算では画素 14 も含むが、GPU は塗らないことがある */
    const BOUNDARY = 14.5

    /**
     * 島の無いレイヤー（赤）の右または上に、島を持つレイヤー（緑）を並べて合成する
     *
     * @param edge - 島の無いレイヤーのどちらの端を境目に置くか
     * @param island - 隣の島の範囲（境目と垂直な向き、アトラスの画素単位）
     * @param islandLength - 隣の島の長さ（境目に沿う向き、アトラスの画素単位）
     * @returns 境目と垂直な向き・境目に沿う向きの位置から、画素の色を読む関数
     */
    async function composeBesideTiled(
      edge: string,
      island: [start: number, end: number],
      islandLength: number,
    ): Promise<(along: number, across: number) => number[]> {
      const place = (along: number, across: number) =>
        edge === '右端'
          ? new Vector2(along, across)
          : new Vector2(across, along)
      const createSolid = (color: number[]) => {
        const data = new Uint8Array(4 * 4 * 4)
        for (let i = 0; i < 4 * 4; i++) data.set([...color, 255], i * 4)
        const texture = new DataTexture(data, 4, 4)
        texture.needsUpdate = true
        return texture
      }
      const [start, end] = island.map(
        (value) => (value - BOUNDARY) / (ATLAS_SIZE - BOUNDARY),
      )
      const length = islandLength / ATLAS_SIZE
      const corners = [
        place(start, 0),
        place(end, 0),
        place(start, length),
        place(end, length),
      ]
      const geometry = new BufferGeometry()
        .setAttribute(
          'position',
          new BufferAttribute(new Float32Array(4 * 3), 3),
        )
        .setAttribute(
          'uv',
          new BufferAttribute(
            new Float32Array(corners.flatMap(({ x, y }) => [x, y])),
            2,
          ),
        )
        .setIndex([0, 1, 2, 1, 3, 2])
      const islands = buildUVIslandGeometry([new Mesh(geometry)])!

      const boundary = BOUNDARY / ATLAS_SIZE
      const result = await composeImagesToAtlas(
        [
          {
            image: createSolid(TILED),
            uvTransform: { offset: place(0, 0), scale: place(boundary, 1) },
          },
          {
            image: createSolid(NEIGHBOR),
            uvTransform: {
              offset: place(boundary, 0),
              scale: place(1 - boundary, 1),
            },
            islands,
          },
        ],
        { width: ATLAS_SIZE, height: ATLAS_SIZE },
      )
      islands.dispose()
      if (result.isErr()) throw new Error(result.error.message)
      const { data } = result.value.image as { data: Uint8Array }
      return (along, across) => {
        const { x, y } = place(along, across)
        return Array.from(data.subarray((y * ATLAS_SIZE + x) * 4).slice(0, 3))
      }
    }

    it.each(['右端', '上端'])(
      '%s の画素とその外側は、自分の色になる',
      async (edge) => {
        const beside = await composeBesideTiled(edge, [18, 30], ATLAS_SIZE)
        expect(beside(13, 10)).toEqual(TILED)
        expect(beside(14, 10)).toEqual(TILED)
        // 隣の島の外側を埋めた色が境目まで届いているので、その先は隣の色
        expect(beside(15, 10)).toEqual(NEIGHBOR)

        const far = await composeBesideTiled(edge, [28, 30], ATLAS_SIZE)
        expect(far(14, 10)).toEqual(TILED)
        expect(far(15, 10)).toEqual(TILED)
      },
    )

    it.each<[string, string, [number, number]]>([
      ['右端', '普通の島', [14.8, 30]],
      ['右端', '描画では塗られない細い島', [14.8, 15.2]],
      ['上端', '普通の島', [14.8, 30]],
      ['上端', '描画では塗られない細い島', [14.8, 15.2]],
    ])(
      '%s の画素でも、隣の%sが縁の補間に使うものは隣の色にする',
      async (edge, _label, island) => {
        // 隣の島は、境目に沿って 0〜16 の範囲だけにある
        const read = await composeBesideTiled(edge, island, 16)
        expect(read(13, 10)).toEqual(TILED)
        expect(read(14, 10)).toEqual(NEIGHBOR)
        // 島の角の補間には、斜め外の画素も使われる
        expect(read(14, 16)).toEqual(NEIGHBOR)
        expect(read(14, 25)).toEqual(TILED)
      },
    )
  })

  it('同じ計画の置き場を渡すと 2 回目は計画を使い回し、同じ結果になる', async () => {
    const dilationPlans = new Map<string, IslandPlan>()
    const first = await compose(true, dilationPlans)
    expect(dilationPlans.size).toBe(1)
    const second = await compose(true, dilationPlans)
    expect(Array.from(second)).toEqual(Array.from(first))
  })
})
