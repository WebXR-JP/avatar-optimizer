/**
 * スロットの端ちょうど（v = 1 など）にある UV の島を合成し、端の色を調べるヘルパー
 *
 * ブラウザ（WebGL）と Node（WebGPU）の両方のテストから使う。
 * スロットの端を参照すると、バイリニア補間で隣のスロットの画素が半分混ざる。
 * 隣が塗られていないと背景の黒が混ざるので、端の外側も島の色になっている必要がある
 */
import { MToonMaterial } from '@pixiv/three-vrm'
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Mesh,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
} from 'three'
import { generateAtlasImagesFromPatterns } from '../../src/process/gen-atlas'
import type { AtlasRenderer } from '../../src/types'
import {
  ATLAS_SIZE,
  type PixelRect,
  type RGB,
  sampleBilinear,
} from './thin-island'

/** map と、島の埋め方を map と共有する normalMap を調べる */
const TEXTURE_SLOTS = ['map', 'normalMap'] as const

interface SlotLayout {
  /** スロットの範囲（アトラスの画素単位） */
  rect: PixelRect
  color: RGB
  /** UV の島（アトラスの画素単位）。'tiled' は UV が 0〜1 を超え、全面を描くメッシュ */
  islands: PixelRect[] | 'tiled'
}

function createSolidTexture(color: RGB): DataTexture {
  const size = 16
  const data = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) data.set([...color, 255], i * 4)
  const texture = new DataTexture(
    data,
    size,
    size,
    RGBAFormat,
    UnsignedByteType,
  )
  texture.needsUpdate = true
  return texture
}

/** スロット内の UV（0〜1）の範囲を 2 枚の三角形で覆うメッシュ */
function createQuadMesh(u0: number, u1: number, v0: number, v1: number): Mesh {
  const geometry = new BufferGeometry()
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(4 * 3), 3),
  )
  geometry.setAttribute(
    'uv',
    new BufferAttribute(new Float32Array([u0, v0, u1, v0, u0, v1, u1, v1]), 2),
  )
  geometry.setIndex([0, 1, 2, 1, 3, 2])
  return new Mesh(geometry)
}

function createSlotMeshes({ rect, islands }: SlotLayout): Mesh[] {
  if (islands === 'tiled') return [createQuadMesh(0, 1.5, 0, 1.5)]
  const toU = (x: number) => (x - rect.x0) / (rect.x1 - rect.x0)
  const toV = (y: number) => (y - rect.y0) / (rect.y1 - rect.y0)
  return islands.map(({ x0, x1, y0, y1 }) =>
    createQuadMesh(toU(x0), toU(x1), toV(y0), toV(y1)),
  )
}

/** スロットを並べたアトラスを合成し、map と normalMap の画素を返す */
async function composeSlots(
  slots: SlotLayout[],
  renderer?: AtlasRenderer,
): Promise<Uint8Array[]> {
  const materials = slots.map(({ color }) => {
    const material = new MToonMaterial()
    material.map = createSolidTexture(color)
    // map と違う絵柄にして、アトラスが共有されないようにする
    material.normalMap = createSolidTexture([color[2], color[0], color[1]])
    return material
  })
  const meshes = slots.map(createSlotMeshes)

  const result = await generateAtlasImagesFromPatterns(
    materials,
    materials.map((_, i) => ({
      pattern: { slots: new Map() },
      materialIndices: [i],
      textureDescriptor: { width: 16, height: 16 },
    })),
    slots.map(({ rect }) => ({
      offset: new Vector2(rect.x0 / ATLAS_SIZE, rect.y0 / ATLAS_SIZE),
      scale: new Vector2(
        (rect.x1 - rect.x0) / ATLAS_SIZE,
        (rect.y1 - rect.y0) / ATLAS_SIZE,
      ),
    })),
    { defaultResolution: ATLAS_SIZE, renderer },
    new Map(materials.map((material, i) => [material, meshes[i]])),
  )
  if (result.isErr()) throw new Error(result.error.message)
  const atlasMap = result.value

  const pixels = TEXTURE_SLOTS.map(
    (slot) => (atlasMap[slot]!.image as { data: Uint8Array }).data,
  )
  meshes.flat().forEach((mesh) => mesh.geometry.dispose())
  Object.values(atlasMap).forEach((texture) => texture.dispose())
  return pixels
}

/** 調べる島の色 */
const COLOR: RGB = [165, 129, 160]
const TILED_COLOR: RGB = [40, 200, 90]
const TOUCHING_COLOR: RGB = [230, 60, 20]
const FAR_COLOR: RGB = [20, 90, 240]

/** 調べる島を置くスロット。上は空き、右は端から離れた島、下は全面、左は端まで使う島 */
const CENTER: PixelRect = { x0: 16, x1: 48, y0: 16, y1: 48 }
const NEIGHBORS: SlotLayout[] = [
  {
    rect: { x0: 48, x1: 64, y0: 16, y1: 48 },
    color: FAR_COLOR,
    islands: [{ x0: 61, x1: 63, y0: 20, y1: 44 }],
  },
  {
    rect: { x0: 16, x1: 48, y0: 0, y1: 16 },
    color: TILED_COLOR,
    islands: 'tiled',
  },
  {
    rect: { x0: 0, x1: 16, y0: 16, y1: 48 },
    color: TOUCHING_COLOR,
    islands: [{ x0: 0, x1: 16, y0: 16, y1: 48 }],
  },
]

/** 線の範囲の両端を含む 17 か所 */
function pointsAlong(from: number, to: number): number[] {
  return Array.from({ length: 17 }, (_, i) => from + ((to - from) * i) / 16)
}

/** 参照した色と本来の色の、最大のずれ */
function maxError(
  atlases: Uint8Array[],
  points: Array<[number, number]>,
  color: RGB,
): number {
  const expected: RGB[] = [color, [color[2], color[0], color[1]]]
  return Math.max(
    ...atlases.flatMap((pixels, i) =>
      points.flatMap(([x, y]) =>
        sampleBilinear(pixels, x, y).map((v, c) =>
          Math.abs(v - expected[i][c]),
        ),
      ),
    ),
  )
}

/** 端の島の例 [説明, 上端の島, 右端の島] */
export const SLOT_EDGE_CASES: Array<[string, PixelRect[]]> = [
  ['スロット全体を使う島', [CENTER]],
  [
    '端ちょうどの線に潰れた島',
    [
      { x0: 20, x1: 44, y0: 48, y1: 48 },
      { x0: 48, x1: 48, y0: 20, y1: 44 },
    ],
  ],
]

/** 島の端の色のずれと、隣のスロットの色のずれを返す */
export async function measureSlotEdgeError(
  islands: PixelRect[],
  renderer?: AtlasRenderer,
): Promise<{
  /** 隣に何も無い端 */
  besideBackground: number
  /** 隣のスロットの島が離れている端 */
  besideFarIsland: number
  /** 隣のスロットの、境目に接する画素（書き換えてはいけない） */
  neighbors: number
}> {
  const atlases = await composeSlots(
    [{ rect: CENTER, color: COLOR, islands }, ...NEIGHBORS],
    renderer,
  )
  return {
    besideBackground: maxError(
      atlases,
      pointsAlong(20, 44).map((x) => [x, CENTER.y1]),
      COLOR,
    ),
    besideFarIsland: maxError(
      atlases,
      pointsAlong(20, 44).map((y) => [CENTER.x1, y]),
      COLOR,
    ),
    neighbors: Math.max(
      // 画素の中心を参照すると、補間されずにその画素の色になる
      maxError(
        atlases,
        pointsAlong(16.5, 47.5).map((x) => [Math.floor(x) + 0.5, 15.5]),
        TILED_COLOR,
      ),
      maxError(
        atlases,
        pointsAlong(16.5, 47.5).map((y) => [15.5, Math.floor(y) + 0.5]),
        TOUCHING_COLOR,
      ),
      maxError(
        atlases,
        pointsAlong(20.5, 43.5).map((y) => [61.5, Math.floor(y) + 0.5]),
        FAR_COLOR,
      ),
    ),
  }
}

/** アトラスの外周に接する端の色のずれを返す（反対側の画素と混ざる） */
export async function measureAtlasBorderError(
  renderer?: AtlasRenderer,
): Promise<number> {
  const atlases = await composeSlots(
    [
      {
        rect: { x0: 0, x1: 64, y0: 32, y1: 64 },
        color: COLOR,
        islands: [{ x0: 20, x1: 44, y0: 60, y1: 64 }],
      },
      {
        rect: { x0: 0, x1: 64, y0: 0, y1: 32 },
        color: FAR_COLOR,
        islands: [{ x0: 20, x1: 44, y0: 20, y1: 24 }],
      },
    ],
    renderer,
  )
  return maxError(
    atlases,
    pointsAlong(20.5, 43.5).map((x) => [x, 64]),
    COLOR,
  )
}
