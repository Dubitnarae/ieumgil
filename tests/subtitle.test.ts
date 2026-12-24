// 자막 모듈을 가상 ProPresenter 에 붙여, 읽기만 하고 켜고 끄는 것을 따라가는지 본다.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb } from '../apps/desktop/src/db/db.ts'
import { createSubtitle } from '../apps/desktop/src/modules/subtitle.ts'
import { mask } from '../apps/desktop/src/server/support.ts'
import { openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import {
  startFakeProPresenter,
  type FakeProPresenter,
} from '../tools/fake-propresenter/propresenter.ts'
import { FAKE_SECRET } from './fake-module.ts'

let fake: FakeProPresenter
let settings: Settings
let subtitle: ReturnType<typeof createSubtitle>
beforeEach(async () => {
  fake = await startFakeProPresenter()
  settings = openSettings(openDb(':memory:'), FAKE_SECRET)
  subtitle = createSubtitle({ settings, everyMs: 20, retryMs: 20, askMs: 200 })
})
afterEach(async () => {
  subtitle.close()
  await fake.close()
})
const connect = () => settings.saveSubtitle({ host: '127.0.0.1', port: fake.port })
const headline = (text: string) =>
  vi.waitFor(() => expect(subtitle.status().headline).toBe(text), { timeout: 3000, interval: 10 })

test('주소를 넣기 전에는 아무 데도 붙지 않는다', async () => {
  expect(subtitle.status()).toMatchObject({ level: 'off', headline: '연결 전' })
  expect(await subtitle.showing()).toBeUndefined()
  expect(fake.requests).toEqual([])
})

test('자막이 켜지고 꺼지는 것을 따라가고, 읽기 세 가지만 보낸다', async () => {
  connect()
  await headline('자막 없음')
  expect(await subtitle.showing()).toBe(false)
  Object.assign(fake, { slide: true, text: '첫 줄\n둘째 줄' })
  expect(await subtitle.showing()).toBe(true)
  await headline('자막 나가는 중')
  await vi.waitFor(() => expect(subtitle.status().detail).toBe('「첫 줄 둘째 줄」'))
  expect(subtitle.status().metrics.find((m) => m.id === 'layers')?.value).toBe('슬라이드')
  expect([...new Set(fake.requests)].toSorted()).toEqual([
    'GET /v1/status/layers',
    'GET /v1/status/slide',
    'GET /version',
  ])
})

test('꺼지거나 답하지 않으면 끊긴 것으로 보고, 돌아오면 저절로 이어진다', async () => {
  connect()
  await headline('자막 없음')
  await fake.kill()
  await headline('ProPresenter와 끊김')
  // 꺼져 있는 것은 문제가 아니다. 전체 판정에서 빠진다
  expect(subtitle.status()).toMatchObject({ level: 'off', alerts: [] })
  expect(await subtitle.showing()).toBeUndefined()
  await fake.restart()
  await headline('자막 없음')
  fake.hang = true
  expect(await subtitle.showing()).toBeUndefined()
  await headline('ProPresenter와 끊김')
})

test('주소를 지우면 그만 읽는다', async () => {
  connect()
  await headline('자막 없음')
  settings.saveSubtitle({ host: '', port: fake.port })
  expect(subtitle.status().headline).toBe('연결 전')
  await new Promise((r) => setTimeout(r, 60))
  const { length } = fake.requests
  await new Promise((r) => setTimeout(r, 100))
  expect(fake.requests).toHaveLength(length)
})

test('닫은 뒤에는 주소가 바뀌어도 다시 읽지 않는다', async () => {
  connect()
  await headline('자막 없음')
  subtitle.close()
  await new Promise((r) => setTimeout(r, 60))
  const { length } = fake.requests
  settings.saveSubtitle({ host: 'localhost', port: fake.port })
  connect()
  await new Promise((r) => setTimeout(r, 100))
  expect(fake.requests).toHaveLength(length)
})

test('자막 속의 괄호가 짝이 맞지 않거나 잘려도 원격 지원에는 글이 나가지 않는다', async () => {
  connect()
  await headline('자막 없음')
  for (const text of [
    '홍길동 간증 「은혜의 강가로',
    '강가로」 홍길동 간증',
    `홍길동 「${'가'.repeat(120)}」`,
  ]) {
    Object.assign(fake, { slide: true, text })
    const start = text.replace(/[「」]/g, "'").slice(0, 8)
    await vi.waitFor(() => expect(subtitle.status().detail).toContain(start), { timeout: 3000 })
    expect(JSON.stringify(mask(subtitle.status(), ['다른 이름']))).not.toMatch(/홍길동|강가로|가가/)
  }
})

test('주소는 이름이나 IP만, 포트는 숫자만 받는다', () => {
  for (const host of ['http://a', 'a/b', 'a:1', 'a@b', '-a', 'a b', 3])
    expect(() => settings.saveSubtitle({ host, port: 50001 })).toThrow('ProPresenter 주소')
  for (const port of [0, 70000, 1.5, '50001', undefined])
    expect(() => settings.saveSubtitle({ host: 'mac.local', port })).toThrow('포트')
  expect(settings.saveSubtitle({ host: ' mac.local ', port: 50002 })).toEqual(['주소', '포트'])
  expect(settings.saveSubtitle({ host: 'mac.local', port: 50002 })).toEqual([])
  expect(settings.view().subtitle).toEqual({ host: 'mac.local', port: 50002 })
})

test('포트를 비워 저장하면 포트만 기본값으로 돌아간다', () => {
  settings.saveSubtitle({ host: 'mac.local', port: 50002 })
  expect(settings.saveSubtitle({ host: 'mac.local', port: '' })).toEqual(['포트'])
  expect(settings.view().subtitle).toEqual({ host: 'mac.local', port: 50001 })
})
