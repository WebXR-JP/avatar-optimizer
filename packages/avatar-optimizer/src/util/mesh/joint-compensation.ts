/**
 * スキンの基準姿勢（IBM）と現在の姿勢のずれを求め、頂点へ焼き込むユーティリティ
 *
 * 補正行列 = boneWorld * IBM。IBM にノードの移動が焼き込まれているだけなら全ジョイントで
 * 同じ値になり、保存時の姿勢が基準姿勢と違うボーン（曲げた親指など）があると、
 * そのジョイントだけ値が変わる。
 */

import { BufferGeometry, Matrix3, Matrix4, type Skeleton, Vector3 } from 'three'

const EPSILON = 1e-6

/** 2つの行列が許容誤差内で等しいか */
export function matrixNearlyEquals(a: Matrix4, b: Matrix4): boolean {
  for (let i = 0; i < 16; i++) {
    if (Math.abs(a.elements[i] - b.elements[i]) > EPSILON) return false
  }
  return true
}

/**
 * ジョイントごとの補正行列（boneWorld * IBM）を求める
 *
 * @param skeleton - 対象のスケルトン（ボーンのワールド行列は最新化される）
 * @returns ジョイントごとの補正行列（IBMが無いジョイントは null）
 */
export function computeJointCompensations(
  skeleton: Skeleton,
): Array<Matrix4 | null> {
  return skeleton.bones.map((bone, i) => {
    const boneInverse = skeleton.boneInverses[i]
    if (!boneInverse) return null
    // 祖先を含めてワールド行列を最新化する
    // （updateMatrixWorld(true)は子方向のみで祖先を再計算しない）
    bone.updateWorldMatrix(true, false)
    return bone.matrixWorld.clone().multiply(boneInverse)
  })
}

/** 補正行列が全ジョイントで一致するか（IBMが無いジョイントは無視する） */
export function isUniformCompensation(
  jointCompensations: Array<Matrix4 | null>,
): boolean {
  const first = jointCompensations.find((m) => m !== null)
  return (
    !first ||
    jointCompensations.every((m) => m === null || matrixNearlyEquals(first, m))
  )
}

/**
 * ジョイントごとの行列をウェイトで混ぜ、頂点とモーフターゲットへ焼き込む
 *
 * 頂点ごとに Σ weight_i * jointMatrix_i を求めて position / normal / tangent に適用する。
 * jointMatrix に補正行列を渡すと、現在の姿勢でのスキニング結果を焼き込める。
 *
 * skinIndex は行列を作ったスケルトンのインデックスである必要がある。
 *
 * @param geometry - 対象のジオメトリ（属性の配列を直接書き換える）
 * @param jointMatrices - ジョイントごとの行列（null のジョイントは無視する）
 */
export function bakeJointMatrices(
  geometry: BufferGeometry,
  jointMatrices: Array<Matrix4 | null>,
): void {
  const { position, normal, tangent, skinIndex, skinWeight } =
    geometry.attributes
  // 同じ属性が複数のモーフから参照されていても、焼き込みは1回だけにする
  const morphPositions = new Set(geometry.morphAttributes.position)
  const morphNormals = new Set(geometry.morphAttributes.normal)
  const blended = new Matrix4()
  const linear = new Matrix3()
  const vector = new Vector3()

  for (let i = 0; i < position.count; i++) {
    blended.elements.fill(0)
    let totalWeight = 0
    for (let j = 0; j < skinIndex.itemSize; j++) {
      const weight = skinWeight.getComponent(i, j)
      const jointMatrix = jointMatrices[skinIndex.getComponent(i, j)]
      // NaN のウェイトも 0 と同じく無視する（position に NaN を広げない）
      if (!weight || !jointMatrix) continue
      totalWeight += weight
      for (let k = 0; k < 16; k++) {
        blended.elements[k] += weight * jointMatrix.elements[k]
      }
    }
    // どのジョイントにも付いていない頂点には、焼き込む姿勢がない
    if (totalWeight === 0) continue
    // ウェイトは焼き込み後のスキニングでもう一度掛かるため、合計が1でない分は割り戻す
    blended.multiplyScalar(1 / totalWeight)
    linear.setFromMatrix4(blended)

    vector.fromBufferAttribute(position, i).applyMatrix4(blended)
    position.setXYZ(i, vector.x, vector.y, vector.z)
    for (const morph of morphPositions) {
      vector.fromBufferAttribute(morph, i)
      // 相対モーフは差分なので平行移動を掛けない
      if (geometry.morphTargetsRelative) vector.applyMatrix3(linear)
      else vector.applyMatrix4(blended)
      morph.setXYZ(i, vector.x, vector.y, vector.z)
    }

    // 法線も逆転置ではなくスキン行列をそのまま掛ける（three.jsのスキニングと同じ計算）
    let normalScale = 1
    if (normal) {
      vector.fromBufferAttribute(normal, i).applyMatrix3(linear)
      normalScale = 1 / (vector.length() || 1)
      vector.multiplyScalar(normalScale)
      normal.setXYZ(i, vector.x, vector.y, vector.z)
    }
    for (const morph of morphNormals) {
      // 基準の法線と同じ倍率を掛け、足し合わせた後の向きを保つ
      vector
        .fromBufferAttribute(morph, i)
        .applyMatrix3(linear)
        .multiplyScalar(normalScale)
      morph.setXYZ(i, vector.x, vector.y, vector.z)
    }
    if (tangent) {
      vector.fromBufferAttribute(tangent, i).transformDirection(blended)
      tangent.setXYZ(i, vector.x, vector.y, vector.z)
    }
  }
}
