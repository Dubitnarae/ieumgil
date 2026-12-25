// 교회 밖에서 보기: 링크의 열쇠와 「보기」 PIN 이 둘 다 맞아야 보이고, 들어와도 정한 것만 가며, 끊기면 새 주소로 다시 연다.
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
import { createAccess } from '../apps/desktop/src/server/access.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings } from '../apps/desktop/src/settings.ts'
import type { AccessView, Me, OutsideView } from '../packages/shared/api.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { FAKE_CHAT, FAKE_TOKEN, startFakeTelegram } from '../tools/fake-telegram/telegram.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { action, FAKE_SECRET, fakeModule, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PC: Me = { name: '방송실 PC', role: 'admin', local: true }
const PW = 'pw-가나다-1234'
const ADMIN = '135790'
const VIEWER = '97531864'
const SERMON = '가상 설교 제목'
const PREACHER = '홍길동'

let obs: FakeObs
let yt: FakeYoutube
let tg: Awaited<ReturnType<typeof startFakeTelegram>>
let db: Db
let log: Log
let a: ReturnType<typeof fakeModule>
let broadcast: ReturnType<typeof createBroadcast>
let server: Awaited<ReturnType<typeof startServer>>
let tunnels: { closed: boolean; lose: () => void }[]
let failures: number
let uiDir: string

async function boot(demo = false) {
  const settings = openSettings(db, FAKE_SECRET)
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PW })
  broadcast = createBroadcast({
    ...fakePictures(),
    ...{ db, settings, log },
    folder: mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')),
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
  a = fakeModule('a', { actions: [action('go')], detail: '모듈의 자세한 글' })
  uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-ui-'))
  writeFileSync(join(uiDir, 'index.html'), '<p>화면</p>')
  server = await startServer({
    ...{ db, log, uiDir, port: 0, settings, broadcast, demo },
    modules: [broadcast, a.module],
    access: createAccess(db),
    phone: { host: '127.0.0.1', port: 0 },
    openTunnel: async (port, lose) => {
      if (failures-- > 0) throw new Error('연결이 끊김')
      const t = { closed: false, lose }
      tunnels.push(t)
      return { url: `http://127.0.0.1:${port}`, close: () => void (t.closed = true) }
    },
    telegramUrl: tg.url,
    outsideWaits: [20, 20, 20],
  })
}
beforeEach(async () => {
  tunnels = []
  failures = 0
  obs = await startFakeObs({ password: PW })
  yt = await startFakeYoutube()
  tg = await startFakeTelegram()
  joinFakes(obs, yt)
  db = openDb(':memory:')
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  await boot()
})
afterEach(async () => {
  server.close()
  await Promise.all([obs.close(), yt.close(), tg.close()])
  db.close()
})

const view = async () => (await server.api.access(PC)) as AccessView
/** 문을 켜고 링크를 주소와 열쇠로 나눠 준다 */
async function opened() {
  await server.api.savePin(PC, 'admin', ADMIN)
  await server.api.savePin(PC, 'viewer', VIEWER)
  await server.api.setOutside(PC, true)
  return link()
}
async function link() {
  await vi.waitFor(async () => expect((await view()).outside.url).toContain('/#out.'))
  const [url, key] = (await view()).outside.url.split('/#out.')
  return { url, key }
}
async function enter() {
  const { url, key } = await opened()
  const p = await joinServer(url)
  const { value, error } = await p.call('login', '밖의 봉사자', VIEWER, key)
  expect(error).toBeUndefined()
  return { ...p, url, key, token: value as string }
}

test('켜야 열리고, 「보기」 PIN 이 있어야 켤 수 있으며, 방송실 PC 의 관리자만 켠다', async () => {
  expect((await view()).outside).toEqual({ on: false, url: '', problem: '' })
  await expect(async () => server.api.setOutside(PC, true)).rejects.toThrow('보기')
  const phone = { ...PC, local: false }
  await expect(async () => server.api.setOutside(phone, true)).rejects.toThrow('방송실 PC에서만')
  const { url } = await opened()
  expect((await fetch(url)).status).toBe(200)
  // 휴대폰은 암호화되지 않은 Wi-Fi 로 붙으므로 관리자에게도 링크를 주지 않는다
  expect(((await server.api.access(phone)) as AccessView).outside).toMatchObject({
    on: true,
    url: '',
  })
  // 인터넷에 여는 문이라 짧은 PIN 은 쓸 수 없다
  await expect(async () => server.api.savePin(PC, 'viewer', '1357')).rejects.toThrow('6–12')
  // PIN 을 지우면 아무도 들어올 수 없는 문이 남는다
  await expect(async () => server.api.savePin(PC, 'viewer', '')).rejects.toThrow('교회 밖')
  await server.api.setOutside(PC, false)
  expect(tunnels[0].closed).toBe(true)
  await expect(fetch(url)).rejects.toThrow()
  await server.api.savePin(PC, 'viewer', '1357')
  await expect(async () => server.api.setOutside(PC, true)).rejects.toThrow('6자리')
})

test('PIN 을 처음으로 되돌리면 교회 밖의 문도 닫힌 채로 둔다', async () => {
  await opened()
  const access = createAccess(db)
  expect(access.outside()).toBe(true)
  access.reset()
  expect(createAccess(db).outside()).toBe(false)
})

test('열쇠와 PIN 이 둘 다 맞아야 들어오고, 관리자의 PIN 은 받지 않는다', async () => {
  const { url, key } = await opened()
  const x = await joinServer(url)
  for (const name of Object.keys(server.api).filter((n) => !['login', 'resume'].includes(n)))
    expect((await x.call(name)).error, name).toContain('PIN')
  // 열쇠가 틀리면 PIN 이 맞는지 알려 주지 않고, 틀린 횟수로도 세지 않는다
  for (let n = 0; n < 6; n++)
    expect((await x.call('login', 'x', VIEWER, `틀림${n}`)).error).toContain('링크')
  expect((await x.call('login', 'x', VIEWER)).error).toContain('링크')
  expect((await x.call('login', 'x', ADMIN, key)).error).toContain('맞지 않')
  expect((await x.call('login', 'x', '000000', key)).error).toContain('맞지 않')
  expect(x.seen).toMatchObject({ me: null, board: null, journal: [], support: null })
  expect((await x.call('login', 'x', VIEWER, key)).error).toBeUndefined()
  // 다른 웹사이트나 출처를 적지 않은 것은 붙지 못한다
  const evil = new WebSocket(url.replace('http', 'ws'), { origin: 'https://evil.test' })
  const [e] = await once(evil, 'error')
  expect(String(e)).toContain('401')
})

test('교회 안에서 받은 열쇠로는 밖에서 못 들어오고, 밖의 것으로는 안에서 못 들어온다', async () => {
  const out = await enter()
  await server.api.setDoor(PC, true)
  const [lan] = (await view()).urls
  const admin = await joinServer(lan)
  const { value: token } = await admin.call('login', '관리자 폰', ADMIN)
  const x = await joinServer(out.url)
  expect((await x.call('resume', token, out.key)).value).toBe(false)
  expect((await (await joinServer(lan)).call('resume', out.token)).value).toBe(false)
  expect((await x.call('resume', out.token, '틀림')).error).toContain('링크')
  expect((await x.call('resume', out.token, out.key)).value).toBe(true)
  expect(x.seen.me).toEqual({
    ...{ name: '밖의 봉사자', role: 'viewer', local: false, outside: true },
  })
})

test('들어와도 정한 것만 보이고, 다른 기능은 하나도 부를 수 없다', async () => {
  await vi.waitFor(() => expect(broadcast.choices()).not.toBeNull())
  broadcast.youtube.saveKey(KEY)
  await broadcast.youtube.login()
  broadcast.youtube.confirm(broadcast.youtube.view().found!.id)
  await broadcast.streamKey.make(false)
  await broadcast.streamKey.put()
  const service = { ...broadcast.prepare.service(), preacher: PREACHER, church: '가상교회' }
  broadcast.prepare.saveService(service)
  const params = { sermon: SERMON, passage: '요한복음 3:16' }
  const made = await server.api.run(PC, 'broadcast', 'prepare', params, true)
  expect(made).toMatchObject({ ok: true })
  const p = await enter()
  for (const name of Object.keys(server.api).filter((n) => !['outside', 'logout'].includes(n)))
    expect((await p.call(name, 'a', 'go', {}, true)).error, name).toContain('교회 밖')
  expect(a.calls).toEqual([])

  // 경고 없이 살펴볼 것이 있는 모듈의 상태 글(빛길의 씬 이름 같은 것)도 보내지 않는다
  a.set({ level: 'warn' })
  expect(((await p.call('outside')).value as OutsideView).overall).toEqual({
    ...{ level: expect.any(String), title: expect.any(String) },
  })
  a.set({ level: 'bad', alerts: [{ id: 'x', level: 'bad', text: '소리가 안 나감', at: 1 }] })
  server.tick()
  const look = async () => (await p.call('outside')).value as OutsideView
  const first = await look()
  expect(first).toMatchObject({
    ...{ overall: { level: 'bad' }, service: '주일2부예배', privacy: '비공개' },
    alerts: expect.arrayContaining([{ level: 'bad', text: '이름 a: 소리가 안 나감', at: 1 }]),
  })
  expect(first.title).toContain(SERMON)
  // 방송하지 않을 때의 예배당은 밖으로 보내지 않는다
  await vi.waitFor(() => expect(broadcast.preview!()).toBeTruthy(), 8000)
  expect((await look()).picture).toBeNull()
  obs.startStream()
  await vi.waitFor(async () => expect((await look()).headline).toContain('송출 중'))
  // 시작하기 전에 찍어 둔 그림도 보내지 않는다
  expect((await look()).picture).toBeNull()
  await vi.waitFor(async () => expect((await look()).picture).toMatch(/^data:image\//), 8000)
  expect((await look()).metrics.map((m) => m.id)).toEqual(['time', 'viewers'])
  obs.stopStream()
  await vi.waitFor(async () => expect((await look()).picture).toBeNull())

  // 상태판, 기록, 원격 지원은 저절로도 가지 않는다
  await server.api.startSupport(PC, '문제', false)
  await new Promise((done) => setTimeout(done, 300))
  expect(p.seen).toMatchObject({ board: null, journal: [], support: null })
  const raw = p.seen.raw.join('\n')
  for (const s of [
    PW,
    ADMIN,
    VIEWER,
    PREACHER,
    '가상교회',
    '요한복음',
    '모듈의 자세한 글',
    'actions',
  ])
    expect(raw, s).not.toContain(s)
  // OBS 의 그림은 5초마다 온다
}, 20_000)

test('새 주소는 텔레그램으로만 보내고, 링크의 열쇠는 기록과 로그, 다른 화면에 남기지 않는다', async () => {
  await server.api.saveTelegram(PC, FAKE_TOKEN, FAKE_CHAT)
  const watching = await joinServer(server.url)
  const first = await opened()
  await vi.waitFor(() =>
    expect(JSON.stringify(tg.messages)).toContain(`${first.url}/#out.${first.key}`),
  )
  // 끊기면 저절로 다시 열고, 앞의 링크는 못 쓴다
  failures = 2
  tunnels[0].lose()
  await vi.waitFor(() => expect(tunnels).toHaveLength(2))
  const next = await link()
  expect(next.key).not.toBe(first.key)
  await vi.waitFor(() => expect(JSON.stringify(tg.messages)).toContain(next.key))
  await expect(fetch(first.url)).rejects.toThrow()
  const kept = [...log.read(), ...watching.seen.raw, JSON.stringify(db.journal(100))].join('\n')
  for (const { key } of [first, next]) expect(kept).not.toContain(key)
  expect(JSON.stringify(db.journal(100))).toContain('교회 밖')
})

test('껐다 켜면 새 주소로 다시 열고, 연습 모드에서는 열지 않는다', async () => {
  const { key } = await opened()
  server.close()
  expect(tunnels[0].closed).toBe(true)
  await boot(true)
  await new Promise((done) => setTimeout(done, 100))
  expect(tunnels).toHaveLength(1)
  expect((await view()).outside).toMatchObject({ on: false })
  await expect(async () => server.api.setOutside(PC, false)).rejects.toThrow('연습 모드')
  server.close()
  await boot()
  expect((await link()).key).not.toBe(key)
})

test('내보내거나 PIN 을 바꾸면 바로 끊긴다', async () => {
  const p = await enter()
  const [device] = (await view()).devices
  expect(device).toMatchObject({ name: '밖의 봉사자', ip: '교회 밖', online: true })
  const gone = once(p.ws, 'close')
  server.api.kick(PC, device.id)
  await gone
  const x = await joinServer(p.url)
  expect((await x.call('resume', p.token, p.key)).value).toBe(false)
  await x.call('login', 'x', VIEWER, p.key)
  const changed = once(x.ws, 'close')
  await server.api.savePin(PC, 'viewer', '86420864')
  await changed
})

test('주소만 아는 사람은 교회 안의 휴대폰을 밀어내거나 끝없이 부를 수 없다', async () => {
  const { url } = await opened()
  await server.api.setDoor(PC, true)
  const [lan] = (await view()).urls
  const phone = await joinServer(lan)
  for (let n = 0; n < 25; n++) await joinServer(url)
  await joinServer(lan)
  expect(phone.ws.readyState).toBe(WebSocket.OPEN)
  const x = await joinServer(url)
  const gone = once(x.ws, 'close')
  for (let n = 0; n < 101; n++) void x.call('login', 'x', VIEWER, '틀림')
  await gone
})

test('한 사람이 너무 자주 불러도 밖의 다른 사람은 끊기지 않는다', async () => {
  const p = await enter()
  const other = await joinServer(p.url)
  await other.call('login', '다른 사람', VIEWER, p.key)
  const gone = once(p.ws, 'close')
  for (let n = 0; n < 201; n++) void p.call('outside')
  await gone
  expect((await other.call('outside')).error).toBeUndefined()
})

test('되풀이해 들어오면 막고, PIN 을 확인하는 사이에 끄면 들어온 것으로 적지 않는다', async () => {
  const { url, key } = await opened()
  const late = await joinServer(url)
  void late.call('login', '늦은 사람', VIEWER, key)
  await new Promise((done) => setTimeout(done, 5))
  await server.api.setOutside(PC, false)
  await new Promise((done) => setTimeout(done, 300))
  expect((await view()).devices).toEqual([])
  expect(JSON.stringify(db.journal(100))).not.toContain('들어왔습니다')
  await server.api.setOutside(PC, true)
  const next = await link()
  const errors: unknown[] = []
  for (let n = 0; n < 31; n++) {
    const x = await joinServer(next.url)
    errors.push((await x.call('login', 'x', VIEWER, next.key)).error)
    x.ws.close()
  }
  expect(errors.filter(Boolean)).toHaveLength(1)
  expect(String(errors.at(-1))).toContain('1분 뒤')
})

test('교회 밖에는 글꼴을 보내지 않고, 화면 파일은 1분에 정한 크기까지만 내준다', async () => {
  writeFileSync(join(uiDir, 'big.js'), 'x'.repeat(16 << 20))
  writeFileSync(join(uiDir, 'font.woff2'), 'x')
  const { url } = await opened()
  const get = async (base: string, file: string) => (await fetch(`${base}/${file}`)).status
  expect(await get(url, 'font.woff2')).toBe(404)
  expect(await get(server.url, 'font.woff2')).toBe(200)
  // 문이 살아 있는지 스스로 보는 것은 세지 않는다
  for (let n = 0; n < 3; n++)
    expect((await fetch(`${url}/big.js`, { method: 'HEAD' })).status).toBe(200)
  expect([await get(url, 'big.js'), await get(url, 'big.js')]).toEqual([200, 404])
  expect(await get(server.url, 'big.js')).toBe(200)
})

test('보이지 않는 글자나 다른 빈칸으로 방송실 PC 처럼 보이는 이름을 쓰지 못한다', async () => {
  const { url, key } = await opened()
  for (const name of ['방송실\u00a0PC', '방송실 PC\ufe0f', '방송실  PC\u3164']) {
    const x = await joinServer(url)
    await x.call('login', name, VIEWER, key)
    expect(x.seen.me?.name).toMatch(/^방송실 PC \d$/)
  }
  const x = await joinServer(url)
  expect((await x.call('login', '\u3164\u2800', VIEWER, key)).error).toContain('이름')
})
