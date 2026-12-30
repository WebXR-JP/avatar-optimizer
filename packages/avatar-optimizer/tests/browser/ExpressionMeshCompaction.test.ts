import type { VRM } from '@pixiv/three-vrm'
import { type Mesh, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  exportVRM,
  loadVRM,
  optimizeModel,
  type OptimizeModelOptions,
} from '../../src'
import { countRemovableVertices } from '../../src/util/mesh/compact-geometry'

/** 表情のモーフが参照するメッシュを名前で引けるようにして集める */
function collectMorphMeshes(vrm: VRM): Map<string, Mesh> {
  const meshes = new Map<string, Mesh>()
  for (const expression of vrm.expressionManager?.expressions ?? []) {
    for (const bind of expression.binds) {
      const { primitives } = bind as unknown as { primitives?: Mesh[] }
      primitives?.forEach((mesh) => meshes.set(mesh.name, mesh))
    }
  }
  return meshes
}

/**
 * 表情ごとに、表情とスキニングを適用した頂点のワールド座標を描画順（インデックス順）に並べる
 *
 * 頂点番号はコンパクションで変わるため、描画される三角形の頂点の並びで比べる。
 */
function captureExpressionPositions(vrm: VRM): Map<string, Float32Array> {
  const result = new Map<string, Float32Array>()
  const manager = vrm.expressionManager!
  const vertex = new Vector3()
  vrm.scene.updateMatrixWorld(true)

  for (const { expressionName } of manager.expressions) {
    manager.resetValues()
    manager.setValue(expressionName, 1)
    manager.update()
    for (const [meshName, mesh] of collectMorphMeshes(vrm)) {
      const index = mesh.geometry.index!
      const positions = new Float32Array(index.count * 3)
      for (let i = 0; i < index.count; i++) {
        mesh
          .getVertexPosition(index.getX(i), vertex)
          .applyMatrix4(mesh.matrixWorld)
          .toArray(positions, i * 3)
      }
      result.set(`${expressionName}/${meshName}`, positions)
    }
  }
  manager.resetValues()
  manager.update()
  return result
}

/** WebGLRenderer が描画順（奥行きの並べ替え）に使う、SkinnedMesh の境界球の中心 */
function computeSkinnedCenter(mesh: Mesh): Vector3 {
  if (!(mesh instanceof SkinnedMesh)) throw new Error('SkinnedMesh ではない')
  mesh.computeBoundingSphere()
  return mesh.boundingSphere!.center.clone()
}

/** WebGPURenderer が描画順に使う、ジオメトリの境界球の中心 */
function getGeometryCenter(mesh: Mesh): Vector3 {
  return mesh.geometry.boundingSphere!.center.clone()
}

/** 描画順の基準になる境界球の中心を、メッシュごとにワールド座標で集める */
function captureCenters(
  vrm: VRM,
  getCenter: (mesh: Mesh) => Vector3,
): Map<string, Float32Array> {
  return new Map(
    [...collectMorphMeshes(vrm)].map(([name, mesh]) => [
      name,
      new Float32Array(
        getCenter(mesh).applyMatrix4(mesh.matrixWorld).toArray(),
      ),
    ]),
  )
}

/** 境界球の中心が完全に等しいメッシュの組を、名前で返す（奥行きが等しく、常にファイル内の順に描かれる） */
function groupByEqualCenter(vrm: VRM): string[] {
  const groups = new Map<string, string[]>()
  for (const [name, mesh] of collectMorphMeshes(vrm)) {
    const key = computeSkinnedCenter(mesh).toArray().join()
    groups.set(key, [...(groups.get(key) ?? []), name])
  }
  return [...groups.values()].map((names) => names.sort().join()).sort()
}

/** 頭を傾けて口を開け、初めて描くときのポーズが元の姿勢でない状況にする */
function applyTiltedPose(vrm: VRM): void {
  vrm.humanoid.getNormalizedBoneNode('head')!.rotation.set(0.4, 0.5, 0.3)
  vrm.humanoid.getNormalizedBoneNode('neck')!.rotation.set(0.4, 0, 0.4)
  vrm.expressionManager!.setValue('aa', 1)
  vrm.update(0)
  vrm.scene.updateMatrixWorld(true)
}

/** 2 つの記録の最大のずれを返す。rotated なら expected を Y 軸まわりに 180 度回してから比べる */
function maxDeviation(
  actual: Map<string, Float32Array>,
  expected: Map<string, Float32Array>,
  rotated: boolean,
): number {
  let max = 0
  for (const [key, expectedPositions] of expected) {
    const actualPositions = actual.get(key)
    if (actualPositions?.length !== expectedPositions.length) return Infinity
    for (let i = 0; i < expectedPositions.length; i++) {
      const sign = rotated && i % 3 !== 1 ? -1 : 1
      const deviation = Math.abs(
        actualPositions[i] - sign * expectedPositions[i],
      )
      if (!(deviation <= max)) max = deviation
    }
  }
  return max
}

describe('表情メッシュのコンパクション（AliciaSolid.vrm）', () => {
  it.each<[string, OptimizeModelOptions]>([
    ['既定のオプション', {}],
    [
      'removeUnusedBlendShapes・simplify・migrateVRM0ToVRM1 と併用',
      {
        removeUnusedBlendShapes: true,
        simplify: { targetRatio: 0.5 },
        migrateVRM0ToVRM1: true,
      },
    ],
  ])(
    '%s: 使わない頂点を取り除いても、表情を適用した頂点位置が最適化後・再読み込み後とも変わらない',
    async (_label, options) => {
      const buffer = await (await fetch('/AliciaSolid.vrm')).arrayBuffer()
      const vrm = (await loadVRM(buffer))._unsafeUnwrap()
      const countVertices = () =>
        [...collectMorphMeshes(vrm).values()].reduce(
          (sum, mesh) => sum + mesh.geometry.getAttribute('position').count,
          0,
        )
      const expected = captureExpressionPositions(vrm)
      const expectedSkinned = captureCenters(vrm, computeSkinnedCenter)
      const expectedGeometry = captureCenters(vrm, getGeometryCenter)
      const originalVertexCount = countVertices()
      expect(expected.size).toBeGreaterThan(0)
      ;(await optimizeModel(vrm, options))._unsafeUnwrap()

      const rotated = options.migrateVRM0ToVRM1 === true
      expect(countVertices()).toBeLessThan(originalVertexCount)
      for (const mesh of collectMorphMeshes(vrm).values()) {
        expect(
          countRemovableVertices(mesh.geometry, { preserveBounds: true }),
        ).toBe(0)
      }
      expect(
        maxDeviation(captureExpressionPositions(vrm), expected, rotated),
      ).toBeLessThan(1e-5)
      expect(
        maxDeviation(
          captureCenters(vrm, computeSkinnedCenter),
          expectedSkinned,
          rotated,
        ),
      ).toBeLessThan(1e-5)

      const exported = (await exportVRM(vrm))._unsafeUnwrap()
      const reloaded = (await loadVRM(exported))._unsafeUnwrap()
      expect(
        maxDeviation(captureExpressionPositions(reloaded), expected, rotated),
      ).toBeLessThan(1e-5)
      expect(
        maxDeviation(
          captureCenters(reloaded, computeSkinnedCenter),
          expectedSkinned,
          rotated,
        ),
      ).toBeLessThan(1e-5)
      expect(
        maxDeviation(
          captureCenters(reloaded, getGeometryCenter),
          expectedGeometry,
          rotated,
        ),
      ).toBeLessThan(1e-5)
    },
  )

  it('傾いたポーズで初めて描いても、頂点を共有していたメッシュ同士の奥行きが等しいまま', async () => {
    const buffer = await (await fetch('/AliciaSolid.vrm')).arrayBuffer()
    const original = (await loadVRM(buffer.slice(0)))._unsafeUnwrap()
    const vrm = (await loadVRM(buffer))._unsafeUnwrap()
    ;(await optimizeModel(vrm))._unsafeUnwrap()
    const exported = (await exportVRM(vrm))._unsafeUnwrap()
    const reloaded = (await loadVRM(exported))._unsafeUnwrap()
    for (const model of [original, vrm, reloaded]) applyTiltedPose(model)

    const expected = groupByEqualCenter(original)
    // 1 つの顔を分け合うメッシュが含まれていること
    expect(expected.length).toBeLessThan(collectMorphMeshes(original).size)
    expect(groupByEqualCenter(vrm)).toEqual(expected)
    expect(groupByEqualCenter(reloaded)).toEqual(expected)
  })
})
