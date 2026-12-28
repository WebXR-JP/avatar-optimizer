import { describe, expect, it } from 'vitest'
import { measureStripError, THIN_ISLAND_CASES } from '../helpers/thin-island'

/**
 * アトラス上の幅が 1 画素に満たない UV の島の確認（WebGL）
 *
 * 島が画素の中心を 1 つも含まないと、島だけを描く合成では何も塗られず、
 * 近くに別の島が無ければ背景の黒が残っていた
 */
describe('アトラス上の幅が 1 画素に満たない UV の島（WebGL）', () => {
  it.each(THIN_ISLAND_CASES)(
    '%s も元テクスチャの色になる（map 以外のスロットも同じ）',
    async (_label, strip) => {
      const errors = await measureStripError(strip)
      for (const [slot, error] of Object.entries(errors)) {
        expect(error, slot).toBeLessThan(4)
      }
    },
  )
})
