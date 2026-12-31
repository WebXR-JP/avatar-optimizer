/**
 * アトラス上の幅が 1 画素に満たない細い UV の島を合成し、島の位置の色を調べるヘルパー
 *
 * ブラウザ（WebGL）と Node（WebGPU）の両方のテストから使う。
 * テクスチャ（256px）は黒地に、左下の赤い四角（普通の大きさの島）と、
 * そこから 8px（島の外側を埋める幅）より離れた細い帯だけに色がある。
 * これを 64px のアトラスへ 1/4 に縮小する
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
import type { AtlasRenderer, MToonTextureSlot } from '../../src/types'

const TEXTURE_SIZE = 256
export const ATLAS_SIZE = 64
const TEXELS_PER_PIXEL = TEXTURE_SIZE / ATLAS_SIZE

export type RGB = readonly [number, number, number]
/** アトラスの画素を単位とした範囲 */
export interface PixelRect {
  x0: number
  x1: number
  y0: number
  y1: number
}

/** 普通の大きさの島 */
const LARGE_ISLAND: PixelRect = { x0: 0, x1: 16, y0: 0, y1: 16 }

/** スロットごとの帯の色 */
export const STRIP_COLORS = {
  map: [218, 102, 49],
  shadeMultiplyTexture: [60, 180, 200],
  normalMap: [90, 160, 220],
  emissiveMap: [240, 230, 40],
} as const satisfies Partial<Record<MToonTextureSlot, RGB>>

export type StripSlot = keyof typeof STRIP_COLORS

/** 帯のまわり 2 テクセルまで同じ色で塗ったテクスチャ（実際のテクスチャの塗り足しにあたる） */
function createTexture(strip: PixelRect, color: RGB): DataTexture {
  const inside = (rect: PixelRect, x: number, y: number, margin: number) =>
    x > rect.x0 * TEXELS_PER_PIXEL - margin &&
    x < rect.x1 * TEXELS_PER_PIXEL + margin &&
    y > rect.y0 * TEXELS_PER_PIXEL - margin &&
    y < rect.y1 * TEXELS_PER_PIXEL + margin

  const data = new Uint8Array(TEXTURE_SIZE * TEXTURE_SIZE * 4)
  for (let y = 0; y < TEXTURE_SIZE; y++) {
    for (let x = 0; x < TEXTURE_SIZE; x++) {
      const rgb: RGB = inside(strip, x + 0.5, y + 0.5, 2)
        ? color
        : inside(LARGE_ISLAND, x + 0.5, y + 0.5, 0)
          ? [255, 0, 0]
          : [0, 0, 0]
      data.set([...rgb, 255], (y * TEXTURE_SIZE + x) * 4)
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

/** 範囲を 2 枚の三角形で覆うメッシュ */
function createQuadMesh({ x0, x1, y0, y1 }: PixelRect): Mesh {
  const geometry = new BufferGeometry()
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array(4 * 3), 3),
  )
  geometry.setAttribute(
    'uv',
    new BufferAttribute(
      new Float32Array(
        [x0, y0, x1, y0, x0, y1, x1, y1].map((value) => value / ATLAS_SIZE),
      ),
      2,
    ),
  )
  geometry.setIndex([0, 1, 2, 1, 3, 2])
  return new Mesh(geometry)
}

/**
 * アトラスを描画時と同じバイリニア補間で参照する（x, y はアトラスの画素単位）
 *
 * アトラスは RepeatWrapping なので、外周では反対側の画素と混ざる
 */
export function sampleBilinear(
  pixels: Uint8Array,
  x: number,
  y: number,
): number[] {
  const left = Math.floor(x - 0.5)
  const bottom = Math.floor(y - 0.5)
  const fx = x - 0.5 - left
  const fy = y - 0.5 - bottom
  return [0, 1, 2].map((channel) => {
    const wrap = (value: number) => (value + ATLAS_SIZE) % ATLAS_SIZE
    const at = (px: number, py: number) =>
      pixels[(wrap(py) * ATLAS_SIZE + wrap(px)) * 4 + channel]
    return (
      (at(left, bottom) * (1 - fx) + at(left + 1, bottom) * fx) * (1 - fy) +
      (at(left, bottom + 1) * (1 - fx) + at(left + 1, bottom + 1) * fx) * fy
    )
  })
}

/**
 * 細い島を含むアトラスを生成し、帯の中心線に沿ったスロットごとの最大の色のずれを返す
 *
 * @param strip - 帯の UV の範囲（アトラスの画素単位）。幅を 0 にすると線や点に潰れた島になる
 * @param renderer - 合成に使うレンダラー。省略時は共有の WebGLRenderer
 */
export async function measureStripError(
  strip: PixelRect,
  renderer?: AtlasRenderer,
): Promise<Record<StripSlot, number>> {
  const slots = Object.keys(STRIP_COLORS) as StripSlot[]
  const material = new MToonMaterial()
  for (const slot of slots) {
    material[slot] = createTexture(strip, STRIP_COLORS[slot])
  }
  const meshes = [createQuadMesh(LARGE_ISLAND), createQuadMesh(strip)]

  const result = await generateAtlasImagesFromPatterns(
    [material],
    [
      {
        pattern: { slots: new Map() },
        materialIndices: [0],
        textureDescriptor: { width: TEXTURE_SIZE, height: TEXTURE_SIZE },
      },
    ],
    [{ offset: new Vector2(0, 0), scale: new Vector2(1, 1) }],
    { defaultResolution: ATLAS_SIZE, renderer },
    new Map([[material, meshes]]),
  )
  if (result.isErr()) throw new Error(result.error.message)
  const atlasMap = result.value

  const errorOf = (slot: StripSlot) => {
    const { data } = atlasMap[slot]!.image as { data: Uint8Array }
    const samples = Array.from({ length: 33 }, (_, i) => i / 32)
    return Math.max(
      ...samples.flatMap((t) => {
        const isHorizontal = strip.x1 - strip.x0 >= strip.y1 - strip.y0
        const along = isHorizontal ? t : 0.5
        const across = isHorizontal ? 0.5 : t
        const color = sampleBilinear(
          data,
          strip.x0 + (strip.x1 - strip.x0) * along,
          strip.y0 + (strip.y1 - strip.y0) * across,
        )
        return color.map((v, c) => Math.abs(v - STRIP_COLORS[slot][c]))
      }),
    )
  }
  const errors = Object.fromEntries(
    slots.map((slot) => [slot, errorOf(slot)]),
  ) as Record<StripSlot, number>

  meshes.forEach((mesh) => mesh.geometry.dispose())
  Object.values(atlasMap).forEach((texture) => texture.dispose())
  return errors
}

/**
 * 画素の中心（n + 0.5）を 1 つも含まない細い島の例
 * [説明, 帯の範囲（アトラスの画素単位）]
 */
export const THIN_ISLAND_CASES: Array<[string, PixelRect]> = [
  ['横長・幅 0.3px', { x0: 36, x1: 60, y0: 40.6, y1: 40.9 }],
  ['横長・幅 0.5px', { x0: 36, x1: 60, y0: 39.75, y1: 40.25 }],
  ['横長・幅 0.7px', { x0: 36, x1: 60, y0: 39.65, y1: 40.35 }],
  ['縦長・幅 0.5px', { x0: 40.75, x1: 41.25, y0: 30, y1: 60 }],
  ['1 画素の中に収まる四角', { x0: 40.6, x1: 40.9, y0: 40.6, y1: 40.9 }],
  ['線に潰れた島', { x0: 36, x1: 60, y0: 40.7, y1: 40.7 }],
  ['点に潰れた島', { x0: 40.7, x1: 40.7, y0: 40.7, y1: 40.7 }],
]
