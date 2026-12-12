import {
  MToonMaterial,
  VRM,
  VRMExpression,
  VRMExpressionManager,
  VRMExpressionMorphTargetBind,
} from '@pixiv/three-vrm'
import { MeshoptSimplifier } from 'meshoptimizer'
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  Int16BufferAttribute,
  InterleavedBuffer,
  InterleavedBufferAttribute,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  SkinnedMesh,
  Sphere,
  Vector3,
} from 'three'
import { beforeAll, describe, expect, it } from 'vitest'
import { optimizeModel } from '../../src/avatar-optimizer'
import { removeUnusedBlendShapes } from '../../src/process/remove-unused-blend-shapes'

function createMorphMesh(options: {
  name: string
  targetNames?: string[]
  deltas: number[][]
  withNormals?: boolean
  material?: MeshBasicMaterial | MToonMaterial
  sharedGeometry?: BufferGeometry
}): Mesh {
  const {
    name,
    targetNames,
    deltas,
    withNormals = true,
    material = new MeshBasicMaterial(),
    sharedGeometry,
  } = options

  let geometry: BufferGeometry
  if (sharedGeometry) {
    geometry = sharedGeometry
  } else {
    geometry = new BufferGeometry()
    const basePositions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    geometry.setAttribute('position', new BufferAttribute(basePositions, 3))
    geometry.setIndex([0, 1, 2])
    if (withNormals) {
      geometry.setAttribute(
        'normal',
        new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3),
      )
    }

    geometry.morphAttributes.position = deltas.map(([dx, dy, dz]) => {
      return new BufferAttribute(
        new Float32Array([dx, dy, dz, dx, dy, dz, dx, dy, dz]),
        3,
      )
    })
    if (withNormals) {
      geometry.morphAttributes.normal = deltas.map(([dx]) => {
        return new BufferAttribute(
          new Float32Array([dx, 0, 0, dx, 0, 0, dx, 0, 0]),
          3,
        )
      })
    }
    geometry.morphTargetsRelative = true
  }

  const mesh = new Mesh(geometry, material)
  mesh.name = name
  mesh.updateMorphTargets()

  if (targetNames && mesh.morphTargetInfluences) {
    const dict: Record<string, number> = {}
    targetNames.forEach((tName, idx) => {
      dict[tName] = idx
    })
    mesh.morphTargetDictionary = dict
  }

  return mesh
}

function createMockVRM(
  meshes: Mesh[],
  expressionManager: VRMExpressionManager | null,
): VRM {
  const scene = new Object3D()
  meshes.forEach((m) => scene.add(m))
  return {
    scene,
    expressionManager,
  } as unknown as VRM
}

function computeEffectiveMorphDelta(
  mesh: Mesh,
  vertexIndex = 0,
): [number, number, number] {
  const influences = mesh.morphTargetInfluences ?? []
  const posTargets = mesh.geometry.morphAttributes.position ?? []
  let x = 0
  let y = 0
  let z = 0
  for (let i = 0; i < posTargets.length; i++) {
    const w = influences[i] ?? 0
    if (w === 0) continue
    const attr = posTargets[i]
    x += w * attr.getX(vertexIndex)
    y += w * attr.getY(vertexIndex)
    z += w * attr.getZ(vertexIndex)
  }
  return [x, y, z]
}

function registerMorphExpression(
  manager: VRMExpressionManager,
  name: string,
  primitives: Mesh[],
  index: number,
  weight = 1,
): VRMExpression {
  const expression = new VRMExpression(name)
  expression.addBind(
    new VRMExpressionMorphTargetBind({ primitives, index, weight }),
  )
  manager.registerExpression(expression)
  return expression
}

function expectArrayClose(
  actual: ArrayLike<number>,
  expected: readonly number[],
): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < expected.length; i++) {
    expect(actual[i], `index=${i}`).toBeCloseTo(expected[i], 6)
  }
}

function attributeValues(geometry: BufferGeometry, name: string): number[] {
  return Array.from(geometry.getAttribute(name).array as ArrayLike<number>)
}

describe('removeUnusedBlendShapes', () => {
  beforeAll(async () => {
    await MeshoptSimplifier.ready
  })

  it('表情から未参照の BlendShape のみを削除し、参照済みの配列・辞書・bind.index をリマップする', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['unused0', 'happy', 'unused1', 'blink', 'unused2'],
      deltas: [
        [10, 0, 0],
        [0, 1, 0],
        [0, 20, 0],
        [0, 0, 2],
        [30, 30, 30],
      ],
    })

    const manager = new VRMExpressionManager()
    const happyExpr = new VRMExpression('happy')
    happyExpr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 1,
        weight: 0.8,
      }),
    )
    const blinkExpr = new VRMExpression('blink')
    blinkExpr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 3,
        weight: 1.0,
      }),
    )
    // weight === 0 でも登録されていれば保持対象
    const zeroExpr = new VRMExpression('neutral')
    zeroExpr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 1,
        weight: 0,
      }),
    )
    manager.registerExpression(happyExpr)
    manager.registerExpression(blinkExpr)
    manager.registerExpression(zeroExpr)

    const vrm = createMockVRM([mesh], manager)

    // 最適化前の適用結果を記録
    manager.setValue('happy', 1)
    manager.update()
    const expectedHappyDelta = computeEffectiveMorphDelta(mesh)
    manager.resetValues()
    manager.setValue('blink', 1)
    manager.update()
    const expectedBlinkDelta = computeEffectiveMorphDelta(mesh)
    manager.resetValues()
    manager.update()

    let disposedEventCount = 0
    mesh.geometry.addEventListener('dispose', () => {
      disposedEventCount++
    })

    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)
    if (result.isErr()) return

    expect(result.value).toEqual({
      processedMeshCount: 1,
      originalBlendShapeCount: 5,
      removedBlendShapeCount: 3,
      remainingBlendShapeCount: 2,
      bakedBlendShapeCount: 0,
      bakedMeshCount: 0,
      discardedNonZeroBlendShapeCount: 0,
    })

    expect(mesh.geometry.morphAttributes.position).toHaveLength(2)
    expect(mesh.geometry.morphAttributes.normal).toHaveLength(2)
    expect(mesh.geometry.morphTargetsRelative).toBe(true)
    expect(mesh.morphTargetInfluences).toHaveLength(2)
    expect(mesh.morphTargetDictionary).toEqual({
      happy: 0,
      blink: 1,
    })
    expect(disposedEventCount).toBe(1)

    // bind.index が新インデックスに更新されていること
    expect((happyExpr.binds[0] as VRMExpressionMorphTargetBind).index).toBe(0)
    expect((blinkExpr.binds[0] as VRMExpressionMorphTargetBind).index).toBe(1)
    expect((zeroExpr.binds[0] as VRMExpressionMorphTargetBind).index).toBe(0)

    // 最適化後の表情適用結果が一致すること
    manager.setValue('happy', 1)
    manager.update()
    expect(computeEffectiveMorphDelta(mesh)).toEqual(expectedHappyDelta)
    manager.resetValues()
    manager.setValue('blink', 1)
    manager.update()
    expect(computeEffectiveMorphDelta(mesh)).toEqual(expectedBlinkDelta)
  })

  it('全 BlendShape が未参照のメッシュは morphAttributes / morphTargetInfluences / dictionary を完全に除去する', () => {
    const mesh = createMorphMesh({
      name: 'eye',
      targetNames: ['unused0', 'unused1'],
      deltas: [
        [1, 0, 0],
        [0, 1, 0],
      ],
    })
    const vrm = createMockVRM([mesh], new VRMExpressionManager())

    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)
    if (result.isErr()) return

    expect(result.value).toEqual({
      processedMeshCount: 1,
      originalBlendShapeCount: 2,
      removedBlendShapeCount: 2,
      remainingBlendShapeCount: 0,
      bakedBlendShapeCount: 0,
      bakedMeshCount: 0,
      discardedNonZeroBlendShapeCount: 0,
    })
    expect(mesh.geometry.morphAttributes).toEqual({})
    expect(mesh.geometry.morphTargetsRelative).toBe(false)
    expect(mesh.morphTargetInfluences).toBeUndefined()
    expect(mesh.morphTargetDictionary).toBeUndefined()
  })

  it('全 BlendShape が参照済みの場合は何も削除しない', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['a', 'b'],
      deltas: [
        [1, 0, 0],
        [0, 1, 0],
      ],
    })
    const manager = new VRMExpressionManager()
    const expr = new VRMExpression('aa')
    expr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 0,
        weight: 1,
      }),
    )
    expr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 1,
        weight: 1,
      }),
    )
    manager.registerExpression(expr)

    const vrm = createMockVRM([mesh], manager)
    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)
    if (result.isErr()) return

    expect(result.value).toEqual({
      processedMeshCount: 1,
      originalBlendShapeCount: 2,
      removedBlendShapeCount: 0,
      remainingBlendShapeCount: 2,
      bakedBlendShapeCount: 0,
      bakedMeshCount: 0,
      discardedNonZeroBlendShapeCount: 0,
    })
    expect(mesh.geometry.morphAttributes.position).toHaveLength(2)
    expect(mesh.morphTargetDictionary).toEqual({ a: 0, b: 1 })
  })

  it('expressionManager が null の場合は全 BlendShape を削除する', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['a'],
      deltas: [[1, 0, 0]],
    })
    const vrm = createMockVRM([mesh], null)

    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)
    if (result.isErr()) return

    expect(result.value.removedBlendShapeCount).toBe(1)
    expect(result.value.remainingBlendShapeCount).toBe(0)
    expect(mesh.morphTargetInfluences).toBeUndefined()
  })

  it('1 つの bind が複数 primitives を指し、リマップ後インデックスが異なる場合は bind を分割する', () => {
    const meshA = createMorphMesh({
      name: 'meshA',
      targetNames: ['unused', 'shared'],
      deltas: [
        [10, 0, 0],
        [0, 1, 0],
      ],
    })
    const meshB = createMorphMesh({
      name: 'meshB',
      targetNames: ['onlyB', 'shared'],
      deltas: [
        [0, 0, 5],
        [0, 2, 0],
      ],
    })

    const manager = new VRMExpressionManager()
    const exprOnlyB = new VRMExpression('ih')
    exprOnlyB.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [meshB],
        index: 0,
        weight: 1,
      }),
    )
    const exprShared = new VRMExpression('aa')
    exprShared.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [meshA, meshB],
        index: 1,
        weight: 0.7,
      }),
    )
    manager.registerExpression(exprOnlyB)
    manager.registerExpression(exprShared)

    const vrm = createMockVRM([meshA, meshB], manager)
    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)
    if (result.isErr()) return

    // meshA では old 1 -> new 0, meshB では old 1 -> new 1 にリマップされるため分割される
    expect(exprShared.binds).toHaveLength(2)
    manager.setValue('aa', 1)
    manager.update()
    expect(computeEffectiveMorphDelta(meshA)).toEqual([0, 0.7, 0])
    expect(computeEffectiveMorphDelta(meshB)).toEqual([0, 1.4, 0])
  })

  it('共有 BufferGeometry を持つメッシュ間で保持インデックスが同じなら共有を維持し、異なるなら浅いクローンで分離する', () => {
    const baseMesh = createMorphMesh({
      name: 'base',
      targetNames: ['m0', 'm1', 'm2'],
      deltas: [
        [1, 0, 0],
        [0, 2, 0],
        [0, 0, 3],
      ],
    })
    const sharedGeo = baseMesh.geometry

    // 同一保持セット (mesh1, mesh2 はどちらも index 1 を使用)
    const mesh1 = createMorphMesh({
      name: 'mesh1',
      targetNames: ['m0', 'm1', 'm2'],
      deltas: [],
      sharedGeometry: sharedGeo,
    })
    const mesh2 = createMorphMesh({
      name: 'mesh2',
      targetNames: ['m0', 'm1', 'm2'],
      deltas: [],
      sharedGeometry: sharedGeo,
    })
    // 異なる保持セット (mesh3 は index 2 を使用)
    const mesh3 = createMorphMesh({
      name: 'mesh3',
      targetNames: ['m0', 'm1', 'm2'],
      deltas: [],
      sharedGeometry: sharedGeo,
    })

    const manager = new VRMExpressionManager()
    const expr1 = new VRMExpression('aa')
    expr1.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh1, mesh2],
        index: 1,
        weight: 1,
      }),
    )
    const expr2 = new VRMExpression('ih')
    expr2.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh3],
        index: 2,
        weight: 1,
      }),
    )
    manager.registerExpression(expr1)
    manager.registerExpression(expr2)

    const vrm = createMockVRM([mesh1, mesh2, mesh3], manager)
    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)

    expect(mesh1.geometry).toBe(mesh2.geometry)
    expect(mesh1.geometry).not.toBe(mesh3.geometry)
    // 頂点属性バッファは共有されている
    expect(mesh1.geometry.getAttribute('position')).toBe(
      mesh3.geometry.getAttribute('position'),
    )

    manager.setValue('aa', 1)
    manager.setValue('ih', 1)
    manager.update()
    expect(computeEffectiveMorphDelta(mesh1)).toEqual([0, 2, 0])
    expect(computeEffectiveMorphDelta(mesh2)).toEqual([0, 2, 0])
    expect(computeEffectiveMorphDelta(mesh3)).toEqual([0, 0, 3])
  })

  it('morphTargetDictionary が undefined や範囲外 bind.index を含んでいても安全に動作する', () => {
    const mesh = createMorphMesh({
      name: 'noDict',
      deltas: [
        [1, 0, 0],
        [0, 1, 0],
      ],
    })
    mesh.morphTargetDictionary = undefined

    const manager = new VRMExpressionManager()
    const expr = new VRMExpression('aa')
    expr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 1,
        weight: 1,
      }),
    )
    // 範囲外インデックス
    expr.addBind(
      new VRMExpressionMorphTargetBind({
        primitives: [mesh],
        index: 99,
        weight: 1,
      }),
    )
    manager.registerExpression(expr)

    const vrm = createMockVRM([mesh], manager)
    const result = removeUnusedBlendShapes(vrm)
    expect(result.isOk()).toBe(true)
    if (result.isErr()) return

    expect(result.value.removedBlendShapeCount).toBe(1)
    expect(result.value.remainingBlendShapeCount).toBe(1)
    expect(mesh.morphTargetDictionary).toBeUndefined()
    expect((expr.binds[0] as VRMExpressionMorphTargetBind).index).toBe(0)
    expect((expr.binds[1] as VRMExpressionMorphTargetBind).index).toBe(99)
  })

  it('既定では非ゼロ influence の未参照 BlendShape の変形を base 頂点へ焼き込み、元の配列は書き換えない', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['unused', 'happy'],
      deltas: [
        [2, 0, 0],
        [0, 1, 0],
      ],
    })
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'happy', [mesh], 1)
    mesh.morphTargetInfluences = [0.5, 0]
    const originalPosition = mesh.geometry.getAttribute('position')
    const originalPositionValues = Array.from(originalPosition.array)

    const result = removeUnusedBlendShapes(createMockVRM([mesh], manager))

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(1)
    expect(result.value.bakedMeshCount).toBe(1)
    expect(result.value.discardedNonZeroBlendShapeCount).toBe(0)
    expect(result.value.removedBlendShapeCount).toBe(1)
    // base (0,0,0)/(1,0,0)/(0,1,0) + 0.5 * (2,0,0)
    expectArrayClose(
      attributeValues(mesh.geometry, 'position'),
      [1, 0, 0, 2, 0, 0, 1, 1, 0],
    )
    // normal は (0,0,1) + 0.5 * (2,0,0) = (1,0,1) を再正規化したもの
    const normals = attributeValues(mesh.geometry, 'normal')
    const invSqrt2 = Math.SQRT1_2
    expect(normals[0]).toBeCloseTo(invSqrt2, 6)
    expect(normals[1]).toBeCloseTo(0, 6)
    expect(normals[2]).toBeCloseTo(invSqrt2, 6)
    expect(mesh.geometry.getAttribute('position')).not.toBe(originalPosition)
    expect(Array.from(originalPosition.array)).toEqual(originalPositionValues)
    expect(mesh.geometry.morphAttributes.position).toHaveLength(1)
  })

  it('ベイク後の normal は単位長に再正規化される', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
    )
    geometry.setAttribute(
      'normal',
      new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.position = [
      new BufferAttribute(new Float32Array(9), 3),
    ]
    geometry.morphAttributes.normal = [
      new BufferAttribute(new Float32Array([3, 4, 0, 3, 4, 0, 3, 4, 0]), 3),
    ]
    geometry.morphTargetsRelative = true
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'normalBake'
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences = [1]

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh], new VRMExpressionManager()),
    )

    expect(result.isOk()).toBe(true)
    const normals = attributeValues(geometry, 'normal')
    const length = Math.sqrt(26)
    expectArrayClose(normals.slice(0, 3), [3 / length, 4 / length, 1 / length])
    expect(
      Math.sqrt(normals[0] ** 2 + normals[1] ** 2 + normals[2] ** 2),
    ).toBeCloseTo(1, 6)
  })

  it('負値と 1 超の influence は clamp せず線形に焼き込む', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['neg', 'big', 'kept'],
      deltas: [
        [2, 0, 0],
        [0, 1, 0],
        [0, 0, 5],
      ],
    })
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'kept', [mesh], 2)
    mesh.morphTargetInfluences = [-0.5, 2, 0]

    const result = removeUnusedBlendShapes(createMockVRM([mesh], manager))

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(2)
    expect(result.value.bakedMeshCount).toBe(1)
    // base + (-0.5)*(2,0,0) + 2*(0,1,0)
    expectArrayClose(
      attributeValues(mesh.geometry, 'position'),
      [-1, 2, 0, 0, 2, 0, -1, 3, 0],
    )
  })

  it('influence が全て 0 の場合は base 属性の identity を保つ', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['unused', 'happy'],
      deltas: [
        [10, 0, 0],
        [0, 1, 0],
      ],
    })
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'happy', [mesh], 1)
    const originalPosition = mesh.geometry.getAttribute('position')
    const originalNormal = mesh.geometry.getAttribute('normal')

    const result = removeUnusedBlendShapes(createMockVRM([mesh], manager))

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(0)
    expect(result.value.bakedMeshCount).toBe(0)
    expect(mesh.geometry.getAttribute('position')).toBe(originalPosition)
    expect(mesh.geometry.getAttribute('normal')).toBe(originalNormal)
  })

  it('共有ジオメトリでベイク重みが同じメッシュ間では in-place で共有を維持する', () => {
    const baseMesh = createMorphMesh({
      name: 'base',
      targetNames: ['unused', 'used'],
      deltas: [
        [2, 0, 0],
        [0, 1, 0],
      ],
    })
    const sharedGeometry = baseMesh.geometry
    const mesh1 = createMorphMesh({
      name: 'mesh1',
      targetNames: ['unused', 'used'],
      deltas: [],
      sharedGeometry,
    })
    const mesh2 = createMorphMesh({
      name: 'mesh2',
      targetNames: ['unused', 'used'],
      deltas: [],
      sharedGeometry,
    })
    mesh1.morphTargetInfluences = [0.5, 0]
    mesh2.morphTargetInfluences = [0.5, 0]
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'aa', [mesh1, mesh2], 1)

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh1, mesh2], manager),
    )

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(2)
    expect(result.value.bakedMeshCount).toBe(2)
    expect(mesh1.geometry).toBe(sharedGeometry)
    expect(mesh2.geometry).toBe(sharedGeometry)
    expectArrayClose(
      attributeValues(sharedGeometry, 'position'),
      [1, 0, 0, 2, 0, 0, 1, 1, 0],
    )
  })

  it('共有ジオメトリでベイク重みが異なるメッシュは clone されて互いに干渉しない', () => {
    const baseMesh = createMorphMesh({
      name: 'base',
      targetNames: ['unused', 'used'],
      deltas: [
        [2, 0, 0],
        [0, 1, 0],
      ],
    })
    const sharedGeometry = baseMesh.geometry
    const makeSharedMesh = (name: string, unusedInfluence: number) => {
      const mesh = createMorphMesh({
        name,
        targetNames: ['unused', 'used'],
        deltas: [],
        sharedGeometry,
      })
      mesh.morphTargetInfluences = [unusedInfluence, 0]
      return mesh
    }
    const mesh1 = makeSharedMesh('mesh1', 0.5)
    const mesh2 = makeSharedMesh('mesh2', 0.5)
    const mesh3 = makeSharedMesh('mesh3', 1)
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'aa', [mesh1, mesh2, mesh3], 1)

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh1, mesh2, mesh3], manager),
    )

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(3)
    expect(result.value.bakedMeshCount).toBe(3)
    // 同じ重みの mesh1 / mesh2 は同じ clone を共有し、重みの異なる mesh3 は別の clone を持つ
    expect(mesh1.geometry).toBe(mesh2.geometry)
    expect(mesh1.geometry).not.toBe(mesh3.geometry)
    expect(mesh1.geometry).not.toBe(sharedGeometry)
    // ベイク重み 0.5: x+1、ベイク重み 1: x+2。互いのベイクが混ざらない
    expectArrayClose(
      attributeValues(mesh1.geometry, 'position'),
      [1, 0, 0, 2, 0, 0, 1, 1, 0],
    )
    expectArrayClose(
      attributeValues(mesh3.geometry, 'position'),
      [2, 0, 0, 3, 0, 0, 2, 1, 0],
    )
    // 元の共有ジオメトリは変更されない
    expectArrayClose(
      attributeValues(sharedGeometry, 'position'),
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
    )
    expect(sharedGeometry.morphAttributes.position).toHaveLength(2)
  })

  it('絶対ターゲットではベイク後に残すターゲットを差分へ変換し描画結果を保つ', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.position = [
      new BufferAttribute(new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]), 3),
      new BufferAttribute(new Float32Array([0, 4, 0, 1, 4, 0, 0, 5, 0]), 3),
    ]
    geometry.morphTargetsRelative = false
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'absolute'
    mesh.updateMorphTargets()
    mesh.morphTargetDictionary = { unused: 0, kept: 1 }
    mesh.morphTargetInfluences = [0.5, 0]
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'kept', [mesh], 1)

    const result = removeUnusedBlendShapes(createMockVRM([mesh], manager))

    expect(result.isOk()).toBe(true)
    expect(geometry.morphTargetsRelative).toBe(true)
    // 焼き込み後の base = 旧 base + 0.5 * (絶対 unused - 旧 base)
    expectArrayClose(
      attributeValues(geometry, 'position'),
      [1, 0, 0, 2, 0, 0, 1, 1, 0],
    )
    // 残すターゲット = 絶対 kept - 旧 base = (0,4,0) の繰り返し
    expect(geometry.morphAttributes.position).toHaveLength(1)
    expectArrayClose(
      Array.from(geometry.morphAttributes.position![0].array),
      [0, 4, 0, 0, 4, 0, 0, 4, 0],
    )
    // 表情を 1.0 にした描画結果がベイク前後の絶対計算と一致する
    manager.setValue('kept', 1)
    manager.update()
    const baseValues = attributeValues(geometry, 'position')
    const deltaValues = Array.from(
      geometry.morphAttributes.position![0].array as ArrayLike<number>,
    )
    const rendered = baseValues.map(
      (value, i) =>
        value + (mesh.morphTargetInfluences?.[0] ?? 0) * deltaValues[i],
    )
    expectArrayClose(rendered, [1, 4, 0, 2, 4, 0, 1, 5, 0])
  })

  it('絶対ターゲットに base 属性の無い morph キーが混ざっても相対形式で整合しエラーにならない', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.position = [
      new BufferAttribute(new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]), 3),
      new BufferAttribute(new Float32Array([0, 4, 0, 1, 4, 0, 0, 5, 0]), 3),
    ]
    // base 属性を持たない morph キー。絶対形式のまま残すと relative=true と不整合になる
    const morphAttributes = geometry.morphAttributes as unknown as Record<
      string,
      BufferAttribute[]
    >
    morphAttributes.tangent = [
      new BufferAttribute(
        new Float32Array([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]),
        4,
      ),
      new BufferAttribute(
        new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]),
        4,
      ),
    ]
    geometry.morphTargetsRelative = false
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'absoluteWithoutTangentBase'
    mesh.updateMorphTargets()
    mesh.morphTargetDictionary = { unused: 0, kept: 1 }
    mesh.morphTargetInfluences = [0.5, 0]
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'kept', [mesh], 1)

    const result = removeUnusedBlendShapes(createMockVRM([mesh], manager))

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(1)
    expect(geometry.morphTargetsRelative).toBe(true)
    // base の無い tangent は変換できないため落とされ、position は差分へ変換される
    expect(
      (geometry.morphAttributes as unknown as Record<string, BufferAttribute[]>)
        .tangent,
    ).toBeUndefined()
    expect(geometry.morphAttributes.position).toHaveLength(1)
    expectArrayClose(
      Array.from(geometry.morphAttributes.position![0].array),
      [0, 4, 0, 0, 4, 0, 0, 4, 0],
    )
    expectArrayClose(
      attributeValues(geometry, 'position'),
      [1, 0, 0, 2, 0, 0, 1, 1, 0],
    )
    manager.setValue('kept', 1)
    manager.update()
    const baseValues = attributeValues(geometry, 'position')
    const deltaValues = Array.from(
      geometry.morphAttributes.position![0].array as ArrayLike<number>,
    )
    const rendered = baseValues.map(
      (value, i) =>
        value + (mesh.morphTargetInfluences?.[0] ?? 0) * deltaValues[i],
    )
    expectArrayClose(rendered, [1, 4, 0, 2, 4, 0, 1, 5, 0])
  })

  it('Int16 の base 属性はベイク後に Float32 になり、SkinnedMesh の境界キャッシュが破棄される', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new Int16BufferAttribute(
        new Int16Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        3,
      ),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.position = [
      new BufferAttribute(new Float32Array([1, 2, 0, 1, 2, 0, 1, 2, 0]), 3),
    ]
    geometry.morphTargetsRelative = true
    const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial())
    mesh.name = 'skinnedInt16'
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences = [1]
    mesh.boundingBox = new Box3(
      new Vector3(-10, -10, -10),
      new Vector3(10, 10, 10),
    )
    mesh.boundingSphere = new Sphere(new Vector3(), 10)

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh], new VRMExpressionManager()),
    )

    expect(result.isOk()).toBe(true)
    const position = geometry.getAttribute('position')
    expect(position).toBeInstanceOf(Float32BufferAttribute)
    expect(position.array).toBeInstanceOf(Float32Array)
    expect(position.normalized).toBe(false)
    expectArrayClose(Array.from(position.array), [1, 2, 0, 11, 2, 0, 1, 12, 0])
    expect(mesh.boundingBox).toBeNull()
    expect(mesh.boundingSphere).toBeNull()
    expect(geometry.boundingBox).not.toBeNull()
    expect(geometry.boundingSphere).not.toBeNull()
  })

  it('インターリーブされた base 属性はベイク後に非インターリーブの Float32 になる', () => {
    const interleavedData = new Float32Array([
      0, 0, 0, 9, 9, 10, 0, 0, 8, 8, 0, 10, 0, 7, 7,
    ])
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new InterleavedBufferAttribute(
        new InterleavedBuffer(interleavedData, 5),
        3,
        0,
      ),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.position = [
      new BufferAttribute(new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]), 3),
    ]
    geometry.morphTargetsRelative = true
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'interleaved'
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences = [1]
    const originalInterleaved = Array.from(interleavedData)

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh], new VRMExpressionManager()),
    )

    expect(result.isOk()).toBe(true)
    const position = geometry.getAttribute('position')
    expect(position).toBeInstanceOf(Float32BufferAttribute)
    expect(position).not.toBeInstanceOf(InterleavedBufferAttribute)
    expect(position.array).toBeInstanceOf(Float32Array)
    expectArrayClose(Array.from(position.array), [1, 0, 0, 11, 0, 0, 1, 10, 0])
    expect(Array.from(interleavedData)).toEqual(originalInterleaved)
  })

  it('正規化 Uint8 の base 属性は逆正規化された値で Float32 へベイクされる', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
    )
    geometry.setAttribute(
      'color',
      new BufferAttribute(
        new Uint8Array([255, 0, 128, 255, 255, 0, 128, 255, 255, 0, 128, 255]),
        4,
        true,
      ),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.color = [
      new BufferAttribute(
        new Float32Array([0.25, 0, 0, 0, 0.25, 0, 0, 0, 0.25, 0, 0, 0]),
        4,
      ),
    ]
    geometry.morphTargetsRelative = true
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'normalizedColor'
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences = [1]

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh], new VRMExpressionManager()),
    )

    expect(result.isOk()).toBe(true)
    const color = geometry.getAttribute('color')
    expect(color).toBeInstanceOf(Float32BufferAttribute)
    expect(color.normalized).toBe(false)
    expectArrayClose(attributeValues(geometry, 'color').slice(0, 4), [
      1.25,
      0,
      128 / 255,
      1,
    ])
  })

  it('morph と base で itemSize が異なる場合は共通成分だけを加算する', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
    )
    geometry.setAttribute(
      'color',
      new BufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]), 3),
    )
    geometry.setIndex([0, 1, 2])
    geometry.morphAttributes.color = [
      new BufferAttribute(new Float32Array([10, 20, 10, 20, 10, 20]), 2),
    ]
    geometry.morphTargetsRelative = true
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'itemSizeMismatch'
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences = [1]

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh], new VRMExpressionManager()),
    )

    expect(result.isOk()).toBe(true)
    // 第 3 成分は morph に無いため base のまま残る
    expectArrayClose(
      attributeValues(geometry, 'color'),
      [11, 21, 1, 11, 21, 1, 11, 21, 1],
    )
  })

  it('tangent は xyz を正規化して w を保持し、color は clamp しない', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
    )
    geometry.setAttribute(
      'tangent',
      new BufferAttribute(
        new Float32Array([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]),
        4,
      ),
    )
    geometry.setAttribute(
      'color',
      new BufferAttribute(
        new Float32Array([
          0.5, 0.5, 0.5, 1, 0.5, 0.5, 0.5, 1, 0.5, 0.5, 0.5, 1,
        ]),
        4,
      ),
    )
    geometry.setIndex([0, 1, 2])
    const morphAttributes = geometry.morphAttributes as unknown as Record<
      string,
      BufferAttribute[]
    >
    morphAttributes.tangent = [
      new BufferAttribute(
        new Float32Array([1, 0, 0, 5, 1, 0, 0, 5, 1, 0, 0, 5]),
        4,
      ),
    ]
    morphAttributes.color = [
      new BufferAttribute(
        new Float32Array([1, -1, 0, 2, 1, -1, 0, 2, 1, -1, 0, 2]),
        4,
      ),
    ]
    geometry.morphTargetsRelative = true
    const mesh = new Mesh(geometry, new MeshBasicMaterial())
    mesh.name = 'tangentColor'
    mesh.updateMorphTargets()
    mesh.morphTargetInfluences = [1]

    const result = removeUnusedBlendShapes(
      createMockVRM([mesh], new VRMExpressionManager()),
    )

    expect(result.isOk()).toBe(true)
    const invSqrt2 = Math.SQRT1_2
    expectArrayClose(attributeValues(geometry, 'tangent').slice(0, 4), [
      invSqrt2,
      0,
      invSqrt2,
      6,
    ])
    expectArrayClose(
      attributeValues(geometry, 'color').slice(0, 4),
      [1.5, -0.5, 0.5, 3],
    )
  })

  it('削除対象に NaN / Infinity がある場合は何も変更せずにエラーを返す', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['unused', 'happy'],
      deltas: [
        [2, 0, 0],
        [0, 1, 0],
      ],
    })
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'happy', [mesh], 1)
    mesh.morphTargetInfluences = [Number.NaN, 0]
    const originalPosition = mesh.geometry.getAttribute('position')
    const originalMorphList = mesh.geometry.morphAttributes.position
    const influencesRef = mesh.morphTargetInfluences
    const vrm = createMockVRM([mesh], manager)

    const nanResult = removeUnusedBlendShapes(vrm)
    expect(nanResult.isErr()).toBe(true)
    if (nanResult.isErr()) {
      expect(nanResult.error.type).toBe('INVALID_PARAMETER')
    }
    expect(mesh.geometry.getAttribute('position')).toBe(originalPosition)
    expect(mesh.geometry.morphAttributes.position).toBe(originalMorphList)
    expect(mesh.geometry.morphAttributes.position).toHaveLength(2)
    expect(mesh.morphTargetInfluences).toBe(influencesRef)
    expect(Number.isNaN(mesh.morphTargetInfluences?.[0])).toBe(true)

    influencesRef[0] = Number.POSITIVE_INFINITY
    const infinityResult = removeUnusedBlendShapes(vrm)
    expect(infinityResult.isErr()).toBe(true)
    if (infinityResult.isErr()) {
      expect(infinityResult.error.type).toBe('INVALID_PARAMETER')
    }
    expect(mesh.geometry.getAttribute('position')).toBe(originalPosition)
    expect(mesh.geometry.morphAttributes.position).toHaveLength(2)
    expect(mesh.morphTargetInfluences).toBe(influencesRef)
  })

  it('discard 指定では従来どおり破棄し、非ゼロ shape 数を統計に記録する', () => {
    const mesh = createMorphMesh({
      name: 'face',
      targetNames: ['unused', 'happy'],
      deltas: [
        [2, 0, 0],
        [0, 1, 0],
      ],
    })
    const manager = new VRMExpressionManager()
    registerMorphExpression(manager, 'happy', [mesh], 1)
    mesh.morphTargetInfluences = [0.7, 0]
    const originalPosition = mesh.geometry.getAttribute('position')

    const result = removeUnusedBlendShapes(createMockVRM([mesh], manager), {
      unusedInfluence: 'discard',
    })

    expect(result.isOk()).toBe(true)
    if (result.isErr()) return
    expect(result.value.bakedBlendShapeCount).toBe(0)
    expect(result.value.bakedMeshCount).toBe(0)
    expect(result.value.discardedNonZeroBlendShapeCount).toBe(1)
    expect(mesh.geometry.getAttribute('position')).toBe(originalPosition)
    expectArrayClose(
      attributeValues(mesh.geometry, 'position'),
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
    )
    expect(mesh.geometry.morphAttributes.position).toHaveLength(1)
  })
})

describe('optimizeModel with removeUnusedBlendShapes', () => {
  beforeAll(async () => {
    await MeshoptSimplifier.ready
  })

  it('デフォルトでは未参照 BlendShape を削除せず、true 指定時に削除して統計を返す', async () => {
    const createModel = () => {
      const mesh = createMorphMesh({
        name: 'head',
        targetNames: ['unused', 'blink'],
        deltas: [
          [1, 0, 0],
          [0, 1, 0],
        ],
      })
      const manager = new VRMExpressionManager()
      const blink = new VRMExpression('blink')
      blink.addBind(
        new VRMExpressionMorphTargetBind({
          primitives: [mesh],
          index: 1,
          weight: 1,
        }),
      )
      manager.registerExpression(blink)
      return { vrm: createMockVRM([mesh], manager), mesh }
    }

    const defaultCase = createModel()
    const defaultResult = await optimizeModel(defaultCase.vrm)
    expect(defaultResult.isOk()).toBe(true)
    if (defaultResult.isOk()) {
      expect(defaultResult.value.statistics.blendShapes).toBeUndefined()
    }
    expect(defaultCase.mesh.geometry.morphAttributes.position).toHaveLength(2)

    const enabledCase = createModel()
    const enabledResult = await optimizeModel(enabledCase.vrm, {
      removeUnusedBlendShapes: true,
    })
    expect(enabledResult.isOk()).toBe(true)
    if (enabledResult.isOk()) {
      expect(enabledResult.value.statistics.blendShapes).toEqual({
        processedMeshCount: 1,
        originalBlendShapeCount: 2,
        removedBlendShapeCount: 1,
        remainingBlendShapeCount: 1,
        bakedBlendShapeCount: 0,
        bakedMeshCount: 0,
        discardedNonZeroBlendShapeCount: 0,
      })
    }
    expect(enabledCase.mesh.geometry.morphAttributes.position).toHaveLength(1)
    expect(enabledCase.mesh.morphTargetDictionary).toEqual({ blink: 0 })
  })

  it('removeUnusedBlendShapes と simplify 併用時、未参照 BlendShape のみのメッシュが簡略化対象になる', async () => {
    // 10x10 グリッドメッシュに未参照 MorphTarget のみを持たせる
    const gridSize = 6
    const positions: number[] = []
    const normals: number[] = []
    const uvs: number[] = []
    const indices: number[] = []
    for (let y = 0; y <= gridSize; y++) {
      for (let x = 0; x <= gridSize; x++) {
        positions.push(x, y, 0)
        normals.push(0, 0, 1)
        uvs.push(x / gridSize, y / gridSize)
      }
    }
    for (let y = 0; y < gridSize; y++) {
      for (let x = 0; x < gridSize; x++) {
        const i = y * (gridSize + 1) + x
        indices.push(i, i + 1, i + gridSize + 1)
        indices.push(i + 1, i + gridSize + 2, i + gridSize + 1)
      }
    }

    const geo = new BufferGeometry()
    geo.setAttribute(
      'position',
      new BufferAttribute(new Float32Array(positions), 3),
    )
    geo.setAttribute(
      'normal',
      new BufferAttribute(new Float32Array(normals), 3),
    )
    geo.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2))
    geo.setIndex(new BufferAttribute(new Uint32Array(indices), 1))
    geo.morphAttributes.position = [
      new BufferAttribute(new Float32Array(positions.length), 3),
    ]
    geo.morphTargetsRelative = true

    const mesh = new Mesh(geo, new MeshBasicMaterial())
    mesh.name = 'bodyWithUnusedMorph'
    mesh.updateMorphTargets()

    const vrm = createMockVRM([mesh], new VRMExpressionManager())
    const result = await optimizeModel(vrm, {
      removeUnusedBlendShapes: true,
      simplify: {
        targetRatio: 0.4,
        targetError: 0.1,
        morphTargetHandling: 'skip',
      },
    })

    expect(result.isOk()).toBe(true)
    if (result.isOk()) {
      expect(result.value.statistics.blendShapes?.removedBlendShapeCount).toBe(
        1,
      )
      expect(result.value.statistics.simplify?.processedMeshCount).toBe(1)
      expect(
        result.value.statistics.simplify?.simplifiedIndexCount,
      ).toBeLessThan(indices.length)
    }
  })

  it('既にアトラス化済みのモデルでは removeUnusedBlendShapes をスキップする', async () => {
    const atlasMaterial = new MeshBasicMaterial()
    ;(
      atlasMaterial as unknown as { isMToonAtlasMaterial: boolean }
    ).isMToonAtlasMaterial = true

    const mesh = createMorphMesh({
      name: 'alreadyOptimized',
      targetNames: ['unused'],
      deltas: [[1, 0, 0]],
      material: atlasMaterial,
    })
    const vrm = createMockVRM([mesh], new VRMExpressionManager())

    const result = await optimizeModel(vrm, {
      removeUnusedBlendShapes: true,
    })
    expect(result.isOk()).toBe(true)
    if (result.isOk()) {
      expect(result.value.atlasSkipped?.reason).toBe('ALREADY_OPTIMIZED')
      expect(result.value.statistics.blendShapes).toBeUndefined()
    }
    expect(mesh.geometry.morphAttributes.position).toHaveLength(1)
  })

  it('optimizeModel 経由で true 指定時はベイクし、discard 指定時は破棄する', async () => {
    const createModel = () => {
      const mesh = createMorphMesh({
        name: 'head',
        targetNames: ['unused', 'blink'],
        deltas: [
          [2, 0, 0],
          [0, 1, 0],
        ],
      })
      const manager = new VRMExpressionManager()
      registerMorphExpression(manager, 'blink', [mesh], 1)
      mesh.morphTargetInfluences = [0.5, 0]
      return { vrm: createMockVRM([mesh], manager), mesh }
    }

    const bakedCase = createModel()
    const bakedResult = await optimizeModel(bakedCase.vrm, {
      removeUnusedBlendShapes: true,
    })
    expect(bakedResult.isOk()).toBe(true)
    if (bakedResult.isOk()) {
      expect(bakedResult.value.statistics.blendShapes).toEqual({
        processedMeshCount: 1,
        originalBlendShapeCount: 2,
        removedBlendShapeCount: 1,
        remainingBlendShapeCount: 1,
        bakedBlendShapeCount: 1,
        bakedMeshCount: 1,
        discardedNonZeroBlendShapeCount: 0,
      })
    }
    expectArrayClose(
      attributeValues(bakedCase.mesh.geometry, 'position'),
      [1, 0, 0, 2, 0, 0, 1, 1, 0],
    )

    const discardCase = createModel()
    const originalPosition = discardCase.mesh.geometry.getAttribute('position')
    const discardResult = await optimizeModel(discardCase.vrm, {
      removeUnusedBlendShapes: { unusedInfluence: 'discard' },
    })
    expect(discardResult.isOk()).toBe(true)
    if (discardResult.isOk()) {
      expect(discardResult.value.statistics.blendShapes).toEqual({
        processedMeshCount: 1,
        originalBlendShapeCount: 2,
        removedBlendShapeCount: 1,
        remainingBlendShapeCount: 1,
        bakedBlendShapeCount: 0,
        bakedMeshCount: 0,
        discardedNonZeroBlendShapeCount: 1,
      })
    }
    expect(discardCase.mesh.geometry.getAttribute('position')).toBe(
      originalPosition,
    )
    expectArrayClose(
      attributeValues(discardCase.mesh.geometry, 'position'),
      [0, 0, 0, 1, 0, 0, 0, 1, 0],
    )
  })
})
