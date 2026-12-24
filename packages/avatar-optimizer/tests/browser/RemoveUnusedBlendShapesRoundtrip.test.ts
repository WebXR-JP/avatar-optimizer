import type { VRM } from '@pixiv/three-vrm'
import { Mesh } from 'three'
import { describe, expect, it } from 'vitest'
import {
  exportVRM,
  loadVRM,
  optimizeModel,
  removeUnusedBlendShapes,
} from '../../src'

/**
 * メッシュごとの有効なモーフ差分ベクトル合計を計算する
 *
 * optimizeModel はインデックスから参照されない頂点を取り除く（残る頂点の順序は変わらない）ため、
 * 参照される頂点だけを頂点番号順に並べ、最適化の前後で比べられるようにする
 */
function captureExpressionMorphState(vrm: VRM): Map<string, Float32Array> {
  const result = new Map<string, Float32Array>()

  vrm.scene.traverse((obj) => {
    if (!(obj instanceof Mesh)) return
    const influences = obj.morphTargetInfluences
    const posTargets = obj.geometry.morphAttributes.position
    if (!influences || !posTargets || posTargets.length === 0) return

    const usedVertices = [...new Set(obj.geometry.index!.array)].sort(
      (a, b) => a - b,
    )
    const accum = new Float32Array(usedVertices.length * 3)
    let hasNonZero = false

    for (let ti = 0; ti < posTargets.length; ti++) {
      const weight = influences[ti] ?? 0
      if (weight === 0) continue
      hasNonZero = true
      const attr = posTargets[ti]
      usedVertices.forEach((vi, i) => {
        accum[i * 3 + 0] += weight * attr.getX(vi)
        accum[i * 3 + 1] += weight * attr.getY(vi)
        accum[i * 3 + 2] += weight * attr.getZ(vi)
      })
    }

    if (hasNonZero) {
      result.set(obj.name, accum)
    }
  })

  return result
}

describe('RemoveUnusedBlendShapes Roundtrip', () => {
  it('AliciaSolid.vrm で未参照 BlendShape を削除しても全表情の変形結果が一致し、出力サイズが削減される', async () => {
    const response = await fetch('/AliciaSolid.vrm')
    const originalBuffer = await response.arrayBuffer()

    // 1. 元 VRM の全表情による変形結果を記録
    const origLoaded = await loadVRM(originalBuffer)
    expect(origLoaded.isOk()).toBe(true)
    if (origLoaded.isErr()) return
    const origVRM = origLoaded.value

    const exprNames =
      origVRM.expressionManager?.expressions.map((e) => e.expressionName) ?? []
    expect(exprNames.length).toBeGreaterThan(0)

    const expectedByExpression = new Map<string, Map<string, Float32Array>>()
    for (const name of exprNames) {
      origVRM.expressionManager?.resetValues()
      origVRM.expressionManager?.setValue(name, 1.0)
      origVRM.expressionManager?.update()
      expectedByExpression.set(name, captureExpressionMorphState(origVRM))
    }

    // 2. removeUnusedBlendShapes: false で最適化＋エクスポートしたサイズを取得
    const baseLoaded = await loadVRM(originalBuffer)
    expect(baseLoaded.isOk()).toBe(true)
    if (baseLoaded.isErr()) return
    const baseVRM = baseLoaded.value

    const baseOpt = await optimizeModel(baseVRM, {
      migrateVRM0ToVRM1: false,
      removeUnusedBlendShapes: false,
    })
    expect(baseOpt.isOk()).toBe(true)
    if (baseOpt.isOk()) {
      expect(baseOpt.value.statistics.blendShapes).toBeUndefined()
    }
    const baseExport = await exportVRM(baseVRM)
    expect(baseExport.isOk()).toBe(true)
    if (baseExport.isErr()) return

    // 3. removeUnusedBlendShapes: true で最適化＋エクスポート＋再ロード
    const prunedLoaded = await loadVRM(originalBuffer)
    expect(prunedLoaded.isOk()).toBe(true)
    if (prunedLoaded.isErr()) return
    const prunedVRM = prunedLoaded.value

    const prunedOpt = await optimizeModel(prunedVRM, {
      migrateVRM0ToVRM1: false,
      removeUnusedBlendShapes: true,
    })
    expect(prunedOpt.isOk()).toBe(true)
    if (prunedOpt.isErr()) return

    const blendStats = prunedOpt.value.statistics.blendShapes
    expect(blendStats).toBeDefined()
    expect(blendStats!.removedBlendShapeCount).toBeGreaterThan(0)
    expect(blendStats!.remainingBlendShapeCount).toBeGreaterThan(0)

    // 最適化直後（エクスポート前）の段階で全表情の変形結果が一致すること
    for (const name of exprNames) {
      prunedVRM.expressionManager?.resetValues()
      prunedVRM.expressionManager?.setValue(name, 1.0)
      prunedVRM.expressionManager?.update()

      const actualMap = captureExpressionMorphState(prunedVRM)
      const expectedMap = expectedByExpression.get(name)!

      expect(actualMap.size, `pre-export ${name}`).toBe(expectedMap.size)
      for (const [meshName, expectedArr] of expectedMap) {
        const actualArr = actualMap.get(meshName)
        expect(actualArr, `pre-export ${name} / ${meshName}`).toBeDefined()
        expect(actualArr!.length, `pre-export ${name} / ${meshName} len`).toBe(
          expectedArr.length,
        )
        for (let i = 0; i < expectedArr.length; i++) {
          expect(
            actualArr![i],
            `pre-export ${name} / ${meshName} / idx=${i}`,
          ).toBeCloseTo(expectedArr[i], 4)
        }
      }
    }
    prunedVRM.expressionManager?.resetValues()
    prunedVRM.expressionManager?.update()

    const prunedExport = await exportVRM(prunedVRM)
    expect(prunedExport.isOk()).toBe(true)
    if (prunedExport.isErr()) return

    // 未使用 BlendShape 削除版の方がファイルサイズが小さいこと
    expect(prunedExport.value.byteLength).toBeLessThan(
      baseExport.value.byteLength,
    )

    const reloadedRes = await loadVRM(prunedExport.value)
    expect(reloadedRes.isOk()).toBe(true)
    if (reloadedRes.isErr()) return
    const reloadedVRM = reloadedRes.value

    // 4. 再ロード後の全表情の変形結果が元モデルと一致すること
    for (const name of exprNames) {
      reloadedVRM.expressionManager?.resetValues()
      reloadedVRM.expressionManager?.setValue(name, 1.0)
      reloadedVRM.expressionManager?.update()

      const actualMap = captureExpressionMorphState(reloadedVRM)
      const expectedMap = expectedByExpression.get(name)!

      expect(actualMap.size).toBe(expectedMap.size)
      for (const [meshName, expectedArr] of expectedMap) {
        const actualArr = actualMap.get(meshName)
        expect(actualArr, `${name} / ${meshName}`).toBeDefined()
        expect(actualArr!.length, `${name} / ${meshName} len`).toBe(
          expectedArr.length,
        )
        for (let i = 0; i < expectedArr.length; i++) {
          expect(actualArr![i], `${name} / ${meshName} / idx=${i}`).toBeCloseTo(
            expectedArr[i],
            4,
          )
        }
      }
    }
  })

  it('VRM1_Constraint_Twist_Sample.vrm (VRM 1.0) でも表情と morphTargetDictionary が整合してラウンドトリップできる', async () => {
    const response = await fetch('/VRM1_Constraint_Twist_Sample.vrm')
    const buffer = await response.arrayBuffer()

    const origLoaded = await loadVRM(buffer)
    expect(origLoaded.isOk()).toBe(true)
    if (origLoaded.isErr()) return
    const origVRM = origLoaded.value

    const exprNames =
      origVRM.expressionManager?.expressions.map((e) => e.expressionName) ?? []
    expect(exprNames.length).toBeGreaterThan(0)

    const expectedByExpression = new Map<string, Map<string, Float32Array>>()
    for (const name of exprNames) {
      origVRM.expressionManager?.resetValues()
      origVRM.expressionManager?.setValue(name, 1.0)
      origVRM.expressionManager?.update()
      expectedByExpression.set(name, captureExpressionMorphState(origVRM))
    }

    const optLoaded = await loadVRM(buffer)
    expect(optLoaded.isOk()).toBe(true)
    if (optLoaded.isErr()) return
    const optVRM = optLoaded.value

    const optResult = await optimizeModel(optVRM, {
      removeUnusedBlendShapes: true,
    })
    expect(optResult.isOk()).toBe(true)
    if (optResult.isErr()) return

    expect(
      optResult.value.statistics.blendShapes?.removedBlendShapeCount,
    ).toBeGreaterThan(0)

    // pre-export check for VRM1
    for (const name of exprNames) {
      optVRM.expressionManager?.resetValues()
      optVRM.expressionManager?.setValue(name, 1.0)
      optVRM.expressionManager?.update()
      const actualMap = captureExpressionMorphState(optVRM)
      const expectedMap = expectedByExpression.get(name)!
      expect(actualMap.size, `vrm1 pre-export ${name}`).toBe(expectedMap.size)
      for (const [meshName, expectedArr] of expectedMap) {
        const actualArr = actualMap.get(meshName)
        expect(actualArr, `vrm1 pre-export ${name} / ${meshName}`).toBeDefined()
        for (let i = 0; i < expectedArr.length; i++) {
          expect(
            actualArr![i],
            `vrm1 pre-export ${name} / ${meshName} / ${i}`,
          ).toBeCloseTo(expectedArr[i], 4)
        }
      }
    }
    optVRM.expressionManager?.resetValues()
    optVRM.expressionManager?.update()

    const exportedRes = await exportVRM(optVRM)
    expect(exportedRes.isOk()).toBe(true)
    if (exportedRes.isErr()) return

    const reloadedRes = await loadVRM(exportedRes.value)
    expect(reloadedRes.isOk()).toBe(true)
    if (reloadedRes.isErr()) return
    const reloadedVRM = reloadedRes.value

    // morphTargetDictionary と morphTargetInfluences の長さ・インデックス整合性を検証
    reloadedVRM.scene.traverse((obj) => {
      if (!(obj instanceof Mesh)) return
      if (obj.morphTargetInfluences && obj.morphTargetDictionary) {
        const values = Object.values(obj.morphTargetDictionary)
        expect(values.length).toBe(obj.morphTargetInfluences.length)
        const sorted = [...values].sort((a, b) => a - b)
        expect(sorted).toEqual(
          Array.from({ length: obj.morphTargetInfluences.length }, (_, i) => i),
        )
      }
    })

    for (const name of exprNames) {
      reloadedVRM.expressionManager?.resetValues()
      reloadedVRM.expressionManager?.setValue(name, 1.0)
      reloadedVRM.expressionManager?.update()

      const actualMap = captureExpressionMorphState(reloadedVRM)
      const expectedMap = expectedByExpression.get(name)!

      expect(actualMap.size).toBe(expectedMap.size)
      for (const [meshName, expectedArr] of expectedMap) {
        const actualArr = actualMap.get(meshName)
        expect(actualArr, `${name} / ${meshName}`).toBeDefined()
        expect(actualArr!.length, `${name} / ${meshName} len`).toBe(
          expectedArr.length,
        )
        for (let i = 0; i < expectedArr.length; i++) {
          expect(actualArr![i], `${name} / ${meshName} / idx=${i}`).toBeCloseTo(
            expectedArr[i],
            4,
          )
        }
      }
    }
  })

  it('非ゼロ influence の未参照 BlendShape をベイクした頂点が export→reimport 後も一致する', async () => {
    const response = await fetch('/AliciaSolid.vrm')
    const originalBuffer = await response.arrayBuffer()

    const loaded = await loadVRM(originalBuffer)
    expect(loaded.isOk()).toBe(true)
    if (loaded.isErr()) return
    const vrm = loaded.value

    // expression から参照されている (mesh, index) を集める
    const usedByMesh = new Map<Mesh, Set<number>>()
    for (const expression of vrm.expressionManager?.expressions ?? []) {
      for (const bind of expression.binds) {
        const morphBind = bind as unknown as {
          primitives?: Mesh[]
          index?: number
        }
        if (!morphBind.primitives || typeof morphBind.index !== 'number') {
          continue
        }
        for (const primitive of morphBind.primitives) {
          let used = usedByMesh.get(primitive)
          if (!used) {
            used = new Set<number>()
            usedByMesh.set(primitive, used)
          }
          used.add(morphBind.index)
        }
      }
    }

    // 非ゼロの差分を持つ未参照ターゲットがある最初のメッシュを選ぶ
    const unusedInfluence = 0.5
    let targetMesh: Mesh | undefined
    let unusedIndex = -1
    vrm.scene.traverse((obj) => {
      if (targetMesh || !(obj instanceof Mesh)) return
      if (!obj.morphTargetInfluences) return
      const posTargets = obj.geometry.morphAttributes.position
      if (!posTargets || posTargets.length === 0) return
      const used = usedByMesh.get(obj)
      const vertexCount = obj.geometry.getAttribute('position').count
      for (let ti = 0; ti < posTargets.length; ti++) {
        if (used?.has(ti)) continue
        const attr = posTargets[ti]
        let hasNonZeroDelta = false
        for (let vi = 0; vi < vertexCount && !hasNonZeroDelta; vi++) {
          for (let c = 0; c < 3; c++) {
            if (attr.getComponent(vi, c) !== 0) {
              hasNonZeroDelta = true
              break
            }
          }
        }
        if (hasNonZeroDelta) {
          targetMesh = obj
          unusedIndex = ti
          return
        }
      }
    })
    expect(
      targetMesh,
      '未参照 BlendShape を持つメッシュが見つかること',
    ).toBeDefined()
    if (!targetMesh) return
    const mesh: Mesh = targetMesh
    const meshName = mesh.name
    const vertexCount = mesh.geometry.getAttribute('position').count

    // ベイク後の期待値を、現在の influence で手計算する
    const morphAttr = mesh.geometry.morphAttributes.position![unusedIndex]
    const isRelative = mesh.geometry.morphTargetsRelative
    const expected = Array.from(
      mesh.geometry.getAttribute('position').array as ArrayLike<number>,
    )
    for (let vi = 0; vi < vertexCount; vi++) {
      for (let c = 0; c < 3; c++) {
        const baseValue = expected[vi * 3 + c]
        const morphValue = morphAttr.getComponent(vi, c)
        const delta = isRelative ? morphValue : morphValue - baseValue
        expected[vi * 3 + c] = baseValue + unusedInfluence * delta
      }
    }

    mesh.morphTargetInfluences![unusedIndex] = unusedInfluence
    const pruneResult = removeUnusedBlendShapes(vrm)
    expect(pruneResult.isOk()).toBe(true)
    if (pruneResult.isErr()) return
    expect(pruneResult.value.bakedBlendShapeCount).toBeGreaterThan(0)
    expect(pruneResult.value.bakedMeshCount).toBeGreaterThan(0)

    const bakedBeforeExport = Array.from(
      mesh.geometry.getAttribute('position').array as ArrayLike<number>,
    )
    expect(bakedBeforeExport.length).toBe(expected.length)
    for (let i = 0; i < expected.length; i++) {
      expect(bakedBeforeExport[i], `pre-export idx=${i}`).toBeCloseTo(
        expected[i],
        4,
      )
    }

    const exported = await exportVRM(vrm)
    expect(exported.isOk()).toBe(true)
    if (exported.isErr()) return

    const reloaded = await loadVRM(exported.value)
    expect(reloaded.isOk()).toBe(true)
    if (reloaded.isErr()) return

    let reloadedMesh: Mesh | undefined
    reloaded.value.scene.traverse((obj) => {
      if (reloadedMesh || !(obj instanceof Mesh)) return
      if (obj.name !== meshName) return
      if (obj.geometry.getAttribute('position').count !== vertexCount) return
      reloadedMesh = obj
    })
    expect(
      reloadedMesh,
      `再読み込み後に ${meshName} が見つかること`,
    ).toBeDefined()
    if (!reloadedMesh) return
    const meshAfterReload: Mesh = reloadedMesh
    const actual = Array.from(
      meshAfterReload.geometry.getAttribute('position')
        .array as ArrayLike<number>,
    )
    expect(actual.length).toBe(expected.length)
    for (let i = 0; i < expected.length; i++) {
      expect(actual[i], `post-reload idx=${i}`).toBeCloseTo(expected[i], 4)
    }
  })
})
