import { validateBytes } from 'gltf-validator'
import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  MeshStandardMaterial,
  Scene,
} from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { describe, expect, it } from 'vitest'
import { createSparseMorphTargetPlugin } from '../../src/exporter/sparse-morph-targets'

interface AccessorDef {
  bufferView?: number
  componentType: number
  count: number
  min: number[]
  max: number[]
  sparse?: {
    count: number
    indices: { bufferView: number; componentType: number }
    values: { bufferView: number }
  }
}

interface GltfJson {
  accessors: AccessorDef[]
  bufferViews: Array<{ target?: number; byteStride?: number }>
  meshes: Array<{
    primitives: Array<{
      attributes: Record<string, number>
      targets: Array<{ POSITION: number; NORMAL?: number }>
    }>
  }>
}

/** 頂点番号 → 差分 で、指定した頂点だけが動くモーフの配列を作る */
function createDeltas(
  vertexCount: number,
  moved: Record<number, [number, number, number]>,
): Float32Array {
  const array = new Float32Array(vertexCount * 3)
  for (const [index, delta] of Object.entries(moved)) {
    array.set(delta, Number(index) * 3)
  }
  return array
}

/** 1 列に並んだ三角形のメッシュに、相対モーフを付ける */
function createMorphMesh(
  vertexCount: number,
  morphPositions: Float32Array[],
): Mesh {
  const positions = new Float32Array(vertexCount * 3)
  for (let i = 0; i < vertexCount; i++) {
    positions.set([i, i % 2, (i % 3) * 0.5], i * 3)
  }
  const indices: number[] = []
  for (let i = 0; i + 2 < vertexCount; i++) indices.push(i, i + 1, i + 2)

  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.morphAttributes.position = morphPositions.map(
    (array) => new BufferAttribute(array, 3),
  )
  geometry.morphTargetsRelative = true
  return new Mesh(geometry, new MeshStandardMaterial())
}

async function exportGlb(
  mesh: Mesh,
): Promise<{ glb: ArrayBuffer; json: GltfJson }> {
  const exporter = new GLTFExporter()
  exporter.register(createSparseMorphTargetPlugin)
  const glb = (await exporter.parseAsync(new Scene().add(mesh), {
    binary: true,
  })) as ArrayBuffer
  const jsonLength = new DataView(glb).getUint32(12, true)
  const json = JSON.parse(
    new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)),
  )
  return { glb, json }
}

async function reloadMesh(glb: ArrayBuffer): Promise<Mesh> {
  const { scene } = await new GLTFLoader().parseAsync(glb, '')
  let mesh: Mesh | undefined
  scene.traverse((obj) => {
    if (obj instanceof Mesh) mesh = obj
  })
  return mesh!
}

function getMorphAccessor(json: GltfJson, target: number): AccessorDef {
  return json.accessors[json.meshes[0].primitives[0].targets[target].POSITION]
}

describe('createSparseMorphTargetPlugin', () => {
  it('動く頂点だけを sparse accessor で書き出し、GLTFLoader で同じ差分に戻る', async () => {
    // 奇数個にして、uint16 のインデックスの後ろに詰め物が入る場合も確かめる
    const deltas = createDeltas(100, {
      3: [0.5, 0, 0],
      42: [0, -0.25, 0.125],
      99: [0.1, 0.2, 0.3],
    })
    const { glb, json } = await exportGlb(createMorphMesh(100, [deltas]))

    const accessor = getMorphAccessor(json, 0)
    expect(accessor.bufferView).toBeUndefined()
    expect(accessor.count).toBe(100)
    expect(accessor.sparse?.count).toBe(3)
    expect(accessor.min).toEqual([0, -0.25, 0])
    expect(accessor.max).toEqual([0.5, Math.fround(0.2), Math.fround(0.3)])
    for (const { bufferView } of [
      accessor.sparse!.indices,
      accessor.sparse!.values,
    ]) {
      expect(json.bufferViews[bufferView].target).toBeUndefined()
      expect(json.bufferViews[bufferView].byteStride).toBeUndefined()
    }
    // モーフ以外の属性はこれまでどおり
    const { attributes } = json.meshes[0].primitives[0]
    expect(json.accessors[attributes.POSITION].sparse).toBeUndefined()

    const reloaded = await reloadMesh(glb)
    expect(
      Array.from(reloaded.geometry.morphAttributes.position[0].array),
    ).toEqual(Array.from(deltas))
  })

  it('glTF の仕様に沿っている（gltf-validator でエラーも警告も出ない）', async () => {
    const { glb } = await exportGlb(
      createMorphMesh(100, [
        createDeltas(100, { 3: [0.5, 0, 0], 99: [0.1, 0.2, 0.3] }),
        createDeltas(100, {}),
      ]),
    )
    const report = await validateBytes(new Uint8Array(glb))
    expect(report.issues.messages.filter((m) => m.severity <= 1)).toEqual([])
  })

  it('すべての差分が 0（-0 を含む）でも、sparse.count を 1 以上に保って書き出す', async () => {
    const deltas = createDeltas(100, { 5: [-0, 0, -0] })
    const { glb, json } = await exportGlb(createMorphMesh(100, [deltas]))

    const accessor = getMorphAccessor(json, 0)
    expect(accessor.sparse?.count).toBe(1)
    expect(accessor.min).toEqual([0, 0, 0])
    expect(accessor.max).toEqual([0, 0, 0])

    const reloaded = await reloadMesh(glb)
    const morph = reloaded.geometry.morphAttributes.position[0]
    expect(morph.count).toBe(100)
    expect(morph.array.every((value) => value === 0)).toBe(true)
  })

  it('大半の頂点が動くモーフと、頂点の少ないメッシュは通常の形式で書き出す', async () => {
    const dense = new Float32Array(100 * 3).fill(0.5)
    const large = await exportGlb(createMorphMesh(100, [dense]))
    expect(getMorphAccessor(large.json, 0).sparse).toBeUndefined()

    const small = await exportGlb(
      createMorphMesh(4, [createDeltas(4, { 1: [1, 0, 0] })]),
    )
    expect(getMorphAccessor(small.json, 0).sparse).toBeUndefined()
  })

  it('絶対値で持つモーフ（morphTargetsRelative: false）も差分に直して書き出す', async () => {
    const mesh = createMorphMesh(100, [])
    const base = mesh.geometry.getAttribute('position').array
    const absolute = Float32Array.from(base)
    absolute[7 * 3] += 2
    mesh.geometry.morphAttributes.position = [new BufferAttribute(absolute, 3)]
    mesh.geometry.morphTargetsRelative = false
    mesh.updateMorphTargets()

    const { glb, json } = await exportGlb(mesh)
    expect(getMorphAccessor(json, 0).sparse?.count).toBe(1)

    const reloaded = await reloadMesh(glb)
    const morph = reloaded.geometry.morphAttributes.position[0]
    expect(morph.getX(7)).toBe(2)
    expect(morph.getX(8)).toBe(0)
  })

  it('65535 を超える頂点数では uint32 のインデックスを使う', async () => {
    const vertexCount = 70000
    const deltas = createDeltas(vertexCount, { 69999: [0, 1, 0] })
    const { glb, json } = await exportGlb(
      createMorphMesh(vertexCount, [deltas]),
    )
    expect(getMorphAccessor(json, 0).sparse?.indices.componentType).toBe(5125)

    const reloaded = await reloadMesh(glb)
    expect(reloaded.geometry.morphAttributes.position[0].getY(69999)).toBe(1)
  })
})
