// @vitest-environment node
/**
 * KTX2 圧縮オプションの項目を省略したときの既定値のテスト
 *
 * 省略した項目が undefined のまま compressToKtx2 に渡り、既定値を上書きして
 * 超圧縮が無効になっていた。実際にエンコードした KTX2 で確認する。
 * （jsdom 環境ではエンコーダーの WASM を読み込めないため Node 環境で実行する）
 */

import { beforeAll, describe, it, expect, vi } from 'vitest'
import { DataTexture, RGBAFormat, UnsignedByteType } from 'three'
import { initBasisEncoder, UastcQuality } from '@webxr-jp/texture-compression'
import { MToonAtlasExporterPlugin } from '../src/extensions/MToonAtlasExporterPlugin'

/** 品質で結果が変わるように、単色ではない画像を圧縮して KTX2 を取り出す */
async function encode(
  options: Parameters<MToonAtlasExporterPlugin['setTextureCompressionOptions']>[0],
): Promise<Uint8Array>
{
  const size = 32
  const data = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++)
  {
    data.set([(i * 37) % 256, (i * 91) % 256, (i * 53) % 256, 255], i * 4)
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType)

  const processBufferViewImage = vi.fn().mockResolvedValue(0)
  const plugin = new MToonAtlasExporterPlugin({
    json: {},
    extensionsUsed: {},
    pending: [],
    processBufferViewImage,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  plugin.setTextureCompressionOptions(options)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (plugin as any).processTextureWithFallback(texture)

  const blob = processBufferViewImage.mock.calls[0][0] as Blob
  expect(blob.type).toBe('image/ktx2')
  return new Uint8Array(await blob.arrayBuffer())
}

describe('setTextureCompressionOptions', () =>
{
  beforeAll(async () =>
  {
    const initialized = await initBasisEncoder()
    expect(initialized.isOk()).toBe(true)
  })

  it('項目を省略すると、最速・超圧縮あり・ミップマップなしの既定値で圧縮される', async () =>
  {
    const ktx2 = await encode({})

    // KTX2 ヘッダー: levelCount は 40、supercompressionScheme は 44 バイト目
    const header = new DataView(ktx2.buffer)
    expect(header.getUint32(40, true)).toBe(1)
    expect(header.getUint32(44, true)).toBe(2) // Zstandard
    expect(ktx2).toEqual(await encode({ quality: UastcQuality.Fastest }))
    expect(ktx2).not.toEqual(await encode({ quality: UastcQuality.Default }))
  })
})
