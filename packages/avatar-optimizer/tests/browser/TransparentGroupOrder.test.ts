import { MToonMaterial, VRM } from '@pixiv/three-vrm'
import {
  Box3,
  DoubleSide,
  Material,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Vector3,
  WebGLRenderer,
} from 'three'
import { beforeAll, describe, expect, it } from 'vitest'
import { optimizeModel } from '../../src/avatar-optimizer'
import { exportVRMToBuffer, loadVRMFromBuffer } from './helpers/vrm-roundtrip'

/**
 * 半透明のグループが複数に分かれても、カメラの向きで重なり順が入れ替わらないこと
 *
 * renderOrder が同じ半透明メッシュは、three.js が境界球の奥行きで並べ替える。
 * AliciaSolid のマテリアルを書き換えて、深度書き込みあり・なしのそれぞれを
 * 片面・両面の 2 グループにし、カメラを回しながら実際に描かれた順を記録する
 */
describe('Transparent group order', () => {
  const VRM_FILE_PATH = '/AliciaSolid.vrm'

  /** 半透明にするマテリアル（どれも元は片面表示で、輪郭線を持つ） */
  const TRANSPARENT_MATERIALS: Record<
    string,
    { depthWrite: boolean; doubleSided: boolean }
  > = {
    Alicia_hair_trans_zwrite: { depthWrite: true, doubleSided: false },
    Alicia_hair_wear: { depthWrite: true, doubleSided: true },
    Alicia_hair_trans: { depthWrite: false, doubleSided: false },
    Alicia_wear: { depthWrite: false, doubleSided: true },
  }

  /** 深度書き込みあり → なし、その中でグループの順、グループの中は本体 → 輪郭線 */
  const EXPECTED_ORDER = [
    'transparentZWrite',
    'transparentZWrite_Outline',
    'transparentZWrite_doubleSided',
    'transparentZWrite_doubleSided_Outline',
    'transparent',
    'transparent_Outline',
    'transparent_doubleSided',
    'transparent_doubleSided_Outline',
  ].map((key) => `CombinedMToonMesh_${key}`)

  /** モデルを囲むカメラの向き（水平 8 方向と、斜め上・斜め下） */
  const CAMERA_DIRECTIONS = [-1, 0, 1].flatMap((y) =>
    Array.from({ length: 8 }, (_, i) => {
      const angle = (i / 8) * Math.PI * 2
      return new Vector3(Math.sin(angle), y, Math.cos(angle)).normalize()
    }),
  )

  let optimizedVRM: VRM
  let reloadedVRM: VRM

  function getMaterial(mesh: Mesh): Material {
    return Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
  }

  function collectTransparentMeshes(vrm: VRM): Mesh[] {
    const meshes: Mesh[] = []
    vrm.scene.traverse((object) => {
      if (object instanceof Mesh && getMaterial(object).transparent) {
        meshes.push(object)
      }
    })
    return meshes
  }

  /**
   * カメラを回しながら描き、半透明メッシュが描かれた順の種類をすべて返す
   *
   * 統合されないメッシュ（表情で動く顔など）は統合メッシュとマテリアルを共有するので、
   * 同じマテリアルの統合メッシュの名前に置き換え、連続する同じ名前は 1 つにまとめる
   *
   * @param glass - 指定すると、カメラとモデルの間に置いて描く
   */
  function collectDrawOrders(vrm: VRM, glass?: Mesh): string[][] {
    if (glass) vrm.scene.add(glass)
    const meshes = collectTransparentMeshes(vrm)
    const groupNames = new Map(
      meshes
        .filter((mesh) => mesh.name.startsWith('CombinedMToonMesh_'))
        .map((mesh) => [getMaterial(mesh), mesh.name]),
    )

    let drawn: string[] = []
    for (const mesh of meshes) {
      const name = groupNames.get(getMaterial(mesh)) ?? mesh.name
      mesh.frustumCulled = false
      mesh.onBeforeRender = () => {
        if (drawn.at(-1) !== name) drawn.push(name)
      }
    }

    const renderer = new WebGLRenderer()
    renderer.setSize(32, 32)
    const camera = new PerspectiveCamera(30, 1, 0.1, 100)
    const center = new Box3().setFromObject(vrm.scene).getCenter(new Vector3())

    const orders = new Map<string, string[]>()
    for (const direction of CAMERA_DIRECTIONS) {
      drawn = []
      camera.position.copy(center).addScaledVector(direction, 4)
      camera.lookAt(center)
      if (glass) {
        glass.position.copy(center).addScaledVector(direction, 2)
        glass.lookAt(camera.position)
      }
      renderer.render(vrm.scene, camera)
      orders.set(drawn.join(), drawn)
    }
    renderer.dispose()
    glass?.removeFromParent()
    return [...orders.values()]
  }

  beforeAll(async () => {
    const response = await fetch(VRM_FILE_PATH)
    const { vrm } = await loadVRMFromBuffer(await response.arrayBuffer())

    const switched = new Set<string>()
    vrm.scene.traverse((object) => {
      if (!(object instanceof Mesh)) return
      const material = getMaterial(object)
      if (!(material instanceof MToonMaterial)) return
      const setting = TRANSPARENT_MATERIALS[material.name]
      if (!setting) return
      material.transparent = true
      material.depthWrite = setting.depthWrite
      if (setting.doubleSided) material.side = DoubleSide
      switched.add(material.name)
    })
    expect([...switched].sort()).toEqual(
      Object.keys(TRANSPARENT_MATERIALS).sort(),
    )

    const result = await optimizeModel(vrm)
    expect(result.isOk()).toBe(true)
    optimizedVRM = vrm

    const { vrm: reloaded } = await loadVRMFromBuffer(
      await exportVRMToBuffer(vrm),
    )
    reloadedVRM = reloaded
  })

  it('should draw transparent groups in the same order from every direction after optimization', () => {
    expect(collectDrawOrders(optimizedVRM)).toEqual([EXPECTED_ORDER])
  })

  it('should draw transparent groups in the same order from every direction after reload', () => {
    expect(collectDrawOrders(reloadedVRM)).toEqual([EXPECTED_ORDER])
  })

  it('should draw depth-writing groups before a glass in front of the avatar', () => {
    // 先にガラスが描かれて深度を書くと、奥にあるアバターのグループが消える
    const glass = new Mesh(
      new PlaneGeometry(4, 4),
      new MeshBasicMaterial({ transparent: true, opacity: 0.3 }),
    )
    glass.name = 'glass'
    const expected = [...EXPECTED_ORDER]
    expected.splice(4, 0, 'glass')
    expect(collectDrawOrders(optimizedVRM, glass)).toEqual([expected])
    expect(collectDrawOrders(reloadedVRM, glass)).toEqual([expected])
  })

  it('should keep renderOrder of every transparent mesh through roundtrip', () => {
    const toEntries = (vrm: VRM) =>
      collectTransparentMeshes(vrm)
        .map((mesh) => [mesh.name, mesh.renderOrder] as const)
        .sort(([a], [b]) => a.localeCompare(b))
    const before = toEntries(optimizedVRM)
    // 統合されないメッシュ（顔のまつ毛など）も含まれていること
    expect(before.length).toBeGreaterThan(EXPECTED_ORDER.length)
    expect(toEntries(reloadedVRM)).toEqual(before)
  })
})
