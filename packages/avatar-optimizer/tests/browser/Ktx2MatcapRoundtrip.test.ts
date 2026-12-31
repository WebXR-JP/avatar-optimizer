/**
 * マットキャップが最初から KTX2 で入っている VRM の、最適化・書き出しのテスト
 *
 * マットキャップはアトラス化されず、元のテクスチャがそのまま使われる。
 * KTX2 のテクスチャは CPU から画素を読めないため、読み込み時に元のバイナリを
 * 記録していないと、最適化（textureCompression 指定時）か書き出しが失敗する。
 */
import type { MToonMaterial, VRM } from '@pixiv/three-vrm'
import {
  clearKtx2LoaderCache,
  getKtx2TranscoderPath,
  isCompressedTexture,
  type MToonAtlasMaterial,
  setKtx2TranscoderPath,
} from '@webxr-jp/mtoon-atlas'
import { compressToKtx2, initBasisEncoder } from '@webxr-jp/texture-compression'
import {
  AmbientLight,
  type Material,
  Mesh,
  OrthographicCamera,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { optimizeModel } from '../../src/avatar-optimizer'
import { exportVRM, loadVRM } from '../../src/io'
import type { OptimizeModelOptions } from '../../src/types'
import { measureRegionColor } from './helpers/atlas-rendering'

/** AliciaSolid.vrm で 7 つのマテリアルがマットキャップに使っている画像・テクスチャの番号 */
const ALICIA_MATCAP_INDEX = 1

const RENDER_SIZE = 128

interface GlbJson {
  buffers: Array<{ byteLength: number }>
  bufferViews: Array<{
    buffer: number
    byteOffset?: number
    byteLength: number
  }>
  images: Array<{ name?: string; mimeType?: string; bufferView?: number }>
  textures: Array<{
    sampler?: number
    source?: number
    extensions?: { KHR_texture_basisu?: { source: number } }
  }>
  extensionsUsed?: string[]
  extensionsRequired?: string[]
}

function parseGlb(glb: ArrayBuffer): { json: GlbJson; bin: Uint8Array } {
  const jsonLength = new DataView(glb).getUint32(12, true)
  const json = JSON.parse(
    new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)),
  ) as GlbJson
  // BIN チャンクのヘッダー（8 バイト）を飛ばす
  return { json, bin: new Uint8Array(glb, 20 + jsonLength + 8) }
}

function buildGlb(json: GlbJson, bin: Uint8Array): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonLength = Math.ceil(jsonBytes.length / 4) * 4
  const binLength = Math.ceil(bin.length / 4) * 4
  const glb = new Uint8Array(12 + 8 + jsonLength + 8 + binLength)
  const view = new DataView(glb.buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, glb.length, true)
  view.setUint32(12, jsonLength, true)
  view.setUint32(16, 0x4e4f534a, true) // 'JSON'
  glb.fill(0x20, 20, 20 + jsonLength)
  glb.set(jsonBytes, 20)
  view.setUint32(20 + jsonLength, binLength, true)
  view.setUint32(24 + jsonLength, 0x004e4942, true) // 'BIN'
  glb.set(bin, 28 + jsonLength)
  return glb.buffer
}

/** 指定した番号のテクスチャを、KTX2（KHR_texture_basisu）の画像に差し替える */
function replaceTextureWithKtx2(
  glb: ArrayBuffer,
  index: number,
  ktx2: Uint8Array,
): ArrayBuffer {
  const { json, bin } = parseGlb(glb)
  const byteOffset = Math.ceil(bin.length / 4) * 4
  const newBin = new Uint8Array(byteOffset + ktx2.length)
  newBin.set(bin)
  newBin.set(ktx2, byteOffset)

  json.images[index] = {
    name: 'ktx2Matcap',
    mimeType: 'image/ktx2',
    bufferView: json.bufferViews.length,
  }
  json.bufferViews.push({ buffer: 0, byteOffset, byteLength: ktx2.length })
  json.buffers[0].byteLength = newBin.length
  json.textures[index] = {
    sampler: json.textures[index].sampler,
    extensions: { KHR_texture_basisu: { source: index } },
  }
  for (const key of ['extensionsUsed', 'extensionsRequired'] as const) {
    json[key] = [...(json[key] ?? []), 'KHR_texture_basisu']
  }
  return buildGlb(json, newBin)
}

/** 上半分が緑、下半分が青のマットキャップを KTX2 で作る（向きの違いも検出できる） */
async function createMatcapKtx2(size = 64): Promise<Uint8Array> {
  const rgba = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const isTop = i < (size * size) / 2
    rgba.set(isTop ? [0, 255, 0, 255] : [0, 0, 255, 255], i * 4)
  }
  expect((await initBasisEncoder()).isOk()).toBe(true)
  // 再読み込み後はミップマップが有効になり、縮小時の色の境目がぼけて比較できないため付けない
  const result = await compressToKtx2(rgba, size, size, {
    srgb: true,
    generateMipmaps: false,
  })
  return result._unsafeUnwrap().data
}

/**
 * 書き出された画像のうち、元の KTX2 と中身が同じものを数える
 *
 * GLTFExporter は画像の末尾を 4 バイト境界まで 0 で埋めるので、元の長さの分だけ比べる
 */
function countSameImages(glb: ArrayBuffer, ktx2: Uint8Array): number {
  const { json, bin } = parseGlb(glb)
  return json.images.filter(({ mimeType, bufferView }) => {
    if (mimeType !== 'image/ktx2') return false
    const { byteOffset = 0 } = json.bufferViews[bufferView!]
    return ktx2.every((byte, i) => byte === bin[byteOffset + i])
  }).length
}

/** シーン内の全マテリアルを集める */
function collectMaterials<T extends Material>(vrm: VRM): T[] {
  const materials = new Set<T>()
  vrm.scene.traverse((object) => {
    if (!(object instanceof Mesh)) return
    for (const material of [object.material].flat()) materials.add(material)
  })
  return [...materials]
}

/** 全身を描画し、キャンバスの上半分と下半分の平均色を [r, g, b, r, g, b] で返す */
function renderAndMeasure(renderer: WebGLRenderer, vrm: VRM): number[] {
  const scene = new Scene()
  scene.add(new AmbientLight(0xffffff, 1))
  scene.add(vrm.scene)
  const camera = new OrthographicCamera(-0.8, 0.8, 0.8, -0.8, 0.1, 10)
  // VRM 0.x のモデルは -Z を向いている
  camera.position.set(0, 0.8, -3)
  camera.lookAt(0, 0.8, 0)
  renderer.render(scene, camera)
  const half = RENDER_SIZE / 2
  return [0, half].flatMap((y) => {
    const { avgR, avgG, avgB } = measureRegionColor(
      renderer.domElement,
      0,
      y,
      RENDER_SIZE,
      half,
    )
    return [avgR, avgG, avgB]
  })
}

/** マットキャップを一時的に消して描画し、renderAndMeasure の値を返す */
function measureWithoutMatcap(renderer: WebGLRenderer, vrm: VRM): number[] {
  const factors = collectMaterials<MToonMaterial>(vrm).map(
    (material) => material.matcapFactor,
  )
  const originals = factors.map((factor) => factor.clone())
  factors.forEach((factor) => factor.set(0, 0, 0))
  const result = renderAndMeasure(renderer, vrm)
  factors.forEach((factor, i) => factor.copy(originals[i]))
  return result
}

function maxDifference(a: number[], b: number[]): number {
  return Math.max(...a.map((value, i) => Math.abs(value - b[i])))
}

describe('KTX2 のマットキャップを持つ VRM の最適化と書き出し', () => {
  let prevTranscoderPath: string
  let matcapKtx2: Uint8Array
  let sourceGlb: ArrayBuffer

  beforeAll(async () => {
    prevTranscoderPath = getKtx2TranscoderPath()
    clearKtx2LoaderCache()
    setKtx2TranscoderPath('/basis/')

    const response = await fetch('/AliciaSolid.vrm')
    matcapKtx2 = await createMatcapKtx2()
    sourceGlb = replaceTextureWithKtx2(
      await response.arrayBuffer(),
      ALICIA_MATCAP_INDEX,
      matcapKtx2,
    )
  })

  afterAll(() => {
    clearKtx2LoaderCache()
    setKtx2TranscoderPath(prevTranscoderPath)
  })

  it.each<[string, OptimizeModelOptions['textureCompression']]>([
    ['指定しない', undefined],
    ['指定する', { supercompression: true, generateMipmaps: false }],
  ])(
    'textureCompression を%s場合も書き出せて、再読み込み後も同じマットキャップが描かれる',
    async (_label, textureCompression) => {
      const renderer = new WebGLRenderer({ preserveDrawingBuffer: true })
      renderer.setSize(RENDER_SIZE, RENDER_SIZE)
      try {
        const vrm = (await loadVRM(sourceGlb))._unsafeUnwrap()
        const before = renderAndMeasure(renderer, vrm)
        const withoutMatcap = measureWithoutMatcap(renderer, vrm)

        const optimized = await optimizeModel(vrm, {
          atlas: { defaultResolution: 256 },
          textureCompression,
        })
        expect(optimized.isErr() && optimized.error).toBe(false)

        const exported = await exportVRM(vrm)
        expect(exported.isErr() && exported.error).toBe(false)
        const exportedGlb = exported._unsafeUnwrap()

        expect(countSameImages(exportedGlb, matcapKtx2)).toBe(1)

        const reloaded = (await loadVRM(exportedGlb))._unsafeUnwrap()
        const matcaps = new Set(
          collectMaterials<MToonAtlasMaterial>(reloaded)
            .map((material) => material.parameterTexture?.atlasedTextures)
            .flatMap((atlasedTextures) => atlasedTextures?.matcap ?? []),
        )
        expect(matcaps.size).toBe(1)
        for (const matcap of matcaps) {
          expect(isCompressedTexture(matcap)).toBe(true)
          expect(matcap.colorSpace).toBe(SRGBColorSpace)
        }

        const after = renderAndMeasure(renderer, reloaded)
        // マットキャップの有無では大きく変わり、最適化の前後ではほとんど変わらないこと
        expect(maxDifference(withoutMatcap, before)).toBeGreaterThan(30)
        expect(maxDifference(after, before)).toBeLessThan(3)
      } finally {
        renderer.dispose()
      }
    },
  )
})
