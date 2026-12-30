import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  SkinnedMesh,
  Vector3,
} from 'three'
import { describe, expect, it, vi } from 'vitest'
import { compactMeshGeometries } from '../../src/process/compact-meshes'

const VERTEX_COUNT = 12

/** 境界を決めている頂点。残りの頂点はすべてこの内側にある */
const BOUNDS_VERTICES = [0, 1, 11]

/** 顔 1 枚ぶんの頂点とモーフ。複数のプリミティブから共有される */
function createSharedAttributes() {
  const ramp = (scale: number, offset: number) =>
    new BufferAttribute(
      Float32Array.from(
        { length: VERTEX_COUNT * 3 },
        (_, i) => i * scale + offset,
      ),
      3,
    )
  const position = ramp(0.1, 0)
  position.setXYZ(0, -10, 0, 0)
  position.setXYZ(1, 10, 0, 0)
  return {
    position,
    normal: ramp(0.5, 1),
    morphPositions: [ramp(0.1, 0.01), ramp(-0.2, 0.02)],
    morphNormals: [ramp(0.3, 0.03), ramp(-0.4, 0.04)],
  }
}

/** 共有属性と自分のインデックスから、GLTFLoader と同じ形のプリミティブを作る */
function createPrimitive(
  shared: ReturnType<typeof createSharedAttributes>,
  indices: number[],
): Mesh {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', shared.position)
  geometry.setAttribute('normal', shared.normal)
  geometry.morphAttributes.position = [...shared.morphPositions]
  geometry.morphAttributes.normal = [...shared.morphNormals]
  geometry.morphTargetsRelative = true
  geometry.setIndex(new BufferAttribute(new Uint16Array(indices), 1))
  const mesh = new Mesh(geometry, new MeshBasicMaterial())
  mesh.morphTargetInfluences = [0.7, 0.3]
  return mesh
}

/** モーフを適用した頂点位置を、描画される順（インデックス順）に並べる */
function getMorphedPositions(mesh: Mesh): number[] {
  const index = mesh.geometry.index!
  const vertex = new Vector3()
  const result: number[] = []
  for (let i = 0; i < index.count; i++) {
    mesh.getVertexPosition(index.getX(i), vertex)
    result.push(vertex.x, vertex.y, vertex.z)
  }
  return result
}

describe('compactMeshGeometries', () => {
  it('属性を共有するプリミティブをそれぞれが使う頂点だけに絞り、モーフ適用後の位置と共有元の属性を変えない', () => {
    const shared = createSharedAttributes()
    const sourceArrays = [
      shared.position,
      shared.normal,
      ...shared.morphPositions,
      ...shared.morphNormals,
    ].map((attribute) => ({ attribute, before: Array.from(attribute.array) }))
    const meshes = [
      createPrimitive(shared, [0, 2, 4]),
      createPrimitive(shared, [7, 5, 3, 3, 5, 6]),
    ]
    const before = meshes.map(getMorphedPositions)
    const root = new Group().add(...meshes)

    compactMeshGeometries(root, meshes)

    expect(
      meshes.map((mesh) => mesh.geometry.getAttribute('position').count),
    ).toEqual([
      new Set([...BOUNDS_VERTICES, 0, 2, 4]).size,
      new Set([...BOUNDS_VERTICES, 7, 5, 3, 6]).size,
    ])
    for (const { geometry } of meshes) {
      const { count } = geometry.getAttribute('position')
      expect(geometry.morphAttributes.position.map((a) => a.count)).toEqual([
        count,
        count,
      ])
      expect(geometry.morphAttributes.normal.map((a) => a.count)).toEqual([
        count,
        count,
      ])
    }
    expect(meshes.map(getMorphedPositions)).toEqual(before)
    for (const { attribute, before: values } of sourceArrays) {
      expect(attribute.count).toBe(VERTEX_COUNT)
      expect(Array.from(attribute.array)).toEqual(values)
    }
  })

  it('同じジオメトリを共有するメッシュは差し替え後も共有し、対象外のメッシュは元のジオメトリのままにする', () => {
    const target = createPrimitive(createSharedAttributes(), [0, 2, 4])
    const original = target.geometry
    const sibling = new Mesh(original, new MeshBasicMaterial())
    const outside = new Mesh(original, new MeshBasicMaterial())
    const root = new Group().add(target, sibling, outside)
    const onDispose = vi.fn()
    original.addEventListener('dispose', onDispose)

    compactMeshGeometries(root, [target, sibling])

    expect(target.geometry).not.toBe(original)
    expect(sibling.geometry).toBe(target.geometry)
    expect(outside.geometry).toBe(original)
    expect(original.getAttribute('position').count).toBe(VERTEX_COUNT)
    // まだ使われているので、GPU リソースを解放してはならない
    expect(onDispose).not.toHaveBeenCalled()
  })

  it('使われなくなった元のジオメトリを破棄する', () => {
    const mesh = createPrimitive(createSharedAttributes(), [0, 2, 4])
    const onDispose = vi.fn()
    mesh.geometry.addEventListener('dispose', onDispose)

    compactMeshGeometries(new Group().add(mesh), [mesh])

    expect(onDispose).toHaveBeenCalledTimes(1)
  })

  it('境界球を元のまま保つ（半透明の描画順を変えないため）', () => {
    const shared = createSharedAttributes()
    const meshes = [
      createPrimitive(shared, [0, 2, 4]),
      createPrimitive(shared, [7, 5, 3]),
    ]
    // WebGPURenderer はジオメトリの、WebGLRenderer は SkinnedMesh の境界球の中心で並べ替える
    const computeBounds = ({ geometry }: Mesh) => {
      const reloaded = new BufferGeometry().setAttribute(
        'position',
        geometry.getAttribute('position'),
      )
      reloaded.computeBoundingBox()
      reloaded.computeBoundingSphere()
      const skinnedMesh = new SkinnedMesh(reloaded, new MeshBasicMaterial())
      skinnedMesh.applyBoneTransform = (_index, target) => target
      skinnedMesh.computeBoundingSphere()
      return [
        reloaded.boundingBox,
        reloaded.boundingSphere,
        skinnedMesh.boundingSphere,
      ]
    }
    const before = meshes.map(computeBounds)

    compactMeshGeometries(new Group().add(...meshes), meshes)

    expect(meshes.map(computeBounds)).toEqual(before)
  })

  it('一度絞ったジオメトリは再び差し替えない', () => {
    const mesh = createPrimitive(createSharedAttributes(), [0, 2, 4])
    const root = new Group().add(mesh)
    compactMeshGeometries(root, [mesh])
    const compacted = mesh.geometry

    compactMeshGeometries(root, [mesh])

    expect(mesh.geometry).toBe(compacted)
  })

  it('頂点が減らないジオメトリは差し替えない（属性の共有を保つ）', () => {
    const shared = createSharedAttributes()
    const mesh = createPrimitive(shared, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 9])
    const original = mesh.geometry

    compactMeshGeometries(new Group().add(mesh), [mesh])

    expect(mesh.geometry).toBe(original)
    expect(mesh.geometry.getAttribute('position')).toBe(shared.position)
  })
})
