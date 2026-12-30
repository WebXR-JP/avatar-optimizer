/**
 * 統合せずに残すメッシュ（表情で使うメッシュなど）の頂点コンパクション
 *
 * 1 つの顔メッシュがマテリアルごとに複数のプリミティブへ分かれている VRM では、
 * 各プリミティブが顔全体の頂点とモーフを共有し、indices だけで描画範囲を分けている。
 * three.js はモーフをジオメトリごとに 1 枚のテクスチャ
 * （RGBA32F × 頂点数 × ターゲット数 × 属性数）へ展開するため、
 * 共有していても GPU 上ではプリミティブ数だけ重複する。
 * 各プリミティブを自分が描画する頂点だけに絞ることで、この重複をなくす。
 *
 * ただし境界は元のまま保つ。three.js は境界球の中心の奥行きで描画順を決めるので、
 * 頂点を共有するプリミティブ同士は奥行きが等しく、必ずファイル内の順に描かれる。
 * 境界が変わるとこの順序や、前髪などほかの半透明との前後が視点によって入れ替わり、
 * 眉・まつげ・ハイライトの重なり方が元のモデルと変わってしまう。
 */

import { type BufferGeometry, Mesh, type Object3D } from 'three'
import {
  type CompactGeometryOptions,
  compactIndexedGeometry,
  countRemovableVertices,
} from '../util/mesh/compact-geometry'

const COMPACT_OPTIONS: CompactGeometryOptions = {
  preserveMorphAttributes: true,
  preserveBounds: true,
}

/**
 * メッシュのジオメトリを、インデックスで参照される頂点だけに絞ったものへ差し替える
 *
 * - モーフ（morphAttributes）と境界は保持し、描画結果は変わらない
 *   （境界を決めている頂点は、描画されなくても残す）
 * - 元のジオメトリと属性は変更しないため、それらを共有する他のメッシュには影響しない
 * - 同じジオメトリを共有するメッシュ同士は、差し替え後も 1 つのジオメトリを共有する
 * - 頂点が減らないジオメトリはそのまま残す（属性の共有を解いて増やさないため）
 *
 * @param rootNode - 差し替え後も元のジオメトリが使われているかを調べる範囲のルートノード
 * @param meshes - 対象のメッシュ
 */
export function compactMeshGeometries(
  rootNode: Object3D,
  meshes: Iterable<Mesh>,
): void {
  const compactedByOriginal = new Map<BufferGeometry, BufferGeometry>()

  for (const mesh of meshes) {
    const original = mesh.geometry
    let compacted = compactedByOriginal.get(original)
    if (!compacted) {
      if (countRemovableVertices(original, COMPACT_OPTIONS) === 0) continue
      compacted = compactIndexedGeometry(original, COMPACT_OPTIONS)
      compactedByOriginal.set(original, compacted)
    }
    mesh.geometry = compacted
  }

  if (compactedByOriginal.size === 0) return

  // 描画済みのモデルでは元のジオメトリが GPU リソースを持っているので、不要になったものを解放する
  const geometriesInUse = new Set<BufferGeometry>()
  rootNode.traverse((obj) => {
    if (obj instanceof Mesh) geometriesInUse.add(obj.geometry)
  })
  for (const original of compactedByOriginal.keys()) {
    if (!geometriesInUse.has(original)) original.dispose()
  }
}
