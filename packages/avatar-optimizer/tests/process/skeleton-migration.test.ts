import {
  Bone,
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Mesh,
  Object3D,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  Vector3,
} from 'three'
import { describe, expect, it } from 'vitest'
import {
  collectNonBoneChildWorldMatrices,
  compensateNonBoneChildren,
  findRootBone,
  migrateSkeletonVRM0ToVRM1,
  rebuildBoneTransforms,
  recordBoneWorldPositions,
  rotateBonePositions,
} from '../../src/util/skeleton'
import {
  computeSkinnedVertices,
  createPosedSkeleton,
  createWeightedGeometry,
} from './helpers/posed-skin'

/**
 * 簡単なSkinnedMeshを作成するヘルパー
 */
function createSimpleSkinnedMesh(): {
  mesh: SkinnedMesh
  skeleton: Skeleton
  rootBone: Bone
} {
  // ジオメトリ作成（三角形1つ）
  const geometry = new BufferGeometry()
  const positions = new Float32Array([
    1,
    0,
    0, // vertex 0: X軸正方向
    0,
    1,
    0, // vertex 1: Y軸正方向
    0,
    0,
    1, // vertex 2: Z軸正方向
  ])
  geometry.setAttribute('position', new BufferAttribute(positions, 3))

  // スキンウェイトとインデックス
  const skinWeights = new Float32Array([
    1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
  ])
  const skinIndices = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  geometry.setAttribute('skinWeight', new BufferAttribute(skinWeights, 4))
  geometry.setAttribute('skinIndex', new BufferAttribute(skinIndices, 4))

  // ボーン階層を作成
  const rootBone = new Bone()
  rootBone.name = 'root'
  rootBone.position.set(0, 0, 0)

  const childBone = new Bone()
  childBone.name = 'child'
  childBone.position.set(0, 1, 0) // ルートから上に1
  rootBone.add(childBone)

  const bones = [rootBone, childBone]
  const skeleton = new Skeleton(bones)

  // SkinnedMesh作成
  const mesh = new SkinnedMesh(geometry)
  mesh.add(rootBone)
  mesh.bind(skeleton)

  return { mesh, skeleton, rootBone }
}

describe('skeleton-migration', () => {
  describe('recordBoneWorldPositions', () => {
    it('should record world positions for all bones', () => {
      const { skeleton, rootBone } = createSimpleSkinnedMesh()

      // ワールド行列を更新
      rootBone.updateMatrixWorld(true)

      const positions = recordBoneWorldPositions(skeleton)

      expect(positions.size).toBe(2)

      // ルートボーンは原点
      const rootPos = positions.get(skeleton.bones[0])
      expect(rootPos).toBeDefined()
      expect(rootPos!.x).toBeCloseTo(0)
      expect(rootPos!.y).toBeCloseTo(0)
      expect(rootPos!.z).toBeCloseTo(0)

      // 子ボーンはY=1
      const childPos = positions.get(skeleton.bones[1])
      expect(childPos).toBeDefined()
      expect(childPos!.x).toBeCloseTo(0)
      expect(childPos!.y).toBeCloseTo(1)
      expect(childPos!.z).toBeCloseTo(0)
    })
  })

  describe('rotateBonePositions', () => {
    it('should rotate bone positions by 180 degrees around Y axis', () => {
      const bone1 = new Bone()
      const bone2 = new Bone()

      const positions = new Map<Bone, Vector3>()
      positions.set(bone1, new Vector3(1, 0, 0))
      positions.set(bone2, new Vector3(0, 0, 1))

      const rotated = rotateBonePositions(positions)

      // (1, 0, 0) -> (-1, 0, 0)
      const rotatedPos1 = rotated.get(bone1)
      expect(rotatedPos1).toBeDefined()
      expect(rotatedPos1!.x).toBeCloseTo(-1)
      expect(rotatedPos1!.y).toBeCloseTo(0)
      expect(rotatedPos1!.z).toBeCloseTo(0)

      // (0, 0, 1) -> (0, 0, -1)
      const rotatedPos2 = rotated.get(bone2)
      expect(rotatedPos2).toBeDefined()
      expect(rotatedPos2!.x).toBeCloseTo(0)
      expect(rotatedPos2!.y).toBeCloseTo(0)
      expect(rotatedPos2!.z).toBeCloseTo(-1)
    })
  })

  describe('findRootBone', () => {
    it('should find the root bone in a skeleton', () => {
      const { skeleton, rootBone } = createSimpleSkinnedMesh()

      const found = findRootBone(skeleton)

      expect(found).toBe(rootBone)
      expect(found?.name).toBe('root')
    })

    it('should return first bone if no clear root', () => {
      const bone1 = new Bone()
      const bone2 = new Bone()
      const skeleton = new Skeleton([bone1, bone2])

      const found = findRootBone(skeleton)

      // 両方ともルート（親がBoneでない）なので最初のものが返る
      expect(found).toBe(bone1)
    })
  })

  describe('rebuildBoneTransforms', () => {
    it('should rebuild bone positions and reset rotation to identity for humanoid bones', () => {
      const rootBone = new Bone()
      rootBone.name = 'root'
      rootBone.position.set(1, 0, 0)
      rootBone.rotation.set(0, Math.PI / 4, 0) // Y軸45度回転

      const childBone = new Bone()
      childBone.name = 'child'
      childBone.position.set(0, 1, 0)
      childBone.rotation.set(Math.PI / 6, 0, 0) // X軸30度回転
      rootBone.add(childBone)

      rootBone.updateMatrixWorld(true)

      // 新しい位置を設定（Y軸180度回転後）
      const rotatedPositions = new Map<Bone, Vector3>()
      rotatedPositions.set(rootBone, new Vector3(-1, 0, 0))
      rotatedPositions.set(childBone, new Vector3(-1, 1, 0))

      // 再構築（humanoidBonesを渡さない場合、全てのボーンがhumanoidとして扱われる）
      rebuildBoneTransforms(rootBone, rotatedPositions)

      // 位置が更新されている
      expect(rootBone.position.x).toBeCloseTo(-1)
      expect(rootBone.position.y).toBeCloseTo(0)
      expect(rootBone.position.z).toBeCloseTo(0)

      // VRM1.0仕様: 回転はidentityにリセットされている
      expect(rootBone.rotation.x).toBeCloseTo(0)
      expect(rootBone.rotation.y).toBeCloseTo(0)
      expect(rootBone.rotation.z).toBeCloseTo(0)

      expect(childBone.rotation.x).toBeCloseTo(0)
      expect(childBone.rotation.y).toBeCloseTo(0)
      expect(childBone.rotation.z).toBeCloseTo(0)

      // 子ボーンの位置も正しく計算されている
      // ワールド位置が(-1, 1, 0)、親が(-1, 0, 0)なので、ローカル位置は(0, 1, 0)
      expect(childBone.position.x).toBeCloseTo(0)
      expect(childBone.position.y).toBeCloseTo(1)
      expect(childBone.position.z).toBeCloseTo(0)
    })

    it('should preserve rotation for non-humanoid bones', () => {
      const rootBone = new Bone()
      rootBone.name = 'hips' // Humanoid bone
      rootBone.position.set(0, 1, 0)

      const hairBone = new Bone()
      hairBone.name = 'hair' // Non-humanoid bone
      hairBone.position.set(0, 0.1, 0)
      hairBone.rotation.set(Math.PI / 6, 0, 0) // X軸30度回転
      rootBone.add(hairBone)

      rootBone.updateMatrixWorld(true)

      // 位置を記録
      const rotatedPositions = new Map<Bone, Vector3>()
      rotatedPositions.set(rootBone, new Vector3(0, 1, 0))
      rotatedPositions.set(hairBone, new Vector3(0, 1.1, 0))

      // Humanoid boneのセット（hipsのみ）
      const humanoidBones = new Set<Bone>([rootBone])

      // 再構築
      rebuildBoneTransforms(rootBone, rotatedPositions, humanoidBones)

      // Humanoid bone (hips) は回転がidentity
      expect(rootBone.rotation.x).toBeCloseTo(0)
      expect(rootBone.rotation.y).toBeCloseTo(0)
      expect(rootBone.rotation.z).toBeCloseTo(0)

      // Non-humanoid bone (hair) は回転を保持（Y軸180度回転で調整される）
      // 元の回転がX軸30度、Y軸180度回転後もX軸30度を維持
      // ただしY軸180度回転の影響で、回転の表現が変わる可能性がある
      // 重要なのはワールド座標が正しいこと
      hairBone.updateMatrixWorld(true)
      const hairWorldPos = new Vector3()
      hairBone.getWorldPosition(hairWorldPos)
      expect(hairWorldPos.y).toBeCloseTo(1.1, 4)
    })
  })

  describe('migrateSkeletonVRM0ToVRM1', () => {
    it('should correctly rotate bone world positions by 180 degrees around Y axis', () => {
      // 複雑なボーン階層を作成（VRMの髪の毛のような分岐構造）
      // Root -> Spine -> Head -> Hair1 -> Hair1_end
      //                       -> Hair2 -> Hair2_end
      const rootBone = new Bone()
      rootBone.name = 'root'
      rootBone.position.set(0, 0, 0)

      const spineBone = new Bone()
      spineBone.name = 'spine'
      spineBone.position.set(0, 1, 0) // 上方向
      rootBone.add(spineBone)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0) // さらに上方向
      spineBone.add(headBone)

      // 髪の毛1（斜め前方）
      const hair1Bone = new Bone()
      hair1Bone.name = 'hair1'
      hair1Bone.position.set(0.2, 0.1, 0.3) // 前方斜め
      headBone.add(hair1Bone)

      const hair1EndBone = new Bone()
      hair1EndBone.name = 'hair1_end'
      hair1EndBone.position.set(0.1, -0.2, 0.15) // 下方に垂れる
      hair1Bone.add(hair1EndBone)

      // 髪の毛2（斜め後方）
      const hair2Bone = new Bone()
      hair2Bone.name = 'hair2'
      hair2Bone.position.set(-0.1, 0.05, -0.25) // 後方斜め
      headBone.add(hair2Bone)

      const hair2EndBone = new Bone()
      hair2EndBone.name = 'hair2_end'
      hair2EndBone.position.set(-0.05, -0.15, -0.1) // 下方に垂れる
      hair2Bone.add(hair2EndBone)

      const bones = [
        rootBone,
        spineBone,
        headBone,
        hair1Bone,
        hair1EndBone,
        hair2Bone,
        hair2EndBone,
      ]
      const skeleton = new Skeleton(bones)

      // ジオメトリ作成
      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前のワールド座標を記録
      rootBone.updateMatrixWorld(true)
      const beforePositions = new Map<string, Vector3>()
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        beforePositions.set(bone.name, worldPos.clone())
      }

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // マイグレーション後のワールド座標を確認
      rootBone.updateMatrixWorld(true)
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        const beforePos = beforePositions.get(bone.name)!

        // Y軸180度回転後の期待値：X -> -X, Z -> -Z, Y -> Y
        expect(worldPos.x).toBeCloseTo(
          -beforePos.x,
          5,
          `${bone.name} X座標が正しく回転されていない`,
        )
        expect(worldPos.y).toBeCloseTo(
          beforePos.y,
          5,
          `${bone.name} Y座標が変わってしまっている`,
        )
        expect(worldPos.z).toBeCloseTo(
          -beforePos.z,
          5,
          `${bone.name} Z座標が正しく回転されていない`,
        )
      }
    })

    it('should correctly rotate bones with initial rotation', () => {
      // 回転を持つボーン階層（VRMの髪の毛で起こりうる）
      const rootBone = new Bone()
      rootBone.name = 'root'
      rootBone.position.set(0, 0, 0)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 1.5, 0)
      rootBone.add(headBone)

      // Y軸周りに45度回転している髪の毛
      const hairBone = new Bone()
      hairBone.name = 'hair'
      hairBone.position.set(0.3, 0, 0.3)
      hairBone.rotation.set(0, Math.PI / 4, 0) // Y軸45度回転
      headBone.add(hairBone)

      // 髪の毛の先端（ローカルZ方向に伸びる）
      const hairEndBone = new Bone()
      hairEndBone.name = 'hair_end'
      hairEndBone.position.set(0, -0.2, 0.1)
      hairBone.add(hairEndBone)

      const bones = [rootBone, headBone, hairBone, hairEndBone]
      const skeleton = new Skeleton(bones)

      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前のワールド座標を記録
      rootBone.updateMatrixWorld(true)
      const beforePositions = new Map<string, Vector3>()
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        beforePositions.set(bone.name, worldPos.clone())
      }

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // マイグレーション後のワールド座標を確認
      rootBone.updateMatrixWorld(true)
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        const beforePos = beforePositions.get(bone.name)!

        // Y軸180度回転後の期待値
        expect(worldPos.x).toBeCloseTo(
          -beforePos.x,
          5,
          `${bone.name} X座標が正しく回転されていない`,
        )
        expect(worldPos.y).toBeCloseTo(
          beforePos.y,
          5,
          `${bone.name} Y座標が変わってしまっている`,
        )
        expect(worldPos.z).toBeCloseTo(
          -beforePos.z,
          5,
          `${bone.name} Z座標が正しく回転されていない`,
        )
      }
    })

    it('should migrate skeleton from VRM0.x to VRM1.0 format', () => {
      const { mesh, skeleton } = createSimpleSkinnedMesh()

      // ルートノードを作成してメッシュを追加
      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)

      expect(result.isOk()).toBe(true)

      // 頂点が回転されている
      const positionAttr = mesh.geometry.getAttribute('position')
      // (1, 0, 0) -> (-1, 0, 0)
      expect(positionAttr.getX(0)).toBeCloseTo(-1)
      expect(positionAttr.getZ(0)).toBeCloseTo(0)

      // (0, 0, 1) -> (0, 0, -1)
      expect(positionAttr.getX(2)).toBeCloseTo(0)
      expect(positionAttr.getZ(2)).toBeCloseTo(-1)

      // boneInversesが再計算されている
      expect(skeleton.boneInverses.length).toBe(2)
    })

    it('should keep boneMatrices sized to the bone count (WebGPU skinning)', () => {
      // WebGPURenderer の SkinningNode は bones.length 個の mat4 の
      // uniform バッファを確保し、boneMatrices をそのまま書き込む。
      // computeBoneTexture() で正方形テクスチャ用にパディングされると
      // 書き込みが溢れて検証エラーになり、スキニングが更新されない
      const { mesh, skeleton } = createSimpleSkinnedMesh()
      const rootNode = new Object3D()
      rootNode.add(mesh)

      const result = migrateSkeletonVRM0ToVRM1(rootNode)

      expect(result.isOk()).toBe(true)
      expect(skeleton.boneMatrices.length).toBe(skeleton.bones.length * 16)
      expect(skeleton.boneTexture).toBeNull()
    })

    it('should return error when no SkinnedMesh found', () => {
      const rootNode = new Object3D()

      const result = migrateSkeletonVRM0ToVRM1(rootNode)

      expect(result.isErr()).toBe(true)
      if (result.isErr()) {
        expect(result.error.type).toBe('ASSET_ERROR')
        expect(result.error.message).toContain('SkinnedMesh')
      }
    })

    it('should handle multiple SkinnedMeshes sharing the same skeleton', () => {
      // 共有スケルトンを作成
      const rootBone = new Bone()
      rootBone.position.set(0, 0, 0)
      const skeleton = new Skeleton([rootBone])

      // 2つのSkinnedMeshを作成
      const geometry1 = new BufferGeometry()
      geometry1.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), 3),
      )
      geometry1.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry1.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const geometry2 = new BufferGeometry()
      geometry2.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([2, 0, 0, 0, 2, 0, 0, 0, 2]), 3),
      )
      geometry2.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry2.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh1 = new SkinnedMesh(geometry1)
      mesh1.add(rootBone)
      mesh1.bind(skeleton)

      const mesh2 = new SkinnedMesh(geometry2)
      mesh2.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh1)
      rootNode.add(mesh2)

      const result = migrateSkeletonVRM0ToVRM1(rootNode)

      expect(result.isOk()).toBe(true)

      // 両方のメッシュの頂点が回転されている
      const pos1 = mesh1.geometry.getAttribute('position')
      // mesh1: (1, 0, 0) -> (-1, 0, 0)
      expect(pos1.getX(0)).toBeCloseTo(-1)
      expect(pos1.getZ(0)).toBeCloseTo(0)

      const pos2 = mesh2.geometry.getAttribute('position')
      // mesh2: (2, 0, 0) -> (-2, 0, 0)
      expect(pos2.getX(0)).toBeCloseTo(-2)
      expect(pos2.getZ(0)).toBeCloseTo(0)
    })

    it('should set humanoid bone quaternion to identity', () => {
      // Humanoid Bone: hips, spine, head
      // Non-humanoid Bone: hair
      const hipsBone = new Bone()
      hipsBone.name = 'hips'
      hipsBone.position.set(0, 1, 0)
      hipsBone.rotation.set(0.1, 0.2, 0.3) // 初期回転あり

      const spineBone = new Bone()
      spineBone.name = 'spine'
      spineBone.position.set(0, 0.3, 0)
      spineBone.rotation.set(0.05, 0.1, 0) // 初期回転あり
      hipsBone.add(spineBone)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.4, 0)
      headBone.rotation.set(0, 0, 0.1) // 初期回転あり
      spineBone.add(headBone)

      // 髪の毛（非Humanoid）
      const hairBone = new Bone()
      hairBone.name = 'hair'
      hairBone.position.set(0, 0.1, -0.1)
      hairBone.rotation.set(0.3, 0, 0) // X軸回転
      headBone.add(hairBone)

      const bones = [hipsBone, spineBone, headBone, hairBone]
      const skeleton = new Skeleton(bones)

      // ジオメトリ作成
      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(hipsBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // Humanoid Boneのセットを作成
      const humanoidBones = new Set<Bone>([hipsBone, spineBone, headBone])

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode, { humanoidBones })
      expect(result.isOk()).toBe(true)

      // Humanoid Boneの回転がidentityになっていることを確認
      const identityTolerance = 1e-6

      // hips
      expect(hipsBone.quaternion.x).toBeCloseTo(0, 5)
      expect(hipsBone.quaternion.y).toBeCloseTo(0, 5)
      expect(hipsBone.quaternion.z).toBeCloseTo(0, 5)
      expect(hipsBone.quaternion.w).toBeCloseTo(1, 5)

      // spine
      expect(spineBone.quaternion.x).toBeCloseTo(0, 5)
      expect(spineBone.quaternion.y).toBeCloseTo(0, 5)
      expect(spineBone.quaternion.z).toBeCloseTo(0, 5)
      expect(spineBone.quaternion.w).toBeCloseTo(1, 5)

      // head
      expect(headBone.quaternion.x).toBeCloseTo(0, 5)
      expect(headBone.quaternion.y).toBeCloseTo(0, 5)
      expect(headBone.quaternion.z).toBeCloseTo(0, 5)
      expect(headBone.quaternion.w).toBeCloseTo(1, 5)

      // 非Humanoid Bone（hair）は回転を保持（ただし座標系変換で調整される）
      // quaternionがidentityではないことを確認
      const hairQuatLengthSq =
        hairBone.quaternion.x ** 2 +
        hairBone.quaternion.y ** 2 +
        hairBone.quaternion.z ** 2
      // x, y, zのいずれかが0でなければ回転がある
      expect(hairQuatLengthSq).toBeGreaterThan(identityTolerance)
    })

    it('should preserve world positions for non-humanoid bones with rotation', () => {
      // Humanoid Bone: hips, head
      // Non-humanoid Bone: hair（回転あり）
      const hipsBone = new Bone()
      hipsBone.name = 'hips'
      hipsBone.position.set(0, 1, 0)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0)
      hipsBone.add(headBone)

      // 髪の毛（非Humanoid、X軸周りに30度回転）
      const hairBone = new Bone()
      hairBone.name = 'hair'
      hairBone.position.set(0, 0.1, -0.1)
      hairBone.rotation.set(Math.PI / 6, 0, 0)
      headBone.add(hairBone)

      // 髪の先端
      const hairEndBone = new Bone()
      hairEndBone.name = 'hair_end'
      hairEndBone.position.set(0, -0.15, 0)
      hairBone.add(hairEndBone)

      const bones = [hipsBone, headBone, hairBone, hairEndBone]
      const skeleton = new Skeleton(bones)

      // ジオメトリ作成
      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(hipsBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前のワールド座標を記録
      hipsBone.updateMatrixWorld(true)
      const beforePositions = new Map<string, Vector3>()
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        beforePositions.set(bone.name, worldPos.clone())
      }

      // Humanoid Boneのセットを作成
      const humanoidBones = new Set<Bone>([hipsBone, headBone])

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode, { humanoidBones })
      expect(result.isOk()).toBe(true)

      // マイグレーション後のワールド座標を確認
      hipsBone.updateMatrixWorld(true)
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        const beforePos = beforePositions.get(bone.name)!

        // Y軸180度回転後の期待値：X -> -X, Z -> -Z, Y -> Y
        expect(worldPos.x).toBeCloseTo(
          -beforePos.x,
          4,
          `${bone.name} X座標が正しく回転されていない`,
        )
        expect(worldPos.y).toBeCloseTo(
          beforePos.y,
          4,
          `${bone.name} Y座標が変わってしまっている`,
        )
        expect(worldPos.z).toBeCloseTo(
          -beforePos.z,
          4,
          `${bone.name} Z座標が正しく回転されていない`,
        )
      }

      // 非Humanoid Boneが回転を保持していることを確認
      const hairQuatLengthSq =
        hairBone.quaternion.x ** 2 +
        hairBone.quaternion.y ** 2 +
        hairBone.quaternion.z ** 2
      expect(hairQuatLengthSq).toBeGreaterThan(1e-6)
    })
  })

  describe('SkinnedMesh position rotation', () => {
    it('should rotate SkinnedMesh position by Y-180 degrees', () => {
      // UniVRM等で書き出されたVRM0では、剣や装飾品が非ゼロpositionのSkinnedMeshとして
      // エクスポートされる。position も Y軸180度回転される必要がある。
      const rootBone = new Bone()
      rootBone.name = 'hips'
      rootBone.position.set(0, 1, 0)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0)
      rootBone.add(headBone)

      const bones = [rootBone, headBone]
      const skeleton = new Skeleton(bones)

      // Body（position = 0,0,0）
      const bodyGeometry = new BufferGeometry()
      bodyGeometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      bodyGeometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      bodyGeometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      const bodyMesh = new SkinnedMesh(bodyGeometry)
      bodyMesh.add(rootBone)
      bodyMesh.bind(skeleton)

      // Blade（position = [-0.065, 1.216, 0.132]）— orangeアバターと同等
      const bladeGeometry = new BufferGeometry()
      bladeGeometry.setAttribute(
        'position',
        new BufferAttribute(
          new Float32Array([0.1, 0, 0, -0.1, 0, 0, 0, 0.5, 0]),
          3,
        ),
      )
      bladeGeometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      bladeGeometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      const bladeMesh = new SkinnedMesh(bladeGeometry)
      bladeMesh.name = 'Blade'
      bladeMesh.position.set(-0.065, 1.216, 0.132)
      bladeMesh.updateMatrix()
      bladeMesh.updateMatrixWorld(true)
      bladeMesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(bodyMesh)
      rootNode.add(bladeMesh)

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // Blade の position が Y軸180度回転されている
      expect(bladeMesh.position.x).toBeCloseTo(0.065, 4)
      expect(bladeMesh.position.y).toBeCloseTo(1.216, 4)
      expect(bladeMesh.position.z).toBeCloseTo(-0.132, 4)

      // Body の position は 0 のまま
      expect(bodyMesh.position.x).toBeCloseTo(0)
      expect(bodyMesh.position.y).toBeCloseTo(0)
      expect(bodyMesh.position.z).toBeCloseTo(0)

      // bindMatrix が更新されている
      const bladeBindPos = new Vector3()
      bladeBindPos.setFromMatrixPosition(bladeMesh.bindMatrix)
      expect(bladeBindPos.x).toBeCloseTo(0.065, 4)
      expect(bladeBindPos.y).toBeCloseTo(1.216, 4)
      expect(bladeBindPos.z).toBeCloseTo(-0.132, 4)
    })

    it('should correctly position SkinnedMesh vertices after migration with non-zero position', () => {
      // ボーンを子に持つ非ゼロ位置の SkinnedMesh でも、スキニング後の
      // ワールド位置が Y軸180度回転した位置になることを確認
      const rootBone = new Bone()
      rootBone.name = 'root'
      rootBone.position.set(0, 0, 0)

      const skeleton = new Skeleton([rootBone])

      const geometry = new BufferGeometry()
      // 頂点 (0.1, 0, 0.2) — メッシュローカル空間
      geometry.setAttribute(
        'position',
        new BufferAttribute(
          new Float32Array([0.1, 0, 0.2, 0, 0, 0, 0, 0, 0]),
          3,
        ),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(
          new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
          4,
        ),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.name = 'Antenna'
      mesh.position.set(0.1, 1.7, 0.13)
      mesh.add(rootBone)
      mesh.updateMatrix()
      mesh.updateMatrixWorld(true)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      const skinnedWorldOfVertex0 = () => {
        rootNode.updateMatrixWorld(true)
        mesh.skeleton.update()
        const v = new Vector3().fromBufferAttribute(
          mesh.geometry.getAttribute('position'),
          0,
        )
        mesh.applyBoneTransform(0, v)
        return v.applyMatrix4(mesh.matrixWorld)
      }
      const before = skinnedWorldOfVertex0()

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      const after = skinnedWorldOfVertex0()
      expect(after.x).toBeCloseTo(-before.x, 4)
      expect(after.y).toBeCloseTo(before.y, 4)
      expect(after.z).toBeCloseTo(-before.z, 4)
    })

    /**
     * GLTFLoader と同じ形（bindMatrix = identity、ノードの位置を IBM に焼き込む）で
     * 位置付きノードの下に SkinnedMesh を作り、スキニング後のワールド座標を返す関数を添える
     */
    function createBakedSkinnedMesh(options: {
      meshPosition: Vector3
      parentPosition?: Vector3
    }): {
      rootNode: Object3D
      mesh: SkinnedMesh
      skinnedWorldPositions: () => Vector3[]
    } {
      const rootNode = new Object3D()
      const hips = new Bone()
      hips.name = 'hips'
      hips.position.set(0, 0.4, 0)
      const head = new Bone()
      head.name = 'head'
      head.position.set(0, 0.3, 0.05)
      hips.add(head)
      rootNode.add(hips)

      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(
          new Float32Array([0.1, 0, 0.2, -0.1, 0.05, 0, 0, 0.1, -0.15]),
          3,
        ),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(
          new Float32Array([1, 0, 0, 0, 0.5, 0.5, 0, 0, 0, 1, 0, 0]),
          4,
        ),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(
          new Float32Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0]),
          4,
        ),
      )
      const mesh = new SkinnedMesh(geometry)
      mesh.position.copy(options.meshPosition)

      if (options.parentPosition) {
        // 複数マテリアルのメッシュ: 位置は親の Group に付き、子のメッシュ自身は原点
        const group = new Object3D()
        group.position.copy(options.parentPosition)
        group.add(mesh)
        rootNode.add(group)
      } else {
        rootNode.add(mesh)
      }
      rootNode.updateMatrixWorld(true)

      const bones = [hips, head]
      const boneInverses = bones.map((bone) =>
        bone.matrixWorld.clone().invert().multiply(mesh.matrixWorld),
      )
      mesh.bind(new Skeleton(bones, boneInverses), new Matrix4())

      const skinnedWorldPositions = () => {
        rootNode.updateMatrixWorld(true)
        mesh.skeleton.update()
        const pos = mesh.geometry.getAttribute('position')
        const out: Vector3[] = []
        for (let i = 0; i < pos.count; i++) {
          const v = new Vector3().fromBufferAttribute(pos, i)
          mesh.applyBoneTransform(i, v)
          out.push(v.applyMatrix4(mesh.matrixWorld))
        }
        return out
      }

      return { rootNode, mesh, skinnedWorldPositions }
    }

    it.each([
      {
        name: '位置が親の Group に付いている（複数マテリアルのメッシュ）',
        meshPosition: new Vector3(0, 0, 0),
        parentPosition: new Vector3(-0.047, 0.627, -0.13),
      },
      {
        name: 'メッシュ自身の位置が y だけずれている',
        meshPosition: new Vector3(0, 0.6, 0),
      },
      {
        name: 'メッシュ自身の位置が x/z にもずれている',
        meshPosition: new Vector3(-0.065, 1.216, 0.132),
      },
    ])(
      'IBM に焼き込まれたノードの位置を保つ: $name',
      ({ meshPosition, parentPosition }) => {
        const { rootNode, skinnedWorldPositions } = createBakedSkinnedMesh({
          meshPosition,
          parentPosition,
        })
        const rotationY180 = new Matrix4().makeRotationY(Math.PI)
        const expected = skinnedWorldPositions().map((v) =>
          v.applyMatrix4(rotationY180),
        )

        const result = migrateSkeletonVRM0ToVRM1(rootNode)
        expect(result.isOk()).toBe(true)

        const actual = skinnedWorldPositions()
        actual.forEach((v, i) => {
          expect(v.x).toBeCloseTo(expected[i].x, 5)
          expect(v.y).toBeCloseTo(expected[i].y, 5)
          expect(v.z).toBeCloseTo(expected[i].z, 5)
        })
      },
    )

    it('ルートノードに変換があっても、正準空間のメッシュ（IBM = ボーンワールドの逆）は動かさない', () => {
      const { rootNode, mesh, skinnedWorldPositions } = createBakedSkinnedMesh({
        meshPosition: new Vector3(0, 0, 0),
      })
      // 統合済みメッシュと同じ形: IBM はボーンワールドの逆、bindMatrix は identity
      rootNode.position.set(1, 0, 2)
      rootNode.rotation.set(0, Math.PI / 4, 0)
      rootNode.updateMatrixWorld(true)
      mesh.skeleton.calculateInverses()
      const before = skinnedWorldPositions()

      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      expect(mesh.bindMatrix.equals(new Matrix4())).toBe(true)
      // 正準空間ではスキニング後の位置は頂点そのものなので、頂点の回転だけが効く
      const rotationY180 = new Matrix4().makeRotationY(Math.PI)
      const actual = skinnedWorldPositions()
      actual.forEach((v, i) => {
        const expected = before[i].clone().applyMatrix4(rotationY180)
        expect(v.x).toBeCloseTo(expected.x, 5)
        expect(v.y).toBeCloseTo(expected.y, 5)
        expect(v.z).toBeCloseTo(expected.z, 5)
      })
    })
  })

  describe('初期姿勢が IBM の基準姿勢と食い違うメッシュ', () => {
    /** 位置・法線のモーフを 2 つ持つ、顔に見立てたジオメトリ */
    const createFaceGeometry = (): BufferGeometry => {
      const geometry = createWeightedGeometry(0)
      const { count } = geometry.getAttribute('position')
      const delta = (seed: number) =>
        new BufferAttribute(
          Float32Array.from(
            { length: count * 3 },
            (_, i) => Math.sin(i * 1.7 + seed) * 0.1,
          ),
          3,
        )
      geometry.morphAttributes.position = [delta(0), delta(1)]
      geometry.morphAttributes.normal = [delta(2), delta(3)]
      geometry.morphTargetsRelative = true
      return geometry
    }
    const influences = [0.7, 0.4]

    /** 移行後の描画が、移行前の描画を Y180 回転したものと一致することを確かめる */
    const expectRotatedSkinning = (
      mesh: SkinnedMesh,
      before: ReturnType<typeof computeSkinnedVertices>,
      weights: number[],
    ) => {
      const rotationY180 = new Matrix4().makeRotationY(Math.PI)
      const after = computeSkinnedVertices(
        mesh.geometry,
        mesh.skeleton,
        mesh.bindMatrix,
        weights,
      )
      expect(after).toHaveLength(before.length)
      after.forEach((vertex, i) => {
        const position = before[i].position.clone().applyMatrix4(rotationY180)
        const normal = before[i].normal.clone().applyMatrix4(rotationY180)
        expect(vertex.position.distanceTo(position)).toBeLessThan(1e-6)
        expect(vertex.normal.distanceTo(normal)).toBeLessThan(1e-6)
      })
    }

    it.each([
      { name: 'bindMatrix が identity', bindMatrix: new Matrix4() },
      {
        name: 'bindMatrix に置き場所がある',
        bindMatrix: new Matrix4().makeRotationY(0.5).setPosition(0.1, 0.2, 0.3),
      },
    ])(
      'モーフを含めて保存時の姿勢を保ったまま移行する: $name',
      ({ bindMatrix }) => {
        const { root, skeleton } = createPosedSkeleton()
        const mesh = new SkinnedMesh(createFaceGeometry())
        mesh.bind(skeleton, bindMatrix)
        const rootNode = new Object3D()
        rootNode.add(root, mesh)
        rootNode.updateMatrixWorld(true)

        const [neutral, morphed] = [[0, 0], influences].map((weights) =>
          computeSkinnedVertices(
            mesh.geometry,
            mesh.skeleton,
            mesh.bindMatrix,
            weights,
          ),
        )

        const result = migrateSkeletonVRM0ToVRM1(rootNode)
        expect(result.isOk()).toBe(true)
        rootNode.updateMatrixWorld(true)

        // Humanoid Bone の回転は identity になっている（VRM 1.0 仕様）
        for (const bone of mesh.skeleton.bones) {
          expect(bone.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)
        }
        expectRotatedSkinning(mesh, neutral, [0, 0])
        expectRotatedSkinning(mesh, morphed, influences)
      },
    )

    it('頂点バッファの共有を保ち、元の属性と他のメッシュを変えない', () => {
      const { root, skeleton } = createPosedSkeleton()
      const source = createFaceGeometry()
      // GLTFLoader と同じく、プリミティブごとの別ジオメトリが同じ属性を指す
      const createPrimitive = (indices: number[]): BufferGeometry => {
        const geometry = new BufferGeometry()
        for (const [name, attribute] of Object.entries(source.attributes)) {
          geometry.setAttribute(name, attribute)
        }
        geometry.morphAttributes.position = [
          ...source.morphAttributes.position!,
        ]
        geometry.morphAttributes.normal = [...source.morphAttributes.normal!]
        geometry.morphTargetsRelative = true
        geometry.setIndex(indices)
        return geometry
      }
      const primitives = [
        new SkinnedMesh(createPrimitive([0, 1, 2])),
        new SkinnedMesh(createPrimitive([3, 4, 5])),
      ]
      primitives.forEach((mesh) => mesh.bind(skeleton, new Matrix4()))
      // 同じ属性を、補正が一様な別のスキンから使うメッシュ
      const uniformMesh = new SkinnedMesh(createPrimitive([0, 2, 4]))
      uniformMesh.bind(
        new Skeleton(
          skeleton.bones,
          skeleton.bones.map((bone) => bone.matrixWorld.clone().invert()),
        ),
        new Matrix4(),
      )

      const meshes = [...primitives, uniformMesh]
      const rootNode = new Object3D()
      rootNode.add(root, ...meshes)
      rootNode.updateMatrixWorld(true)
      const before = meshes.map((mesh) =>
        computeSkinnedVertices(
          mesh.geometry,
          mesh.skeleton,
          mesh.bindMatrix,
          influences,
        ),
      )
      const sourceAttributes = [
        ...Object.values(source.attributes),
        ...source.morphAttributes.position!,
        ...source.morphAttributes.normal!,
      ]
      const sourceValues = sourceAttributes.map((a) => Array.from(a.array))

      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)
      rootNode.updateMatrixWorld(true)

      meshes.forEach((mesh, i) =>
        expectRotatedSkinning(mesh, before[i], influences),
      )
      const [a, b] = primitives.map((mesh) => mesh.geometry)
      for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) {
        expect(a.getAttribute(name)).toBe(b.getAttribute(name))
      }
      for (const name of ['position', 'normal'] as const) {
        a.morphAttributes[name]!.forEach((attribute, i) => {
          expect(attribute).toBe(b.morphAttributes[name]![i])
        })
      }
      expect(Array.from(a.index!.array)).toEqual([0, 1, 2])
      expect(Array.from(b.index!.array)).toEqual([3, 4, 5])
      sourceAttributes.forEach((attribute, i) => {
        expect(Array.from(attribute.array)).toEqual(sourceValues[i])
      })
    })
  })

  describe('non-bone children compensation', () => {
    it('should collect non-bone children world matrices', () => {
      const rootBone = new Bone()
      rootBone.name = 'hips'
      rootBone.position.set(0, 1, 0)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0)
      rootBone.add(headBone)

      // 剣（非Boneメッシュ）をheadBoneの子に追加
      const swordMesh = new Mesh()
      swordMesh.name = 'sword'
      swordMesh.position.set(0.5, 0, 0.3)
      headBone.add(swordMesh)

      rootBone.updateMatrixWorld(true)

      const matrices = collectNonBoneChildWorldMatrices(rootBone)

      expect(matrices.size).toBe(1)
      expect(matrices.has(swordMesh)).toBe(true)
    })

    it('should not collect bone children', () => {
      const rootBone = new Bone()
      rootBone.name = 'hips'

      const childBone = new Bone()
      childBone.name = 'spine'
      rootBone.add(childBone)

      rootBone.updateMatrixWorld(true)

      const matrices = collectNonBoneChildWorldMatrices(rootBone)

      expect(matrices.size).toBe(0)
    })

    it('should compensate non-bone children after bone transform changes', () => {
      const rootBone = new Bone()
      rootBone.name = 'hips'
      rootBone.position.set(0, 1, 0)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0)
      rootBone.add(headBone)

      // 装飾品メッシュ
      const ornament = new Mesh()
      ornament.name = 'ornament'
      ornament.position.set(0.3, 0.1, 0.2)
      headBone.add(ornament)

      rootBone.updateMatrixWorld(true)

      // 補正前のワールド位置を記録
      const beforeWorldPos = new Vector3()
      ornament.getWorldPosition(beforeWorldPos)

      // ワールド行列を記録
      const recorded = collectNonBoneChildWorldMatrices(rootBone)

      // ボーン変換を変更（本来は rebuildBoneTransforms が行う）
      // ここではシンプルにheadBoneの位置を変えてシミュレート
      headBone.position.set(0, 0.5, 0)
      headBone.quaternion.set(0, 0, 0, 1)
      headBone.updateMatrix()
      headBone.updateMatrixWorld(true)

      // Y軸180°回転で補正
      const yRotation = new Matrix4().makeRotationY(Math.PI)
      compensateNonBoneChildren(recorded, yRotation)

      // 補正後のワールド位置
      const afterWorldPos = new Vector3()
      ornament.getWorldPosition(afterWorldPos)

      // Y軸180°回転が適用されている: X -> -X, Z -> -Z, Y -> Y
      expect(afterWorldPos.x).toBeCloseTo(-beforeWorldPos.x, 4)
      expect(afterWorldPos.y).toBeCloseTo(beforeWorldPos.y, 4)
      expect(afterWorldPos.z).toBeCloseTo(-beforeWorldPos.z, 4)
    })

    it('should preserve non-bone child world position through full migration', () => {
      // フルのmigrateSkeletonVRM0ToVRM1を通して非Bone子要素の位置が保持されることを確認
      const rootBone = new Bone()
      rootBone.name = 'hips'
      rootBone.position.set(0, 1, 0)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0)
      rootBone.add(headBone)

      // 剣メッシュ（headBoneの子）
      const swordMesh = new Mesh(new BufferGeometry())
      swordMesh.name = 'sword'
      swordMesh.position.set(0.5, 0, 0.3)
      headBone.add(swordMesh)

      // 頭の装飾品（headBoneの子）
      const ornament = new Mesh(new BufferGeometry())
      ornament.name = 'ornament'
      ornament.position.set(0, 0.2, -0.1)
      headBone.add(ornament)

      const bones = [rootBone, headBone]
      const skeleton = new Skeleton(bones)

      // ジオメトリ作成
      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前のワールド座標を記録
      rootBone.updateMatrixWorld(true)
      const swordBeforePos = new Vector3()
      swordMesh.getWorldPosition(swordBeforePos)
      const ornamentBeforePos = new Vector3()
      ornament.getWorldPosition(ornamentBeforePos)

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // マイグレーション後のワールド座標
      rootBone.updateMatrixWorld(true)
      const swordAfterPos = new Vector3()
      swordMesh.getWorldPosition(swordAfterPos)
      const ornamentAfterPos = new Vector3()
      ornament.getWorldPosition(ornamentAfterPos)

      // Y軸180°回転: X -> -X, Z -> -Z, Y -> Y
      expect(swordAfterPos.x).toBeCloseTo(-swordBeforePos.x, 4)
      expect(swordAfterPos.y).toBeCloseTo(swordBeforePos.y, 4)
      expect(swordAfterPos.z).toBeCloseTo(-swordBeforePos.z, 4)

      expect(ornamentAfterPos.x).toBeCloseTo(-ornamentBeforePos.x, 4)
      expect(ornamentAfterPos.y).toBeCloseTo(ornamentBeforePos.y, 4)
      expect(ornamentAfterPos.z).toBeCloseTo(-ornamentBeforePos.z, 4)
    })

    it('should handle mixed bone and non-bone children', () => {
      // BoneとMeshが混在する場合、両方正しく処理されること
      const rootBone = new Bone()
      rootBone.name = 'hips'
      rootBone.position.set(0, 1, 0)

      const spineBone = new Bone()
      spineBone.name = 'spine'
      spineBone.position.set(0, 0.3, 0)
      rootBone.add(spineBone)

      const headBone = new Bone()
      headBone.name = 'head'
      headBone.position.set(0, 0.5, 0)
      spineBone.add(headBone)

      // headBoneの子にBoneとMeshを混在
      const hairBone = new Bone()
      hairBone.name = 'hair'
      hairBone.position.set(0, 0.1, -0.1)
      headBone.add(hairBone)

      const swordMesh = new Mesh(new BufferGeometry())
      swordMesh.name = 'sword'
      swordMesh.position.set(0.5, 0, 0.3)
      headBone.add(swordMesh)

      const bones = [rootBone, spineBone, headBone, hairBone]
      const skeleton = new Skeleton(bones)

      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前のワールド座標を記録
      rootBone.updateMatrixWorld(true)
      const boneBeforePositions = new Map<string, Vector3>()
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        boneBeforePositions.set(bone.name, worldPos.clone())
      }
      const swordBeforePos = new Vector3()
      swordMesh.getWorldPosition(swordBeforePos)

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // ボーンのワールド座標確認（Y軸180°回転）
      rootBone.updateMatrixWorld(true)
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        const beforePos = boneBeforePositions.get(bone.name)!

        expect(worldPos.x).toBeCloseTo(-beforePos.x, 4, `${bone.name} X`)
        expect(worldPos.y).toBeCloseTo(beforePos.y, 4, `${bone.name} Y`)
        expect(worldPos.z).toBeCloseTo(-beforePos.z, 4, `${bone.name} Z`)
      }

      // 非Bone子要素のワールド座標確認
      const swordAfterPos = new Vector3()
      swordMesh.getWorldPosition(swordAfterPos)
      expect(swordAfterPos.x).toBeCloseTo(-swordBeforePos.x, 4)
      expect(swordAfterPos.y).toBeCloseTo(swordBeforePos.y, 4)
      expect(swordAfterPos.z).toBeCloseTo(-swordBeforePos.z, 4)
    })

    it('should not affect migration when no non-bone children exist', () => {
      // 非Bone子要素がない場合、既存の動作に影響しないことを確認
      const rootBone = new Bone()
      rootBone.name = 'hips'
      rootBone.position.set(0, 1, 0)

      const spineBone = new Bone()
      spineBone.name = 'spine'
      spineBone.position.set(0, 0.3, 0)
      rootBone.add(spineBone)

      const bones = [rootBone, spineBone]
      const skeleton = new Skeleton(bones)

      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前のワールド座標を記録
      rootBone.updateMatrixWorld(true)
      const beforePositions = new Map<string, Vector3>()
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        beforePositions.set(bone.name, worldPos.clone())
      }

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // ボーンのワールド座標確認（従来通りの動作）
      rootBone.updateMatrixWorld(true)
      for (const bone of bones) {
        const worldPos = new Vector3()
        bone.getWorldPosition(worldPos)
        const beforePos = beforePositions.get(bone.name)!

        expect(worldPos.x).toBeCloseTo(-beforePos.x, 5)
        expect(worldPos.y).toBeCloseTo(beforePos.y, 5)
        expect(worldPos.z).toBeCloseTo(-beforePos.z, 5)
      }
    })
  })

  describe('non-bone nodes in the bone tree', () => {
    /**
     * hips(Bone, humanoid) -> hair(Bone, 非humanoid・回転あり) の階層に
     * 非Boneノードをぶら下げた SkinnedMesh を作る
     */
    function createSceneWithHairBone(): {
      rootNode: Object3D
      hips: Bone
      hair: Bone
      bones: Bone[]
    } {
      const hips = new Bone()
      hips.name = 'hips'
      hips.position.set(0, 1, 0)

      const hair = new Bone()
      hair.name = 'hair'
      hair.position.set(0.1, 0.5, 0.05)
      hair.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 6)
      hips.add(hair)

      const bones = [hips, hair]
      const skeleton = new Skeleton(bones)

      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
      )
      geometry.setAttribute(
        'skinWeight',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )
      geometry.setAttribute(
        'skinIndex',
        new BufferAttribute(new Float32Array(12).fill(0), 4),
      )

      const mesh = new SkinnedMesh(geometry)
      mesh.add(hips)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)
      return { rootNode, hips, hair, bones }
    }

    function worldPos(obj: Object3D): Vector3 {
      obj.updateWorldMatrix(true, false)
      return obj.getWorldPosition(new Vector3())
    }

    function expectRotated180(after: Vector3, before: Vector3): void {
      expect(after.x).toBeCloseTo(-before.x, 5)
      expect(after.y).toBeCloseTo(before.y, 5)
      expect(after.z).toBeCloseTo(-before.z, 5)
    }

    it('should rotate an end node (plain Object3D) under a non-humanoid bone', () => {
      // スキンの joint でない末端ノードは GLTFLoader が Object3D として生成する。
      // Bone だけを辿ると補正から漏れ、親の座標系だけ反転して前後逆になる
      const { rootNode, hips, hair } = createSceneWithHairBone()
      const endNode = new Object3D()
      endNode.name = 'hair_end'
      endNode.position.set(-0.02, -0.1, 0.08)
      hair.add(endNode)

      const before = worldPos(endNode)
      const beforeHair = worldPos(hair)

      const result = migrateSkeletonVRM0ToVRM1(rootNode, {
        humanoidBones: new Set([hips]),
      })
      expect(result.isOk()).toBe(true)

      expectRotated180(worldPos(hair), beforeHair)
      expectRotated180(worldPos(endNode), before)
    })

    it('should keep bones under an intermediate Object3D at rotated world positions', () => {
      // Head -> Armature_Hair(Object3D) -> Hair_Root(Bone) のような階層。
      // 中間ノードを先に補正し、その下の Bone は独立したルートとして
      // 二重に処理しないこと
      const { rootNode, hips, hair } = createSceneWithHairBone()
      const armature = new Object3D()
      armature.name = 'armature_hair'
      armature.position.set(0, 0.1, 0.02)
      hair.add(armature)

      const hairRoot = new Bone()
      hairRoot.name = 'hair_root'
      hairRoot.position.set(0.03, 0.05, 0.1)
      hairRoot.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 4)
      armature.add(hairRoot)

      const tip = new Bone()
      tip.name = 'hair_tip'
      tip.position.set(0, -0.2, 0)
      hairRoot.add(tip)

      // 髪ボーンもスケルトンに含める（joint として登録されている状態）
      const mesh = rootNode.children[0] as SkinnedMesh
      mesh.bind(new Skeleton([hips, hair, hairRoot, tip]))

      const beforeArmature = worldPos(armature)
      const beforeHairRoot = worldPos(hairRoot)
      const beforeTip = worldPos(tip)

      const result = migrateSkeletonVRM0ToVRM1(rootNode, {
        humanoidBones: new Set([hips]),
      })
      expect(result.isOk()).toBe(true)

      expectRotated180(worldPos(armature), beforeArmature)
      expectRotated180(worldPos(hairRoot), beforeHairRoot)
      expectRotated180(worldPos(tip), beforeTip)
    })

    it('should leave spring bone colliders untouched', () => {
      // コライダーは rotateSpringBoneColliderOffsets で offset 側を回すので
      // ノード自体の変換は変えない（二重適用しない）。
      // 位置・回転を非ゼロにしておく。Object3D の経路で処理されると
      // 親フレーム内で x/z が反転し、X 軸回転も共役で向きが変わるので検出できる
      const { rootNode, hips, hair } = createSceneWithHairBone()
      const collider = new Object3D() as Object3D & { shape: unknown }
      collider.name = 'collider'
      collider.shape = { offset: new Vector3(0.1, 0, 0.2), radius: 0.05 }
      collider.position.set(0.1, 0.02, 0.2)
      collider.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 3)
      hair.add(collider)
      const beforePos = collider.position.clone()
      const beforeQuat = collider.quaternion.clone()

      const result = migrateSkeletonVRM0ToVRM1(rootNode, {
        humanoidBones: new Set([hips]),
      })
      expect(result.isOk()).toBe(true)

      expect(collider.position.toArray()).toEqual(beforePos.toArray())
      expect(collider.quaternion.toArray()).toEqual(beforeQuat.toArray())
    })

    it('should treat an unregistered Bone above the joints as the root', () => {
      // GLTFLoader は skin の joint を Bone にするが、その skin を持つメッシュが
      // 最適化の途中で消えると、どのスケルトンにも載らない Bone が残る。
      // それが hips の上にあっても「ルートが 0 件」で失敗せず、
      // そのボーンをルートとして全体を回転できること
      const { rootNode, hips, hair } = createSceneWithHairBone()
      const mesh = rootNode.children[0] as SkinnedMesh
      const armature = new Bone()
      armature.name = 'armature'
      armature.position.set(0.2, 0, 0.1)
      mesh.remove(hips)
      armature.add(hips)
      mesh.add(armature)

      const beforeArmature = worldPos(armature)
      const beforeHips = worldPos(hips)
      const beforeHair = worldPos(hair)

      const result = migrateSkeletonVRM0ToVRM1(rootNode, {
        humanoidBones: new Set([hips]),
      })
      expect(result.isOk()).toBe(true)

      expectRotated180(worldPos(armature), beforeArmature)
      expectRotated180(worldPos(hips), beforeHips)
      expectRotated180(worldPos(hair), beforeHair)
    })

    it('should rotate an unregistered Bone at the end of a chain', () => {
      // スケルトンに含まれない Bone 型の末端。処理中に「現在のワールド座標」を
      // 読むと新しい親 × 古いローカルになって狂うので、事前記録で正しく回ること
      const { rootNode, hips, hair } = createSceneWithHairBone()
      const endBone = new Bone()
      endBone.name = 'hair_end_bone'
      endBone.position.set(-0.02, -0.1, 0.08)
      hair.add(endBone)

      const before = worldPos(endBone)

      const result = migrateSkeletonVRM0ToVRM1(rootNode, {
        humanoidBones: new Set([hips]),
      })
      expect(result.isOk()).toBe(true)

      expectRotated180(worldPos(endBone), before)
    })
  })

  describe('morphTarget rotation', () => {
    /**
     * morphTarget付きのSkinnedMeshを作成するヘルパー
     */
    function createSkinnedMeshWithMorphTargets(): {
      mesh: SkinnedMesh
      skeleton: Skeleton
      rootBone: Bone
    } {
      // ジオメトリ作成（三角形1つ）
      const geometry = new BufferGeometry()
      const positions = new Float32Array([
        1,
        0,
        0, // vertex 0: X軸正方向
        0,
        1,
        0, // vertex 1: Y軸正方向
        0,
        0,
        1, // vertex 2: Z軸正方向
      ])
      geometry.setAttribute('position', new BufferAttribute(positions, 3))

      // morphTarget position（2つのターゲット）
      // target 0: vertex 0 を X方向に +0.5 移動
      const morphPositions0 = new Float32Array([
        0.5,
        0,
        0, // vertex 0: X方向に +0.5
        0,
        0,
        0, // vertex 1: 移動なし
        0,
        0,
        0, // vertex 2: 移動なし
      ])
      // target 1: vertex 2 を Z方向に +0.3 移動
      const morphPositions1 = new Float32Array([
        0,
        0,
        0, // vertex 0: 移動なし
        0,
        0,
        0, // vertex 1: 移動なし
        0,
        0,
        0.3, // vertex 2: Z方向に +0.3
      ])
      geometry.morphAttributes.position = [
        new BufferAttribute(morphPositions0, 3),
        new BufferAttribute(morphPositions1, 3),
      ]

      // スキンウェイトとインデックス
      const skinWeights = new Float32Array([
        1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
      ])
      const skinIndices = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      geometry.setAttribute('skinWeight', new BufferAttribute(skinWeights, 4))
      geometry.setAttribute('skinIndex', new BufferAttribute(skinIndices, 4))

      // ボーン階層を作成
      const rootBone = new Bone()
      rootBone.name = 'root'
      rootBone.position.set(0, 0, 0)

      const childBone = new Bone()
      childBone.name = 'child'
      childBone.position.set(0, 1, 0)
      rootBone.add(childBone)

      const bones = [rootBone, childBone]
      const skeleton = new Skeleton(bones)

      // SkinnedMesh作成
      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      return { mesh, skeleton, rootBone }
    }

    it('should rotate morphTarget position deltas by 180 degrees around Y axis', () => {
      const { mesh } = createSkinnedMeshWithMorphTargets()

      // マイグレーション前のmorphTarget値を記録
      const morphAttrs = mesh.geometry.morphAttributes.position!
      const beforeMorph0 = {
        x0: morphAttrs[0].getX(0),
        y0: morphAttrs[0].getY(0),
        z0: morphAttrs[0].getZ(0),
      }
      const beforeMorph1 = {
        x2: morphAttrs[1].getX(2),
        y2: morphAttrs[1].getY(2),
        z2: morphAttrs[1].getZ(2),
      }

      // マイグレーション前の期待値を確認
      expect(beforeMorph0.x0).toBeCloseTo(0.5)
      expect(beforeMorph0.y0).toBeCloseTo(0)
      expect(beforeMorph0.z0).toBeCloseTo(0)

      expect(beforeMorph1.x2).toBeCloseTo(0)
      expect(beforeMorph1.y2).toBeCloseTo(0)
      expect(beforeMorph1.z2).toBeCloseTo(0.3)

      // マイグレーション実行
      const rootNode = new Object3D()
      rootNode.add(mesh)
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // マイグレーション後のmorphTarget値を確認
      // geometry.morphAttributes.position は新しい BufferAttribute 配列で置き換わるため取り直す
      const newMorphAttrs = mesh.geometry.morphAttributes.position!
      // Y軸180度回転: x' = -x, z' = -z, y' = y
      // morphTarget delta (0.5, 0, 0) -> (-0.5, 0, 0)
      expect(newMorphAttrs[0].getX(0)).toBeCloseTo(-0.5)
      expect(newMorphAttrs[0].getY(0)).toBeCloseTo(0)
      expect(newMorphAttrs[0].getZ(0)).toBeCloseTo(0)

      // morphTarget delta (0, 0, 0.3) -> (0, 0, -0.3)
      expect(newMorphAttrs[1].getX(2)).toBeCloseTo(0)
      expect(newMorphAttrs[1].getY(2)).toBeCloseTo(0)
      expect(newMorphAttrs[1].getZ(2)).toBeCloseTo(-0.3)
    })

    it('should not double-rotate morphTargets even if they share ArrayBuffer with position', () => {
      // 同じArrayBufferを共有するケース（glTFの一般的なパターン）
      // 単一の大きなArrayBufferから複数のBufferAttributeを作成
      const sharedBuffer = new ArrayBuffer(4 * 3 * 3 * 3) // 3頂点 * 3成分 * 3属性 * 4bytes
      const sharedArray = new Float32Array(sharedBuffer)

      // position (offset 0-8)
      sharedArray[0] = 1
      sharedArray[1] = 0
      sharedArray[2] = 0 // vertex 0
      sharedArray[3] = 0
      sharedArray[4] = 1
      sharedArray[5] = 0 // vertex 1
      sharedArray[6] = 0
      sharedArray[7] = 0
      sharedArray[8] = 1 // vertex 2

      // morphTarget 0 (offset 9-17)
      sharedArray[9] = 0.5
      sharedArray[10] = 0
      sharedArray[11] = 0 // vertex 0 delta
      sharedArray[12] = 0
      sharedArray[13] = 0
      sharedArray[14] = 0 // vertex 1 delta
      sharedArray[15] = 0
      sharedArray[16] = 0
      sharedArray[17] = 0 // vertex 2 delta

      // morphTarget 1 (offset 18-26)
      sharedArray[18] = 0
      sharedArray[19] = 0
      sharedArray[20] = 0 // vertex 0 delta
      sharedArray[21] = 0
      sharedArray[22] = 0
      sharedArray[23] = 0 // vertex 1 delta
      sharedArray[24] = 0
      sharedArray[25] = 0
      sharedArray[26] = 0.3 // vertex 2 delta

      const geometry = new BufferGeometry()
      geometry.setAttribute(
        'position',
        new BufferAttribute(new Float32Array(sharedBuffer, 0, 9), 3),
      )
      geometry.morphAttributes.position = [
        new BufferAttribute(new Float32Array(sharedBuffer, 36, 9), 3),
        new BufferAttribute(new Float32Array(sharedBuffer, 72, 9), 3),
      ]

      // スキンウェイトとインデックス
      const skinWeights = new Float32Array([
        1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
      ])
      const skinIndices = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
      geometry.setAttribute('skinWeight', new BufferAttribute(skinWeights, 4))
      geometry.setAttribute('skinIndex', new BufferAttribute(skinIndices, 4))

      // ボーン作成
      const rootBone = new Bone()
      rootBone.name = 'root'
      const skeleton = new Skeleton([rootBone])

      const mesh = new SkinnedMesh(geometry)
      mesh.add(rootBone)
      mesh.bind(skeleton)

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // 各領域が1回だけ回転されていることを確認

      // position (1, 0, 0) -> (-1, 0, 0)
      const posAttr = geometry.getAttribute('position')
      expect(posAttr.getX(0)).toBeCloseTo(-1)
      expect(posAttr.getZ(0)).toBeCloseTo(0)

      // morphTarget 0 (0.5, 0, 0) -> (-0.5, 0, 0)
      const morphPos0 = geometry.morphAttributes.position![0]
      expect(morphPos0.getX(0)).toBeCloseTo(-0.5)
      expect(morphPos0.getZ(0)).toBeCloseTo(0)

      // morphTarget 1 (0, 0, 0.3) -> (0, 0, -0.3)
      const morphPos1 = geometry.morphAttributes.position![1]
      expect(morphPos1.getX(2)).toBeCloseTo(0)
      expect(morphPos1.getZ(2)).toBeCloseTo(-0.3)
    })

    it('should correctly rotate morphTarget when applied to rotated vertices', () => {
      // このテストはmorphTargetの回転が正しいかを検証
      // 回転後のメッシュに対してmorphTargetを適用したとき、
      // 期待通りの方向に頂点が移動することを確認
      const { mesh } = createSkinnedMeshWithMorphTargets()

      const rootNode = new Object3D()
      rootNode.add(mesh)

      // マイグレーション前の状態を記録
      const posAttr = mesh.geometry.getAttribute('position')
      const morphAttrs = mesh.geometry.morphAttributes.position!

      // マイグレーション前: vertex 0 at (1, 0, 0), morph delta (0.5, 0, 0)
      // morphTarget適用後: (1.5, 0, 0)
      const beforeV0 = posAttr.getX(0)
      const beforeMorphDelta0 = morphAttrs[0].getX(0)
      const beforeApplied0 = beforeV0 + beforeMorphDelta0
      expect(beforeApplied0).toBeCloseTo(1.5)

      // マイグレーション実行
      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // マイグレーション後: vertex 0 at (-1, 0, 0), morph delta (-0.5, 0, 0)
      // morphTarget適用後: (-1.5, 0, 0)
      // これはマイグレーション前の (1.5, 0, 0) をY軸180度回転した結果と一致すべき
      // 新しい BufferAttribute が設定されるため取り直す
      const newPosAttr = mesh.geometry.getAttribute('position')
      const newMorphAttrs = mesh.geometry.morphAttributes.position!
      const afterV0 = newPosAttr.getX(0)
      const afterMorphDelta0 = newMorphAttrs[0].getX(0)
      const afterApplied0 = afterV0 + afterMorphDelta0
      expect(afterApplied0).toBeCloseTo(-1.5)

      // 同様に vertex 2
      // マイグレーション前: vertex 2 at (0, 0, 1), morph delta (0, 0, 0.3)
      // morphTarget適用後: (0, 0, 1.3)
      // マイグレーション後: vertex 2 at (0, 0, -1), morph delta (0, 0, -0.3)
      // morphTarget適用後: (0, 0, -1.3)
      const afterV2Z = newPosAttr.getZ(2)
      const afterMorphDelta2Z = newMorphAttrs[1].getZ(2)
      const afterApplied2Z = afterV2Z + afterMorphDelta2Z
      expect(afterApplied2Z).toBeCloseTo(-1.3)
    })

    it('should rotate shared morphAttributes only once across multi-primitive meshes without mutating originals', () => {
      // マルチプリミティブ（別々の BufferGeometry が同一の BufferAttribute を共有）を再現
      const origPos = new BufferAttribute(
        new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
        3,
      )
      const origNorm = new BufferAttribute(
        new Float32Array([0.6, 0.8, 0, 0, 0, 1, -1, 0, 0]),
        3,
      )
      const origMorphPos = new BufferAttribute(
        new Float32Array([0.5, 0.1, -0.2, 0, 0, 0, -0.1, 0, 0.3]),
        3,
      )
      const origMorphNorm = new BufferAttribute(
        new Float32Array([0.2, -0.1, 0.4, 0, 0, 0, 0.1, 0.2, -0.3]),
        3,
      )
      const skinWeights = new BufferAttribute(
        new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
        4,
      )
      const skinIndices = new BufferAttribute(new Float32Array(12).fill(0), 4)

      const makePrimMesh = (name: string, skeleton: Skeleton) => {
        const geo = new BufferGeometry()
        geo.setAttribute('position', origPos)
        geo.setAttribute('normal', origNorm)
        geo.setAttribute('skinWeight', skinWeights)
        geo.setAttribute('skinIndex', skinIndices)
        geo.morphAttributes.position = [origMorphPos]
        geo.morphAttributes.normal = [origMorphNorm]
        geo.morphTargetsRelative = true
        const mesh = new SkinnedMesh(geo)
        mesh.name = name
        mesh.bind(skeleton)
        return mesh
      }

      const rootBone = new Bone()
      rootBone.name = 'hips'
      const skeleton = new Skeleton([rootBone])
      const meshA = makePrimMesh('Body_prim0', skeleton)
      const meshB = makePrimMesh('Body_prim1', skeleton)

      const rootNode = new Object3D()
      rootNode.add(rootBone)
      rootNode.add(meshA)
      rootNode.add(meshB)

      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      // 元の BufferAttribute 配列が破壊されていないこと
      expect(origPos.getX(0)).toBeCloseTo(1)
      expect(origPos.getZ(2)).toBeCloseTo(1)
      expect(origMorphPos.getX(0)).toBeCloseTo(0.5)
      expect(origMorphPos.getZ(0)).toBeCloseTo(-0.2)
      expect(origMorphNorm.getX(0)).toBeCloseTo(0.2)
      expect(origMorphNorm.getZ(0)).toBeCloseTo(0.4)

      // 両プリミティブとも 1 回だけ Y 軸 180 度回転されていること
      for (const mesh of [meshA, meshB]) {
        const pos = mesh.geometry.getAttribute('position')
        const norm = mesh.geometry.getAttribute('normal')
        const mPos = mesh.geometry.morphAttributes.position![0]
        const mNorm = mesh.geometry.morphAttributes.normal![0]

        expect(pos.getX(0)).toBeCloseTo(-1)
        expect(pos.getY(0)).toBeCloseTo(0)
        expect(pos.getZ(2)).toBeCloseTo(-1)

        expect(norm.getX(0)).toBeCloseTo(-0.6)
        expect(norm.getY(0)).toBeCloseTo(0.8)
        expect(norm.getZ(1)).toBeCloseTo(-1)

        expect(mPos.getX(0)).toBeCloseTo(-0.5)
        expect(mPos.getY(0)).toBeCloseTo(0.1)
        expect(mPos.getZ(0)).toBeCloseTo(0.2)
        expect(mPos.getX(2)).toBeCloseTo(0.1)
        expect(mPos.getZ(2)).toBeCloseTo(-0.3)

        expect(mNorm.getX(0)).toBeCloseTo(-0.2)
        expect(mNorm.getY(0)).toBeCloseTo(-0.1)
        expect(mNorm.getZ(0)).toBeCloseTo(-0.4)
      }

      // 回転後も同一の BufferAttribute インスタンスが共有されていること
      expect(meshA.geometry.getAttribute('position')).toBe(
        meshB.geometry.getAttribute('position'),
      )
      expect(meshA.geometry.getAttribute('normal')).toBe(
        meshB.geometry.getAttribute('normal'),
      )
      expect(meshA.geometry.morphAttributes.position![0]).toBe(
        meshB.geometry.morphAttributes.position![0],
      )
      expect(meshA.geometry.morphAttributes.normal![0]).toBe(
        meshB.geometry.morphAttributes.normal![0],
      )
    })

    it('should rotate separate BufferAttributes backing the same ArrayBuffer byte range once per geometry', () => {
      // 同一 ArrayBuffer の同じバイト範囲を指す別々の BufferAttribute インスタンス
      const sharedBuffer = new ArrayBuffer(4 * 9 * 2)
      const f32 = new Float32Array(sharedBuffer)
      // position (0..8)
      f32.set([1, 0, 0, 0, 1, 0, 0, 0, 1], 0)
      // morphTarget (9..17)
      f32.set([0.4, 0.2, -0.3, 0, 0, 0, -0.2, 0, 0.5], 9)

      const makeMesh = (name: string, skeleton: Skeleton) => {
        const geo = new BufferGeometry()
        geo.setAttribute(
          'position',
          new BufferAttribute(new Float32Array(sharedBuffer, 0, 9), 3),
        )
        geo.setAttribute(
          'skinWeight',
          new BufferAttribute(
            new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
            4,
          ),
        )
        geo.setAttribute(
          'skinIndex',
          new BufferAttribute(new Float32Array(12).fill(0), 4),
        )
        geo.morphAttributes.position = [
          new BufferAttribute(new Float32Array(sharedBuffer, 36, 9), 3),
        ]
        const mesh = new SkinnedMesh(geo)
        mesh.name = name
        mesh.bind(skeleton)
        return mesh
      }

      const rootBone = new Bone()
      const skeleton = new Skeleton([rootBone])
      const meshA = makeMesh('PrimA', skeleton)
      const meshB = makeMesh('PrimB', skeleton)

      const rootNode = new Object3D()
      rootNode.add(rootBone, meshA, meshB)

      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      for (const mesh of [meshA, meshB]) {
        const pos = mesh.geometry.getAttribute('position')
        const mPos = mesh.geometry.morphAttributes.position![0]
        expect(pos.getX(0)).toBeCloseTo(-1)
        expect(pos.getZ(2)).toBeCloseTo(-1)
        expect(mPos.getX(0)).toBeCloseTo(-0.4)
        expect(mPos.getY(0)).toBeCloseTo(0.2)
        expect(mPos.getZ(0)).toBeCloseTo(0.3)
        expect(mPos.getX(2)).toBeCloseTo(0.2)
        expect(mPos.getZ(2)).toBeCloseTo(-0.5)
      }
    })

    it('should rotate shared morphAttributes consistently across 3 primitives including morphNormals', () => {
      const origPos = new BufferAttribute(
        new Float32Array([0.5, 0, -0.5, 0, 1, 0, -0.5, 0, 0.5]),
        3,
      )
      const origMorphPos = new BufferAttribute(
        new Float32Array([0.1, 0.2, 0.3, 0, 0, 0, -0.3, 0, -0.1]),
        3,
      )
      const origMorphNorm = new BufferAttribute(
        new Float32Array([-0.5, 0.5, 0.5, 0, 0, 0, 0.2, -0.1, 0.8]),
        3,
      )
      const skinWeights = new BufferAttribute(
        new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
        4,
      )
      const skinIndices = new BufferAttribute(new Float32Array(12).fill(0), 4)

      const rootBone = new Bone()
      const skeleton = new Skeleton([rootBone])
      const meshes = [0, 1, 2].map((i) => {
        const geo = new BufferGeometry()
        geo.setAttribute('position', origPos)
        geo.setAttribute('skinWeight', skinWeights)
        geo.setAttribute('skinIndex', skinIndices)
        geo.morphAttributes.position = [origMorphPos]
        geo.morphAttributes.normal = [origMorphNorm]
        const mesh = new SkinnedMesh(geo)
        mesh.name = `Prim_${i}`
        mesh.bind(skeleton)
        return mesh
      })

      const rootNode = new Object3D()
      rootNode.add(rootBone, ...meshes)

      const result = migrateSkeletonVRM0ToVRM1(rootNode)
      expect(result.isOk()).toBe(true)

      for (const mesh of meshes) {
        const mPos = mesh.geometry.morphAttributes.position![0]
        const mNorm = mesh.geometry.morphAttributes.normal![0]
        expect(mPos.getX(0)).toBeCloseTo(-0.1)
        expect(mPos.getY(0)).toBeCloseTo(0.2)
        expect(mPos.getZ(0)).toBeCloseTo(-0.3)
        expect(mNorm.getX(0)).toBeCloseTo(0.5)
        expect(mNorm.getY(0)).toBeCloseTo(0.5)
        expect(mNorm.getZ(0)).toBeCloseTo(-0.5)
      }
    })
  })
})
