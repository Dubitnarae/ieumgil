import { afterEach, expect, test, vi } from 'vitest'
import {
  forgetEdits,
  noteEdit,
  settleEdits,
  type Choice,
  type Saved,
} from '../apps/ui/src/unsaved.ts'

afterEach(() => forgetEdits(''))
const edit = (key: string, saved: Saved = true) => {
  const e = { name: `이름 ${key}`, save: vi.fn(async () => saved), drop: vi.fn() }
  noteEdit(key, e)
  return e
}
const pick = (choice: Choice) => vi.fn<(names: string[]) => Promise<Choice>>(async () => choice)

test('저장하지 않은 것이 없으면 묻지 않고 지나간다', async () => {
  const ask = pick('stay')
  edit('true service a')
  noteEdit('false obs', null)
  expect(await settleEdits('false ', ask)).toBe(true)
  expect(ask).not.toHaveBeenCalled()
})

test('머무르기는 저장하지도 버리지도 않고, 다음에 또 묻는다', async () => {
  const e = edit('false service a')
  expect(await settleEdits('false ', pick('stay'))).toBe(false)
  expect(e.save).not.toHaveBeenCalled()
  expect(e.drop).not.toHaveBeenCalled()
  const ask = pick('drop')
  expect(await settleEdits('false service ', ask)).toBe(true)
  expect(ask).toHaveBeenCalledWith(['이름 false service a'])
  expect(e.drop).toHaveBeenCalledOnce()
  expect(e.save).not.toHaveBeenCalled()
})

test('저장하면 다시 묻지 않는다. 준비한 방송에 아직 없는 것이 있으면 알린다', async () => {
  edit('false service a', 'again')
  edit('false obs')
  expect(await settleEdits('false ', pick('save'))).toBe('again')
  expect(await settleEdits('false ', pick('stay'))).toBe(true)
})

test('저장하지 못하면 머무르고, 저장하지 못한 것은 남는다', async () => {
  edit('false obs')
  edit('false service a', false)
  expect(await settleEdits('false ', pick('save'))).toBe(false)
  const ask = pick('stay')
  await settleEdits('false ', ask)
  expect(ask).toHaveBeenCalledWith(['이름 false service a'])
})
