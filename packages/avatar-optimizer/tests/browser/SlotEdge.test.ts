import { describe, expect, it } from 'vitest'
import {
  measureAtlasBorderError,
  measureSlotEdgeError,
  SLOT_EDGE_CASES,
} from '../helpers/slot-edge'

/**
 * スロットの端ちょうどにある UV の島の確認（WebGL）
 *
 * 端を参照するとバイリニア補間で隣のスロットの画素が半分混ざるため、
 * 隣が塗られていないと、背景の黒が混ざって暗くなっていた
 */
describe('スロットの端ちょうどにある UV の島（WebGL）', () => {
  it.each(SLOT_EDGE_CASES)(
    '%s の端に、隣の黒が混ざらない',
    async (_label, islands) => {
      const error = await measureSlotEdgeError(islands)
      expect(error.besideBackground).toBeLessThan(4)
      expect(error.besideFarIsland).toBeLessThan(4)
      expect(error.neighbors).toBeLessThan(4)
    },
  )

  it('アトラスの外周に接する端にも、反対側の黒が混ざらない', async () => {
    expect(await measureAtlasBorderError()).toBeLessThan(4)
  })
})
