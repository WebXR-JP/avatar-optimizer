import { MToonMaterial } from '@pixiv/three-vrm'
import {
  MTOON_TRANSPARENT_RENDER_ORDER,
  MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
} from '@webxr-jp/mtoon-atlas'
import { DoubleSide, Mesh, Texture } from 'three'
import { describe, expect, it } from 'vitest'
import {
  getRenderMode,
  getRenderOrderForMode,
  groupMaterialInfos,
} from '../../src/util/material'
import type { MaterialInfo, RenderMode } from '../../src/util/material/types'

/**
 * レンダーモード判定
 * 半透明は depthWrite の有無で別グループにする（TransparentWithZWrite を保持するため）
 */
describe('getRenderMode', () => {
  it('should return opaque for a default material', () => {
    expect(getRenderMode(new MToonMaterial())).toBe('opaque')
  })

  it('should return alphaTest when alphaTest > 0', () => {
    const material = new MToonMaterial()
    material.alphaTest = 0.5
    expect(getRenderMode(material)).toBe('alphaTest')
  })

  it('should return transparent for transparent without depth write', () => {
    const material = new MToonMaterial()
    material.transparent = true
    material.depthWrite = false
    expect(getRenderMode(material)).toBe('transparent')
  })

  it('should return transparentZWrite for transparent with depth write', () => {
    // three-vrm は MToon の transparentWithZWrite を depthWrite=true に写す
    const material = new MToonMaterial({ transparentWithZWrite: true })
    material.transparent = true
    expect(material.depthWrite).toBe(true)
    expect(getRenderMode(material)).toBe('transparentZWrite')
  })
})

describe('getRenderOrderForMode', () => {
  it('should match the loader rule for transparent groups', () => {
    expect(getRenderOrderForMode('transparentZWrite')).toBe(
      MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
    )
    expect(getRenderOrderForMode('transparent')).toBe(
      MTOON_TRANSPARENT_RENDER_ORDER,
    )
    expect(getRenderOrderForMode('transparentZWrite')).toBeLessThan(
      getRenderOrderForMode('transparent'),
    )
  })

  it('should leave opaque and alphaTest at the default order', () => {
    expect(getRenderOrderForMode('opaque')).toBe(0)
    expect(getRenderOrderForMode('alphaTest')).toBe(0)
  })
})

/**
 * 同じ renderOrder の半透明は three.js がカメラからの奥行きで並べ替えるため、
 * グループごとに違う値を付けて順番を固定する
 */
describe('groupMaterialInfos の renderOrder', () => {
  function createInfo(
    renderMode: RenderMode,
    options: {
      doubleSided?: boolean
      matcap?: boolean
      renderOrder?: number
      outline?: boolean
    } = {},
  ): MaterialInfo {
    const material = new MToonMaterial()
    if (options.doubleSided) material.side = DoubleSide
    if (options.matcap) {
      material.matcapTexture = new Texture({ width: 4, height: 4 })
    }
    const mesh = new Mesh(undefined, material)
    mesh.renderOrder = options.renderOrder ?? 0
    return {
      material,
      meshes: [mesh],
      hasOutline: options.outline ?? false,
      outlineWidthMode: options.outline ? 'worldCoordinates' : 'none',
      renderMode,
    }
  }

  function getRenderOrders(infos: MaterialInfo[]): number[] {
    return groupMaterialInfos(infos).map((group) => group.renderOrder)
  }

  it('半透明のグループが 1 つずつなら、three-vrm と同じ値のままにする', () => {
    expect(
      getRenderOrders([
        createInfo('transparent'),
        createInfo('transparentZWrite'),
        createInfo('opaque'),
      ]),
    ).toEqual([
      0,
      MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
      MTOON_TRANSPARENT_RENDER_ORDER,
    ])
  })

  it('不透明と alphaTest は、グループが複数あっても 0 のままにする', () => {
    const infos = (['opaque', 'alphaTest'] as const).flatMap((mode) => [
      createInfo(mode),
      createInfo(mode, { doubleSided: true }),
    ])
    expect(getRenderOrders(infos)).toEqual([0, 0, 0, 0])
  })

  it('半透明の輪郭線は three-vrm と同じく本体の後に、不透明の輪郭線は先に描く', () => {
    const orders = groupMaterialInfos(
      (['opaque', 'transparentZWrite', 'transparent'] as const).map((mode) =>
        createInfo(mode, { outline: true }),
      ),
    ).map((group) => [group.renderOrder, group.outlineRenderOrder])

    expect(orders).toEqual([
      [0, -1],
      [
        MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER - 0.5,
        MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
      ],
      [MTOON_TRANSPARENT_RENDER_ORDER - 0.5, MTOON_TRANSPARENT_RENDER_ORDER],
    ])
  })

  it('グループがいくつあっても、深度書き込みあり → なし、グループの順、本体 → 輪郭線を保つ', () => {
    // 片面・両面 × マットキャップ 12 種類 = レンダーモードごとに 24 グループ
    const createInfos = (mode: RenderMode) =>
      [false, true].flatMap((doubleSided) =>
        Array.from({ length: 12 }, () =>
          createInfo(mode, { doubleSided, matcap: true, outline: true }),
        ),
      )
    const groups = groupMaterialInfos([
      ...createInfos('transparent'),
      ...createInfos('transparentZWrite'),
    ])
    expect(groups).toHaveLength(48)

    const drawOrder = groups.flatMap((group) => [
      group.renderOrder,
      group.outlineRenderOrder,
    ])
    expect(drawOrder).toEqual([...new Set(drawOrder)].sort((a, b) => a - b))

    // 起点の値を超えると、手前にあるガラスなどの半透明に隠れて消える
    expect(groups[23].outlineRenderOrder).toBe(
      MTOON_TRANSPARENT_ZWRITE_RENDER_ORDER,
    )
    expect(groups[47].outlineRenderOrder).toBe(MTOON_TRANSPARENT_RENDER_ORDER)
  })

  it('作者が renderOrder で指定した順に並べ、キーは並べ替えても変えない', () => {
    const groups = groupMaterialInfos([
      createInfo('transparent', { renderOrder: 19 }),
      createInfo('transparent', { renderOrder: 17, matcap: true }),
      createInfo('transparent', { renderOrder: 16, doubleSided: true }),
      createInfo('transparent', { renderOrder: 18, matcap: true }),
    ])

    // 片面は 1 つ目のグループに 19 と 17、2 つ目のグループに 18 が入る
    expect(groups.map((group) => group.key)).toEqual([
      'transparent_doubleSided',
      'transparent',
      'transparent_matcap2',
    ])
    expect(groups.map((group) => group.renderOrder)).toEqual([
      19 - 2 / 3,
      19 - 1 / 3,
      19,
    ])
  })
})
