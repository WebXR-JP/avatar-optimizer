/**
 * 初期姿勢が IBM の基準姿勢と食い違うスキンを作り、描画結果を確かめるテスト用ヘルパー
 */
import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Skeleton,
  Vector3,
} from 'three'

/**
 * three.js の頂点シェーダーと同じ式でスキニングした位置・法線・接線を返す
 *
 * 法線と接線はシェーダーと同様にスキン行列の線形部分を直接掛ける。
 *
 * @param influences - モーフの重み（相対モーフ。スキニングの前に加算する）
 */
export function computeSkinnedVertices(
  geometry: BufferGeometry,
  skeleton: Skeleton,
  bindMatrix: Matrix4,
  influences: number[] = [],
): Array<{ position: Vector3; normal: Vector3; tangent: Vector3 }> {
  const { position, normal, tangent, skinIndex, skinWeight } =
    geometry.attributes
  const skin = (source: Vector3, vertex: number, w: 0 | 1): Vector3 => {
    const result = new Vector3()
    for (let i = 0; i < 4; i++) {
      const joint = skinIndex.getComponent(vertex, i)
      const e = skeleton.bones[joint].matrixWorld
        .clone()
        .multiply(skeleton.boneInverses[joint])
        .multiply(bindMatrix).elements
      const { x, y, z } = source
      result.addScaledVector(
        new Vector3(
          e[0] * x + e[4] * y + e[8] * z + e[12] * w,
          e[1] * x + e[5] * y + e[9] * z + e[13] * w,
          e[2] * x + e[6] * y + e[10] * z + e[14] * w,
        ),
        skinWeight.getComponent(vertex, i),
      )
    }
    return result
  }
  const morphed = (name: 'position' | 'normal', vertex: number): Vector3 => {
    const result = new Vector3().fromBufferAttribute(
      name === 'position' ? position : normal,
      vertex,
    )
    influences.forEach((influence, i) => {
      const delta = geometry.morphAttributes[name]?.[i]
      if (!delta) return
      result.addScaledVector(
        new Vector3().fromBufferAttribute(delta, vertex),
        influence,
      )
    })
    return result
  }
  return Array.from({ length: position.count }, (_, i) => ({
    position: skin(morphed('position', i), i, 1),
    normal: skin(morphed('normal', i), i, 0).normalize(),
    tangent: skin(
      new Vector3(tangent.getX(i), tangent.getY(i), tangent.getZ(i)),
      i,
      0,
    ).normalize(),
  }))
}

/**
 * Root → Arm → Thumb の 3 ボーンを作り、バインド後に Thumb だけ回した姿勢にする
 *
 * 先頭 2 本のジョイントは補正が一致し、3 本目だけが食い違う。
 */
export function createPosedSkeleton(): { root: Bone; skeleton: Skeleton } {
  const root = new Bone()
  const arm = new Bone()
  const thumb = new Bone()
  arm.position.set(0, 1, 0)
  thumb.position.set(0.5, 0.2, 0)
  root.add(arm)
  arm.add(thumb)
  root.updateMatrixWorld(true)
  const skeleton = new Skeleton([root, arm, thumb])

  thumb.rotation.set(0.3, -0.4, 0.6)
  root.updateMatrixWorld(true)
  return { root, skeleton }
}

/** 単独ウェイト・混合ウェイト・合計が 1 でないウェイトの頂点を持つジオメトリ */
export function createWeightedGeometry(offset: number): BufferGeometry {
  const geometry = new BufferGeometry()
  const set = (name: string, values: number[], itemSize: number) =>
    geometry.setAttribute(
      name,
      new BufferAttribute(new Float32Array(values), itemSize),
    )
  // prettier-ignore
  set('position', [
    0.1, 0.1, 0,   0.3, 1.1, 0.1,   0.7, 1.3, 0.1,
    0.6, 1.2, 0,   0.5, 1.1, 0.2,   0.8, 1.2, -0.1,
  ].map((v) => v + offset), 3)
  // prettier-ignore
  set('normal', [
    0, 0, 1,   0, 1, 0,   1, 0, 0,
    0, 1, 0,   0, 0.6, 0.8,   0.8, 0, 0.6,
  ], 3)
  // prettier-ignore
  set('tangent', [
    1, 0, 0, 1,   1, 0, 0, -1,   0, 1, 0, 1,
    0, 0, 1, -1,   1, 0, 0, 1,   0, 1, 0, -1,
  ], 4)
  geometry.setAttribute(
    'skinIndex',
    // prettier-ignore
    new BufferAttribute(new Uint16Array([
      0, 0, 0, 0,   1, 0, 0, 0,   2, 0, 0, 0,
      1, 2, 0, 0,   0, 1, 2, 0,   2, 1, 0, 0,
    ]), 4),
  )
  // prettier-ignore
  set('skinWeight', [
    1, 0, 0, 0,   1, 0, 0, 0,   1, 0, 0, 0,
    0.5, 0.5, 0, 0,   0.2, 0.3, 0.5, 0,   0.6, 0.2, 0, 0,
  ], 4)
  return geometry
}
