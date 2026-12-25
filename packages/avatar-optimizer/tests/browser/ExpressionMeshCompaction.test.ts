import type { VRM } from '@pixiv/three-vrm'
import { Mesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  exportVRM,
  loadVRM,
  optimizeModel,
  type OptimizeModelOptions,
} from '../../src'
import {
  BOUNDS_VERTEX_COUNT,
  countUnreferencedVertices,
} from '../../src/util/mesh/compact-geometry'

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

/** 描画順（奥行きの並べ替え）の基準になる、メッシュごとの境界球の中心を集める */
function captureSortCenters(vrm: VRM): Map<string, Float32Array> {
  return new Map(
    [...collectMorphMeshes(vrm)].map(([name, mesh]) => {
      const center = mesh.geometry.boundingSphere!.center.clone()
      return [
        name,
        new Float32Array(center.applyMatrix4(mesh.matrixWorld).toArray()),
      ]
    }),
  )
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
      const expectedCenters = captureSortCenters(vrm)
      const originalVertexCount = countVertices()
      expect(expected.size).toBeGreaterThan(0)
      ;(await optimizeModel(vrm, options))._unsafeUnwrap()

      const rotated = options.migrateVRM0ToVRM1 === true
      expect(countVertices()).toBeLessThan(originalVertexCount)
      for (const mesh of collectMorphMeshes(vrm).values()) {
        expect(countUnreferencedVertices(mesh.geometry)).toBeLessThanOrEqual(
          BOUNDS_VERTEX_COUNT,
        )
      }
      expect(
        maxDeviation(captureExpressionPositions(vrm), expected, rotated),
      ).toBeLessThan(1e-5)

      const exported = (await exportVRM(vrm))._unsafeUnwrap()
      const reloaded = (await loadVRM(exported))._unsafeUnwrap()
      expect(
        maxDeviation(captureExpressionPositions(reloaded), expected, rotated),
      ).toBeLessThan(1e-5)
      expect(
        maxDeviation(captureSortCenters(reloaded), expectedCenters, rotated),
      ).toBeLessThan(1e-5)
    },
  )
})
