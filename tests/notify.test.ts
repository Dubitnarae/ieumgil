// 경고 모으기와 텔레그램: 새로 생김·풀림·되풀이·[괜찮음], 보내지 못할 때.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { Hub } from '../apps/desktop/src/hub/hub.ts'
import { NO_LOG } from '../apps/desktop/src/log.ts'
import { createNotify } from '../apps/desktop/src/notify/notify.ts'
import { createTelegram } from '../apps/desktop/src/notify/telegram.ts'
import { openSettings } from '../apps/desktop/src/settings.ts'
import type { NewJournal } from '../packages/shared/api.ts'
import type { Alert } from '../packages/shared/module.ts'
import { FAKE_CHAT, FAKE_TOKEN, startFakeTelegram } from '../tools/fake-telegram/telegram.ts'
import { FAKE_SECRET, fakeModule } from './fake-module.ts'

const MIN = 60_000
let t = 1_000_000
const now = () => t
const bad: Alert = { id: 'x', level: 'bad', text: '끊김', at: 1 }
const warn: Alert = { id: 'y', level: 'warn', text: '느림', at: 1 }

function setup() {
  const journal: NewJournal[] = []
  const sent: string[] = []
  const bot = { on: true }
  let drop = () => {}
  const hub = new Hub({ journal: () => {}, onChange: () => {} })
  const m = fakeModule('a')
  hub.add(m.module)
  const notify = createNotify({
    ...{ hub, now, service: () => '' },
    journal: (i) => void journal.push(i),
    send: (text, lost) => {
      if (lost) drop = lost
      return bot.on && !!sent.push(text)
    },
  })
  const show = (...alerts: Alert[]) => m.set({ alerts, level: 'warn' })
  const pass = (ms: number) => {
    t += ms
    notify.tick()
  }
  return {
    lose: () => drop(),
    bot,
    notify,
    show,
    pass,
    sent,
    m,
    lines: () => journal.map((j) => j.text),
    about: () => journal.map((j) => [j.text, j.about]),
  }
}

test('위험은 한 번 보내고, 10초 넘게 사라지면 풀렸다고 한 번 알린다. 주의는 기록만 한다', () => {
  const { notify, show, pass, sent, lines } = setup()
  show(warn, bad)
  for (let n = 0; n < 5; n++) pass(1000)
  expect(sent).toEqual(['🔴 이름 a: 끊김'])
  expect(notify.alerts().map((a) => a.id)).toEqual(['x', 'y'])
  // 잠깐 없어진 것은 풀린 것이 아니다
  show(warn)
  pass(1000)
  show(warn, bad)
  pass(1000)
  expect(lines()).toEqual(['느림', '끊김'])
  show()
  pass(1000)
  pass(10_000)
  expect(lines()).toEqual(['느림', '끊김', '풀림: 느림', '풀림: 끊김'])
  expect(sent).toEqual(['🔴 이름 a: 끊김', '🟢 풀림 · 이름 a: 끊김'])
})

test('글이 바뀌어도 짝을 찾게 어느 경고인지 함께 적는다. 풀림을 적지 않는 것은 뺀다', () => {
  const { show, pass, about } = setup()
  show(warn, { ...bad, once: true })
  pass(1000)
  show({ ...warn, text: '아주 느림' })
  pass(1000)
  show()
  pass(1000)
  pass(10_000)
  expect(about()).toEqual([
    ['느림', 'y'],
    ['끊김', ''],
    ['풀림: 아주 느림', 'y'],
  ])
})

test('풀렸다가 또 생긴 같은 위험은 10분에 한 번만 보내고, 계속 이어지면 10분이 지난 뒤에 보낸다', () => {
  const { show, pass, sent } = setup()
  show(bad)
  pass(1000)
  show()
  pass(1000)
  pass(11_000)
  show(bad)
  pass(MIN)
  expect(sent).toHaveLength(2)
  pass(9 * MIN)
  expect(sent).toHaveLength(3)
})

test('[괜찮음]은 30분 동안 띄우지도 보내지도 않지만, 심해지면 다시 뜬다', () => {
  const { notify, show, pass, sent } = setup()
  show({ ...bad, level: 'warn' })
  expect(notify.hush('a', 'x')).toBe('끊김')
  expect(notify.alerts()).toEqual([])
  show(bad)
  expect(notify.alerts()).toHaveLength(1)
  notify.hush('a', 'x')
  pass(29 * MIN)
  expect(notify.alerts()).toEqual([])
  expect(sent).toEqual([])
  pass(2 * MIN)
  expect(notify.alerts()).toHaveLength(1)
  expect(sent).toHaveLength(1)
  expect(notify.hush('a', '없음')).toBeUndefined()
})

test('봇을 넣기 전에 난 위험은 풀림만 따로 알리지 않고, 이어지는 중에 봇을 넣으면 보낸다', () => {
  const { bot, show, pass, sent } = setup()
  bot.on = false
  show(bad)
  pass(1000)
  bot.on = true
  show()
  pass(1000)
  pass(11_000)
  expect(sent).toEqual([])
  show(bad)
  pass(1000)
  expect(sent).toHaveLength(1)
})

test('끝내 보내지 못한 위험은 아직 이어지면 다시 보내고, 그사이 풀렸으면 풀림도 보내지 않는다', () => {
  const { lose, show, pass, sent } = setup()
  show(bad)
  pass(1000)
  lose()
  pass(9 * MIN)
  expect(sent).toHaveLength(1)
  pass(MIN)
  expect(sent).toEqual(['🔴 이름 a: 끊김', '🔴 이름 a: 끊김'])
  lose()
  show()
  pass(1000)
  pass(11_000)
  expect(sent).toHaveLength(2)
})

test('주의로 낮아졌다가 다시 위험이 되면 또 보내고, 경계에서 오르내려도 기록을 채우지 않는다', () => {
  const { show, pass, sent, lines } = setup()
  show(bad)
  pass(1000)
  for (let n = 0; n < 60; n++) {
    show({ ...bad, level: n % 2 ? 'bad' : 'warn' })
    pass(5000)
  }
  expect(lines()).toEqual(['끊김'])
  expect(sent).toHaveLength(1)
  show({ ...bad, level: 'warn' })
  pass(MIN)
  expect(sent.at(-1)).toBe('🟡 주의로 낮아짐 · 이름 a: 끊김')
  pass(10 * MIN)
  show(bad)
  pass(1000)
  expect(sent).toHaveLength(3)
  expect(lines()).toEqual(['끊김', '끊김'])
})

test('한 번 있었던 일을 보이는 경고는 사라져도 풀렸다고 하지 않는다', () => {
  const { show, pass, sent, lines } = setup()
  show({ ...bad, once: true })
  pass(1000)
  show()
  pass(1000)
  pass(11_000)
  expect(sent).toHaveLength(1)
  expect(lines()).toEqual(['끊김'])
})

test('꺼진 모듈의 경고는 띄우지 않는다', () => {
  const { notify, m } = setup()
  m.set({ alerts: [bad], level: 'off' })
  expect(notify.alerts()).toEqual([])
})

let db: Db
let fake: Awaited<ReturnType<typeof startFakeTelegram>>
beforeEach(async () => {
  db = openDb(':memory:')
  fake = await startFakeTelegram()
})
afterEach(async () => {
  await fake.close()
  db.close()
})
function botOf() {
  const failed = vi.fn()
  const settings = openSettings(db, FAKE_SECRET)
  const telegram = createTelegram({ settings, log: NO_LOG, now, url: fake.url, failed })
  return { telegram, failed }
}
const got = (n: number) => vi.waitFor(() => expect(fake.asked).toBe(n))
/** 답을 받아 처리할 때까지 */
const settled = () => new Promise((done) => setTimeout(done, 50))

test('텔레그램: 끊기면 10초 뒤에 차례대로 다시 보내고, 5분이 지난 것은 버린다', async () => {
  const { telegram, failed } = botOf()
  telegram.send('넣기 전')
  telegram.save(FAKE_TOKEN, FAKE_CHAT)
  fake.mode = 'drop'
  telegram.send('하나')
  telegram.send('둘')
  await vi.waitFor(() => expect(telegram.view().problem).toContain('닿지 않습니다'))
  const { asked } = fake
  await settled()
  await telegram.pump()
  expect(fake.asked).toBe(asked)
  fake.mode = 'ok'
  t += 10_000
  await telegram.pump()
  expect(fake.messages).toEqual(['하나', '둘'])
  expect(telegram.view()).toEqual({ set: true, problem: '' })
  expect(failed).toHaveBeenCalledTimes(1)

  fake.mode = 'down'
  telegram.send('늦은 것')
  await vi.waitFor(() => expect(telegram.view().problem).not.toBe(''))
  fake.mode = 'ok'
  t += 6 * MIN
  await telegram.pump()
  expect(fake.messages).toHaveLength(2)
})

test('텔레그램: 너무 자주 보냈다고 하면 하라는 만큼 기다린다', async () => {
  const { telegram } = botOf()
  telegram.save(FAKE_TOKEN, FAKE_CHAT)
  fake.mode = 'limit'
  telegram.send('하나')
  await got(1)
  await settled()
  fake.mode = 'ok'
  t += 14_000
  await telegram.pump()
  expect(fake.messages).toEqual([])
  t += 1000
  await telegram.pump()
  expect(fake.messages).toEqual(['하나'])
})

test('텔레그램: 틀린 값은 되풀이하지 않고 고치는 법을 알린다', async () => {
  const { telegram } = botOf()
  expect(() => telegram.save('abc', FAKE_CHAT)).toThrow('봇 토큰')
  expect(() => telegram.save(FAKE_TOKEN, '@방')).toThrow('채팅 ID')
  await expect(telegram.test('시험')).rejects.toThrow('먼저 넣어')
  telegram.save(FAKE_TOKEN, '-999')
  await expect(telegram.test('시험')).rejects.toThrow('채팅 ID가 맞지')
  telegram.save(FAKE_TOKEN.replace('FAKE', 'EKAF'), FAKE_CHAT)
  await expect(telegram.test('시험')).rejects.toThrow('봇 토큰이 맞지')
  telegram.send('하나')
  await settled()
  const { asked } = fake
  t += MIN
  await telegram.pump()
  expect(fake.asked).toBe(asked)
  telegram.save('', '')
  expect(telegram.view()).toEqual({ set: false, problem: '' })
})

test('텔레그램: 버린 것과 거절된 것은 보낸 쪽에 알린다', async () => {
  const { telegram } = botOf()
  telegram.save(FAKE_TOKEN, FAKE_CHAT)
  const lost = vi.fn()
  fake.mode = 'drop'
  telegram.send('늦은 것', lost)
  await got(1)
  await settled()
  t += 6 * MIN
  await telegram.pump()
  expect(lost).toHaveBeenCalledTimes(1)
  fake.mode = 'ok'
  telegram.send('간 것', lost)
  await vi.waitFor(() => expect(fake.messages).toEqual(['간 것']))
  await settled()
  expect(lost).toHaveBeenCalledTimes(1)
  telegram.save(FAKE_TOKEN, '999999')
  telegram.send('거절된 것', lost)
  await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(2))
})
