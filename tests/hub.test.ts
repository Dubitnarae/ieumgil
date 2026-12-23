import { expect, test } from 'vitest'
import { Hub } from '../apps/desktop/src/hub/hub.ts'
import type { JournalItem } from '../packages/shared/api.ts'
import type { By } from '../packages/shared/module.ts'
import { action, fakeModule } from './fake-module.ts'

const button: By = { name: '방송실 PC', role: 'admin', how: 'button' }
const ask: By = { ...button, how: 'ask' }
const auto: By = { ...button, how: 'auto' }

function make(runMs?: number) {
  const journal: Omit<JournalItem, 'id'>[] = []
  let changes = 0
  const hub = new Hub({ journal: (i) => journal.push(i), onChange: () => changes++, runMs })
  return { hub, journal, changes: () => changes }
}

test('넣은 차례대로 보이고, 같은 이름은 두 번 넣지 못한다', () => {
  const { hub, changes } = make()
  const a = fakeModule('a')
  hub.add(a.module)
  hub.add(fakeModule('b').module)
  expect(hub.views().map((v) => v.info.id)).toEqual(['a', 'b'])
  expect(() => hub.add(fakeModule('a').module)).toThrow('이미 있는 모듈')
  const before = changes()
  a.set({ level: 'warn' })
  expect(changes()).toBe(before + 1)
})

test('버튼으로 실행하면 누가 어떻게 했는지 기록한다', async () => {
  const { hub, journal } = make()
  const a = fakeModule('a', { actions: [action('go')] })
  hub.add(a.module)
  expect(await hub.run('a', 'go', {}, button)).toEqual({ ok: true, text: '했습니다.' })
  expect(a.calls).toHaveLength(1)
  expect(journal).toMatchObject([
    { module: 'a', who: '방송실 PC', how: 'button', text: '동작 go: 했습니다.', ok: true },
  ])
})

test('없는 모듈과 없는 동작은 실행하지 않는다', async () => {
  const { hub } = make()
  hub.add(fakeModule('a').module)
  expect((await hub.run('x', 'go', {}, button)).ok).toBe(false)
  expect((await hub.run('a', 'go', {}, button)).ok).toBe(false)
})

test('보기 역할은 아무것도 누를 수 없다', async () => {
  const { hub } = make()
  const a = fakeModule('a', { actions: [action('go')] })
  hub.add(a.module)
  const r = await hub.run('a', 'go', {}, { ...button, role: 'viewer' })
  expect(r).toMatchObject({ ok: false, need: 'no' })
  expect(a.calls).toHaveLength(0)
})

test('사람이 눌러야 하는 동작은 자동으로 실행되지 않고, 막힌 것을 기록한다', async () => {
  const { hub, journal } = make()
  const a = fakeModule('a', { actions: [action('scene', { auto: false })] })
  hub.add(a.module)
  expect((await hub.run('a', 'scene', {}, auto)).ok).toBe(false)
  expect(a.calls).toHaveLength(0)
  expect(journal).toMatchObject([{ who: '이음길', how: 'auto', ok: false }])
  // 시간표가 묻고 사람이 승인한 것은 사람이 누른 것과 같다
  expect((await hub.run('a', 'scene', {}, ask)).ok).toBe(true)
})

test('확인이 필요한 동작은 버튼에서만 한 번 더 묻는다', async () => {
  const { hub } = make()
  const a = fakeModule('a', { actions: [action('stop', { confirm: '방송을 끝낼까요?' })] })
  hub.add(a.module)
  expect(await hub.run('a', 'stop', {}, button)).toEqual({
    ok: false,
    need: 'confirm',
    text: '방송을 끝낼까요?',
  })
  expect(a.calls).toHaveLength(0)
  expect((await hub.run('a', 'stop', {}, button, true)).ok).toBe(true)
  expect((await hub.run('a', 'stop', {}, ask)).ok).toBe(true)
  // 사람이 본 글이 지금 글과 다르면 새 글로 다시 묻는다
  expect(await hub.run('a', 'stop', {}, button, '옛 글')).toMatchObject({
    need: 'confirm',
    text: '방송을 끝낼까요?',
  })
  expect((await hub.run('a', 'stop', {}, button, '방송을 끝낼까요?')).ok).toBe(true)
})

test('지금 할 수 없는 동작은 이유를 알려 준다', async () => {
  const { hub } = make()
  hub.add(fakeModule('a', { actions: [action('go', { blocked: 'OBS가 꺼져 있습니다.' })] }).module)
  expect(await hub.run('a', 'go', {}, button)).toMatchObject({ text: 'OBS가 꺼져 있습니다.' })
})

test('꼭 넣어야 하는 값이 비면 실행하지 않는다', async () => {
  const { hub } = make()
  const params = [
    { id: 'title', label: '설교 제목', type: 'text' as const },
    { id: 'memo', label: '메모', type: 'text' as const, optional: true },
  ]
  const a = fakeModule('a', { actions: [action('prepare', { params })] })
  hub.add(a.module)
  expect(await hub.run('a', 'prepare', { title: ' ' }, button)).toMatchObject({ ok: false })
  expect((await hub.run('a', 'prepare', { title: '두 나라' }, button)).ok).toBe(true)
  expect(a.calls[0].params).toEqual({ title: '두 나라' })
})

test('같은 동작을 겹쳐 누르면 한 번만 실행한다', async () => {
  const { hub } = make()
  const a = fakeModule('a', { actions: [action('go')] })
  let finish = () => {}
  a.module.run = () => new Promise((done) => (finish = () => done({ ok: true, text: '끝' })))
  hub.add(a.module)
  const first = hub.run('a', 'go', {}, button)
  expect(await hub.run('a', 'go', {}, button)).toMatchObject({ text: '이미 실행하는 중입니다.' })
  finish()
  expect((await first).ok).toBe(true)
  const again = hub.run('a', 'go', {}, button)
  finish()
  expect((await again).ok).toBe(true)
})

test('모듈이 답하지 않거나 오류를 던져도 멈추지 않고 실패로 남긴다', async () => {
  const { hub, journal } = make(30)
  const a = fakeModule('a', { actions: [action('hang'), action('throw')] })
  a.module.run = (id) =>
    id === 'hang' ? new Promise(() => {}) : Promise.reject(new Error('OBS가 거절했습니다.'))
  hub.add(a.module)
  expect((await hub.run('a', 'hang', {}, button)).ok).toBe(false)
  expect(await hub.run('a', 'throw', {}, button)).toMatchObject({ text: 'OBS가 거절했습니다.' })
  expect(journal.map((j) => j.ok)).toEqual([false, false])
})
