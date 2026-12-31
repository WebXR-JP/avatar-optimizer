/**
 * マットキャップを持つマテリアルの統合テスト
 *
 * マットキャップは球面 UV で参照するためアトラス化されず、統合後のマテリアルは
 * 1 枚しか持てない。グループ内の一部だけが持つ場合や、種類が混在する場合に
 * 元の見た目が保たれることを確認する。
 */

import { MToonMaterial, type VRM } from '@pixiv/three-vrm'
import type { MToonAtlasMaterialLike } from '@webxr-jp/mtoon-atlas'
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Mesh,
  Texture,
} from 'three'
import { describe, expect, it } from 'vitest'
import { updateVRMFirstPersonAnnotations } from '../../src/util/cleanup-references'
import { combineMToonMaterials } from '../../src/util/material/combine'
import type { MaterialInfo } from '../../src/util/material/types'

function createTexture(name: string): Texture {
  const texture = new Texture({ width: 4, height: 4 })
  texture.name = name
  return texture
}

/** 三角形 1 枚のメッシュを持つ、不透明マテリアルの情報を作る */
function createInfo(
  matcapTexture: Texture | null,
  options: { doubleSided?: boolean; hasOutline?: boolean } = {},
): MaterialInfo {
  const material = new MToonMaterial()
  material.matcapTexture = matcapTexture
  material.matcapFactor = new Color(0.25, 0.5, 0.75)
  if (options.doubleSided) material.side = DoubleSide
  const hasOutline = options.hasOutline ?? false
  material.outlineWidthMode = hasOutline ? 'worldCoordinates' : 'none'

  const geometry = new BufferGeometry()
  geometry.setAttribute(
    'position',
    new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3),
  )
  return {
    material,
    meshes: [new Mesh(geometry, material)],
    hasOutline,
    outlineWidthMode: material.outlineWidthMode,
    renderMode: 'opaque',
  }
}

function getMatcap(material: MToonAtlasMaterialLike): Texture | undefined {
  return material.parameterTexture?.atlasedTextures?.matcap
}

/** パラメータテクスチャから、スロットごとの matcapColor を読む */
function getMatcapColors(material: MToonAtlasMaterialLike): number[][] {
  const { texture, slotCount, texelsPerSlot } = material.parameterTexture!
  const data = (texture.image as { data: Float32Array }).data
  return Array.from({ length: slotCount }, (_, slot) => {
    // matcapColor は texel 3 の rgb
    const offset = (slot * texelsPerSlot + 3) * 4
    return Array.from(data.subarray(offset, offset + 3))
  })
}

const BLACK = [0, 0, 0]
const FACTOR = [0.25, 0.5, 0.75]

describe('マットキャップを持つマテリアルの統合', () => {
  it('代表以外だけがマットキャップを持つとき、統合後も残り、持たないマテリアルには乗らない', () => {
    const matcap = createTexture('matcap')
    const infos = [createInfo(null), createInfo(matcap), createInfo(null)]

    const { groups } = combineMToonMaterials(infos)._unsafeUnwrap()

    expect([...groups.keys()]).toEqual(['opaque'])
    const { material } = groups.get('opaque')!
    expect(getMatcap(material)).toBe(matcap)
    expect(getMatcapColors(material)).toEqual([BLACK, FACTOR, BLACK])
  })

  it('代表だけがマットキャップを持つとき、持たないマテリアルには乗らない', () => {
    const matcap = createTexture('matcap')
    const infos = [createInfo(matcap), createInfo(null)]

    const { groups } = combineMToonMaterials(infos)._unsafeUnwrap()

    expect([...groups.keys()]).toEqual(['opaque'])
    const { material } = groups.get('opaque')!
    expect(getMatcap(material)).toBe(matcap)
    expect(getMatcapColors(material)).toEqual([FACTOR, BLACK])
  })

  it('異なる 2 種類のマットキャップがあるとき、種類ごとにグループを分ける', () => {
    const matcapA = createTexture('matcapA')
    const matcapB = createTexture('matcapB')
    const infos = [
      createInfo(null),
      createInfo(matcapA),
      createInfo(matcapB, { hasOutline: true }),
      createInfo(null),
      createInfo(matcapA),
    ]

    const { groups, materialSlotIndex, statistics } =
      combineMToonMaterials(infos)._unsafeUnwrap()

    expect([...groups.keys()]).toEqual(['opaque', 'opaque_matcap2'])
    const first = groups.get('opaque')!
    const second = groups.get('opaque_matcap2')!
    expect(getMatcap(first.material)).toBe(matcapA)
    expect(getMatcap(second.material)).toBe(matcapB)
    expect(getMatcap(second.outlineMaterial!)).toBe(matcapB)
    expect(second.mesh!.name).toBe('CombinedMToonMesh_opaque_matcap2')

    // 持たないマテリアルは直前のマテリアルと同じグループに入り、描画順を保つ
    expect(getMatcapColors(first.material)).toEqual([BLACK, FACTOR, FACTOR])
    expect(getMatcapColors(second.material)).toEqual([FACTOR, BLACK])
    expect(infos.map((info) => materialSlotIndex.get(info.material))).toEqual([
      expect.objectContaining({ groupKey: 'opaque', slotIndex: 0 }),
      expect.objectContaining({ groupKey: 'opaque', slotIndex: 1 }),
      expect.objectContaining({ groupKey: 'opaque_matcap2', slotIndex: 0 }),
      expect.objectContaining({ groupKey: 'opaque_matcap2', slotIndex: 1 }),
      expect.objectContaining({ groupKey: 'opaque', slotIndex: 2 }),
    ])

    // 5 マテリアル → 本体 2 + アウトライン 1
    expect(statistics.reducedDrawCalls).toBe(2)
  })

  it('同じ画像を参照する別々の Texture は 1 種類として扱う', () => {
    const matcap = createTexture('matcap')
    const infos = [createInfo(matcap), createInfo(matcap.clone())]

    const { groups } = combineMToonMaterials(infos)._unsafeUnwrap()

    expect([...groups.keys()]).toEqual(['opaque'])
    expect(getMatcapColors(groups.get('opaque')!.material)).toEqual([
      FACTOR,
      FACTOR,
    ])
  })

  it('空のメッシュだけが持つマットキャップがあっても、残りのマテリアルを統合できる', () => {
    const empty = createInfo(createTexture('empty'))
    empty.meshes[0].geometry = new BufferGeometry()
    const infos = [createInfo(createTexture('a')), empty]

    const { groups, statistics } = combineMToonMaterials(infos)._unsafeUnwrap()

    expect(groups.get('opaque')!.mesh).not.toBeNull()
    expect(groups.get('opaque_matcap2')!.mesh).toBeNull()
    expect(statistics.originalMeshCount).toBe(2)
  })

  it('マットキャップの種類は、片面・両面のグループごとに数える', () => {
    const infos = [
      createInfo(createTexture('a')),
      createInfo(createTexture('b'), { doubleSided: true }),
      createInfo(createTexture('c'), { doubleSided: true }),
    ]

    const { groups } = combineMToonMaterials(infos)._unsafeUnwrap()

    expect([...groups.keys()]).toEqual([
      'opaque',
      'opaque_doubleSided',
      'opaque_doubleSided_matcap2',
    ])
  })

  it('マットキャップの種類で分かれたグループごとに、一人称の注釈の種類を引き継ぐ', () => {
    const infos = [
      createInfo(createTexture('a')),
      createInfo(createTexture('b')),
    ]
    const [meshA, meshB] = infos.map((info) => info.meshes[0])
    const { groups } = combineMToonMaterials(infos)._unsafeUnwrap()
    const meshAnnotations = [
      { meshes: [meshA], type: 'firstPersonOnly' },
      { meshes: [meshB], type: 'thirdPersonOnly' },
    ]

    updateVRMFirstPersonAnnotations(
      { firstPerson: { meshAnnotations } } as unknown as VRM,
      new Set([meshA, meshB]),
      infos,
      groups,
    )

    expect(meshAnnotations).toEqual([
      { meshes: [groups.get('opaque')!.mesh], type: 'firstPersonOnly' },
      { meshes: [groups.get('opaque_matcap2')!.mesh], type: 'thirdPersonOnly' },
    ])
  })
})
