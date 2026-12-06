import { BufferGeometry, Texture } from 'three'
import { OffsetScale } from '../../types'

/** Image + UV変換行列のペア */
export interface ImageMatrixPair {
  image: Texture
  uvTransform: OffsetScale
  /**
   * テクスチャのうちメッシュが使う範囲（UV の島）の三角形（buildUVIslandGeometry の結果）
   *
   * 指定すると全面ではなく島の部分だけを描き、島の外側を縁の色で埋める。
   * ジオメトリの破棄は呼び出し側が行う
   */
  islands?: BufferGeometry
}

/** レンダラー非依存のパック済み MToon パラメータデータ */
export interface PackedMaterialParameters {
  /** スロット × texelsPerSlot × 4 要素の生 Float32Array */
  data: Float32Array
  /** スロット数（= 元のマテリアル数） */
  slotCount: number
  /** スロットあたりの vec4 数（既定 9） */
  texelsPerSlot: number
}
