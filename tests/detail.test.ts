// 상세 기록으로 그날을 되살릴 수 있는지: 가상 장비로 예배를 처음부터 끝까지 해 보고, 기록 파일만 읽어
// 그때 화면에 보이던 것과 장비의 값을 되살려 견준다. 비밀값은 실제로 넣어 보고 기록에 없는지 본다.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { startApp } from '../apps/desktop/src/app.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { bare, boardValues, keeper, logTo } from '../apps/desktop/src/detail.ts'
import { NO_LOG } from '../apps/desktop/src/log.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { readPrograms, type Programs } from '../apps/desktop/src/modules/programs.ts'
import {
  chunks,
  openRecord,
  readChunk,
  readSwitch,
  stateAt,
  writeSwitch,
  type Line,
  type Recorder,
} from '../apps/desktop/src/record.ts'
import { localTunnel } from '../apps/desktop/src/server/support.ts'
import { openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Board } from '../packages/shared/api.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { startFakeProgram } from '../tools/fake-program/program.ts'
import { startFakeProPresenter } from '../tools/fake-propresenter/propresenter.ts'
import { FAKE_CHAT, FAKE_TOKEN, startFakeTelegram } from '../tools/fake-telegram/telegram.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { FAKE_SECRET, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const OBS_PASSWORD = 'obs-password-for-test'
const ADMIN = '24681357'
const VIEWER = '97531864'
const WRONG = '11223344'
const MINUTE = 60_000

let obs: FakeObs
let yt: FakeYoutube
let db: Db
let settings: Settings
let root: string
let detail: string
let record: Recorder
/** 기록의 시계를 앞으로 돌려 1분을 기다리지 않는다 */
let skew: number
const failed = vi.fn()
const closers: (() => unknown)[] = []

beforeEach(async () => {
  failed.mockReset()
  skew = 0
  obs = await startFakeObs({ password: OBS_PASSWORD })
  obs.startMs = 100
  obs.stopMs = 50
  yt = await startFakeYoutube()
  yt.liveMs = 60
  joinFakes(obs, yt)
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  root = mkdtempSync(join(tmpdir(), 'ieumgil-detail-'))
  detail = join(root, 'logs', 'detail')
  writeFileSync(join(root, 'index.html'), '')
  record = openRecord({
    folder: detail,
    shared: root,
    app: '이음길',
    version: '0.0.0',
    fail: failed,
    now: () => Date.now() + skew,
  })
})
afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close()
  record.close()
  await obs.close()
  await yt.close()
  db.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  expect(failed).not.toHaveBeenCalled()
})

async function start(more: Partial<Parameters<typeof startApp>[0]> = {}) {
  const app = await startApp(
    {
      ...fakePictures(),
      ...{ db, settings, record, shared: root, uiDir: root, port: 0, version: '0.0.0' },
      folder: root,
      log: logTo(NO_LOG, record),
      links: join(root, 'links'),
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
  const must = async (name: string, ...args: unknown[]) => {
    const r = await screen.call(name, ...args)
    expect(r.error, name).toBeUndefined()
    return r.value
  }
  return { ...screen, must }
}
/** 지금까지의 것을 파일로 쓰게 한다. 시계만 1분 돌린다 */
async function flush() {
  skew += MINUTE
  await record.tick()
}
const lines = (): Line[] => chunks(detail).flatMap(readChunk)
const events = (kind: string) =>
  lines()
    .filter((l) => l.e === kind)
    .map((l) => l.d as any)

type Shown = Pick<Board, 'overall' | 'modules' | 'alerts' | 'prompts'>
/** 기록에서 되살린 상태판 */
function revive(state: Record<string, any>): Shown {
  const ids = [
    ...new Set(Object.keys(state).flatMap((k) => /^board\/module\/([^/]+)$/.exec(k) ?? [])),
  ]
  const modules = ids
    .filter((id) => !id.includes('/'))
    .map((id) => {
      const at = `board/module/${id}`
      const { info, order, n, ...head } = state[at]
      const metrics = order.map((m: string) => state[`${at}/metrics/${m}`])
      const status = {
        ...head,
        metrics,
        alerts: state[`${at}/alerts`],
        actions: state[`${at}/actions`],
      }
      return { n, view: { info, status } }
    })
    .toSorted((a, b) => a.n - b.n)
    .map((m) => m.view)
  const { 'board/overall': overall, 'board/alerts': alerts, 'board/prompts': prompts } = state
  return { overall, modules, alerts, prompts }
}
const shown = ({ overall, modules, alerts, prompts }: Shown): Shown => ({
  ...{ overall, modules, alerts, prompts },
})
/** 기록은 0.1초 단위라, 상태판을 만든 때와 적은 때가 0.1초의 경계를 넘을 수 있다 */
function same(board: Board, at: number) {
  return [at, at + 100].some((t) => {
    const state = stateAt(detail, t)
    return state && isDeepStrictEqual(revive(state), shown(board))
  })
}

test('예배를 처음부터 끝까지 하고 갑자기 꺼져도, 기록만으로 그때 상태판과 장비의 값이 나오고 비밀값은 없다', async () => {
  const telegram = await startFakeTelegram()
  closers.push(telegram.close)
  const propresenter = await startFakeProPresenter()
  closers.push(propresenter.close)
  const links = join(root, 'links')
  const code = 'card-access-code-777777'
  const cards: string[] = [code]
  for (const id of ['sorijigi', 'bitgil'] as const) {
    const fake = await startFakeProgram({
      folder: links,
      id,
      ui: `http://127.0.0.1:1/?code=${code}`,
    })
    closers.push(() => fake.kill())
    cards.push(JSON.parse(readFileSync(join(links, `${id}.json`), 'utf8')).token)
  }
  const app = await start({
    telegramUrl: telegram.url,
    openTunnel: localTunnel,
    phone: { host: '127.0.0.1', port: 0 },
  })
  const pc = await connect(app.url)
  const boards: { board: Board; skew: number }[] = []
  pc.ws.on('message', (raw) => {
    const m = JSON.parse(String(raw))
    if (m.t === 'board') boards.push({ board: m.board, skew })
  })

  // ── 비밀값을 모두 실제로 넣는다 ──
  await pc.must('saveObs', {
    ...(await pc.must('settings')).obs,
    url: obs.url,
    password: OBS_PASSWORD,
  })
  await pc.must('saveSubtitle', { host: '127.0.0.1', port: propresenter.port })
  await pc.must('saveTelegram', FAKE_TOKEN, FAKE_CHAT)
  await pc.must('savePin', 'admin', ADMIN)
  await pc.must('savePin', 'viewer', VIEWER)
  const { urls } = await pc.must('setDoor', true)
  const phone = await joinServer(urls[0])
  closers.push(() => phone.ws.close())
  expect((await phone.call('login', '김가상', WRONG)).error).toBeTruthy()
  const token = (await phone.call('login', '김가상', ADMIN)).value
  const again = await joinServer(urls[0])
  closers.push(() => again.ws.close())
  expect((await again.call('resume', token)).value).toBe(true)
  await pc.must('setOutside', true)
  const away = await vi.waitFor(async () => {
    const { outside } = await pc.must('access')
    expect(outside.url).toContain('#')
    return outside.url as string
  })
  await pc.must('startSupport', '소리가 안 나옵니다', false)
  const help = await vi.waitFor(() => {
    expect(pc.seen.support?.url).toContain('#')
    return pc.seen.support!.url
  })
  const guest = await joinServer(new URL(help).origin)
  closers.push(() => guest.ws.close())
  expect((await guest.call('enter', help.split('#')[1])).value).toBe(true)
  await vi.waitFor(async () => expect(await pc.must('obsChoices')).not.toBeNull(), 10_000)
  await pc.must('saveGoogleKey', KEY)
  await pc.must('youtubeLogin')
  await pc.must('youtubeConfirm', (await pc.must('youtube')).found.id)
  await pc.must('makeStreamKey', false)
  await pc.must('putStreamKey')
  const streamKey = String(obs.service.settings.key)
  // OBS 의 다른 프로그램이나 플러그인이 알린 것 속의 비밀
  obs.event('CustomEvent', { eventData: { apiKey: 'plugin-key-123', note: '안녕' } })
  obs.event('InputSettingsChanged', {
    inputName: '브라우저',
    inputSettings: { url: 'https://user:browser-pass@example.com/w?t=browser-secret', width: 800 },
  })

  // ── 예배 ──
  const found = await pc.must('obsChoices')
  const pick = (list: { name: string }[], name: string) => list.find((x) => x.name === name)
  await pc.must('saveObs', {
    ...(await pc.must('settings')).obs,
    waitingScene: pick(found.scenes, '대기 화면'),
    mainScene: pick(found.scenes, '본 화면'),
    audioInput: pick(found.inputs, '송출 소리'),
  })
  propresenter.slide = true
  const press = (id: string, params = {}) => pc.must('run', 'broadcast', id, params, true)
  expect(await press('prepare', { sermon: '가상 설교' })).toMatchObject({ ok: true })
  expect(await press('start')).toMatchObject({ ok: true })
  await flush()
  obs.setMute('데스크톱 소리', false)
  obs.setVolume('송출 소리', -3)
  obs.showItem('본 화면', 2, true)
  obs.setScene('본 화면')
  expect(await pc.must('run', 'sorijigi', 'service.on', {}, true)).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(obs.dock.asked).toContain('get_loudness'), 5000)
  await new Promise((r) => setTimeout(r, 2500))
  const during = Date.now() + skew
  await flush()
  expect(await press('end')).toEqual({ ok: true, text: expect.any(String) })
  await vi.waitFor(() => expect(telegram.messages.join()).toContain('방송을 마쳤습니다'), 5000)
  await flush()
  const saved = Date.now() + skew
  // 여기서 갑자기 꺼졌다고 본다: 남은 것을 쓰지 않고 지금까지의 파일만 읽는다
  await new Promise((r) => setTimeout(r, 300))

  // 아무 때나: 화면이 받은 상태판이 기록에서 그대로 나온다.
  // 같은 0.1초에 두 번 만들었으면 앞의 것은 덮이므로 뒤의 것만, 0.1초의 끝에 만든 것은 빼고 견준다
  const timeOf = (b: { board: Board; skew: number }) => b.board.at + b.skew
  const slot = (b: { board: Board; skew: number }) => Math.floor(timeOf(b) / 100)
  const all = boards.filter(
    (b, i) => i > 0 && boards[i + 1] && slot(boards[i + 1]) > slot(b) && timeOf(b) % 100 < 70,
  )
  const kept = all.filter((b) => b.board.at + b.skew < saved - MINUTE)
  expect(kept.length).toBeGreaterThan(10)
  const wrong = kept.filter((b) => !same(b.board, b.board.at + b.skew))
  expect(wrong.map((b) => timeOf(b))).toEqual([])
  expect(stateAt(detail, Date.now() + skew + MINUTE)).toBeUndefined()

  // 장비의 값
  const s = stateAt(detail, during) as Record<string, any>
  expect(s['obs/state']).toMatchObject({ link: 'on', streaming: true, scene: { name: '본 화면' } })
  expect(s['obs/meterNames']).toEqual(['송출 소리', '데스크톱 소리'])
  expect(s['obs/meters'][0]).toHaveLength(2)
  expect(s['obs/meters'][0][0][0]).toBeCloseTo(-20, -1)
  expect(s['obs/GetStats']).toMatchObject({ cpuUsage: 12, memoryUsage: 300, activeFps: 30 })
  expect(s['obs/GetStreamStatus'].outputBytes).toBeGreaterThan(0)
  expect(s['obs/GetInputMute/데스크톱 소리']).toEqual({ inputMuted: false })
  expect(s['obs/GetInputVolume/송출 소리']).toMatchObject({ inputVolumeDb: -3 })
  const items = s['obs/GetSceneItemList/본 화면'].sceneItems
  expect(items.map((i: any) => i.sceneItemEnabled)).toEqual([true, true])
  expect(s['obs/loudness']).toMatchObject({ range: 5, peak: -3 })
  expect(s['obs/shot']).toMatchObject({ sha: expect.any(String), bytes: expect.any(Number) })
  expect(s['subtitle/v1/status/slide'].current.text).toBe(propresenter.text)
  expect(s['linked/sorijigi']).toMatchObject({ state: 'on', version: '9.9.9' })
  expect(s['pc/sample']).toMatchObject({ free: expect.any(Number), cores: expect.any(Array) })
  expect(s.run).toMatchObject({ state: 'live', sermon: '가상 설교' })
  expect(s.air).toMatchObject({ ours: true })
  expect(s['youtube/state']).toMatchObject({ state: 'ok' })
  expect(s.settings).toMatchObject({ obs: { url: obs.url, passwordSet: true } })
  expect(s.access).toMatchObject({ on: true, pins: ['admin', 'viewer'] })
  expect(s.timetable.rules.length).toBeGreaterThan(3)
  expect(s.runs).toHaveLength(1)

  // 일어난 일
  const calls = events('call')
  expect(calls.find((c) => c.name === 'run' && c.args[1] === 'prepare')).toMatchObject({
    by: { name: '방송실 PC' },
    args: ['broadcast', 'prepare', { sermon: '가상 설교' }, true],
    answer: { ok: true },
  })
  expect(calls.find((c) => c.name === 'login' && c.error)).toMatchObject({ args: ['김가상'] })
  expect(events('run').map((r) => r.action)).toEqual(['prepare', 'start', 'service.on', 'end'])
  expect(events('journal').map((j) => j.text)).toContain('예배 모드 켜기: 예배 모드를 켰습니다.')
  expect(events('log').map((l) => l.kind)).toEqual(
    expect.arrayContaining(['obs', 'on-air', 'off-air']),
  )
  const told = events('obs.event')
  expect(told.map((e) => e.type)).toEqual(
    expect.arrayContaining(['StreamStateChanged', 'InputMuteStateChanged', 'CustomEvent']),
  )
  expect(told.find((e) => e.type === 'InputSettingsChanged').data.inputSettings).toEqual({
    url: 'https://example.com/…',
    width: 800,
  })
  expect(events('obs.ask').map((a) => a.type)).toEqual(
    expect.arrayContaining(['SetStreamServiceSettings', 'StartStream', 'StopStream']),
  )
  expect(events('youtube.ask').map((a) => a.ask)).toContain('liveBroadcasts.insert')
  expect(
    events('telegram')
      .map((t) => t.text)
      .join(),
  ).toContain('(링크)')

  // ── 비밀값 ── 남은 것까지 모두 쓴 뒤에 본다
  await app.close()
  record.close()
  const text = JSON.stringify(lines())
  const client = JSON.parse(KEY).installed.client_secret
  const secrets = [
    ...[OBS_PASSWORD, ADMIN, VIEWER, WRONG, FAKE_TOKEN, FAKE_CHAT, token, streamKey, client],
    ...['fake-old-key-0000', 'plugin-key-123', 'browser-secret', 'browser-pass'],
    ...[away, away.split('#')[1], help, help.split('#')[1], ...cards, ...yt.secrets],
  ]
  expect(secrets.every((x) => typeof x === 'string' && x.length > 6)).toBe(true)
  expect(secrets.length).toBeGreaterThan(20)
  expect(secrets.filter((x) => text.includes(x))).toEqual([])
}, 60_000)

test('연습 모드의 것은 따로 적히고, 실제 값은 없어졌다가 돌아오면 다시 적힌다', async () => {
  settings.saveObs({ ...settings.obs(), url: obs.url, password: OBS_PASSWORD })
  const app = await start()
  const real = await connect(app.url)
  await vi.waitFor(
    () => expect(real.seen.board?.modules[0].status.headline).toBe('송출 안 함'),
    5000,
  )
  const before = Date.now() + skew
  await real.must('setDemo', true)
  const back = (demo: boolean) =>
    vi.waitFor(
      async () => {
        const screen = await connect(app.url)
        await vi.waitFor(() => expect(screen.seen.board?.demo).toBe(demo))
        return screen
      },
      { timeout: 10_000, interval: 100 },
    )
  const demo = await back(true)
  expect((await demo.call('setRecord', false)).error).toContain('연습 모드')
  await new Promise((r) => setTimeout(r, 300))
  const inside = Date.now() + skew
  await demo.must('setDemo', false)
  await back(false)
  await new Promise((r) => setTimeout(r, 300))
  const after = Date.now() + skew
  await flush()
  const names = (at: number) => {
    const keys = Object.keys(stateAt(detail, at)!)
    const mine = keys.filter((k) => k.startsWith('demo/'))
    return { real: keys.length - mine.length > 20, demo: mine.length > 20 }
  }
  expect(names(before)).toEqual({ real: true, demo: false })
  expect(names(inside)).toEqual({ real: false, demo: true })
  expect(names(after)).toEqual({ real: true, demo: false })
  expect(events('demo/call').map((c) => c.name)).toEqual(['setRecord', 'setDemo'])
}, 40_000)

test('로그 수집은 관리자만 켜고 끄고, 프로그램마다 적고 있는지 보인다', async () => {
  const links = join(root, 'links')
  const sound = await startFakeProgram({ folder: links })
  closers.push(() => sound.kill())
  sound.more = { metrics: [{ id: 'record', label: '로그 수집', value: '기록 중' }] }
  const light = await startFakeProgram({ folder: links, id: 'bitgil' })
  closers.push(() => light.kill())
  const app = await start({ phone: { host: '127.0.0.1', port: 0 }, openTunnel: localTunnel })
  const pc = await connect(app.url)
  const states = () => pc.seen.board?.record.map((r) => `${r.name} ${r.value}`)
  await vi.waitFor(
    () => expect(states()).toEqual(['이음길 기록 중', '소리지기 기록 중', '빛길 새 버전부터 적음']),
    5000,
  )
  await light.close()
  await vi.waitFor(() => expect(states()?.[2]).toBe('빛길 꺼져 있음'), 8000)

  await pc.must('savePin', 'viewer', VIEWER)
  await pc.must('savePin', 'volunteer', ADMIN)
  const { urls } = await pc.must('setDoor', true)
  for (const pin of [VIEWER, ADMIN]) {
    const phone = await joinServer(urls[0])
    closers.push(() => phone.ws.close())
    await phone.call('login', '김가상', pin)
    expect((await phone.call('setRecord', false)).error).toBeTruthy()
  }
  await pc.must('startSupport', '', true)
  await vi.waitFor(() => expect(pc.seen.support?.url).toContain('#'))
  const guest = await joinServer(new URL(pc.seen.support!.url).origin)
  closers.push(() => guest.ws.close())
  await guest.call('enter', pc.seen.support!.url.split('#')[1])
  expect((await guest.call('setRecord', false)).error).toContain('원격 지원')
  expect(readSwitch(root).on).toBe(true)

  await pc.must('setRecord', false)
  expect(readSwitch(root)).toMatchObject({ on: false, by: '방송실 PC' })
  await vi.waitFor(() => expect(states()?.[0]).toBe('이음길 꺼짐'), 6000)
  expect(pc.seen.journal.at(-1)?.text).toContain('로그 수집')
  const off = Date.now()
  await new Promise((r) => setTimeout(r, 300))
  await pc.must('setRecord', true)
  await vi.waitFor(() => expect(states()?.[0]).toBe('이음길 기록 중'), 6000)
  await new Promise((r) => setTimeout(r, 300))
  const on = Date.now()
  await flush()
  expect(stateAt(detail, off + 200)).toBeUndefined()
  // 다시 켜면 그 순간의 전체 상태부터 적는다
  expect(revive(stateAt(detail, on)!).modules).toHaveLength(6)
  expect(lines().filter((l) => l.end === 'off')).toMatchObject([{ by: '방송실 PC' }])
}, 40_000)

test('열쇠 없는 쪽이 마구 불러도 기록이 차지 않고 설정을 되풀이해 읽지 않는다', async () => {
  const app = await start({ openTunnel: localTunnel })
  const pc = await connect(app.url)
  await pc.must('startSupport', '', false)
  await vi.waitFor(() => expect(pc.seen.support?.url).toContain('#'))
  const guest = await joinServer(new URL(pc.seen.support!.url).origin)
  closers.push(() => guest.ws.close())
  await new Promise((r) => setTimeout(r, 300))
  const view = vi.spyOn(settings, 'view')
  for (let n = 0; n < 500; n++) guest.ws.send('{"id":-1,"name":"enter","args":["x"]}')
  await guest.call('enter', 'x')
  await new Promise((r) => setTimeout(r, 300))
  expect(view).not.toHaveBeenCalled()
  await flush()
  const tried = events('call').filter((c) => c.name === 'enter')
  expect(tried.length).toBeGreaterThan(10)
  expect(tried.length).toBeLessThan(100)
})

test('스위치를 쓸 수 없으면 이유를 알리고 바뀌지 않는다', async () => {
  const app = await start({ shared: join(root, 'index.html') })
  const pc = await connect(app.url)
  expect((await pc.call('setRecord', false)).error).toContain('로그 수집을 바꾸지 못했습니다')
  expect(readSwitch(root).on).toBe(true)
  await writeSwitch(root, true, '')
})

test('2시간 예배를 시계를 돌려 적고, 아무 때나 상태판이 그대로 나온다. 중간에 갑자기 꺼진 것도', async () => {
  const folder = join(root, 'long')
  mkdirSync(folder)
  let clock = new Date(2027, 0, 3, 10, 30).getTime()
  let life = 0
  function open() {
    const mine = ++life
    let last = clock
    return openRecord({
      ...{ folder, shared: root, app: '이음길', version: '0.0.0', fail: failed },
      // 갑자기 꺼진 쪽은 시계가 멈춰 더 쓰지 않는다
      now: () => (mine === life ? (last = clock) : last),
    })
  }
  const from = clock
  const metric = (id: string, value: string) => ({ id, label: id, value })
  const boardOf = (i: number): Board => ({
    ...{ at: clock, version: '0.0.0', demo: false, newVersion: '', record: [] },
    overall: { level: i % 900 < 30 ? 'bad' : 'ok', title: '판정', reason: `까닭 ${i >> 8}` },
    modules: ['broadcast', 'pc'].map((id, n) => ({
      info: { id, name: id, ui: false },
      status: {
        ...{ level: 'ok' as const, headline: `글 ${i >> 6}`, detail: '', alerts: [], actions: [] },
        // 칸이 생겼다 없어지고 차례도 바뀐다
        metrics: [
          ...(i % 200 < 100 ? [metric('lufs', `${-14 - (i % 7)} LUFS`)] : []),
          metric('sound', `${-20 - ((i * 7) % 30)} dB`),
          ...(i % 300 < 150 ? [metric(`n${n}`, String(i >> 3))] : []),
        ],
      },
    })),
    alerts: [],
    prompts: [],
  })
  let rec = open()
  let keep = keeper(rec)
  const crash = 40 * 60 * 2
  const truth: { at: number; want: Shown; i: number }[] = []
  for (let i = 0; i < 2 * 60 * 60 * 2; i++) {
    clock = from + i * 500
    if (i === crash) {
      // 닫지 않고 새로 연다
      rec = open()
      keep = keeper(rec)
    }
    const board = boardOf(i)
    keep('board', boardValues(board))
    if (i % 131 === 7) truth.push({ at: clock, want: shown(board), i })
    if (i % 2) await rec.tick()
  }
  rec.close()
  const wrong = truth.filter(({ at, want }) => {
    const state = stateAt(folder, at)
    return !state || !isDeepStrictEqual(revive(state), want)
  })
  // 꺼지기 직전 1분 안쪽만 잃는다
  expect(wrong.every(({ i }) => i < crash && i >= crash - 2 * 61)).toBe(true)
  expect(truth.length - wrong.length).toBeGreaterThan(100)
}, 60_000)

test('밖에서 온 값에서 비밀일 수 있는 것만 지운다', () => {
  expect(
    bare({
      name: '장면 1',
      stream_key: 'abcd',
      nested: [{ password: 'x1', count: 3, hotkey: 5 }],
      bearer_token: 'y',
      text: 'rtmp://live.example.com/app/KEY 로 보냄',
      file: 'C:/그림/a.png',
    }),
  ).toEqual({
    name: '장면 1',
    stream_key: '…',
    nested: [{ password: '…', count: 3, hotkey: 5 }],
    bearer_token: '…',
    text: 'rtmp://live.example.com/… 로 보냄',
    file: 'C:/그림/a.png',
  })
})

test.runIf(process.platform === 'win32')(
  '이 PC에서 도는 프로그램마다 CPU와 메모리를 읽고, 그만두면 도우미도 끝난다',
  async () => {
    const seen: Programs[] = []
    const stop = readPrograms((list) => seen.push(list), { everyMs: 500 })
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1), 20_000)
    const exited = stop()
    const names = Object.keys(seen[1])
    expect(names.length).toBeGreaterThan(10)
    const node = seen[1].node
    expect(node[0]).toBeGreaterThanOrEqual(0)
    expect(node[0]).toBeLessThanOrEqual(100)
    expect(node[1]).toBeGreaterThan(20)
    expect(node[2]).toBeGreaterThan(0)
    await exited
    const count = seen.length
    // 물어 둔 것의 답이 그만둔 뒤에 와도 적지 않는다
    await readPrograms((list) => seen.push(list))()
    expect(seen).toHaveLength(count)
  },
  30_000,
)
