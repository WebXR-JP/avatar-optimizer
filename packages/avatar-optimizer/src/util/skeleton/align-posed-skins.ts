/**
 * 保存時の姿勢が IBM の基準姿勢と食い違うスキンを、現在の姿勢が基準姿勢になるよう作り直す
 *
 * マイグレーションはボーンを作り直したあと、IBM を新しいボーンのワールド行列から計算する。
 * ジョイントごとに補正（boneWorld * IBM）が違うメッシュをそのまま渡すと、姿勢の分が IBM ごと
 * 消えて、頂点が基準姿勢へ戻ってしまう。
 */

import {
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  InterleavedBufferAttribute,
  Matrix4,
  Skeleton,
  SkinnedMesh,
} from 'three'
import {
  bakeJointMatrices,
  computeJointCompensations,
  isUniformCompensation,
} from '../mesh/joint-compensation'
import { shallowCloneGeometry } from './optimize-skeleton'

type GeometryAttribute = BufferAttribute | InterleavedBufferAttribute

/** 補正がジョイント間で食い違うスケルトンと、その作り直し後の情報 */
interface PosedSkeleton {
  /** 元のスケルトンの補正行列 */
  compensations: Array<Matrix4 | null>
  /** 作り直し後の全ジョイントに共通する補正行列（元の先頭ジョイントの値） */
  sharedCompensation: Matrix4
  /** 作り直したスケルトン */
  skeleton: Skeleton
}

const BASE_ATTRIBUTES = ['position', 'normal', 'tangent'] as const
const MORPH_ATTRIBUTES = ['position', 'normal'] as const

/** 焼き込みで書き換えてよい、独立した Float32 の属性を作る */
function toFloat32Attribute(source: GeometryAttribute): BufferAttribute {
  const { count, itemSize } = source
  const array = new Float32Array(count * itemSize)
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < itemSize; j++) {
      array[i * itemSize + j] = source.getComponent(i, j)
    }
  }
  return new Float32BufferAttribute(array, itemSize)
}

/** 食い違いのないスケルトンや、作り直せないスケルトンには null を返す */
function createPosedSkeleton(skeleton: Skeleton): PosedSkeleton | null {
  const compensations = computeJointCompensations(skeleton)
  if (isUniformCompensation(compensations)) return null
  const sharedCompensation = compensations.find((m) => m !== null)
  if (!sharedCompensation || sharedCompensation.determinant() === 0) return null
  return {
    compensations,
    sharedCompensation,
    skeleton: new Skeleton(
      skeleton.bones,
      skeleton.bones.map((bone) =>
        bone.matrixWorld.clone().invert().multiply(sharedCompensation),
      ),
    ),
  }
}

/** 焼き込み対象の属性だけを Float32 で複製し、行列を焼き込んだジオメトリを作る */
function bakeVertexData(
  source: BufferGeometry,
  jointMatrices: Array<Matrix4 | null>,
): BufferGeometry {
  const baked = new BufferGeometry()
  for (const name of BASE_ATTRIBUTES) {
    const attribute = source.attributes[name]
    if (attribute) baked.setAttribute(name, toFloat32Attribute(attribute))
  }
  baked.setAttribute('skinIndex', source.attributes.skinIndex)
  baked.setAttribute('skinWeight', source.attributes.skinWeight)
  baked.morphTargetsRelative = source.morphTargetsRelative
  for (const name of MORPH_ATTRIBUTES) {
    const morphs = source.morphAttributes[name]
    if (!morphs) continue
    // 複数のモーフが同じ属性を指す場合は、複製後も共有を保つ
    const copies = new Map(
      [...new Set(morphs)].map((morph) => [morph, toFloat32Attribute(morph)]),
    )
    baked.morphAttributes[name] = morphs.map((morph) => copies.get(morph)!)
  }
  bakeJointMatrices(baked, jointMatrices)
  return baked
}

/**
 * 補正がジョイント間で食い違うメッシュを、現在の姿勢を頂点へ焼き込んで補正を一様にする
 *
 * 描画結果は変わらない。全ジョイントの補正は元の先頭ジョイントの値に揃い、
 * bindMatrix は変えないため、IBM に焼き込まれたノードの置き場所はそのまま残る。
 * 補正が一様なメッシュには何もしない。
 *
 * 元の属性は変更せず、新しいジオメトリとスケルトンをメッシュに割り当てる。
 * 同じ頂点データとスキンを使うプリミティブ同士では、焼き込み後も属性を共有する。
 *
 * @param skinnedMeshes - 対象のメッシュ（geometry と skeleton を差し替える）
 */
export function alignPosedSkins(skinnedMeshes: SkinnedMesh[]): void {
  const ids = new Map<object, number>()
  const getId = (object: object | undefined): number => {
    if (!object) return -1
    const id = ids.get(object) ?? ids.size
    ids.set(object, id)
    return id
  }
  const posedSkeletons = new Map<Skeleton, PosedSkeleton | null>()
  const bakedVertexData = new Map<string, BufferGeometry>()
  const alignedGeometries = new Map<string, BufferGeometry>()
  const replacedGeometries = new Set<BufferGeometry>()

  for (const mesh of skinnedMeshes) {
    const { geometry, skeleton, bindMatrix } = mesh
    const { attributes, morphAttributes } = geometry
    if (!skeleton || !attributes.position) continue
    if (!attributes.skinIndex || !attributes.skinWeight) continue

    let posed = posedSkeletons.get(skeleton)
    if (posed === undefined) {
      posed = createPosedSkeleton(skeleton)
      posedSkeletons.set(skeleton, posed)
    }
    if (!posed) continue

    // 頂点データ・スキン・bindMatrix がすべて同じなら、焼き込み結果も同じになる
    const vertexDataKey = [
      getId(skeleton),
      ...bindMatrix.elements,
      ...[...BASE_ATTRIBUTES, 'skinIndex', 'skinWeight'].map((name) =>
        getId(attributes[name]),
      ),
      geometry.morphTargetsRelative,
      ...MORPH_ATTRIBUTES.map((name) =>
        (morphAttributes[name] ?? []).map(getId).join('/'),
      ),
    ].join(',')
    let baked = bakedVertexData.get(vertexDataKey)
    if (!baked) {
      // 焼き込み後のスキニングで掛かる「共通の補正 * bindMatrix」を先に打ち消しておく
      const placement = posed.sharedCompensation.clone().multiply(bindMatrix)
      const placementInverse = placement.invert()
      baked = bakeVertexData(
        geometry,
        posed.compensations.map(
          (m) => m && placementInverse.clone().multiply(m).multiply(bindMatrix),
        ),
      )
      bakedVertexData.set(vertexDataKey, baked)
    }

    const geometryKey = `${getId(geometry)}:${vertexDataKey}`
    let aligned = alignedGeometries.get(geometryKey)
    if (!aligned) {
      aligned = shallowCloneGeometry(geometry)
      for (const name of BASE_ATTRIBUTES) {
        const attribute = baked.attributes[name]
        if (attribute) aligned.setAttribute(name, attribute)
      }
      for (const name of MORPH_ATTRIBUTES) {
        const morphs = baked.morphAttributes[name]
        if (morphs) aligned.morphAttributes[name] = [...morphs]
      }
      // 頂点が動いたので、次に使うときに計算し直させる
      aligned.boundingBox = null
      aligned.boundingSphere = null
      alignedGeometries.set(geometryKey, aligned)
    }

    replacedGeometries.add(geometry)
    mesh.geometry = aligned
    mesh.bind(posed.skeleton, bindMatrix.clone())
  }

  // 差し替え前のジオメトリとスケルトンの GPU リソースを解放する
  // （他のメッシュがまだ使っていても、次の描画で作り直される）
  replacedGeometries.forEach((geometry) => geometry.dispose())
  posedSkeletons.forEach((posed, skeleton) => {
    if (posed && !skinnedMeshes.some((mesh) => mesh.skeleton === skeleton)) {
      skeleton.dispose()
    }
  })
}
