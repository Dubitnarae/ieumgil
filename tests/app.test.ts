// 연습 모드: 실제 서버와 연습 서버를 바꿔 끼워도, 연습에서 한 일이 실제 OBS·유튜브·기록으로 나가지 않는다.
// 실제 OBS 와 실제 유튜브 자리에는 다른 가상 장비를 둔다.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { startApp } from '../apps/desktop/src/app.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import { createUpdater } from '../apps/desktop/src/updater.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { startFakeProgram } from '../tools/fake-program/program.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { fakePictures, FAKE_SECRET } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
let obs: FakeObs
let yt: FakeYoutube
let db: Db
let settings: Settings
let folder: string
let uiDir: string
const failed = vi.fn()
const closers: (() => unknown)[] = []

beforeEach(async () => {
  failed.mockReset()
  obs = await startFakeObs()
  yt = await startFakeYoutube()
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url })
  folder = mkdtempSync(join(tmpdir(), 'ieumgil-app-'))
  uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-ui-'))
  writeFileSync(join(uiDir, 'index.html'), '')
})
afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close()
  await obs.close()
  await yt.close()
  db.close()
  expect(failed).not.toHaveBeenCalled()
})

async function start(more: Partial<Parameters<typeof startApp>[0]> = {}) {
  const app = await startApp(
    {
      ...fakePictures(),
      ...{ db, settings, folder, uiDir, port: 0, version: '0.0.0' },
      links: join(folder, 'links'),
      youtube: { endpoints: fakeGoogle(yt.url), openUrl: (url) => fetch(url) },
      ...more,
    },
    failed,
  )
  closers.push(() => app.close())
  return app
}
async function connect(url: string) {
  const screen = await joinServer(url)
  closers.push(() => screen.ws.close())
  await vi.waitFor(() => expect(screen.seen.board).not.toBeNull())
  const broadcast = () => screen.seen.board!.modules[0].status
  const press = async (id: string, params = {}) =>
    (await screen.call('run', 'broadcast', id, params, true)).value
  return { ...screen, broadcast, press }
}
/** 연습으로 바뀌면 서버가 새로 열리므로 다시 붙는다 */
async function switched(url: string, demo: boolean) {
  return vi.waitFor(
    async () => {
      const screen = await connect(url)
      expect(screen.seen.board!.demo).toBe(demo)
      return screen
    },
    { timeout: 10_000, interval: 100 },
  )
}

test('연습 모드에서 처음부터 끝까지 해도 실제 OBS·유튜브·기록은 그대로이고, 끝내면 실제로 돌아온다', async () => {
  const pictures = fakePictures()
  const showProgram = vi.fn()
  const app = await start({ ...pictures, showProgram })
  const real = await connect(app.url)
  expect(real.seen.board!.demo).toBe(false)
  const program = await startFakeProgram({ folder: join(folder, 'links') })
  closers.push(() => program.kill())
  const light = await startFakeProgram({ folder: join(folder, 'links'), id: 'bitgil' })
  closers.push(() => light.kill())
  await vi.waitFor(() => expect(real.broadcast().headline).toBe('송출 안 함'), { timeout: 5000 })
  expect((await real.call('setDemo', true)).value).toContain('켜는 중')
  const demo = await switched(app.url, true)
  const before = { obs: obs.requests.length, yt: yt.requests.length }
  expect(app.busy()).toContain('연습 모드를 끝낸 뒤에')
  // 시간표는 연습 예배의 시각에 맞춰 있고, 연습에서는 텔레그램을 바꾸지 못한다
  const table = (await demo.call('automation')).value
  expect(table).toMatchObject({ today: true })
  expect(table.rules.filter((r: { mode: string }) => r.mode === 'ask')).toHaveLength(3)
  expect((await demo.call('saveTelegram', '', '')).error).toContain('연습 모드')

  await vi.waitFor(() =>
    expect(demo.broadcast().actions.find((a) => a.next)).toMatchObject({ id: 'prepare' }),
  )
  expect(await demo.press('prepare', { sermon: '가상 설교' })).toMatchObject({ ok: true })
  // 채팅도 가상 유튜브의 것을 연다
  await demo.call('showProgram', 'broadcast', { x: 0, y: 0, width: 380, height: 500 }, true)
  const [, chat, , , practice] = showProgram.mock.lastCall!
  expect(chat).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/live_chat\?/)
  expect(chat).not.toContain(yt.url)
  expect(practice).toBe(true)
  expect(await demo.press('start')).toMatchObject({ ok: true })
  // 다른 프로그램도 가짜라, 연습하다가 진짜 소리지기의 예배 모드나 빛길의 조명을 바꾸지 않는다
  const levels = () =>
    ['sorijigi', 'bitgil'].map(
      (id) => demo.seen.board!.modules.find((m) => m.info.id === id)!.status.level,
    )
  await vi.waitFor(() => expect(levels()).toEqual(['ok', 'ok']), 5000)
  expect((await demo.call('run', 'sorijigi', 'service.on', {}, true)).value).toMatchObject({
    ok: true,
  })
  expect((await demo.call('run', 'bitgil', 'scene', { scene: 'U-02' }, true)).value).toMatchObject({
    ok: true,
  })
  expect([...program.calls, ...light.calls]).toEqual([])
  // 연습에서 송출하는 것은 실제 방송이 아니다
  expect(app.onAir()).toBe(false)
  await vi.waitFor(
    () =>
      expect(demo.broadcast().metrics.find((m) => m.id === 'air')).toMatchObject({ value: '켜짐' }),
    { timeout: 12_000 },
  )
  expect(await demo.press('worship')).toMatchObject({ ok: true })
  // 설교 사진은 1초마다 도는 일이 저절로 찍고, 연습 사진은 진짜 사진 폴더로 가지 않는다
  expect(await demo.press('sermon')).toMatchObject({ ok: true })
  await vi.waitFor(
    () =>
      expect(demo.broadcast().metrics.find((m) => m.id === 'shots')).toMatchObject({
        value: '1장',
      }),
    { timeout: 5000 },
  )
  expect(existsSync(pictures.shotFolder)).toBe(false)
  expect(await demo.press('end')).toMatchObject({ ok: true })
  const [done] = (await demo.call('runs')).value
  const { text } = (await demo.call('report', done.key)).value
  expect(text).toContain('남은 일:')
  expect(await demo.press('obs.launch')).toMatchObject({ already: true })
  // 진짜 OBS 로 주소를 바꿔 붙을 수 없다
  const saved = (await demo.call('settings')).value.obs
  const { passwordSet: _, ...mine } = saved
  expect((await demo.call('saveObs', { ...mine, url: obs.url })).error).toContain('연습 모드에서는')

  expect((await demo.call('setDemo', false)).value).toContain('끝내는 중')
  // 여기까지 실제 장비로 간 요청이 하나도 없다
  expect({ obs: obs.requests.length, yt: yt.requests.length }).toEqual(before)
  const back = await switched(app.url, false)
  await vi.waitFor(() => expect(back.broadcast().headline).toBe('송출 안 함'))
  expect((await back.call('today')).value).toMatchObject({ state: 'planned', sermon: '' })
  expect(db.journal(100)).toEqual([])
  expect(db.runs()).toEqual([])
  expect(settings.obs().url).toBe(obs.url)
  // links 는 위에서 둔 가짜 프로그램의 카드
  expect(readdirSync(folder)).toEqual(['links'])
}, 40_000)

test('방송이 나가는 중에는 켤 수 없고, 업데이트도 받지 않는다', async () => {
  const app = await start()
  const { call, broadcast } = await connect(app.url)
  await vi.waitFor(() => expect(broadcast().headline).toBe('송출 안 함'))
  expect(app.busy()).toBe('')
  obs.startStream()
  await vi.waitFor(() => expect(app.onAir()).toBe(true))
  expect((await call('setDemo', true)).error).toContain('방송이 나가는 중에는')
  expect(app.busy()).toContain('방송이 끝난 뒤에')
})

test('연습할 준비를 하는 사이에 방송이 시작되면 바꾸지 않는다', async () => {
  const app = await start()
  const { call, broadcast, seen } = await connect(app.url)
  await vi.waitFor(() => expect(broadcast().headline).toBe('송출 안 함'))
  await call('setDemo', true)
  expect((await call('setDemo', true)).error).toContain('바꾸는 중')
  obs.startStream()
  await vi.waitFor(async () => expect((await call('setDemo', false)).error).toBeUndefined(), {
    timeout: 10_000,
  })
  expect(seen.board!.demo).toBe(false)
  expect(broadcast().headline).toBe('송출 중')
})

test('npm run demo 로 켜면 연습 모드만 되고 실제 장비에는 붙지 않는다', async () => {
  const app = await start({ demoOnly: true })
  const { call, seen } = await connect(app.url)
  expect(seen.board!.demo).toBe(true)
  expect((await call('setDemo', false)).error).toContain('창을 닫으면')
  expect([obs.joins, yt.requests.length]).toEqual([0, 0])
})

test('새 버전은 관리자만 확인하고, 설치하지 않은 앱에서는 받지 않는다', async () => {
  const app = await start()
  const { call } = await connect(app.url)
  expect((await call('checkUpdate')).error).toContain('설치한 이음길에서만')
  expect((await call('update')).value).toBeNull()
  const fake = {
    on: () => {},
    checkForUpdates: async () => ({
      isUpdateAvailable: true,
      updateInfo: { version: '9.0.0', releaseNotes: '' },
    }),
  }
  const next = await start({ updater: createUpdater(fake as never, () => '') })
  const screen = await connect(next.url)
  expect((await screen.call('checkUpdate')).value).toBe(true)
  await vi.waitFor(() => expect(screen.seen.board!.newVersion).toBe('9.0.0'))
})

test('갑자기 꺼져 남은 연습 폴더는 다음 연습 때 지우고, 요즘 것은 둔다', async () => {
  const names = ['old', 'new'].map((n) => join(tmpdir(), `ieumgil-demo-test-${process.pid}-${n}`))
  for (const name of names) mkdirSync(name)
  closers.push(() => rmSync(names[1], { recursive: true, force: true }))
  const twoDaysAgo = Date.now() / 1000 - 2 * 86_400
  utimesSync(names[0], twoDaysAgo, twoDaysAgo)
  const app = await start({ demoOnly: true })
  await connect(app.url)
  expect(names.map((n) => existsSync(n))).toEqual([false, true])
})

test('연습 모드로 바꾸고 돌아와도 들어온 휴대폰은 PIN 을 다시 넣지 않고, 연습에서는 PIN 과 문을 못 바꾼다', async () => {
  const app = await start({ phone: { host: '127.0.0.1', port: 0 } })
  const real = await connect(app.url)
  await real.call('savePin', 'admin', '24681357')
  const door = async (screen: typeof real) => {
    const { value } = await vi.waitFor(async () => {
      const r = await screen.call('access')
      expect(r.value.on).toBe(true)
      return r
    })
    return joinServer(value.urls[0])
  }
  expect((await real.call('setDoor', true)).error).toBeUndefined()
  const first = await door(real)
  const token = (await first.call('login', '김가상', '24681357')).value
  // 켜고 끄는 것도 휴대폰의 관리자가 한다
  expect((await first.call('setDemo', true)).value).toContain('켜는 중')
  const demo = await switched(app.url, true)
  const phone = await door(demo)
  expect((await phone.call('resume', token)).value).toBe(true)
  await vi.waitFor(() => expect(phone.seen.board?.demo).toBe(true))
  // 진짜 믹서와 조명의 화면으로 가지 않는다
  expect((await phone.call('phoneScreen', 'sorijigi')).value).toMatchObject({ url: '' })
  expect((await demo.call('savePin', 'admin', '')).error).toContain('연습 모드')
  expect((await demo.call('setDoor', false)).error).toContain('연습 모드')
  expect((await phone.call('setDemo', false)).value).toContain('끝내는 중')
  const back = await door(await switched(app.url, false))
  expect((await back.call('resume', token)).value).toBe(true)
}, 30_000)

test('방송 준비를 하는 중에는 연습 모드를 켜지 못하고, 준비는 끝까지 된다', async () => {
  const app = await start()
  const pc = await connect(app.url)
  const must = async (name: string, ...args: unknown[]) => {
    const r = await pc.call(name, ...args)
    expect(r.error, name).toBeUndefined()
    return r.value
  }
  await vi.waitFor(async () => expect(await must('obsChoices')).not.toBeNull())
  await must('saveGoogleKey', KEY)
  await must('youtubeLogin')
  await must('youtubeConfirm', (await must('youtube')).found.id)
  await must('makeStreamKey', false)
  await must('putStreamKey')
  yt.slowMs = 100
  yt.scenario = 'slow'
  const before = yt.broadcasts.size
  const job = pc.press('prepare', { sermon: '가상 설교' })
  await vi.waitFor(() => expect(yt.broadcasts.size).toBe(before + 1), { timeout: 10_000 })
  expect((await pc.call('setDemo', true)).error).toContain('방송 준비')
  expect(await job).toMatchObject({ ok: true })
  expect([...yt.broadcasts.values()].at(-1)!.contentDetails.boundStreamId).toBeTruthy()
}, 20_000)
