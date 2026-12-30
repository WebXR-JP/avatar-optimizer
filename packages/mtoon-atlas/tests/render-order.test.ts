import { BufferAttribute, BufferGeometry, DataTexture, FloatType, Mesh, Object3D, RGBAFormat, Scene } from 'three'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { describe, expect, it } from 'vitest'
import { MToonAtlasExporterPlugin } from '../src/extensions/MToonAtlasExporterPlugin'
import { MToonAtlasLoaderPlugin } from '../src/extensions/MToonAtlasLoaderPlugin'
import { MToonAtlasMaterial } from '../src/MToonAtlasMaterial'
import { MToonAtlasNodeMaterial } from '../src/nodes'
import {
  MTOON_TRANSPARENT_RENDER_ORDER,
  MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
} from '../src/render-order'
import type { MToonAtlasMaterialConstructor } from '../src/types'

/**
 * 半透明メッシュの描画順（three-vrm と同じ規則）
 *
 * three-vrm は深度書き込みありの半透明を 0、なしを 19 の renderOrder で描く。
 * renderOrder の記録が無いファイルには、ローダーの afterRoot で同じ規則を適用する
 */
describe('MToonAtlasLoaderPlugin.afterRoot', () =>
{
  function runAfterRoot(scene: Object3D): void
  {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    new MToonAtlasLoaderPlugin({ json: {}, associations: new Map() } as any).afterRoot({ scene } as unknown as GLTF)
  }

  function transparentMaterial(depthWrite: boolean): MToonAtlasMaterial
  {
    const material = new MToonAtlasMaterial()
    material.transparent = true
    material.depthWrite = depthWrite
    return material
  }

  it('深度書き込みなしの半透明は renderOrder 19、ありは 0 にする', () =>
  {
    const scene = new Object3D()
    const zwrite = new Mesh(undefined, transparentMaterial(true))
    const plain = new Mesh(undefined, transparentMaterial(false))
    scene.add(zwrite, plain)

    runAfterRoot(scene)

    expect(zwrite.renderOrder).toBe(MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER)
    expect(plain.renderOrder).toBe(MTOON_TRANSPARENT_RENDER_ORDER)
    expect(zwrite.renderOrder).toBeLessThan(plain.renderOrder)
  })

  it('不透明メッシュと MToonAtlasMaterial 以外には触らない', () =>
  {
    const scene = new Object3D()
    const opaque = new Mesh(undefined, new MToonAtlasMaterial())
    opaque.renderOrder = 3
    const other = new Mesh()
    other.renderOrder = 5
    scene.add(opaque, other)

    runAfterRoot(scene)

    expect(opaque.renderOrder).toBe(3)
    expect(other.renderOrder).toBe(5)
  })

  it('マテリアル配列は先頭（本体）の設定で判定する', () =>
  {
    const scene = new Object3D()
    const base = transparentMaterial(false)
    const mesh = new Mesh(undefined, [base, base.createOutlineMaterial()])
    scene.add(mesh)

    runAfterRoot(scene)

    expect(mesh.renderOrder).toBe(MTOON_TRANSPARENT_RENDER_ORDER)
  })
})

describe.each([
  ['MToonAtlasMaterial (GLSL)', MToonAtlasMaterial as MToonAtlasMaterialConstructor],
  ['MToonAtlasNodeMaterial (TSL)', MToonAtlasNodeMaterial as MToonAtlasMaterialConstructor],
])('%s の renderOrder の書き出しと復元', (_label, MaterialType) =>
{
  function createMesh(name: string, renderOrder: number, transparent = true): Mesh
  {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3))
    geometry.setAttribute('mtoonMaterialSlot', new BufferAttribute(new Float32Array(3), 1))
    const texture = new DataTexture(new Float32Array(9 * 4), 9, 1, RGBAFormat, FloatType)
    const material = new MaterialType({ parameterTexture: { texture, slotCount: 1, texelsPerSlot: 9 } })
    material.transparent = transparent
    material.depthWrite = !transparent
    const mesh = new Mesh(geometry, material)
    mesh.name = name
    mesh.renderOrder = renderOrder
    return mesh
  }

  async function roundtrip(scene: Scene): Promise<Map<string, number>>
  {
    const exporter = new GLTFExporter()
    exporter.register((writer) => new MToonAtlasExporterPlugin(writer as never) as never)
    const glb = await exporter.parseAsync(scene, { binary: true }) as ArrayBuffer

    const loader = new GLTFLoader()
    loader.register((parser) => new MToonAtlasLoaderPlugin(parser as never, { materialType: MaterialType }) as never)
    const gltf = await loader.parseAsync(glb, '')

    const renderOrders = new Map<string, number>()
    gltf.scene.traverse((object) =>
    {
      if (object instanceof Mesh) renderOrders.set(object.name, object.renderOrder)
    })
    return renderOrders
  }

  it('半透明メッシュの renderOrder を、マテリアルを共有するメッシュも含めて保つ', async () =>
  {
    const scene = new Scene()
    const body = createMesh('body', 19 + 1 / 3)
    const shared = createMesh('shared', 19 + 1 / 3)
    shared.material = body.material
    scene.add(createMesh('outline', 18 + 1 / 3), body, shared, createMesh('first', 0))

    expect(await roundtrip(scene)).toEqual(new Map([
      ['outline', 18 + 1 / 3],
      ['body', 19 + 1 / 3],
      ['shared', 19 + 1 / 3],
      ['first', 0],
    ]))
  })

  it('不透明メッシュの renderOrder は記録しない', async () =>
  {
    const scene = new Scene()
    scene.add(createMesh('opaque', 5, false))

    expect(await roundtrip(scene)).toEqual(new Map([['opaque', 0]]))
  })
})
