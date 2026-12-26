// 방송 시작부터 종료까지를 가상 OBS 와 가상 유튜브에 붙여 Phase 3 완료 기준을 확인한다: 두 번 눌러도 한 번만 되고,
// 이음길이나 OBS 가 꺼졌다 켜져도 이어지며, [방송 종료] 말고는 무엇도 송출을 멈추지 않는다.
// 1초마다 하는 일(air.tick)은 시험이 직접 부르고, 시간이 지나야 되는 일은 시계(shift)를 돌린다.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OBSWebSocket from 'obs-websocket-js/json'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { Hub } from '../apps/desktop/src/hub/hub.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import {
  privacyOf,
  type Me,
  type NewJournal,
  type ServiceSettings,
} from '../packages/shared/api.ts'
import type { Alert, By } from '../packages/shared/module.ts'
import { swapSermon } from '../packages/shared/title.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { FAKE_SECRET, fakePictures } from './fake-module.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PW = 'pw-가나다-1234'
const MIN = 60_000
const at = (korean: string) => Date.parse(`${korean}:00+09:00`)
const ADMIN: By = { name: '방송실 PC', role: 'admin', how: 'button' }
const AUTO: By = { ...ADMIN, how: 'auto' }
const CONTROLS = ['SetCurrentProgramScene', 'StartStream', 'StopStream']

let shift = 0
const now = () => Date.now() + shift
let obs: FakeObs
let yt: FakeYoutube
let db: Db
let logs: string
let log: Log
let settings: Settings
let folder: string
let pc: Alert[]
let broadcast: ReturnType<typeof createBroadcast>
let hub: Hub
const journal: NewJournal[] = []
const closers: (() => unknown)[] = []

beforeEach(async () => {
  shift = at('2026-12-27T11:20') - Date.now()
  journal.length = 0
  pc = []
  obs = await startFakeObs({ password: PW })
  yt = await startFakeYoutube({ now })
  Object.assign(obs, { startMs: 60, stopMs: 40 })
  yt.liveMs = 60
  joinFakes(obs, yt)
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  const [waitingScene, mainScene] = ['대기 화면', '본 화면'].map((name) => ({ name, uuid: '' }))
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PW, waitingScene, mainScene })
  folder = join(mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')), 'thumbnails')
  logs = mkdtempSync(join(tmpdir(), 'ieumgil-log-'))
  log = openLog(logs)
  open()
  broadcast.youtube.saveKey(KEY)
  await broadcast.youtube.login()
  broadcast.youtube.confirm(broadcast.youtube.view().found!.id)
  await broadcast.streamKey.make(false)
  await linked()
  await broadcast.streamKey.put()
})
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  hub.close()
  await obs.close()
  await yt.close()
  db.close()
  // 어떤 흐름에서도 사람이 만든 방송에는 쓰지 않고, OBS 가 시작하는 중에 또 시작시키지 않는다
  expect(yt.writes.filter((w) => w.by === 'person')).toEqual([])
  expect(obs.doubleStarts).toBe(0)
})

function open(more: Partial<Parameters<typeof createBroadcast>[0]> = {}) {
  broadcast = createBroadcast({
    ...fakePictures(),
    db,
    settings,
    folder,
    log,
    now,
    pc: () => pc,
    retry: () => 50,
    waitMs: 1500,
    readMs: 1500,
    retryMs: [0, 20, 40],
    tickMs: 3_600_000,
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
    ...more,
  })
  hub = new Hub({ journal: (i) => void journal.push(i), onChange: () => {} })
  hub.add(broadcast)
}
/** 이음길을 껐다 켠다. DB 는 그대로다 */
function restart(more?: Parameters<typeof open>[0]) {
  hub.close()
  open(more)
}
const soon = (look: () => void) => vi.waitFor(look, { timeout: 3000, interval: 10 })
const status = () => broadcast.status()
const linked = () => soon(() => expect(broadcast.choices()).not.toBeNull())
const action = (id: string) => status().actions.find((a) => a.id === id)!
const press = (id: string, params = {}, by = ADMIN) => hub.run('broadcast', id, params, by, true)
const today = () => broadcast.prepare.today()
const next = () =>
  status()
    .actions.filter((a) => a.next)
    .map((a) => a.id)
const alert = (id: string) => status().alerts.find((a) => a.id === id)
const metric = (id: string) => status().metrics.find((m) => m.id === id)
/** 이음길이 OBS 에 시킨 것, 차례대로 */
const controls = () => obs.requests.filter((r) => CONTROLS.includes(r))
const count = (type: string) => obs.requests.filter((r) => r === type).length
const set = (patch: Partial<ServiceSettings>) =>
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), ...patch })
const made = () => [...yt.broadcasts.values()].filter((b) => b.by === 'api')
const life = () => made().map((b) => b.status.lifeCycleStatus)
/** 시계를 돌리고 1초마다 하는 일을 한다 */
async function pass(ms: number) {
  shift += ms
  await broadcast.air.tick()
}
/** 시계를 그 시각으로 돌린다 */
const goTo = (korean: string) => pass(at(korean) - now())
async function ready(patch: Partial<ServiceSettings> = { privacy: 'public' }) {
  set(patch)
  expect(await press('prepare', { sermon: '가상 설교' })).toMatchObject({ ok: true })
}
/** 송출을 시작해 유튜브에서 켜진 것까지 본다 */
async function live() {
  await ready()
  expect(await press('start')).toMatchObject({ ok: true })
  await soon(() => expect(life()).toEqual(['live']))
  await pass(5000)
}

test('준비부터 종료까지: 차례대로 눌러 유튜브 방송이 켜지고 끝난다', async () => {
  await broadcast.air.tick()
  expect(next()).toEqual(['prepare'])
  await ready()
  expect(next()).toEqual(['start'])
  expect(action('start')).toMatchObject({
    label: '방송 시작',
    confirm:
      '「가상 설교｜2026.12.27 주일2부예배」\n12/27 11:30 주일2부예배\n공개 범위: 공개\nOBS를 대기 화면으로 바꾸고 송출을 시작합니다.',
  })
  obs.setScene('본 화면')
  expect(await press('start')).toEqual({
    ok: true,
    text: '송출을 시작했습니다. 유튜브에서 켜지는지 보고 있습니다.',
  })
  expect(obs).toMatchObject({ streaming: true, scene: '대기 화면' })
  expect(today().state).toBe('live')
  await soon(() => expect(life()).toEqual(['live']))
  await pass(5000)
  expect(metric('viewers')).toMatchObject({ value: '58명', main: true })
  expect(metric('air')).toMatchObject({ value: '켜짐' })
  expect(next()).toEqual(['worship'])

  expect(await press('worship')).toEqual({ ok: true, text: '본 화면으로 바꿨습니다.' })
  await soon(() => expect(next()).toEqual(['sermon']))
  expect(await press('worship')).toMatchObject({ ok: true, already: true })
  yt.viewers = 91
  await pass(15_000)
  yt.viewers = 40
  await pass(15_000)
  expect(metric('viewers')).toMatchObject({ value: '40명', sub: '가장 많을 때 91명' })
  // 사람이 눌러야 하고, 예배 화면이 가려지는 일이라 확인을 받는다
  expect(await hub.run('broadcast', 'waiting', {}, ADMIN)).toMatchObject({ need: 'confirm' })
  expect(await press('waiting')).toMatchObject({ ok: true })
  await goTo('2026-12-27T12:40')
  expect(next()).toEqual(['end'])
  expect(await press('end')).toEqual({ ok: true, text: '방송을 끝냈습니다.' })
  expect(obs.streaming).toBe(false)
  expect(life()).toEqual(['complete'])
  expect(today()).toMatchObject({ state: 'done', peak: 91 })
  expect(today().endedAt - today().startedAt).toBeGreaterThan(79 * MIN)
  await broadcast.air.tick()
  expect(next()).toEqual([])
  expect(status().alerts).toEqual([])

  expect(controls()).toEqual([
    'SetCurrentProgramScene',
    'StartStream',
    'SetCurrentProgramScene',
    'SetCurrentProgramScene',
    'StopStream',
  ])
  expect(new Set(yt.writes.filter((w) => w.op.startsWith('liveB')).map((w) => w.id))).toEqual(
    new Set([made()[0].id]),
  )
  expect(journal.map((j) => j.text.split(':')[0])).toEqual([
    ...['방송 준비', '방송 시작', '예배 시작', '예배 시작', '대기 화면으로', '방송 종료'],
  ])
  const written = readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8'))
  const all = `${JSON.stringify(journal)}${written.join('')}${JSON.stringify(status())}`
  for (const secret of [...yt.secrets, PW]) expect(all).not.toContain(secret)
})

test('[방송 시작]과 [방송 종료]를 여러 번 눌러도 한 번씩만 된다', async () => {
  await ready()
  const first = await Promise.all([
    press('start'),
    press('start'),
    broadcast.run('start', {}, AUTO),
  ])
  expect(first.filter((r) => r.ok)).toHaveLength(1)
  expect(await press('start')).toMatchObject({ ok: true, already: true })
  expect(count('StartStream')).toBe(1)
  await soon(() => expect(life()).toEqual(['live']))
  const last = await Promise.all([press('end'), press('end'), broadcast.run('end', {}, AUTO)])
  expect(last.filter((r) => r.ok)).toHaveLength(1)
  expect(await press('end')).toMatchObject({ ok: false, text: '송출 중이 아닙니다.' })
  expect(count('StopStream')).toBe(1)
  expect(yt.writes.filter((w) => w.op === 'liveBroadcasts.transition')).toHaveLength(1)
})

test('시작하는 중에 [방송 종료]를 누르면 송출이 남지 않는다', async () => {
  await ready()
  // 아직 점검하는 중이면 시작시키지 않는다
  let start = press('start')
  expect(await press('end')).toEqual({ ok: true, text: '송출을 시작하지 않고 그만두었습니다.' })
  expect(await start).toMatchObject({ ok: false })
  expect(count('StartStream')).toBe(0)
  expect(today().state).toBe('ready')
  // 이미 시작시켰으면 나가기를 기다렸다가 멈추고, 유튜브에서 켜졌으면 그것도 끝낸다
  yt.liveMs = 0
  start = press('start')
  await soon(() => expect(count('StartStream')).toBe(1))
  expect(await press('end')).toMatchObject({ ok: true })
  expect(await start).toMatchObject({ ok: true })
  expect(obs.streaming).toBe(false)
  expect(controls().at(-1)).toBe('StopStream')
  expect(life()).toEqual(['complete'])
  expect(today().state).toBe('done')
})

test('송출 중에 이음길이 꺼졌다 켜져도 송출은 그대로이고, 이어서 끝낼 수 있다', async () => {
  await live()
  await press('worship')
  await soon(() => expect(broadcast.prepare.current().onMain).toBe(true))
  const { startedAt } = today()
  restart()
  // OBS 에 다시 붙기 전에도 송출 중이던 것을 안다
  expect(broadcast.air.onAir()).toBe(true)
  await soon(() => expect(status().headline).toBe('송출 중'))
  await pass(5000)
  expect(today()).toMatchObject({ state: 'live', startedAt })
  expect(metric('air')).toMatchObject({ value: '켜짐' })
  expect(next()).toEqual(['sermon'])
  expect(count('StopStream')).toBe(0)
  expect(obs).toMatchObject({ streaming: true, scene: '본 화면' })
  expect(await press('end')).toMatchObject({ ok: true })
  expect(life()).toEqual(['complete'])
})

test('시작하는 도중에 이음길이 꺼져도, 다시 켜면 나가고 있는 송출을 이어받는다', async () => {
  await ready()
  obs.startMs = 300
  const start = broadcast.run('start', {}, ADMIN)
  await soon(() => expect(count('StartStream')).toBe(1))
  expect(today().state).toBe('ready')
  restart()
  await start
  await soon(() => expect(today().state).toBe('live'))
  expect(count('StartStream')).toBe(1)
  expect(count('StopStream')).toBe(0)
  await soon(() => expect(life()).toEqual(['live']))
  expect(await press('end')).toMatchObject({ ok: true })
})

test('사람이 OBS 에서 직접 시작해도 그 회차로 이어서 본다', async () => {
  await ready()
  obs.startStream()
  await soon(() => expect(today().state).toBe('live'))
  expect(count('StartStream')).toBe(0)
  await soon(() => expect(life()).toEqual(['live']))
  // OBS 에서 멈추면 유튜브는 켜진 채라 끝났다고 보지 않는다
  obs.stopStream()
  await soon(() => expect(alert('stopped')).toMatchObject({ level: 'bad' }))
  expect(today().state).toBe('live')
  // 스튜디오에서 끝낸 것까지 보이면 마친 것이다
  yt.studio.turn(made()[0].id, 'complete')
  await pass(30_000)
  expect(today().state).toBe('done')
  expect(alert('stopped')).toBeUndefined()
})

test('송출 중에 OBS 가 죽으면 알리고, 다시 켜서 [방송 다시 잇기]로 같은 방송에 보던 화면부터 잇는다', async () => {
  await live()
  await press('worship')
  await soon(() => expect(broadcast.prepare.current().onMain).toBe(true))
  await obs.kill()
  await soon(() => expect(status().headline).toBe('OBS 연결 끊김'))
  await pass(6000)
  expect(alert('obs-lost')).toMatchObject({ level: 'bad' })
  expect(today().state).toBe('live')
  obs.setScene('대기 화면')
  await obs.restart()
  await soon(() => expect(status().headline).toBe('송출이 멈춤'))
  expect(alert('stopped')).toMatchObject({ level: 'bad' })
  expect(alert('obs-lost')).toBeUndefined()
  // 유튜브 방송은 이음길이 끝내지 않는다. 다시 이을 때까지 그대로 알린다
  await pass(5 * MIN)
  expect(alert('stopped')).toBeDefined()
  expect(life()).toEqual(['live'])
  expect(next()).toEqual(['start'])
  expect(action('start')).toMatchObject({
    label: '방송 다시 잇기',
    confirm: expect.stringContaining('본 화면부터'),
  })
  expect(await press('start')).toMatchObject({ ok: true })
  expect(obs).toMatchObject({ streaming: true, scene: '본 화면' })
  expect(alert('stopped')).toBeUndefined()
  expect(made()).toHaveLength(1)
  expect(count('StopStream')).toBe(0)
  expect(await press('end')).toMatchObject({ ok: true })
  expect(life()).toEqual(['complete'])
})

test('OBS 가 송출을 시작하지 못하면 준비된 그대로 두고 까닭을 말하며, 다시 누르면 된다', async () => {
  restart({ waitMs: 300 })
  await linked()
  await ready()
  for (const scenario of ['refuse-start', 'no-start'] as const) {
    obs.scenario = scenario
    expect(await press('start')).toMatchObject({
      ok: false,
      text: expect.stringContaining('OBS가 송출을 시작하지 못했습니다'),
    })
    expect(today().state).toBe('ready')
    expect(obs.streaming).toBe(false)
  }
  obs.scenario = 'normal'
  expect(await press('start')).toMatchObject({ ok: true })
  expect(today().state).toBe('live')
})

test('시작하는 중에 OBS 와 끊기면 됐는지 모른다고 말하고, 이어지면 스스로 맞춘다', async () => {
  await ready()
  obs.startMs = 1000
  const start = press('start')
  await soon(() => expect(count('StartStream')).toBe(1))
  await obs.kill()
  expect(await start).toMatchObject({ ok: false, text: expect.stringContaining('알 수 없습니다') })
  await obs.restart()
  await linked()
  expect(today().state).toBe('ready')
  obs.startMs = 60
  await pass(30_000)
  expect(await press('start')).toMatchObject({ ok: true })
})

test('OBS 가 늦게 시작하면 먼저 실패라고 답해도, 나가기 시작한 것을 보고 송출 중으로 적는다', async () => {
  restart({ waitMs: 100 })
  await linked()
  await ready()
  obs.startMs = 500
  expect(await press('start')).toMatchObject({ ok: false })
  // 아직 시작하는 중이라 또 시작시키지 않는다
  expect(action('start').blocked).toContain('시작하는 중입니다')
  await soon(() => expect(today().state).toBe('live'))
  expect(count('StartStream')).toBe(1)
})

test('답이 오래 걸리면 먼저 답하고, 그 뒤에 실패한 것은 경고로 남긴다', async () => {
  restart({ replyMs: 50, waitMs: 400 })
  await linked()
  set({ privacy: 'public' })
  await press('prepare', { sermon: '가상 설교' })
  await soon(() => expect(today().state).toBe('ready'))
  obs.scenario = 'no-start'
  expect(await press('start')).toMatchObject({ ok: true, text: expect.stringContaining('하는 중') })
  expect(alert('start-failed')).toBeUndefined()
  await soon(() => expect(alert('start-failed')).toMatchObject({ level: 'bad' }))
  obs.scenario = 'normal'
  await press('start')
  await soon(() => expect(today().state).toBe('live'))
  expect(alert('start-failed')).toBeUndefined()
})

test('점검에서 하나라도 걸리면 시작하지 않고, 주의는 막지 않는다', async () => {
  await ready()
  const [b] = made()
  const id = b.id
  const stream = b.contentDetails.boundStreamId!
  const refused = async (text: string) => {
    expect(await press('start')).toMatchObject({ ok: false, text: expect.stringContaining(text) })
    expect(count('StartStream')).toBe(0)
  }
  yt.studio.details(id, { boundStreamId: undefined })
  await refused('전용 키와 이어져 있지 않습니다')
  yt.studio.details(id, { boundStreamId: stream, enableAutoStart: false })
  await refused('「자동 시작」이 꺼져 있습니다')
  yt.studio.details(id, { enableAutoStart: true })
  const other = yt.studio.add({ title: '사람이 만든 방송', stream })
  await refused('같은 키에 다른 방송이 걸려 있습니다')
  yt.studio.remove(other)
  const { type, settings: old } = obs.service
  obs.setService(type, { ...old, key: 'fake-other-key-0000' })
  await refused('OBS에 다른 키가 들어 있습니다')
  obs.setService(type, old)
  yt.failNext('liveBroadcasts.list', 'error')
  await refused('유튜브를 확인하지 못했습니다')
  const { waitingScene, ...rest } = settings.obs()
  settings.saveObs({ ...rest, waitingScene: { name: '없는 장면', uuid: '' } })
  await refused('대기 화면으로 쓸 장면')
  settings.saveObs({ ...rest, waitingScene })
  // 예배에서 따로 고른 장면이면 고칠 곳도 예배 종류다
  const own = { name: '없는 장면', uuid: '' }
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), waitingScene: own })
  await refused('설정 → 예배 종류의 「주일2부예배」')
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), waitingScene: null })
  // 주의: 본 화면을 안 고름, 자동 종료, 방송실 PC 경고
  settings.saveObs({ ...rest, waitingScene, mainScene: null })
  yt.studio.details(id, { enableAutoStop: true })
  pc = [{ id: 'disk', level: 'warn', text: '저장 공간이 적습니다.', at: 0 }]
  const { list } = await broadcast.air.recheck()
  expect(list.filter((c) => c.state === 'warn').map((c) => c.id)).toEqual([
    'scene',
    'youtube',
    'pc',
  ])
  expect(list.filter((c) => c.state === 'bad')).toEqual([])
  expect(await press('start')).toMatchObject({ ok: true })
})

test('유튜브가 답하지 않으면 기다리다 그만두고 시작하지 않는다', async () => {
  restart({ readMs: 100 })
  await linked()
  await ready()
  yt.scenario = 'slow'
  yt.slowMs = 600
  expect(await press('start')).toMatchObject({
    ok: false,
    text: expect.stringContaining('OBS에서 [방송 시작]을 눌러도 됩니다'),
  })
  expect(count('StartStream')).toBe(0)
  yt.scenario = 'normal'
})

test('점검은 저절로 하고, 걸린 것은 오늘 회차가 준비된 날에만 알린다', async () => {
  await goTo('2026-12-27T10:00')
  const bad = () => broadcast.air.checks().list.filter((c) => c.state === 'bad')
  expect(bad().map((c) => c.id)).toEqual(['today'])
  expect(status().alerts).toEqual([])
  await ready()
  await broadcast.air.tick()
  expect(bad()).toEqual([])
  const reads = yt.requests.length
  await pass(MIN)
  expect(yt.requests).toHaveLength(reads)
  // 5분마다 다시 본다
  yt.studio.details(made()[0].id, { enableAutoStart: false })
  await pass(5 * MIN)
  expect(alert('check-youtube')).toMatchObject({ level: 'warn' })
  yt.studio.details(made()[0].id, { enableAutoStart: true })
  await broadcast.air.recheck()
  expect(alert('check-youtube')).toBeUndefined()
})

test('오늘 예배가 아니면 비공개 시험만 시작할 수 있다', async () => {
  await goTo('2026-12-29T10:00')
  await ready()
  expect(today().day).toBe('2027-01-03')
  expect(action('start').blocked).toContain('1/3 방송이라 오늘은 시작할 수 없습니다')
  await ready({ privacy: 'private' })
  expect(next()).toEqual([])
  expect(action('start').confirm).toContain('오늘 예배가 아닙니다')
  expect(action('start').confirm).toContain('다른 사람은 볼 수 없습니다')
  expect(await press('start')).toMatchObject({ ok: true, text: expect.stringContaining('비공개') })
  expect(alert('private')).toMatchObject({ level: 'warn' })
  await soon(() => expect(life()).toEqual(['live']))
  expect(await press('end')).toMatchObject({ ok: true })
  // 시험이 끝났으면 주일 아침에는 새로 준비할 차례다
  await goTo('2027-01-03T09:00')
  expect(today().state).toBe('done')
  expect(next()).toEqual(['prepare'])
  await goTo('2027-01-03T11:21')
  expect(alert('not-ready')).toMatchObject({ level: 'bad' })
  await ready()
  expect(alert('not-ready')).toBeUndefined()
  expect(made()).toHaveLength(2)
})

test('유튜브에서 90초가 지나도 켜지지 않으면 알리고, 켜지면 풀린다', async () => {
  yt.scenario = 'not-live'
  await ready()
  await press('start')
  await pass(80_000)
  expect(alert('not-live')).toBeUndefined()
  await pass(15_000)
  expect(alert('not-live')).toMatchObject({ level: 'bad' })
  // 저절로 켜지 않는다
  expect(life()).toEqual(['ready'])
  yt.studio.turn(made()[0].id, 'live')
  await pass(15_000)
  expect(alert('not-live')).toBeUndefined()
})

test('유튜브가 영상을 제대로 받지 못한 지 30초가 되면 알린다', async () => {
  yt.scenario = 'bad-health'
  await live()
  expect(alert('yt-health')).toBeUndefined()
  await pass(31_000)
  expect(alert('yt-health')).toMatchObject({ level: 'bad' })
  for (const s of yt.streams.values()) s.status.healthStatus.status = 'good'
  await pass(15_000)
  expect(alert('yt-health')).toBeUndefined()
})

test('유튜브를 읽지 못하는 동안에는 모른다고만 하고 경고를 만들지 않는다', async () => {
  await live()
  yt.scenario = 'quota'
  await pass(MIN)
  await pass(3 * MIN)
  expect(metric('viewers')).toMatchObject({ value: '–', sub: '유튜브 상태를 확인하지 못함' })
  expect(status().alerts).toEqual([])
  yt.scenario = 'normal'
  await pass(15_000)
  expect(metric('viewers')).toMatchObject({ value: '58명' })
})

test('스튜디오에서 끝냈는데 OBS 가 계속 보내면 알린다. 한 번 안 보인 것은 끝난 것으로 보지 않는다', async () => {
  await live()
  const [b] = made()
  yt.studio.remove(b.id)
  await pass(15_000)
  expect(alert('yt-ended')).toBeUndefined()
  yt.broadcasts.set(b.id, b)
  await pass(15_000)
  yt.studio.turn(b.id, 'complete')
  await pass(15_000)
  expect(alert('yt-ended')).toMatchObject({ level: 'bad' })
  expect(next()).toEqual(['end'])
  expect(await press('end')).toMatchObject({ ok: true })
  expect(obs.streaming).toBe(false)
  expect(yt.writes.map((w) => w.op)).not.toContain('liveBroadcasts.transition')
})

test('로그인이 풀리거나 예배가 끝난 지 30분이 넘게 나가면 알린다', async () => {
  await live()
  await goTo('2026-12-27T13:20')
  expect(alert('too-long')).toBeUndefined()
  await goTo('2026-12-27T13:31')
  expect(alert('too-long')).toMatchObject({ level: 'warn' })
  yt.scenario = 'logged-out'
  yt.expireTokens()
  await pass(15_000)
  expect(alert('yt-login')).toMatchObject({ level: 'bad' })
})

test('유튜브 마감이 안 되면 다시 해 보고, 그래도 안 되면 알리고 다시 누르게 한다', async () => {
  await live()
  for (const _ of [1, 2]) yt.failNext('liveBroadcasts.transition', 'error')
  expect(await press('end')).toMatchObject({ ok: true })
  expect(life()).toEqual(['complete'])
  // 세 번 다 안 되는 때
  await press('prepare', { sermon: '가상 설교 둘' })
  await press('start')
  await soon(() => expect(life()[1]).toBe('live'))
  yt.scenario = 'quota'
  const r = await press('end')
  expect(r).toMatchObject({ ok: false })
  expect(r.text).toContain('OBS 송출은 멈췄습니다. 유튜브 방송을 마감하지 못했습니다.')
  expect(obs.streaming).toBe(false)
  expect(alert('not-finished')).toMatchObject({ level: 'bad' })
  expect(alert('stopped')).toBeUndefined()
  expect(next()).toEqual(['end'])
  // 껐다 켜도 남는다
  restart()
  await linked()
  expect(alert('not-finished')).toBeDefined()
  yt.scenario = 'normal'
  expect(await press('end')).toMatchObject({ ok: true })
  expect(life()[1]).toBe('complete')
  expect(alert('not-finished')).toBeUndefined()
  expect(count('StopStream')).toBe(2)
})

test('마감한 답을 못 받았거나 스튜디오에서 먼저 끝냈거나 지웠어도 마친 것으로 적는다', async () => {
  await live()
  yt.failNext('liveBroadcasts.transition', 'drop')
  expect(await press('end')).toMatchObject({ ok: true })
  expect(today().state).toBe('done')
  await press('prepare', { sermon: '가상 설교 둘' })
  await press('start')
  await soon(() => expect(life()[1]).toBe('live'))
  yt.studio.remove(made()[1].id)
  expect(await press('end')).toMatchObject({ ok: true })
  expect(today().state).toBe('done')
})

test('유튜브에서 켜진 적이 없으면 송출만 멈추고 준비된 상태로 돌아가 다시 쓴다', async () => {
  yt.scenario = 'not-live'
  await ready()
  await press('start')
  expect(await press('end')).toMatchObject({
    ok: true,
    text: expect.stringContaining('준비된 상태로 되돌렸습니다'),
  })
  expect(today()).toMatchObject({ state: 'ready', startedAt: 0, endedAt: 0 })
  yt.scenario = 'normal'
  expect(await press('start')).toMatchObject({ ok: true })
  await soon(() => expect(life()).toEqual(['live']))
})

test('OBS 와 끊긴 채 [방송 종료]를 누르면 유튜브를 끝내고, OBS 는 손으로 멈추라고 한다', async () => {
  await live()
  await obs.kill()
  await soon(() => expect(status().headline).toBe('OBS 연결 끊김'))
  expect(await press('end')).toMatchObject({
    ok: true,
    text: expect.stringContaining('OBS에서 [방송 중단]을 눌러 주세요'),
  })
  expect(life()).toEqual(['complete'])
})

test('사람이 다른 키로 하는 송출은 이음길의 방송으로 보지 않고, 멈추지도 않는다', async () => {
  await ready()
  const { type, settings: old } = obs.service
  obs.setService(type, { ...old, key: 'fake-other-key-0000' })
  obs.startStream()
  // OBS 의 키를 읽은 뒤에야 나오는 글이라 이것을 기다린다
  await soon(() => expect(action('start').blocked).toContain('다른 스트림 키로'))
  expect(action('end').blocked).toContain('이음길로 시작한 송출이 아닙니다')
  expect(action('worship').blocked).toBe('송출 중이 아닙니다.')
  await pass(5000)
  expect(today().state).toBe('ready')
  expect(await press('end')).toMatchObject({ ok: false })
  expect(controls()).toEqual([])
  expect(next()).toEqual([])
})

test('시간표가 할 수 있는 것과 사람만 하는 것이 나뉘고, 보기 역할은 아무것도 못 한다', async () => {
  await ready()
  const auto = (id: string) => action(id).auto
  expect(['start', 'worship', 'end'].map(auto)).toEqual([true, true, true])
  expect(['prepare', 'waiting'].map(auto)).toEqual([false, false])
  const viewer: By = { ...ADMIN, role: 'viewer' }
  expect(await press('start', {}, viewer)).toMatchObject({ ok: false })
  expect(controls()).toEqual([])

  const me: Me = { name: '거실 태블릿', role: 'viewer', local: false }
  const uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-ui-'))
  const options = { db, settings, uiDir, port: 0, modules: [broadcast], broadcast }
  const { api, close } = await startServer(options)
  closers.push(close)
  const admin: Me = { name: '방송실 PC', role: 'admin', local: true }
  obs.startStream()
  await soon(() => expect(broadcast.air.onAir()).toBe(true))
  await expect(api.youtubeDisconnect(admin)).rejects.toThrow('방송이 끝난 뒤에')
  await expect(api.saveGoogleKey(admin, KEY)).rejects.toThrow('방송이 끝난 뒤에')
  // 그 로그인을 이미 쓸 수 없으면 끊고 새로 시작하는 길을 막지 않는다
  yt.scenario = 'logged-out'
  yt.expireTokens()
  await soon(async () => {
    // 앞서 읽던 것이 끝나기 전이면 이번에는 읽지 않는다
    await pass(15_000)
    expect(broadcast.youtube.view().state).toBe('expired')
  })
  await expect(api.youtubeDisconnect(admin)).resolves.toBeTruthy()
  // 로그인이 아예 없을 때도 송출 중에 새로 시작할 수 있다
  expect(broadcast.youtube.view().state).toBe('none')
  expect(broadcast.air.onAir()).toBe(true)
  await expect(api.saveGoogleKey(admin, KEY)).resolves.toBeTruthy()
  expect(() => api.recheck(me)).toThrow('보기만 할 수 있는 역할입니다.')
  expect(api.checks(me)).toMatchObject({ list: expect.any(Array) })
})

/** 사람이 OBS 에 다른 키를 넣는다. 되돌리는 함수를 준다 */
function otherKey() {
  const { type, settings: old } = obs.service
  obs.setService(type, { ...old, key: 'fake-other-key-0000' })
  return () => obs.setService(type, old)
}

test('송출이 멈춘 뒤 OBS 를 닫아도 유튜브가 켜져 있다고 계속 알린다', async () => {
  await live()
  obs.stopStream()
  await soon(() => expect(alert('stopped')).toBeDefined())
  await obs.kill()
  await soon(() => expect(status().headline).not.toBe('송출이 멈춤'))
  await pass(30_000)
  expect(alert('stopped')).toMatchObject({
    level: 'bad',
    text: expect.stringContaining('OBS를 켜고'),
  })
  expect(broadcast.air.onAir()).toBe(true)
  expect(await press('end')).toMatchObject({ ok: true })
  expect(alert('stopped')).toBeUndefined()
  // 끊긴 OBS 가 보내고 있었다는 기억이 남으면 창을 닫을 때마다 묻고 다음 준비를 막는다
  expect(broadcast.air.onAir()).toBe(false)
})

test('OBS 가 죽은 채 방송을 끝내면 송출 중이라는 기억이 남지 않는다', async () => {
  await live()
  await obs.kill()
  await soon(() => expect(status().headline).toBe('OBS 연결 끊김'))
  await press('end')
  expect(broadcast.air.onAir()).toBe(false)
  expect(action('prepare').blocked).toBeFalsy()
})

test('준비하지 않고 송출하면 아무도 볼 수 없다고 알리고 [방송 종료]를 권한다', async () => {
  obs.startStream()
  await soon(() => expect(alert('nobody')).toMatchObject({ level: 'bad' }))
  expect(next()).toEqual(['end'])
  expect(alert('not-ready')).toBeUndefined()
  expect(await press('end')).toMatchObject({ ok: true })
  expect(obs.streaming).toBe(false)
  expect(alert('nobody')).toBeUndefined()
  expect(next()).toEqual(['prepare'])
})

test('준비한 예배 시각에 OBS 가 다른 키로 보내고 있으면 알린다', async () => {
  await ready()
  const back = otherKey()
  await goTo('2026-12-27T09:00')
  obs.startStream()
  await pass(1000)
  expect(alert('other-key')).toBeUndefined()
  await goTo('2026-12-27T11:25')
  expect(alert('other-key')).toMatchObject({ level: 'bad' })
  expect(count('StopStream')).toBe(0)
  obs.stopStream()
  back()
  await soon(() => expect(alert('other-key')).toBeUndefined())
})

test('다른 예배를 이음길 키로 보내 주일2부 방송이 일찍 켜지면 알리고, 끝낸 뒤 다시 준비하게 한다', async () => {
  await goTo('2026-12-27T09:00')
  await ready()
  obs.startStream()
  await soon(() => expect(alert('too-early')).toMatchObject({ level: 'bad' }))
  await soon(() => expect(life()).toEqual(['live']))
  // 2부 시각을 넘겨 끝냈어도 2부 예배를 마친 것이 아니다
  await goTo('2026-12-27T11:35')
  expect(alert('too-early')).toBeUndefined()
  expect(await press('end')).toMatchObject({ ok: true })
  expect(next()).toEqual(['prepare'])
  expect(alert('not-ready')).toBeDefined()
})

test('비공개 시험은 일찍 나가도 알리지 않고, 예배 날이 아니면 시작한 지 두 시간쯤 뒤에 켜 둔 것을 알린다', async () => {
  await goTo('2026-12-23T14:00')
  await ready({ privacy: 'private' })
  expect(await press('start')).toMatchObject({ ok: true })
  // 켜지기 전에 시계를 돌리면 유튜브가 돌린 뒤의 시각에 시작한 것으로 적는다
  await soon(() => expect(life()).toEqual(['live']))
  await pass(5000)
  expect(alert('too-early')).toBeUndefined()
  expect(alert('too-long')).toBeUndefined()
  await goTo('2026-12-23T17:00')
  expect(alert('too-long')).toMatchObject({ level: 'warn' })
})

test('며칠 전에 끝내지 않은 방송은 끝내라고만 하고, 이어서 시작하거나 준비하지 못한다', async () => {
  await live()
  obs.stopStream()
  await soon(() => expect(alert('stopped')).toBeDefined())
  hub.close()
  shift += 3 * 1440 * MIN
  open()
  await linked()
  expect(alert('stopped')?.text).toContain('지난번에 끝내지 않은 방송')
  expect(next()).toEqual(['end'])
  for (const id of ['start', 'prepare'])
    expect(action(id).blocked).toContain('지난번에 끝내지 않은')
  expect(await press('end')).toMatchObject({ ok: true })
  expect(life()).toEqual(['complete'])
  expect(alert('stopped')).toBeUndefined()
})

test('바로 실패한 시작도 경고로 남고, 30분이 지나거나 OBS 에서 시작되면 사라진다', async () => {
  await ready()
  obs.scenario = 'refuse-start'
  await press('start')
  expect(alert('start-failed')).toMatchObject({ level: 'bad' })
  await pass(31 * MIN)
  expect(alert('start-failed')).toBeUndefined()
  await press('start')
  expect(alert('start-failed')).toBeDefined()
  obs.scenario = 'normal'
  obs.startStream()
  await soon(() => expect(today().state).toBe('live'))
  expect(alert('start-failed')).toBeUndefined()
})

test('OBS 가 아직 시작하는 중에 [방송 종료]를 누르면 나가기를 기다렸다가 멈춘다', async () => {
  restart({ waitMs: 300, retryMs: [0, 100, 300, 1000] })
  await linked()
  await ready()
  obs.startMs = 500
  expect(await press('start')).toMatchObject({ ok: false })
  expect(await press('end')).toMatchObject({ ok: true })
  expect(obs.streaming).toBe(false)
  expect(count('StopStream')).toBe(1)
  await new Promise((r) => setTimeout(r, 500))
  expect(obs.streaming).toBe(false)
})

test('송출을 멈춘 직후 유튜브가 뒤늦게 켜져도 켜 둔 채 끝냈다고 하지 않는다', async () => {
  restart({ retryMs: [0, 100, 300] })
  await linked()
  await ready()
  await press('start')
  const [b] = made()
  b.status.lifeCycleStatus = 'ready'
  yt.studio.details(b.id, { enableAutoStart: true })
  yt.liveMs = 5000
  const end = press('end')
  setTimeout(() => yt.studio.turn(b.id, 'live'), 60)
  expect(await end).toMatchObject({ ok: true })
  expect(life()).toEqual(['complete'])
})

test('마감하지 못한 방송을 OBS 에서 다시 시작하면 이어서 나가는 것으로 본다', async () => {
  await live()
  yt.scenario = 'quota'
  await press('end')
  expect(alert('not-finished')).toBeDefined()
  yt.scenario = 'normal'
  await pass(5000)
  obs.startStream()
  await soon(() => expect(broadcast.prepare.current().endedAt).toBe(0))
  expect(alert('not-finished')).toBeUndefined()
  expect(await press('end')).toMatchObject({ ok: true })
  expect(life()).toEqual(['complete'])
})

test('비공개로 알고 눌렀는데 공개로 바뀌어 있으면 시작하지 않고 다시 묻는다', async () => {
  await ready({ privacy: 'private' })
  yt.studio.share(made()[0].id, 'public')
  expect(await press('start')).toMatchObject({
    ok: false,
    text: expect.stringContaining('비공개에서 공개(으)로 바뀌어'),
  })
  expect(count('StartStream')).toBe(0)
  expect(await press('start')).toMatchObject({ ok: true })
})

test('준비하기 전에는 설정의, 준비한 뒤에는 유튜브의 공개 범위를 보이고, 둘이 다르면 고치는 법과 함께 알린다', async () => {
  set({ privacy: 'public' })
  expect(metric('privacy')).toMatchObject({ value: '공개', sub: '설정' })
  expect(today().privacy).toBe('public')
  await ready()
  await broadcast.air.recheck()
  const check = () => broadcast.air.checks().list.find((c) => c.id === 'privacy')
  expect(check()).toMatchObject({ state: 'ok', text: '공개' })
  expect(alert('privacy')).toBeUndefined()

  // 설정만 바꾸고 다시 준비하지 않은 채로는 옛 공개 범위로 나간다. 저절로 다시 점검한다
  set({ privacy: 'unlisted' })
  await broadcast.air.tick()
  const wrong = '설정은 일부 공개, 유튜브는 공개입니다. [다시 준비]를 누르면 설정대로 바뀝니다.'
  expect(metric('privacy')).toMatchObject({ value: '공개', sub: '유튜브' })
  expect(check()).toMatchObject({ state: 'warn', text: wrong })
  expect(alert('privacy')).toMatchObject({ level: 'warn', text: `공개 범위: ${wrong}` })
  expect(action('start').confirm).toContain(`공개 범위: 공개\n${wrong}`)
  await ready({})
  await broadcast.air.tick()
  expect(metric('privacy')).toMatchObject({ value: '일부 공개', sub: '유튜브' })
  expect(check()).toMatchObject({ state: 'ok' })
  expect(alert('privacy')).toBeUndefined()

  // 스튜디오에서 바꾼 것은 [다시 준비]가 되돌리지 않으므로 그렇게 말하지 않는다
  yt.studio.share(made()[0].id, 'public')
  await broadcast.air.recheck()
  expect(check()?.text).toBe(
    '설정은 일부 공개, 유튜브는 공개입니다. 맞지 않으면 스튜디오에서 바꿔 주세요.',
  )
})

test('송출 중에 설교 제목을 바꾸면 앞의 설교 제목만 바뀌고, 부제·설명·분류·시각은 그대로다', async () => {
  await ready()
  expect(action('title').blocked).toContain('송출 중일 때만')
  expect(action('title').auto).toBe(false)
  expect(await press('start')).toMatchObject({ ok: true })
  await soon(() => expect(life()).toEqual(['live']))
  const [b] = made()
  const was = '가상 설교｜2026.12.27 주일2부예배 - 사람이 붙인 부제'
  Object.assign(b.snippet, { title: was, description: '사람이 적은 설명', categoryId: '29' })
  const { title: _, ...rest } = structuredClone(b.snippet)
  // 빠진 칸을 지우던 예전 문서의 동작이어도 남아야 한다
  yt.updateClears = true
  const next = '고친 설교｜2026.12.27 주일2부예배 - 사람이 붙인 부제'
  // 화면이 옛 제목을 보고 눌렀으면 사람이 붙인 부제를 지우지 않는다
  const old = {
    sermon: '고친 설교',
    title: '고친 설교｜2026.12.27 주일2부예배',
    was: today().broadcast!.title,
  }
  expect(await press('title', old)).toMatchObject({
    ok: false,
    text: expect.stringContaining('그사이'),
  })
  expect(today().broadcast!.title).toBe(was)
  expect(await press('title', { sermon: '고친 설교', passage: '가상복음 2:1' })).toMatchObject({
    ok: true,
    text: expect.stringContaining(`「${next}」`),
  })
  expect(b.snippet).toEqual({ ...rest, title: next })
  expect(b.status).toMatchObject({ lifeCycleStatus: 'live', privacyStatus: 'public' })
  expect(today()).toMatchObject({
    sermon: '고친 설교',
    passage: '가상복음 2:1',
    broadcast: { title: next },
  })
  expect(journal.at(-1)).toMatchObject({ text: expect.stringContaining(`앞의 제목: 「${was}」`) })
  // 또 눌러도 더 쓰지 않는다
  const writes = yt.writes.length
  expect(await press('title', { sermon: '고친 설교' })).toMatchObject({ ok: true, already: true })
  expect(yt.writes).toHaveLength(writes)

  // 방송으로 고치는 것을 유튜브가 거절하면 영상으로 고친다. 꼬리표까지 남는다
  Object.assign(b.snippet, { tags: ['가상'] })
  yt.failNext('liveBroadcasts.update', { status: 403, reason: 'MODIFICATION_NOT_ALLOWED' })
  expect(await press('title', { sermon: '또 고친 설교' })).toMatchObject({ ok: true })
  // 음성 언어를 빠뜨리면 유튜브가 영어로 바꾼다
  expect(b.snippet).toEqual({
    ...{ ...rest, tags: ['가상'], title: next.replace('고친', '또 고친') },
    defaultAudioLanguage: 'ko',
  })

  // 스튜디오에서 통째로 바꿨으면 사람이 전체를 적게 한다
  b.snippet.title = '성탄 특별 방송'
  expect(await press('title', { sermon: '셋째 설교' })).toMatchObject({
    ok: false,
    text: expect.stringContaining('제목 전체를 고쳐'),
  })
  const whole = { sermon: '셋째 설교', title: '셋째 설교 성탄 방송', was: '성탄 특별 방송' }
  expect(await press('title', whole)).toMatchObject({ ok: true })
  expect(b.snippet.title).toBe('셋째 설교 성탄 방송')
  expect(await press('title', { ...whole, title: '<b>', was: '' })).toMatchObject({ ok: false })
  // 됐는지 모르면 다른 길로 또 쓰지 않는다
  yt.failNext('liveBroadcasts.update', 'drop')
  const before = yt.writes.filter((w) => w.op === 'videos.update').length
  expect(await press('title', { sermon: '넷째', title: '넷째 방송' })).toMatchObject({ ok: false })
  expect(yt.writes.filter((w) => w.op === 'videos.update')).toHaveLength(before)
})

test('설교 제목은 낱말째로 맨 앞에 있을 때만 바꾼다', () => {
  expect(swapSermon('빛과 소금｜12.27', '빛', '소금')).toBe('')
  expect(swapSermon('빛｜12.27', '빛', '빛 되신 주')).toBe('빛 되신 주｜12.27')
  expect(swapSermon('빛 되신 주｜12.27', '빛', '빛 되신 주')).toBe('빛 되신 주｜12.27')
  expect(swapSermon('빛 되신 주｜12.27', '빛 되신 주', '빛')).toBe('빛｜12.27')
  expect(swapSermon('빛｜12.27', '', '소금')).toBe('')
  expect(swapSermon('빛｜12.27'.normalize('NFD'), '빛', '소금')).toBe('소금｜12.27')
})

test('일부 공개로 알고 눌렀는데 공개로 바뀌어 있어도 시작하지 않는다', async () => {
  await ready({ privacy: 'unlisted' })
  yt.studio.share(made()[0].id, 'public')
  expect(await press('start')).toMatchObject({
    ok: false,
    text: expect.stringContaining('일부 공개에서 공개(으)로 바뀌어'),
  })
  expect(count('StartStream')).toBe(0)
})

test('저장하지 못해도 방송은 끝까지 끝낸다', async () => {
  await live()
  const { putRun } = db
  db.putRun = () => {
    throw new Error('디스크가 가득 참')
  }
  expect(await press('end')).toMatchObject({ ok: true })
  db.putRun = putRun
  expect(obs.streaming).toBe(false)
  expect(life()).toEqual(['complete'])
})

test('PC 시계가 뒤로 맞춰져도 유튜브를 계속 읽는다', async () => {
  await live()
  yt.viewers = 77
  // 가상 유튜브도 같은 시계를 써서, 방송이 앞날에 만들어진 것이 되지 않게 함께 옮긴다
  made()[0].snippet.publishedAt = new Date(now() - 120 * MIN).toISOString()
  await pass(-60 * MIN)
  await pass(15_000)
  expect(metric('viewers')).toMatchObject({ value: '77명' })
})

test('준비를 고치는 사이에 다른 키로 송출이 시작되면 고쳤다고 하지 않는다', async () => {
  await ready()
  otherKey()
  const before = made()[0].snippet.title
  yt.scenario = 'slow'
  yt.slowMs = 100
  const again = press('prepare', { sermon: '고친 설교' })
  obs.startStream()
  await soon(() => expect(broadcast.air.onAir()).toBe(true))
  expect(await again).toMatchObject({
    ok: false,
    text: expect.stringContaining('고치지 않았습니다'),
  })
  yt.scenario = 'normal'
  expect(made()[0].snippet.title).toBe(before)
})

test('토요일 밤 시험이 자정을 넘겨도, 예배 뒤에 켠 시험도 시작한 때부터 재서 켜 둔 것을 알린다', async () => {
  await goTo('2026-12-26T20:00')
  await ready({ privacy: 'private' })
  expect(await press('start')).toMatchObject({ ok: true })
  await soon(() => expect(life()).toEqual(['live']))
  await goTo('2026-12-26T23:59')
  expect(alert('too-long')).toBeDefined()
  await goTo('2026-12-27T00:01')
  expect(alert('too-long')).toBeDefined()
  expect(next()).toEqual(['end'])
  expect(await press('end')).toMatchObject({ ok: true })

  await goTo('2026-12-27T15:00')
  expect(await press('prepare', { sermon: '오후 시험' })).toMatchObject({ ok: true })
  expect(await press('start')).toMatchObject({ ok: true })
  // 켜지기 전에 시계를 돌리면 가상 유튜브가 돌린 뒤의 시각을 시작 시각으로 적는다
  await soon(() => expect(life()).toContain('live'))
  await pass(MIN)
  expect(alert('too-long')).toBeUndefined()
  expect(next()).not.toContain('end')
  await goTo('2026-12-27T17:30')
  expect(alert('too-long')).toBeDefined()
})

test('유튜브와 이어지지 않아 어느 키인지 모르면, 사람이 시작하는 송출은 멈추지 않는다', async () => {
  otherKey()
  broadcast.youtube.disconnect()
  obs.startMs = 500
  const person = new OBSWebSocket()
  await person.connect(obs.url, PW)
  await person.call('StartStream')
  await soon(() => expect(action('end').blocked).toBeFalsy())
  expect(await press('end')).toMatchObject({
    ok: false,
    text: expect.stringContaining('확인하지 못해'),
  })
  expect(obs.streaming).toBe(true)
  expect(count('StopStream')).toBe(0)
  await person.disconnect()
})

test('다른 키로 송출하던 OBS 가 닫히면, 사람이 끝난 것으로 정해 준비를 이어 갈 수 있다', async () => {
  otherKey()
  obs.startStream()
  await soon(() => expect(action('start').blocked).toContain('다른'))
  expect(action('end').blocked).toBeTruthy()
  await obs.kill()
  await soon(() => expect(status().headline).toBe('OBS 연결 끊김'))
  expect(broadcast.air.onAir()).toBe(true)
  expect(action('end')).toMatchObject({ confirm: expect.stringContaining('끝난 것으로') })
  expect(await press('end')).toMatchObject({ ok: true })
  expect(broadcast.air.onAir()).toBe(false)
  expect(action('end').blocked).toBeTruthy()
  expect(count('StopStream')).toBe(0)
})

test('아침에 잘못 켜졌다가 다시 이어 예배까지 한 방송은 마친 것으로 본다', async () => {
  await goTo('2026-12-27T09:00')
  await ready()
  obs.startStream()
  await soon(() => expect(life()).toEqual(['live']))
  await goTo('2026-12-27T10:00')
  obs.stopStream()
  await soon(() => expect(alert('stopped')).toBeDefined())
  await goTo('2026-12-27T11:20')
  expect(await press('start')).toMatchObject({ ok: true })
  await pass(5000)
  expect(await press('worship')).toMatchObject({ ok: true })
  await goTo('2026-12-27T12:50')
  expect(await press('end')).toMatchObject({ ok: true })
  await pass(1000)
  expect(next()).toEqual([])
})

test('아침에 본 화면까지 나갔던 방송도, 다시 이어 예배를 하면 마친 것으로 본다', async () => {
  await goTo('2026-12-27T09:00')
  await ready()
  obs.setScene('본 화면')
  obs.startStream()
  await soon(() => expect(life()).toEqual(['live']))
  await pass(1000)
  const early = broadcast.prepare.current().mainAt
  expect(early).toBeGreaterThan(0)
  await goTo('2026-12-27T09:10')
  expect(broadcast.prepare.current().mainAt).toBe(early)
  obs.stopStream()
  await soon(() => expect(alert('stopped')).toBeDefined())
  await goTo('2026-12-27T11:20')
  // 보던 화면이 본 화면이라 거기서부터 잇는다
  expect(await press('start')).toMatchObject({ ok: true })
  await pass(5000)
  await goTo('2026-12-27T12:50')
  expect(await press('end')).toMatchObject({ ok: true })
  await pass(1000)
  expect(next()).toEqual([])
  expect(status().alerts).toEqual([])
})

test('아침에 다른 예배로 나간 설교는 다시 이은 예배에 남지 않고, 그 아침에 끊겼다 이으면 이어진다', async () => {
  for (const ended of [false, true]) {
    const day = ended ? '2027-01-03' : '2026-12-27'
    const { air, prepare } = broadcast
    await goTo(`${day}T09:00`)
    await ready()
    obs.setScene('본 화면')
    obs.startStream()
    await soon(() => expect(prepare.current().state).toBe('live'))
    await pass(1000)
    expect(await press('sermon')).toMatchObject({ ok: true })
    const drop = async (time: string) => {
      obs.stopStream()
      await soon(() => expect(alert('stopped')).toBeDefined())
      await goTo(`${day}T${time}`)
      expect(await press('start')).toMatchObject({ ok: true })
      await pass(1000)
    }
    await drop('09:20')
    expect(air.shooting()).toBe(true)
    if (ended) await press('sermonEnd')
    await drop('11:20')
    expect(prepare.current()).toMatchObject({ sermonAt: 0, sermonEnd: 0 })
    expect(air.shooting()).toBe(false)
    expect(next()).toEqual(['sermon'])
    await goTo(`${day}T12:50`)
    expect(await press('end')).toMatchObject({ ok: true })
  }
})

test('끊겼다 이을 때 앞 예배의 설교만 지우고, 하던 설교는 지우지 않는다', async () => {
  const { air, prepare } = broadcast
  const sermon = () => press('sermon')
  const drop = async (time: string) => {
    obs.stopStream()
    await soon(() => expect(alert('stopped')).toBeDefined())
    await goTo(`2026-12-27T${time}`)
    expect(await press('start')).toMatchObject({ ok: true })
    await pass(1000)
  }
  await goTo('2026-12-27T09:00')
  await ready()
  obs.setScene('본 화면')
  obs.startStream()
  await soon(() => expect(prepare.current().state).toBe('live'))
  await goTo('2026-12-27T09:20')
  await sermon()
  // 예배 2시간 전(09:30)을 걸쳐 이어도 그 아침의 설교다
  await drop('09:31')
  expect(air.shooting()).toBe(true)
  await press('sermonEnd')
  await goTo('2026-12-27T09:40')
  await sermon()
  await drop('11:20')
  expect(air.shooting()).toBe(false)
  expect(next()).toEqual(['sermon'])
  // 예배 시각보다 조금 일찍 눌러도, 끊긴 적이 없으면 남는다
  await goTo('2026-12-27T11:25')
  await sermon()
  await pass(1000)
  expect(air.shooting()).toBe(true)
  // 끝내지 않은 채 예배 시각을 넘겨 다시 누르면 이 예배의 설교가 되고, 끊겼다 이어도 이어진다
  await goTo('2026-12-27T12:00')
  expect(await sermon()).toMatchObject({ text: expect.stringContaining('설교를 시작했습니다') })
  expect(await sermon()).toMatchObject({ already: true })
  await drop('12:10')
  expect(air.shooting()).toBe(true)
})

test('자정 예배를 전날 밤에 켜도 예배 한가운데에 [방송 종료]를 권하지 않는다', async () => {
  await goTo('2026-12-31T23:20')
  await ready({ privacy: 'public', weekday: 5, start: '00:00', end: '01:00' })
  obs.startStream()
  await soon(() => expect(today().state).toBe('live'))
  await soon(() => expect(life()).toEqual(['live']))
  await goTo('2027-01-01T00:21')
  expect(next()).not.toContain('end')
  expect(alert('too-long')).toBeUndefined()
  await goTo('2027-01-01T01:31')
  expect(alert('too-long')).toBeDefined()
})

test('PC 시계가 며칠 늦은 채 적은 시작 시각은 유튜브의 것으로 바로잡는다', async () => {
  await ready()
  hub.close()
  obs.startStream()
  await soon(() => expect(life()).toEqual(['live']))
  yt.scenario = 'slow'
  yt.slowMs = 400
  open({ now: () => now() - 4 * 1440 * MIN })
  await soon(() => expect(today().state).toBe('live'))
  yt.scenario = 'normal'
  await soon(() => expect(broadcast.youtube.view().state).toBe('ok'))
  await goTo('2026-12-27T11:40')
  expect(today().startedAt).toBeGreaterThan(at('2026-12-27T11:00'))
  expect(next()).not.toContain('end')
  expect(alert('too-long')).toBeUndefined()
})

test('재생목록에서 멈춘 회차를 다시 준비하는 사이에 이 방송이 시작되면 나머지 단계를 이어 한다', async () => {
  set({ privacy: 'public' })
  yt.failNext('playlistItems.insert', { status: 500, reason: 'backendError' })
  const { size } = yt.items
  expect(await press('prepare', { sermon: '가상 설교' })).toMatchObject({ ok: false })
  yt.scenario = 'slow'
  yt.slowMs = 100
  const again = press('prepare', { sermon: '가상 설교' })
  obs.startStream()
  await soon(() => expect(today().state).toBe('live'))
  await again
  yt.scenario = 'normal'
  expect(yt.items.size).toBe(size + 1)
})

test('전날 켜진 채 남은 방송으로 예배를 해도 [방송 종료]를 권하지 않고, 끊기면 다시 이을 수 있다', async () => {
  await goTo('2026-12-26T20:00')
  await ready()
  hub.close()
  obs.startStream()
  await soon(() => expect(life()).toEqual(['live']))
  obs.stopStream()
  await soon(() => expect(obs.streaming).toBe(false))
  shift = at('2026-12-27T11:20') - Date.now()
  open()
  await linked()
  await soon(() => expect(broadcast.youtube.view().state).toBe('ok'))
  expect(await press('start')).toMatchObject({ ok: true })
  await pass(15_000)
  await pass(15_000)
  expect(next()).toEqual(['worship'])
  expect(alert('too-long')).toBeUndefined()
  obs.stopStream()
  await soon(() => expect(alert('stopped')).toBeDefined())
  expect(next()).toEqual(['start'])
  expect(await press('start')).toMatchObject({ ok: true })
})

test('일찍 켜서 본 화면을 확인하고 이어서 예배한 방송도 마친 것으로 본다', async () => {
  await goTo('2026-12-27T09:15')
  await live()
  expect(await press('worship')).toMatchObject({ ok: true })
  await pass(1000)
  expect(await press('waiting')).toMatchObject({ ok: true })
  await goTo('2026-12-27T11:28')
  expect(await press('worship')).toMatchObject({ ok: true })
  await goTo('2026-12-27T12:45')
  expect(await press('end')).toMatchObject({ ok: true })
  await pass(1000)
  expect(next()).toEqual([])
  expect(alert('not-ready')).toBeUndefined()
})

test('유튜브가 답하지 않으면 제목을 바꿨다고 하지 않고, 늦게라도 되면 진짜 결과를 알린다', async () => {
  await live()
  restart({
    replyMs: 100,
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url), askMs: 400 },
  })
  await linked()
  await soon(() => expect(action('title').blocked).toBeUndefined())
  yt.scenario = 'slow'
  yt.slowMs = 150
  expect(await press('title', { sermon: '고친 설교' })).toMatchObject({
    ok: true,
    text: expect.stringContaining('바꿨습니다'),
  })
  yt.slowMs = 1000
  expect(await press('title', { sermon: '또 고친 설교' })).toMatchObject({ ok: false })
  expect(journal.at(-1)).toMatchObject({ ok: false })
  expect(today().sermon).toBe('고친 설교')
  yt.scenario = 'normal'
})

test('비공개 시험을 마친 뒤에는 새로 준비할 방송의 공개 범위를 보인다', async () => {
  await goTo('2026-12-27T09:00')
  await ready({ privacy: 'private' })
  expect(await press('start')).toMatchObject({ ok: true })
  await soon(() => expect(life()).toEqual(['live']))
  await pass(5000)
  expect(await press('end')).toMatchObject({ ok: true })
  await pass(2 * MIN)
  set({ privacy: 'public' })
  expect(next()).toEqual(['prepare'])
  expect(metric('privacy')).toMatchObject({ value: '공개', sub: '설정' })
  expect(privacyOf(today())).toBe('public')
  expect(action('prepare').confirm).toContain('공개 범위: 공개')
  await ready({})
  expect(metric('privacy')).toMatchObject({ value: '공개', sub: '유튜브' })
})

test('설교를 시작한 뒤에 올린 썸네일은 예배 후 할 일에 표시하고, 그 전에 올린 임시 그림은 표시하지 않는다', async () => {
  const picture = (n: number) =>
    `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, n]).toString('base64')}`
  await live()
  broadcast.prepare.putPicture(picture(1))
  expect(await press('thumbnail')).toMatchObject({ ok: true })
  expect(broadcast.prepare.current().did).toEqual([])
  expect(await press('worship')).toMatchObject({ ok: true })
  expect(await press('sermon')).toMatchObject({ ok: true })
  broadcast.prepare.putPicture(picture(2))
  expect(await press('thumbnail')).toMatchObject({ ok: true })
  expect(broadcast.prepare.current().did).toEqual(['thumbnail'])
})

test('예배가 고른 소리 입력의 막대를 보이고, 공통 입력이 조용해도 소리 없음을 알리지 않는다', async () => {
  const pick = (name: string) => ({ name, uuid: '' })
  settings.saveObs({ ...settings.obs(), audioInput: pick('송출 소리') })
  set({ audioInput: pick('데스크톱 소리') })
  obs.scenario = 'silent'
  await live()
  await press('worship')
  const loud = () => soon(() => expect(metric('sound')?.bar).toBeGreaterThan(0.3))
  await loud()
  expect(metric('sound')?.sub).toBe('데스크톱 소리')
  status()
  shift += MIN + 1000
  await loud()
  expect(alert('silence')).toBeUndefined()
  // 고르지 않으면 공통 입력을 본다
  set({ audioInput: null })
  status()
  shift += MIN + 1000
  await soon(() => expect(alert('silence')).toBeDefined())
})

test('방송 평균 음량: 본 화면이 나갈 때 한 번만 새로 시작하고, 본 화면의 것만 회차에 남는다', async () => {
  const resets = () => obs.dock.asked.filter((a) => a === 'reset').length
  const average = () => broadcast.prepare.current().loud?.average
  // 대기 화면의 음악
  obs.dock.average = -30
  await live()
  await soon(() => expect(metric('lufs-short')?.value).toContain('LUFS'))
  expect(metric('lufs')).toMatchObject({ value: '–' })
  expect(resets()).toBe(0)

  await press('worship')
  await soon(() => expect(resets()).toBe(1))
  obs.dock.average = -16.44
  await soon(() => expect(metric('lufs')).toMatchObject({ value: '-16.4 LUFS' }))

  // 껐다 켜거나 끊겼다 붙어도 다시 지우지 않는다
  restart()
  await linked()
  obs.dock.average = -16.8
  await soon(() => expect(average()).toBe(-16.8))
  expect(resets()).toBe(1)

  // 마치기 전에 띄운 대기 화면의 음악은 섞이지 않는다
  await press('waiting')
  await soon(() => expect(metric('scene')).toMatchObject({ sub: '대기 화면' }))
  obs.dock.average = -25
  const asked = obs.dock.asked.length
  await soon(() => expect(obs.dock.asked.length).toBeGreaterThan(asked + 1))
  expect(metric('lufs')).toMatchObject({ value: '-16.8 LUFS' })
  await goTo('2026-12-27T12:40')
  // 끝내지 않은 채 멈추고 원래 키로 다른 방송을 내보내면, 앞 예배의 평균을 지금 것처럼 보이지 않는다
  obs.stopStream()
  await soon(() => expect(status().headline).toBe('송출이 멈춤'))
  await broadcast.streamKey.restore()
  obs.startStream()
  await soon(() => expect(metric('lufs-short')?.value).toContain('LUFS'))
  expect(metric('lufs')).toBeUndefined()
  await press('end')
  expect(broadcast.prepare.all()[0]).toMatchObject({ state: 'done', loud: { average: -16.8 } })
  expect(resets()).toBe(1)
  expect(obs.dock.asked).not.toContain('pause')
  // 마친 뒤에도 같다
  expect(obs.streaming).toBe(true)
  expect(metric('lufs-short')).toBeDefined()
  expect(metric('lufs')).toBeUndefined()
  // 음량은 실제로 1초마다 읽는다
}, 20_000)
