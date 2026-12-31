import { beforeAll, describe, expect, it } from 'vitest'
import {
  compressToKtx2,
  flipImageY,
  initBasisEncoder,
  isBasisEncoderReady,
  UastcQuality,
} from '../src'

describe('texture-compression', () => {
  describe('flipImageY', () => {
    it('2x2画像のY軸を反転できる', () => {
      // 2x2 RGBA画像: 上段[赤,緑], 下段[青,白]
      const input = new Uint8Array([
        255,
        0,
        0,
        255, // 赤 (0,0)
        0,
        255,
        0,
        255, // 緑 (1,0)
        0,
        0,
        255,
        255, // 青 (0,1)
        255,
        255,
        255,
        255, // 白 (1,1)
      ])

      const flipped = flipImageY(input, 2, 2)

      // 反転後: 上段[青,白], 下段[赤,緑]
      expect(flipped).toEqual(
        new Uint8Array([
          0,
          0,
          255,
          255, // 青
          255,
          255,
          255,
          255, // 白
          255,
          0,
          0,
          255, // 赤
          0,
          255,
          0,
          255, // 緑
        ]),
      )
    })

    it('1x4画像のY軸を反転できる', () => {
      const input = new Uint8Array([
        1,
        0,
        0,
        255, // row 0
        2,
        0,
        0,
        255, // row 1
        3,
        0,
        0,
        255, // row 2
        4,
        0,
        0,
        255, // row 3
      ])

      const flipped = flipImageY(input, 1, 4)

      expect(flipped).toEqual(
        new Uint8Array([
          4, 0, 0, 255, 3, 0, 0, 255, 2, 0, 0, 255, 1, 0, 0, 255,
        ]),
      )
    })
  })

  describe('compressToKtx2', () => {
    it('不正な画像サイズでエラーを返す', async () => {
      const invalidData = new Uint8Array(100) // 100 bytes != width*height*4

      const result = await compressToKtx2(invalidData, 10, 10)

      expect(result.isErr()).toBe(true)
      if (result.isErr()) {
        expect(result.error.type).toBe('INVALID_INPUT')
      }
    })

    it('幅または高さが0でエラーを返す', async () => {
      const data = new Uint8Array(0)

      const result = await compressToKtx2(data, 0, 0)

      expect(result.isErr()).toBe(true)
      if (result.isErr()) {
        expect(result.error.type).toBe('INVALID_INPUT')
      }
    })
  })

  describe('BasisEncoder初期化', () => {
    // ESMモジュールはシングルトンなのでdisposeしない
    // （二重登録エラーを防ぐため）

    it('WASMモジュールを初期化できる', async () => {
      const result = await initBasisEncoder()

      if (result.isErr()) {
        console.error('初期化エラー:', result.error)
      }
      expect(result.isOk()).toBe(true)
      expect(isBasisEncoderReady()).toBe(true)
    })

    it('初期化後はキャッシュを返す', async () => {
      const result1 = await initBasisEncoder()
      const result2 = await initBasisEncoder()

      expect(result1.isOk()).toBe(true)
      expect(result2.isOk()).toBe(true)
      if (result1.isOk() && result2.isOk()) {
        expect(result1.value).toBe(result2.value)
      }
    })
  })

  describe('実際のKTX2圧縮', () => {
    beforeAll(async () => {
      await initBasisEncoder()
    })
    // ESMモジュールはシングルトンなのでdisposeしない

    it('4x4のシンプルな画像をKTX2に圧縮できる', async () => {
      // 4x4 RGBA 赤色画像
      const width = 4
      const height = 4
      const imageData = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        imageData[i * 4] = 255 // R
        imageData[i * 4 + 1] = 0 // G
        imageData[i * 4 + 2] = 0 // B
        imageData[i * 4 + 3] = 255 // A
      }

      const result = await compressToKtx2(imageData, width, height, {
        quality: UastcQuality.Fastest,
        supercompression: false,
      })

      if (result.isErr()) {
        console.error('圧縮エラー:', result.error)
      }
      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value.width).toBe(width)
        expect(result.value.height).toBe(height)
        expect(result.value.originalSize).toBe(imageData.length)
        expect(result.value.compressedSize).toBeGreaterThan(0)
        expect(result.value.data.length).toBe(result.value.compressedSize)
        // KTX2マジックナンバー確認
        expect(result.value.data[0]).toBe(0xab) // «
        expect(result.value.data[1]).toBe(0x4b) // K
        expect(result.value.data[2]).toBe(0x54) // T
        expect(result.value.data[3]).toBe(0x58) // X
      }
    })

    it('srgb:trueでKTX2のDFD transferFunctionがsRGBになる', async () => {
      const width = 4
      const height = 4
      const imageData = new Uint8Array(width * height * 4).fill(200)

      const KHR_DF_TRANSFER_LINEAR = 1
      const KHR_DF_TRANSFER_SRGB = 2

      /** KTX2ヘッダのdfdByteOffsetからtransferFunctionバイトを読む */
      const readTransferFunction = (ktx2: Uint8Array): number => {
        const dv = new DataView(ktx2.buffer, ktx2.byteOffset, ktx2.byteLength)
        const dfdByteOffset = dv.getUint32(48, true)
        // DFD: totalSize(4) + vendorId/descriptorType(4) + version/blockSize(4)
        //      + colorModel(1) + colorPrimaries(1) + transferFunction(1)
        return ktx2[dfdByteOffset + 14]
      }

      const srgbResult = await compressToKtx2(imageData, width, height, {
        quality: UastcQuality.Fastest,
        srgb: true,
      })
      const linearResult = await compressToKtx2(imageData, width, height, {
        quality: UastcQuality.Fastest,
        srgb: false,
      })

      expect(srgbResult.isOk()).toBe(true)
      expect(linearResult.isOk()).toBe(true)
      if (srgbResult.isOk() && linearResult.isOk()) {
        // sRGB指定＝カラーテクスチャ。リニア扱いだとトランスコード後に
        // sRGB変換が二重適用されて表示が白く浮く（回帰確認）
        expect(readTransferFunction(srgbResult.value.data)).toBe(
          KHR_DF_TRANSFER_SRGB,
        )
        expect(readTransferFunction(linearResult.value.data)).toBe(
          KHR_DF_TRANSFER_LINEAR,
        )
      }
    })

    it('supercompressionを有効にすると圧縮率が上がる', async () => {
      const width = 64
      const height = 64
      const imageData = new Uint8Array(width * height * 4)
      // グラデーション画像
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          imageData[i] = Math.floor((x / width) * 255)
          imageData[i + 1] = Math.floor((y / height) * 255)
          imageData[i + 2] = 128
          imageData[i + 3] = 255
        }
      }

      const resultWithout = await compressToKtx2(imageData, width, height, {
        quality: UastcQuality.Fastest,
        supercompression: false,
      })

      const resultWith = await compressToKtx2(imageData, width, height, {
        quality: UastcQuality.Fastest,
        supercompression: true,
      })

      expect(resultWithout.isOk()).toBe(true)
      expect(resultWith.isOk()).toBe(true)
      if (resultWithout.isOk() && resultWith.isOk()) {
        // 超圧縮ありの方がサイズが小さい
        expect(resultWith.value.compressedSize).toBeLessThan(
          resultWithout.value.compressedSize,
        )
      }
    })

    it('オプションに undefined を渡しても、省略時と同じ既定値で圧縮される', async () => {
      const width = 64
      const height = 64
      const imageData = new Uint8Array(width * height * 4)
      for (let i = 0; i < width * height; i++) {
        imageData[i * 4] = i % width
        imageData[i * 4 + 1] = Math.floor(i / width)
        imageData[i * 4 + 2] = 128
        imageData[i * 4 + 3] = 255
      }

      const omitted = await compressToKtx2(imageData, width, height)
      const explicitUndefined = await compressToKtx2(imageData, width, height, {
        quality: undefined,
        compressionLevel: undefined,
        generateMipmaps: undefined,
        supercompression: undefined,
        srgb: undefined,
      })

      expect(omitted.isOk()).toBe(true)
      expect(explicitUndefined.isOk()).toBe(true)
      if (omitted.isErr() || explicitUndefined.isErr()) return

      expect(explicitUndefined.value.data).toEqual(omitted.value.data)

      // KTX2 ヘッダー: levelCount は 40、supercompressionScheme は 44 バイト目
      const { data } = explicitUndefined.value
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength)
      expect(header.getUint32(40, true)).toBeGreaterThan(1)
      expect(header.getUint32(44, true)).toBe(2) // Zstandard
    })

    it('4096x4096（同梱 WASM の旧上限 6,291,456 ピクセル超）をミップマップ付きで圧縮できる', async () => {
      // 単色ならエンコードは一瞬で終わるので、サイズ上限の回帰確認だけに使う
      const size = 4096
      const imageData = new Uint8Array(size * size * 4).fill(200)

      const result = await compressToKtx2(imageData, size, size, {
        generateMipmaps: true,
        supercompression: true,
      })

      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value.width).toBe(size)
        expect(result.value.height).toBe(size)
        expect(result.value.compressedSize).toBeGreaterThan(0)
      }
    })
  })
})
