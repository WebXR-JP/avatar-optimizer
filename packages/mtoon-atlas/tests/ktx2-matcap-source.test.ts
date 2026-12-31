/**
 * 通常の MToon が使う KTX2 のマットキャップの、元バイナリの記録テスト
 *
 * マットキャップはアトラス化されず元のテクスチャのまま書き出されるため、
 * GLTFLoader が読んだものも元のバイナリを記録しておく必要がある。
 */

import { describe, it, expect, vi } from 'vitest'
import { MToonMaterialLoaderPlugin } from '@pixiv/three-vrm'
import { MToonNodeMaterial } from '@pixiv/three-vrm/nodes'
import { CompressedTexture, Mesh } from 'three'
import type { Material, Texture } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MToonAtlasLoaderPlugin } from '../src/extensions/MToonAtlasLoaderPlugin'
import { getKtx2Source } from '../src/extensions/ktx2-source-cache'

const MAP_KTX2 = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 1, 1, 1, 1])
const MATCAP_KTX2 = new Uint8Array([0xab, 0x4b, 0x54, 0x58, 2, 2, 2, 2])

type MToonLike = Material & { map: Texture, matcapTexture: Texture }

/** KTX2 の本体色とマットキャップを持つ、三角形 1 枚の MToon の GLB を作る */
function createGlb(matcapInfo: object): ArrayBuffer
{
  const positions = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer)
  const chunks = [positions, MAP_KTX2, MATCAP_KTX2]
  let byteLength = 0
  const bufferViews = chunks.map((chunk) =>
  {
    const byteOffset = byteLength
    byteLength += chunk.length
    return { buffer: 0, byteOffset, byteLength: chunk.length }
  })

  const json = JSON.stringify({
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_texture_basisu', 'VRMC_materials_mtoon'],
    buffers: [{ byteLength }],
    bufferViews,
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    // テクスチャと画像の番号をずらし、取り違えを検出できるようにする
    images: [
      { bufferView: 2, mimeType: 'image/ktx2' },
      { bufferView: 1, mimeType: 'image/ktx2' },
    ],
    textures: [
      { extensions: { KHR_texture_basisu: { source: 1 } } },
      { extensions: { KHR_texture_basisu: { source: 0 } } },
    ],
    materials: [{
      pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
      extensions: { VRMC_materials_mtoon: { specVersion: '1.0', matcapTexture: matcapInfo } },
    }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  })
  const jsonBytes = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4))

  const glb = new Uint8Array(12 + 8 + jsonBytes.length + 8 + byteLength)
  const view = new DataView(glb.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, glb.length, true)
  view.setUint32(12, jsonBytes.length, true)
  view.setUint32(16, 0x4e4f534a, true)
  glb.set(jsonBytes, 20)
  const binStart = 20 + jsonBytes.length
  view.setUint32(binStart, byteLength, true)
  view.setUint32(binStart + 4, 0x004e4942, true)
  chunks.forEach((chunk, i) => glb.set(chunk, binStart + 8 + bufferViews[i].byteOffset))
  return glb.buffer
}

/** 本物の KTX2Loader と同じく、渡された ArrayBuffer を transfer して空にするローダー */
function createKtx2Loader()
{
  return {
    isKTX2Loader: true,
    parse: vi.fn((buffer: ArrayBuffer, onLoad: (texture: Texture) => void) =>
    {
      structuredClone(buffer, { transfer: [buffer] })
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onLoad(new CompressedTexture([{ data: new Uint8Array(8), width: 4, height: 4 }] as any, 4, 4))
    }),
  }
}

async function loadMaterial(matcapInfo: object, materialType?: typeof Material): Promise<MToonLike>
{
  const loader = new GLTFLoader()
  loader.setKTX2Loader(createKtx2Loader() as never)
  loader.register((parser) => new MToonMaterialLoaderPlugin(parser, { materialType }))
  loader.register((parser) => new MToonAtlasLoaderPlugin(parser))
  const gltf = await loader.parseAsync(createGlb(matcapInfo), '')

  let material: MToonLike | undefined
  gltf.scene.traverse((object) =>
  {
    if (object instanceof Mesh) material = [object.material].flat()[0] as MToonLike
  })
  return material!
}

describe('通常の MToon が使う KTX2 のマットキャップ', () =>
{
  it.each([
    ['MToonMaterial', undefined, { index: 1 }],
    ['MToonNodeMaterial', MToonNodeMaterial as unknown as typeof Material, { index: 1 }],
    // GLTFLoader は texCoord が 0 以外のテクスチャを clone し、associations に登録しない
    ['clone されたテクスチャ', undefined, { index: 1, texCoord: 1 }],
  ])('マットキャップの元バイナリだけを記録する (%s)', async (_label, materialType, matcapInfo) =>
  {
    const material = await loadMaterial(matcapInfo, materialType)

    expect(getKtx2Source(material.matcapTexture)).toEqual(MATCAP_KTX2)
    // アトラス化で不要になるテクスチャは記録しない
    expect((material.map as CompressedTexture).isCompressedTexture).toBe(true)
    expect(getKtx2Source(material.map)).toBeUndefined()
  })
})
