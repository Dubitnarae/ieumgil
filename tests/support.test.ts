// 원격 지원: 열쇠가 있어야만 보이고, 지원 쪽에서는 아무것도 바꿀 수 없으며, 비밀값과 이름이 나가지 않는다.
// 인터넷에 여는 터널은 가짜로 바꿔 이 PC 안에서만 시험한다.
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { startServer, SUPPORT_CAN } from '../apps/desktop/src/server/server.ts'
import { mask } from '../apps/desktop/src/server/support.ts'
import { OBS_DEFAULT, openSettings } from '../apps/desktop/src/settings.ts'
import type { Me } from '../packages/shared/api.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { action, FAKE_SECRET, fakeModule, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PW = 'pw-가나다-1234'
const PREACHER = '홍길동 목사'
const SERMON = '가상 설교 제목'
const VOLUNTEER: Me = { name: '김봉사', role: 'volunteer', local: false }
const CONFIRM = '정말 끝낼까요?'

let obs: FakeObs
let yt: FakeYoutube
let db: Db
let log: Log
let a: ReturnType<typeof fakeModule>
let broadcast: ReturnType<typeof createBroadcast>
let server: Awaited<ReturnType<typeof startServer>>
let pc: Awaited<ReturnType<typeof joinServer>>
let lose: () => void
let tunnels: { closed: boolean }[]
let failures: number
let tries: number

beforeEach(async () => {
  obs = await startFakeObs({ password: PW })
  yt = await startFakeYoutube()
  joinFakes(obs, yt)
  db = openDb(':memory:')
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  const settings = openSettings(db, FAKE_SECRET)
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PW })
  broadcast = createBroadcast({
    ...fakePictures(),
    db,
    settings,
    log,
    folder: mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')),
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
  a = fakeModule('a', {
    actions: [
      action('go', { auto: false }),
      action('stop', { confirm: CONFIRM }),
      action('shut', { blocked: '지금은 안 됨' }),
      action('pick', {
        params: [
          { id: 'n', label: '번호', type: 'choice', options: [{ value: '1', label: '하나' }] },
        ],
      }),
      action('write', { params: [{ id: 'p', label: '본문', type: 'text', optional: true }] }),
    ],
  })
  const uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-ui-'))
  writeFileSync(join(uiDir, 'index.html'), '<p>화면</p>')
  tunnels = []
  failures = tries = 0
  server = await startServer({
    ...{ db, log, uiDir, port: 0, settings, broadcast },
    modules: [broadcast, a.module],
    openTunnel: async (port, onLost) => {
      tries++
      if (failures-- > 0) throw new Error('연결이 끊김')
      const t = { closed: false }
      tunnels.push(t)
      lose = onLost
      return { url: `http://127.0.0.1:${port}`, close: () => void (t.closed = true) }
    },
  })
  pc = await joinServer(server.url)
})
afterEach(async () => {
  vi.useRealTimers()
  server.close()
  await obs.close()
  await yt.close()
  db.close()
})

const ok = async (name: string, ...args: unknown[]) => {
  const r = await pc.call(name, ...args)
  expect(r.error, name).toBeUndefined()
  return r.value
}
/** 로그인하고, 전용 키를 넣고, 방송을 준비해 둔다 */
async function prepared() {
  await vi.waitFor(async () => expect(await ok('obsChoices')).not.toBeNull())
  await ok('saveGoogleKey', KEY)
  await ok('youtubeLogin')
  await ok('youtubeConfirm', broadcast.youtube.view().found!.id)
  await ok('makeStreamKey', false)
  await ok('putStreamKey')
  await ok('saveService', { ...broadcast.prepare.service(), preacher: PREACHER })
  const params = { sermon: SERMON, passage: '요한복음 3:16' }
  expect(await ok('run', 'broadcast', 'prepare', params, true)).toMatchObject({ ok: true })
  await ok('recheck')
}
const begin = async (names = false) => {
  await ok('startSupport', '화면이 안 나와요', names)
  await vi.waitFor(() => expect(pc.seen.support?.stage).toBe('on'))
  const [url, key] = pc.seen.support!.url.split('/#')
  const ask = async (body?: unknown, auth = key) => {
    const r = await fetch(`${url}/support`, {
      headers: { authorization: `Bearer ${auth}` },
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    })
    const text = await r.text()
    return { status: r.status, text, body: JSON.parse(text) }
  }
  const suggest = (action: string, params = {}, reason = '해 봐 주세요') =>
    ask({ tool: 'suggest', input: { module: 'a', action, params, reason } })
  return { url, key, ask, suggest }
}
const enter = async (url: string, key: string) => {
  const dev = await joinServer(url)
  expect((await dev.call('enter', key)).value).toBe(true)
  return dev
}
const items = () => pc.seen.support!.items
const card = () => items().at(-1)!

test('열쇠가 있어야만 보인다', async () => {
  const { url, key, ask } = await begin()
  expect((await ask(undefined, 'x')).status).toBe(401)
  expect((await fetch(`${url}/support`)).status).toBe(401)
  const guest = await joinServer(url)
  expect((await guest.call('enter', 'x')).value).toBe(false)
  expect((await guest.call('journal', 10)).error).toContain('링크로만')
  a.set({ headline: '바뀜' })
  await vi.waitFor(() => expect(JSON.stringify(pc.seen.board)).toContain('바뀜'))
  // 열쇠를 내기 전에는 상태판도 가지 않는다
  expect(guest.seen.raw.filter((r) => !r.includes('"reply"'))).toEqual([])
  expect((await guest.call('enter', key)).value).toBe(true)
  expect(guest.seen.me).toMatchObject({ role: 'viewer', local: false, support: { names: false } })
  await vi.waitFor(() => expect(pc.seen.support!.watching).toBe(1))
  // 다른 웹사이트에서 온 연결은 열쇠를 넣어 볼 수도 없다
  for (const origin of ['https://evil.example', undefined]) {
    const bad = new WebSocket(url.replace('http', 'ws'), { origin })
    expect(String((await once(bad, 'error'))[0])).toContain('401')
  }
})

test('지원 쪽에서는 허용한 것 말고는 아무 기능도 부를 수 없고, 링크도 볼 수 없다', async () => {
  const { url, key } = await begin()
  const dev = await enter(url, key)
  const before = [obs.requests.length, yt.requests.length]
  const shut = Object.keys(server.api).filter((n) => !SUPPORT_CAN.has(n))
  expect(shut).toContain('run')
  expect(shut).toContain('answerSupport')
  expect(shut.length).toBeGreaterThan(20)
  for (const name of shut)
    expect((await dev.call(name, 'a', 'go', {}, true)).error, name).toContain('보기와 제안만')
  expect(a.calls).toEqual([])
  expect(yt.requests.length).toBe(before[1])
  expect(pc.seen.support!.stage).toBe('on')
  expect(dev.seen.raw.join()).not.toContain(key)
  // 지원 쪽 기능은 현장 화면이 쓰지 못한다
  expect((await pc.call('say', '안녕')).error).toBeTruthy()
  expect((await dev.call('say', '케이블을 봐 주세요')).error).toBeUndefined()
  await vi.waitFor(() => expect(card().text).toBe('케이블을 봐 주세요'))
  expect(pc.seen.journal.at(-1)).toMatchObject({ who: '원격 지원', text: '케이블을 봐 주세요' })
})

test('제안은 카드로만 뜨고, 현장에서 누른 사람의 이름으로 실행된다', async () => {
  const { ask, suggest } = await begin()
  expect((await suggest('go')).status).toBe(200)
  await vi.waitFor(() => expect(card().suggestion).toMatchObject({ state: 'open' }))
  expect(card()).toMatchObject({ text: '해 봐 주세요', suggestion: { label: '동작 go' } })
  expect((await suggest('go')).body.error).toContain('같은 제안')
  expect(a.calls).toEqual([])
  const { id } = card()
  // 두 사람이 함께 눌러도 한 번만 실행한다
  const both = await Promise.allSettled([
    server.api.answerSupport(VOLUNTEER, id, true, false),
    (async () => server.api.answerSupport(VOLUNTEER, id, true, false))(),
  ])
  expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(a.calls).toEqual([
    { action: 'go', params: {}, by: { name: '김봉사', role: 'volunteer', how: 'ask' } },
  ])
  // 결과는 지원하는 쪽에서도 보이고, 이름은 가려진다
  const seen = await ask()
  expect(seen.body.items.at(-1).suggestion).toMatchObject({ state: 'done', result: '했습니다.' })
  expect(seen.body.journal[0]).toMatchObject({ who: '교회', how: 'ask' })
  expect(seen.text).not.toContain('김봉사')
})

test('묻는 글이 있는 동작은 제안이어도 한 번 더 묻고, 거절하면 실행하지 않는다', async () => {
  const { suggest } = await begin()
  await suggest('stop')
  await vi.waitFor(() => expect(items()).toHaveLength(1))
  const { id } = card()
  expect(await ok('answerSupport', id, true, false)).toMatchObject({
    need: 'confirm',
    text: CONFIRM,
  })
  expect(await ok('answerSupport', id, true, '옛 글')).toMatchObject({ need: 'confirm' })
  expect(a.calls).toEqual([])
  expect(await ok('answerSupport', id, true, CONFIRM)).toMatchObject({ ok: true })
  expect(a.calls).toHaveLength(1)

  await suggest('go')
  await vi.waitFor(() => expect(items()).toHaveLength(2))
  // 확인 글을 보는 사이에 물을 것이 없어졌으면(다음 예배로 넘어감) 하지 않는다
  expect(await ok('answerSupport', card().id, true, CONFIRM)).toMatchObject({
    need: 'no',
    text: expect.stringContaining('그사이 상황이 바뀌어'),
  })
  expect(a.calls).toHaveLength(1)
  await ok('answerSupport', card().id, false, false)
  expect((await pc.call('answerSupport', card().id, true, true)).error).toContain('이미 답했거나')
  // 보기 역할은 답할 수 없다
  await suggest('go')
  await vi.waitFor(() => expect(items()).toHaveLength(3))
  const viewer: Me = { ...VOLUNTEER, role: 'viewer' }
  expect(() => server.api.answerSupport(viewer, card().id, true, true)).toThrow('보기만')
  expect(a.calls).toHaveLength(1)
})

test('할 수 없는 제안은 받지 않는다', async () => {
  const { ask, suggest } = await begin()
  expect((await suggest('shut')).body.error).toContain('지금은 안 됨')
  expect((await suggest('없음')).body.error).toContain('없는 동작')
  expect((await suggest('go', {}, ' ')).body.error).toContain('이유')
  expect((await suggest('pick')).body.error).toContain('번호')
  expect((await suggest('pick', { n: '9' })).body.error).toContain('번호')
  expect((await ask({ tool: 'saveObs' })).status).toBe(400)
  expect((await ask(null)).status).toBe(400)
  expect((await ask('x'.repeat(70_000))).status).toBe(413)
  expect(items()).toEqual([])
  // 카드에 보이지 않는 값은 함께 실행되지 않는다
  await suggest('pick', { n: '1', hidden: 'x' })
  await vi.waitFor(() => expect(items()).toHaveLength(1))
  expect(card().suggestion!.values).toEqual([{ label: '번호', value: '「하나」' }])
  await ok('answerSupport', card().id, true, false)
  expect(a.calls[0].params).toEqual({ n: '1' })
})

test('10분이 지난 제안과 지원이 끝난 뒤의 제안은 실행되지 않는다', async () => {
  const one = await begin()
  await one.suggest('go')
  await vi.waitFor(() => expect(items()).toHaveLength(1))
  const { id } = card()
  vi.setSystemTime(Date.now() + 601_000)
  await vi.waitFor(() => expect(card().suggestion!.state).toBe('closed'))
  vi.useRealTimers()
  expect((await pc.call('answerSupport', id, true, true)).error).toContain('시간이 지난')

  await one.suggest('go')
  await vi.waitFor(() => expect(items()).toHaveLength(2))
  const last = card().id
  await ok('stopSupport')
  expect((await pc.call('answerSupport', last, true, true)).error).toContain('끝났습니다')
  await begin()
  // 새로 열어도 앞의 카드는 되살아나지 않는다
  expect((await pc.call('answerSupport', last, true, true)).error).toBeTruthy()
  expect(a.calls).toEqual([])
})

test('방송 제안도 승인하기 전에는 유튜브와 OBS 로 아무것도 나가지 않는다', async () => {
  await prepared()
  const { ask } = await begin()
  const before = { writes: yt.writes.length, obs: [...obs.requests] }
  const params = { sermon: '고친 제목' }
  const input = { module: 'broadcast', action: 'prepare', params, reason: '제목이 달라요' }
  // 지원 화면에 가려져 보이는 제목을 그대로 되보내면 유튜브 제목이 바뀐다
  const masked = { ...input, params: { sermon: (await ask()).body.today.sermon } }
  expect((await ask({ tool: 'suggest', input: masked })).body.error).toContain('가려져')
  expect((await ask({ tool: 'suggest', input })).status).toBe(200)
  await vi.waitFor(() => expect(items()).toHaveLength(1))
  expect(yt.writes.length).toBe(before.writes)
  expect(obs.requests.filter((r) => /^(Set|Start|Stop)/.test(r))).toEqual(
    before.obs.filter((r) => /^(Set|Start|Stop)/.test(r)),
  )
  expect(await ok('answerSupport', card().id, true, true)).toMatchObject({ ok: true })
  expect(yt.writes.length).toBeGreaterThan(before.writes)
}, 15_000)

test('비밀값은 어떤 때에도, 이름과 그림은 고르지 않으면 나가지 않는다', async () => {
  await prepared()
  await vi.waitFor(() => expect(broadcast.preview!()).toBeTruthy(), { timeout: 5000 })
  // 고친 설교 제목은 앞의 것도 기록에 남아 있다
  const again = { sermon: '바꾼 제목' }
  await ok('run', 'broadcast', 'prepare', again, true)
  log.add('ui-error', { error: 'C:\\Users\\Hong Gildong\\AppData\\a.js' })
  const { channel } = broadcast.youtube.view()
  const today = broadcast.prepare.today()
  const id = new URL(today.broadcast!.url).searchParams.get('v')!
  const { tail } = await broadcast.streamKey.view()
  expect(tail).toHaveLength(4)
  const secrets = [...yt.secrets, PW, 'fake-client-secret', 'fake-client-id', 'Gildong']
  const names = [
    SERMON,
    '바꾼 제목',
    PREACHER,
    channel!.name,
    channel!.id,
    id,
    today.broadcast!.title,
  ]

  async function everything(withNames: boolean) {
    const { url, key, ask } = await begin(withNames)
    const dev = await enter(url, key)
    for (const n of ['today', 'checks', 'thumbnail'])
      expect((await dev.call(n)).error, n).toBeUndefined()
    await dev.call('journal', 100)
    const shot = (await dev.call('preview', 'broadcast')).value
    // 기록 한 줄이 새로 생길 때 가는 것도 본다
    await ok('saveService', { ...broadcast.prepare.service(), description: String(withNames) })
    await vi.waitFor(() => expect(dev.seen.journal.at(-1)?.text).toContain('설명'))
    const text = [...dev.seen.raw, (await ask()).text].join('\n')
    expect(text).toContain('스트림 키')
    for (const s of secrets) expect(text, s).not.toContain(s)
    expect(text).not.toContain(`끝 ${tail}`)
    await ok('stopSupport')
    return { text, shot }
  }
  const hidden = await everything(false)
  for (const n of names) expect(hidden.text, n).not.toContain(n)
  expect(hidden.shot).toBeNull()
  const shown = await everything(true)
  for (const n of [SERMON, channel!.name]) expect(shown.text).toContain(n)
  expect(shown.shot).toContain('data:image')
}, 20_000)

test('끝내거나 한 시간이 지나거나 터널이 끊기거나 이음길을 끄면 바로 닫힌다', async () => {
  const one = await begin()
  expect((await pc.call('startSupport', 'x', false)).error).toContain('이미')
  const viewer: Me = { ...VOLUNTEER, role: 'viewer' }
  expect(() => server.api.stopSupport(viewer)).toThrow('보기만')
  expect(() => server.api.startSupport(VOLUNTEER, 'x', false)).toThrow('방송실 PC에서만')
  const dev = await enter(one.url, one.key)
  const gone = once(dev.ws, 'close')
  // 봉사자도 휴대폰에서 끝낼 수 있다
  void server.api.stopSupport(VOLUNTEER)
  expect((await gone)[0]).toBe(4001)
  await vi.waitFor(() => expect(tunnels[0].closed).toBe(true))
  await expect(one.ask()).rejects.toThrow()
  await vi.waitFor(() => expect(pc.seen.support).toBeNull())

  const two = await begin()
  expect(two.key).not.toBe(one.key)
  lose()
  await vi.waitFor(() => expect(pc.seen.support).toBeNull())

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await ok('startSupport', 'x', false)
  vi.advanceTimersByTime(3_600_000)
  vi.advanceTimersByTime(1000)
  vi.useRealTimers()
  expect(tunnels[2].closed).toBe(true)

  await vi.waitFor(() => expect(pc.seen.support).toBeNull())
  await begin()
  server.close()
  expect(tunnels[3].closed).toBe(true)
})

test('못 열면 두 번 더 해 보고, 기다리는 사이 끝내면 그만둔다', { timeout: 15_000 }, async () => {
  failures = 2
  const request = begin()
  await vi.waitFor(() => expect(pc.seen.support?.stage).toBe('retrying'))
  expect(pc.seen.support!.url).toBe('')
  expect((await (await request).ask()).status).toBe(200)
  expect(tries).toBe(3)
  await ok('stopSupport')

  tries = 0
  failures = 99
  expect((await pc.call('startSupport', 'x', false)).error).toContain('끊김')
  expect(tries).toBe(3)
  await vi.waitFor(() => expect(pc.seen.support).toBeNull())

  tries = 0
  const again = pc.call('startSupport', 'x', false)
  await vi.waitFor(() => expect(pc.seen.support?.stage).toBe('retrying'))
  await ok('stopSupport')
  expect((await again).error).toBeUndefined()
  expect(tries).toBe(1)
})

test('너무 자주 부르면 막는다', async () => {
  const { url, key, ask } = await begin()
  const dev = await enter(url, key)
  for (let n = 0; n < 1200; n++) dev.ws.send('{"id":-1,"name":"checks","args":[]}')
  expect((await dev.call('checks')).error).toContain('너무 자주')
  expect((await ask()).status).toBe(400)
})

test('이름 가리기는 숫자와 프로그램 낱말을 건드리지 않는다', () => {
  const line = {
    kind: 'note',
    module: '사랑',
    who: '홍길동',
    text: '사랑 12 「새 「은혜」의 강」 끝',
  }
  expect(mask(line, ['사랑', '12', '끝', ''])).toEqual({
    ...line,
    who: '교회',
    text: '○○ 12 ○○ 끝',
  })
  expect(mask({ who: '방송실 PC' }, []).who).toBe('방송실 PC')
  // 빛길 씬 이름처럼 고를 수 있는 것의 글은 가리고, 제안할 때 쓰는 값은 둔다
  const params = [{ id: 'scene', label: '씬', options: [{ value: 'U-01', label: '홍길동 특송' }] }]
  expect(mask({ params }, []).params[0]).toEqual({
    ...{ id: 'scene', label: '씬' },
    options: [{ value: 'U-01', label: '○○' }],
  })
  expect(mask({ params })).toEqual({ params })
  expect(mask({ who: '홍길동', text: '전용 키(끝 ab-1)' })).toEqual({
    who: '홍길동',
    text: '전용 키',
  })
})

test('비워 보내는 칸도 카드에 보인다', async () => {
  const { suggest } = await begin()
  await suggest('write')
  await vi.waitFor(() => expect(items()).toHaveLength(1))
  expect(card().suggestion!.values).toEqual([{ label: '본문', value: '(비움)' }])
})

test('열쇠를 내지 않고 자리만 차지하는 화면은 끊고, 그쪽 오류로 문제 기록이 차지 않는다', async () => {
  const { url, key } = await begin()
  const lines = log.read().length
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const idle = await joinServer(url)
  const dev = await enter(url, key)
  // 열쇠가 없는 쪽이 아무리 불러도 진짜 지원의 한도가 줄지 않는다
  for (let n = 0; n < 1300; n++) idle.ws.send('{"id":-1,"name":"enter","args":["x"]}')
  idle.ws.send('{"id":-1,"name":["enter"],"args":[]}')
  expect((await idle.call('journal', 1)).error).toContain('링크로만')
  const gone = once(idle.ws, 'close')
  vi.advanceTimersByTime(10_000)
  await gone
  expect((await dev.call('checks')).error).toBeUndefined()
  expect(
    log
      .read()
      .slice(lines)
      .filter((l) => l.includes('"kind":"error"')),
  ).toEqual([])
})

test('원격 지원을 열지 못한 것도 기록에 남는다', { timeout: 15_000 }, async () => {
  failures = 99
  expect((await pc.call('startSupport', 'x', false)).error).toBeTruthy()
  await vi.waitFor(() =>
    expect(pc.seen.journal.at(-1)?.text).toBe('원격 지원을 열지 못했습니다(연결이 끊김)'),
  )
})

test('짧은 설교 제목도 제목 칸에서는 통째로 가린다', () => {
  const seen = mask({ sermon: '빛', title: 'x' }, ['빛'])
  expect(seen).toEqual({ sermon: '○○', title: 'x' })
  expect(mask({ sermon: '' }, []).sermon).toBe('')
})
