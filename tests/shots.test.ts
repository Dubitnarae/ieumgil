// 설교 캡처부터 썸네일 올리기까지를 가상 OBS·유튜브·ProPresenter 에 붙여 Phase 4 완료 기준을 확인한다.
// 1초마다 하는 일(tick)은 시험이 직접 부르고, 시간은 시계(shift)를 돌린다.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { createSubtitle } from '../apps/desktop/src/modules/subtitle.ts'
import { startServer, SUPPORT_CAN } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Me, ShotView } from '../packages/shared/api.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import {
  startFakeProPresenter,
  type FakeProPresenter,
} from '../tools/fake-propresenter/propresenter.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { FAKE_SECRET, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const at = (korean: string) => Date.parse(`${korean}:00+09:00`)
const DAY = 86_400_000
const BOX = { x: 0.25, y: 0, w: 0.5, h: 1 }
const JPG = `data:image/jpeg;base64,${Buffer.from('ffd8ffe000104a464946', 'hex').toString('base64')}`

let shift = 0
const now = () => Date.now() + shift
let obs: FakeObs
let yt: FakeYoutube
let pp: FakeProPresenter
let db: Db
let settings: Settings
let folder: string
let pictures: ReturnType<typeof fakePictures>
let subtitle: ReturnType<typeof createSubtitle>
let broadcast: ReturnType<typeof createBroadcast>
let server: Awaited<ReturnType<typeof startServer>>
let screen: Awaited<ReturnType<typeof joinServer>>

const soon = (look: () => void) => vi.waitFor(look, { timeout: 3000, interval: 10 })
async function open(more: Partial<Parameters<typeof createBroadcast>[0]> = {}) {
  broadcast = createBroadcast({
    ...{ db, settings, folder, now, ...pictures, subtitle: subtitle.showing },
    free: () => 8e9,
    ...{ retry: () => 50, waitMs: 1500, readMs: 1500, retryMs: [0, 20, 40], tickMs: 3_600_000 },
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
    ...more,
  })
  server = await startServer({
    ...{ db, settings, broadcast, modules: [broadcast, subtitle], uiDir: folder, port: 0 },
  })
  screen = await joinServer(server.url)
}
beforeEach(async () => {
  shift = at('2026-12-27T11:20') - Date.now()
  obs = await startFakeObs()
  yt = await startFakeYoutube({ now })
  pp = await startFakeProPresenter()
  Object.assign(obs, { startMs: 60, stopMs: 40 })
  yt.liveMs = 60
  joinFakes(obs, yt)
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  const [waitingScene, mainScene] = ['대기 화면', '본 화면'].map((name) => ({ name, uuid: '' }))
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, waitingScene, mainScene })
  settings.saveSubtitle({ host: '127.0.0.1', port: pp.port })
  folder = join(mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')), 'thumbnails')
  pictures = fakePictures()
  subtitle = createSubtitle({ settings, everyMs: 50 })
  await open()
  broadcast.youtube.saveKey(KEY)
  await broadcast.youtube.login()
  broadcast.youtube.confirm(broadcast.youtube.view().found!.id)
  await broadcast.streamKey.make(false)
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await broadcast.streamKey.put()
  await soon(() => expect(subtitle.status().headline).toBe('자막 없음'))
})
afterEach(async () => {
  screen.ws.close()
  server.close()
  await Promise.all([obs.close(), yt.close(), pp.close()])
  db.close()
  expect(yt.writes.filter((w) => w.by === 'person')).toEqual([])
})

const press = async (id: string, params = {}) =>
  (await screen.call('run', 'broadcast', id, params, true)).value
const action = (id: string) => broadcast.status().actions.find((a) => a.id === id)!
const next = () => broadcast.status().actions.find((a) => a.next)?.id
const list = async (): Promise<ShotView[]> => (await screen.call('shots')).value
const files = (day = '2026-12-27') => {
  const at = join(pictures.shotFolder, day)
  return existsSync(at) ? readdirSync(at) : []
}
async function pass(ms: number) {
  shift += ms
  await broadcast.shots.tick()
}
/** 예배를 시작해 본 화면이 나가는 데까지 */
async function worship() {
  expect(await press('prepare', { sermon: '가상 설교' })).toMatchObject({ ok: true })
  expect(await press('start')).toMatchObject({ ok: true })
  expect(await press('worship')).toMatchObject({ ok: true })
  await soon(() => expect(broadcast.air.onMain()).toBe(true))
}

test('설교 시작부터 끝까지 30초마다 저장하고, 고르고 오려서 유튜브에 올린다', async () => {
  expect(action('sermon').blocked).toBe('송출 중이 아닙니다.')
  await worship()
  expect(action('sermonEnd').blocked).toContain('[설교 시작]을 누른 뒤')
  await soon(() => expect(next()).toBe('sermon'))
  await pass(0)
  expect(files()).toEqual([])

  expect(await press('sermon')).toMatchObject({ ok: true })
  expect(await press('sermon')).toMatchObject({ ok: true, already: true })
  expect(next()).toBe('sermonEnd')
  pp.slide = true
  await pass(1000)
  await pass(10_000)
  expect(files()).toHaveLength(1)
  pp.slide = false
  await pass(20_000)
  await pp.kill()
  await soon(() => expect(subtitle.status().level).toBe('off'))
  await pass(30_000)
  expect(files()).toHaveLength(3)
  expect(broadcast.status().metrics.find((m) => m.id === 'shots')).toMatchObject({
    value: '3장',
    sub: '30초마다 저장하는 중 · 자막 없는 것 1장',
  })
  // 자막이 없던 것, 모르는 것, 있던 것 차례
  expect((await list()).map((s) => s.subtitle)).toEqual([false, null, true])

  // OBS 가 잘 내보내고 있으면 방송 중에도 오린다
  const [best] = await list()
  expect((await screen.call('cutOut', best.id, BOX, 'isnet')).value).toMatch(/^data:image\/png/)
  expect(await press('sermonEnd')).toMatchObject({ ok: true })
  expect(await press('sermonEnd')).toMatchObject({ ok: true, already: true })
  expect(next()).toBeUndefined()
  await pass(60_000)
  expect(files()).toHaveLength(3)
  expect(await press('end')).toMatchObject({ ok: true })

  expect((await screen.call('shotImage', best.id, true)).value).toMatch(/^data:image\/jpeg;base64,/)
  expect((await screen.call('shotImage', best.id, false)).value.length).toBeGreaterThan(1000)
  const person = (await screen.call('cutOut', best.id, BOX, 'isnet')).value
  expect(person).toMatch(/^data:image\/png;base64,/)
  expect((await screen.call('setThumbnail', JPG, best.id)).error).toBeUndefined()
  expect(await press('thumbnail')).toEqual({ ok: true, text: '썸네일을 올렸습니다.' })
  expect([...yt.thumbnails.values()]).toHaveLength(1)
  expect((await list()).map((s) => s.used)).toEqual([true, false, false])
  expect((await screen.call('lastPerson')).value).toBe(person)
})

test('대기 화면이면 저장하지 않고, 이음길을 껐다 켜도 이어서 저장한다', async () => {
  await worship()
  await press('sermon')
  await pass(1000)
  await press('waiting')
  await soon(() => expect(broadcast.air.onMain()).toBe(false))
  await pass(31_000)
  expect(files()).toHaveLength(1)
  await press('sermonEnd')
  expect((await press('sermon')).text).toContain('지금은 본 화면이 아니라')
  expect(broadcast.status().metrics.find((m) => m.id === 'shots')?.sub).toContain('지금은 멈춤')
  await press('worship')
  screen.ws.close()
  server.close()
  subtitle = createSubtitle({ settings })
  await open()
  await soon(() => expect(broadcast.air.shooting()).toBe(true))
  await pass(1000)
  expect(files()).toHaveLength(2)
})

test('사진을 고르지 않고 만든 그림(사람 없이, 지난번 사람)도 유튜브에 올라간다', async () => {
  await press('prepare', { sermon: '가상 설교' })
  // 화면은 고른 사진이 없으면 undefined 를 보내고, JSON 을 거치며 null 이 된다
  expect((await screen.call('setThumbnail', JPG, undefined)).error).toBeUndefined()
  expect(await press('thumbnail')).toEqual({ ok: true, text: '썸네일을 올렸습니다.' })
  expect([...yt.thumbnails.values()]).toHaveLength(1)
})

test('배경을 지우는 중에 송출이 시작되면 1초마다 도는 일이 저절로 그만두게 한다', async () => {
  await worship()
  await press('sermon')
  await pass(1000)
  await press('end')
  const [{ id }] = await list()
  screen.ws.close()
  server.close()
  subtitle = createSubtitle({ settings })
  let cutting = false
  await open({
    tickMs: 20,
    segment: (_, signal) =>
      new Promise((_done, fail) => {
        cutting = true
        signal.addEventListener('abort', () => fail(signal.reason))
      }),
  })
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  const job = screen.call('cutOut', id, BOX, 'isnet')
  await soon(() => expect(cutting).toBe(true))
  obs.startStream()
  expect((await job).error).toContain('방송이 시작되어')

  // 방송 중에 다시 눌렀다. OBS 가 화면을 놓치기 시작하면 그만두고, 송출은 그대로다
  cutting = false
  const again = screen.call('cutOut', id, BOX, 'isnet')
  await soon(() => expect(cutting).toBe(true))
  obs.dropRate = 1
  obs.scenario = 'drops'
  expect((await again).error).toContain('끊기기 시작해')
  expect(obs.streaming).toBe(true)
})

test('시험 때 누른 설교 시작이 진짜 예배까지 남지 않는다', async () => {
  await worship()
  await press('sermon')
  await press('end')
  expect(await press('prepare', { sermon: '가상 설교' })).toMatchObject({ ok: true })
  await press('start')
  await press('worship')
  await soon(() => expect(next()).toBe('sermon'))
  expect(broadcast.air.shooting()).toBe(false)
})

test('저장하지 못해도 방송은 그대로이고, 두 번 이어지면 알렸다가 되면 푼다', async () => {
  await worship()
  await press('sermon')
  const bad = () => broadcast.status().alerts.find((a) => a.id === 'shots-fail')
  // 폴더가 있어야 할 자리에 파일이 있다
  writeFileSync(pictures.shotFolder, '')
  await pass(1000)
  expect(bad()).toBeUndefined()
  await pass(31_000)
  expect(bad()).toMatchObject({ level: 'warn' })
  expect(obs.streaming).toBe(true)
  rmSync(pictures.shotFolder)
  await pass(31_000)
  expect(bad()).toBeUndefined()
  expect(files()).toHaveLength(1)
})

test('4주가 지나면 썸네일로 쓴 것과 사람이 넣은 파일만 남기고 지운다', async () => {
  await worship()
  await press('sermon')
  await pass(1000)
  await pass(31_000)
  await press('end')
  const [first] = await list()
  await screen.call('setThumbnail', JPG, first.id)
  writeFileSync(join(pictures.shotFolder, '2026-12-27', '내 사진.jpg'), '')
  await pass(27 * DAY)
  expect(files()).toHaveLength(3)
  await pass(2 * DAY)
  expect(files()).toHaveLength(2)
  expect(files()).toContain('내 사진.jpg')
  expect(db.shot(first.id)).toBeDefined()
})

test('보기 역할은 오리거나 바꾸지 못하고, 원격 지원에는 사진이 나가지 않는다', async () => {
  const viewer: Me = { name: '보기', role: 'viewer', local: false }
  expect(() => server.api.cutOut(viewer, 1, BOX, 'isnet')).toThrow('보기만')
  expect(() => server.api.loadCutter(viewer, 'isnet')).toThrow('보기만')
  for (const name of ['shots', 'shotImage', 'cutOut', 'loadCutter', 'lastPerson'])
    expect(SUPPORT_CAN.has(name)).toBe(false)
  expect((await screen.call('shotImage', '1 OR 1=1', true)).error).toContain('찾지 못했습니다')
  expect((await screen.call('setThumbnail', JPG, 999)).error).toContain('찾지 못했습니다')
})
