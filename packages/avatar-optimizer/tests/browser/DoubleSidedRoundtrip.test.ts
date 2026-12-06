import { MToonMaterial, VRM } from '@pixiv/three-vrm'
import { MToonAtlasMaterial } from '@webxr-jp/mtoon-atlas'
import { BackSide, DoubleSide, FrontSide, Mesh, Side } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'
import { optimizeModel } from '../../src/avatar-optimizer'
import { exportVRMToBuffer, loadVRMFromBuffer } from './helpers/vrm-roundtrip'

/**
 * 両面表示と片面のマテリアルが別グループとして往復すること
 *
 * 口の中のように裏から見る面は、両面表示が失われると描かれなくなる。
 * AliciaSolid の不透明マテリアルを、1 つだけ両面・残りを片面にして両方のグループを作る
 */
describe('DoubleSided roundtrip', () => {
  const VRM_FILE_PATH = '/AliciaSolid.vrm'
  const DOUBLE_SIDED_MATERIAL = 'Alicia_body'
  let optimizedVRM: VRM
  let reloadedVRM: VRM

  interface AtlasMesh {
    name: string
    side: Side
    isOutline: boolean
  }

  function collectAtlasMeshes(vrm: VRM): AtlasMesh[] {
    const result: AtlasMesh[] = []
    vrm.scene.traverse((object) => {
      if (!(object instanceof Mesh)) return
      const material = Array.isArray(object.material)
        ? object.material[0]
        : object.material
      if (!(material instanceof MToonAtlasMaterial)) return
      result.push({
        name: object.name,
        side: material.side,
        isOutline: material.isOutline,
      })
    })
    return result
  }

  beforeAll(async () => {
    const response = await fetch(VRM_FILE_PATH)
    const { vrm } = await loadVRMFromBuffer(await response.arrayBuffer())

    let doubleSided = 0
    vrm.scene.traverse((object) => {
      if (!(object instanceof Mesh)) return
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material]
      for (const material of materials) {
        if (!(material instanceof MToonMaterial) || material.isOutline) continue
        if (material.transparent || material.alphaTest > 0) continue
        material.side =
          material.name === DOUBLE_SIDED_MATERIAL ? DoubleSide : FrontSide
        if (material.side === DoubleSide) doubleSided++
      }
    })
    expect(doubleSided).toBeGreaterThan(0)

    const result = await optimizeModel(vrm)
    expect(result.isOk()).toBe(true)
    optimizedVRM = vrm

    const { vrm: reloaded } = await loadVRMFromBuffer(
      await exportVRMToBuffer(vrm),
    )
    reloadedVRM = reloaded
  })

  it('should create both opaque groups after optimization', () => {
    const byName = new Map(
      collectAtlasMeshes(optimizedVRM).map((m) => [m.name, m]),
    )
    expect(byName.get('CombinedMToonMesh_opaque')?.side).toBe(FrontSide)
    expect(byName.get('CombinedMToonMesh_opaque_doubleSided')?.side).toBe(
      DoubleSide,
    )
  })

  it('should keep side of each group through roundtrip', () => {
    const before = collectAtlasMeshes(optimizedVRM)
    const after = new Map(
      collectAtlasMeshes(reloadedVRM).map((m) => [m.name, m]),
    )
    expect(before.length).toBeGreaterThan(0)
    for (const mesh of before) {
      expect(after.get(mesh.name)?.side, mesh.name).toBe(mesh.side)
      // アウトラインは裏面膨張なので、両面のグループでも BackSide
      if (mesh.isOutline) expect(mesh.side, mesh.name).toBe(BackSide)
    }
  })
})
