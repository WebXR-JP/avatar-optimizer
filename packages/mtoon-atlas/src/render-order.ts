/**
 * MToon の半透明メッシュに付ける renderOrder
 *
 * three-vrm（MToonMaterialLoaderPlugin._parseRenderOrder）は MToon の半透明を
 * 「深度書き込みあり（transparentWithZWrite）は 0、なしは 19」で描き、
 * 深度を書くものを先に描く。avatar-optimizer は同じ設定のグループが複数あるとき、
 * 最後のグループをこの値に置き、前のグループほど 1 未満の差で小さくする（同じ値だと
 * three.js が奥行きで並べ替え、カメラの向きで重なり順が入れ替わるため）。
 *
 * renderOrder は glTF に保存されないため、MToonAtlasExporterPlugin が拡張に記録し、
 * MToonAtlasLoaderPlugin が復元する。記録の無いファイルにはこの値をそのまま使う。
 * renderQueueOffsetNumber は保存していないので 0 扱い
 */
export const MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER = 0
export const MTOON_TRANSPARENT_RENDER_ORDER = 19

/**
 * マテリアルの透過設定から renderOrder を求める
 * 半透明でないものは three の既定（0）のまま
 */
export function getMToonRenderOrder(material: {
  transparent: boolean
  depthWrite: boolean
}): number
{
  if (!material.transparent) return 0
  return material.depthWrite
    ? MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER
    : MTOON_TRANSPARENT_RENDER_ORDER
}
