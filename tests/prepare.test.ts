// 방송 준비를 가상 유튜브에 붙여 Phase 2 완료 기준을 확인한다: 어디서 실패해도 다시 누르면 이어지고 방송은 하나만 생기며,
// 사람이 만든 것과 이미 송출한 것은 건드리지 않는다. 실제 구글과 OBS 로 나가지 않게 주소를 늘 넣어 준다.
// 시간이 지나야 되는 일은 시계(clock)를 돌린다. 가상 유튜브는 바른 시계를 쓰고, 이음길의 PC 시계만 off 만큼 틀리게 할 수 있다.
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { overall } from '../apps/desktop/src/hub/overall.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { SUNDAY2 } from '../apps/desktop/src/modules/broadcast/runs.ts'
import { fakeGoogle, GOOGLE } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Me, ServiceSettings } from '../packages/shared/api.ts'
import type { By } from '../packages/shared/module.ts'
import { startFakeObs } from '../tools/fake-obs/obs.ts'
import {
  startFakeYoutube,
  type Fail,
  type FakeYoutube,
  type Op,
} from '../tools/fake-youtube/youtube.ts'
import { FAKE_SECRET, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const MIN = 60_000
const DAY = 1440 * MIN
const at = (korean: string) => Date.parse(`${korean}:00+09:00`)
const SATURDAY = at('2026-12-26T10:00')
const TITLE = '가상 설교｜2026.12.27 주일2부예배'
const ADMIN: By = { name: '방송실 PC', role: 'admin', how: 'button' }
const PC: Me = { name: '방송실 PC', role: 'admin', local: true }
const image = (type: string, start: string, n: number) =>
  `data:image/${type};base64,${Buffer.from([...Buffer.from(start, 'hex'), n]).toString('base64')}`
const jpg = (n: number) => image('jpeg', 'ffd8ff', n)
const png = (n: number) => image('png', '89504e470d0a1a0a', n)

const clock = { t: 0, off: 0 }
let yt: FakeYoutube
let db: Db
let log: Log
let settings: Settings
let folder: string
let broadcast: ReturnType<typeof createBroadcast>
const closers: (() => unknown)[] = []

beforeEach(async () => {
  Object.assign(clock, { t: SATURDAY, off: 0 })
  yt = await startFakeYoutube({ now: () => clock.t })
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  // 아무도 없는 문. OBS 가 꺼져 있어도 방송 준비는 된다
  settings.saveObs({ ...OBS_DEFAULT, url: 'ws://127.0.0.1:9' })
  folder = join(mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')), 'thumbnails')
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  open()
})
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  broadcast.close()
  await yt.close()
  db.close()
  // 어떤 흐름에서도 사람이 만든 것에는 쓰지 않는다(절대 규칙 5). 재생목록에 더한 항목은 이음길이 만든 것이다
  expect(yt.writes.filter((w) => w.by === 'person')).toEqual([])
})

function open(more: Partial<Parameters<typeof createBroadcast>[0]> = {}) {
  broadcast = createBroadcast({
    ...fakePictures(),
    db,
    settings,
    folder,
    log,
    now: () => clock.t + clock.off,
    retry: () => 3_600_000,
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
    ...more,
  })
}
/** 이음길을 껐다 켠다. DB 와 그림 폴더는 그대로다 */
function restart(more?: Parameters<typeof open>[0]) {
  broadcast.close()
  open(more)
}
async function login() {
  const { youtube } = broadcast
  await youtube.login()
  youtube.confirm(youtube.view().found!.id)
}
/** 유튜브에 로그인하고 전용 키까지 만든 데서 시작한다 */
async function ready() {
  broadcast.youtube.saveKey(KEY)
  await login()
  await broadcast.streamKey.make(false)
}
const press = (sermon = '가상 설교', passage = '') =>
  broadcast.run('prepare', { sermon, passage }, ADMIN)
const act = (id: string, by = ADMIN) => broadcast.run(id, {}, by)
const today = () => broadcast.prepare.today()
const step = (id: string) => today().steps.find((s) => s.id === id)!
const action = (id: string) => broadcast.status().actions.find((a) => a.id === id)!
const set = (patch: Partial<ServiceSettings>) =>
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), ...patch })
const count = (op: Op) => yt.requests.filter((r) => r === op).length
const wrote = (op: Op) => yt.writes.filter((w) => w.op === op).length
/** 이음길이 유튜브에 만든 방송 */
const made = () => [...yt.broadcasts.values()].filter((b) => b.by === 'api')
/** 이음길이 만든 방송이 정확히 하나이고, 전용 키에 걸려 있고, 재생목록에 한 번만 들어 있는지 보고 그 방송을 준다 */
function one() {
  const [b, ...more] = made()
  expect(more).toEqual([])
  expect(b.contentDetails.boundStreamId).toBe(broadcast.streamKey.streamId())
  const items = [...yt.items.values()].filter((i) => i.by === 'api')
  expect(items.map((i) => i.snippet.resourceId.videoId)).toEqual([b.id])
  expect(yt.playlists.get(items[0].snippet.playlistId)?.snippet.title).toBe('2부주일예배')
  return b
}

test('방송 준비: 비공개 방송을 만들어 전용 키에 걸고, 재생목록에 넣고, 썸네일을 올리고, 시청 주소를 보인다', async () => {
  await ready()
  expect(today()).toMatchObject({ state: 'planned', sermon: '', broadcast: null, picture: '' })
  expect(broadcast.info.ui).toBeUndefined()
  set({ category: '29', description: '가상 설명', preacher: '김가상 목사' })
  broadcast.prepare.putPicture(jpg(1))
  expect(await press(' 가상 설교 ', ' 가상복음 1:1 ')).toEqual({
    ok: true,
    text: `방송을 준비했습니다: 「${TITLE}」. 비공개라 다른 사람은 볼 수 없습니다.`,
  })
  const b = one()
  expect(b).toMatchObject({
    snippet: {
      title: TITLE,
      description: '가상 설명',
      categoryId: '29',
      scheduledStartTime: '2026-12-27T02:30:00Z',
    },
    status: {
      privacyStatus: 'private',
      selfDeclaredMadeForKids: false,
      lifeCycleStatus: 'ready',
    },
    contentDetails: {
      enableAutoStart: true,
      enableAutoStop: false,
      monitorStream: { enableMonitorStream: false },
    },
  })
  // 이음길 창 안에 얹는 것은 이 방송의 채팅이다
  expect(GOOGLE.web).toBe('https://www.youtube.com')
  const chat = `${yt.url}/live_chat?is_popout=1&dark_theme=1&v=${b.id}`
  expect(broadcast.info.ui).toBe(chat)
  expect((await fetch(chat)).status).toBe(200)
  expect(yt.thumbnails.get(b.id)).toBe(4)
  expect(today()).toEqual({
    key: '2026-12-27 sunday2',
    day: '2026-12-27',
    service: '주일2부예배',
    start: '11:30',
    serviceId: 'sunday2',
    turns: [{ id: 'sunday2', name: '주일2부예배', day: '2026-12-27', start: '11:30' }],
    picked: false,
    privacy: 'private',
    state: 'ready',
    sermon: '가상 설교',
    passage: '가상복음 1:1',
    steps: ['key', 'clash', 'make', 'bind', 'playlist', 'thumbnail', 'address'].map((id) => ({
      id,
      state: 'done',
      text: expect.any(String),
    })),
    broadcast: {
      title: TITLE,
      url: `https://www.youtube.com/watch?v=${b.id}`,
      edit: `https://studio.youtube.com/video/${b.id}/edit`,
      privacy: 'private',
      readAt: clock.t,
    },
    startedAt: 0,
    endedAt: 0,
    peak: 0,
    card: { church: '', name: '주일예배', role: '', preacher: '김가상 목사' },
    picture: expect.stringMatching(/^[0-9a-f]{64}$/),
    uploaded: true,
  })
  const { metrics, alerts } = broadcast.status()
  expect(metrics[0]).toEqual({
    id: 'today',
    label: '오늘 방송',
    value: '준비됨',
    sub: '12/27 11:30 주일2부예배',
  })
  expect(alerts).toEqual([])
  // 다시 눌러도 이미 된 것은 하나도 다시 하지 않는다
  const writes = yt.writes.length
  expect(await press()).toMatchObject({ ok: true })
  expect(yt.writes).toHaveLength(writes)
  expect(step('make').text).toBe('이미 만들어 두었습니다')
  one()
})

const FAILS: Fail[] = ['error', 'drop', { status: 403, reason: 'quotaExceeded' }]
const ASKED: [op: Op, step: string, skip?: number][] = [
  ['token', 'key'],
  ['liveStreams.list', 'key'],
  ['liveBroadcasts.list', 'clash'],
  ['liveBroadcasts.list', 'clash', 1],
  ['liveBroadcasts.insert', 'make'],
  ['liveBroadcasts.bind', 'bind'],
  ['playlists.list', 'playlist'],
  ['playlistItems.list', 'playlist'],
  ['playlistItems.insert', 'playlist'],
  ['thumbnails.set', 'thumbnail'],
]
const CASES = ASKED.flatMap(([op, at, skip = 0]) =>
  FAILS.flatMap((how) => [false, true].map((off) => ({ op, at, skip, how, off }))),
)
test.each(CASES)(
  '$op($skip) 이(가) $how 로 실패해도 다시 누르면(껐다 켬: $off) 방송은 하나이고 재생목록에도 한 번만 들어간다',
  async ({ op, at, skip, how, off }) => {
    await ready()
    broadcast.prepare.putPicture(jpg(1))
    if (op === 'token') yt.expireTokens()
    yt.failNext(op, how, skip)
    const first = await press()
    expect(first).toMatchObject({ ok: false, text: expect.stringContaining('에서 멈췄습니다. ') })
    expect(today().state).toBe('stopped')
    expect(today().steps.find((s) => s.state === 'failed')?.id).toBe(at)
    // 구글이 로그인을 거절했으면 그 경고도 함께 있다
    expect(broadcast.status().alerts.at(-1)).toMatchObject({ id: 'prepare-failed', level: 'warn' })
    // 구글이 로그인을 거절한 것(4xx)으로 보이면 다시 로그인해야 한다
    if (op === 'token' && typeof how === 'object') await broadcast.youtube.login()
    clock.t += 31_000
    if (off) restart()
    expect(await press()).toMatchObject({ ok: true })
    expect(yt.thumbnails.has(one().id)).toBe(true)
    expect(today()).toMatchObject({ state: 'ready', uploaded: true })
    expect(broadcast.status().alerts).toEqual([])
  },
)

test.each([-10, 0, 10])(
  '만들기의 답이 사라지고 목록에 늦게 나와도, PC 시계가 %i분 틀려도 방송은 하나다',
  async (minutes) => {
    clock.off = minutes * MIN
    await ready()
    yt.lagMs = 10_000
    yt.failNext('liveBroadcasts.insert', 'drop')
    expect((await press()).ok).toBe(false)
    expect(made()).toHaveLength(1)
    // 목록에 아직 없다. 없는 줄 알고 또 만들면 둘이 된다
    clock.t += 5000
    restart()
    const early = await press()
    expect(early).toMatchObject({ ok: false, text: expect.stringContaining('30초 뒤에 다시') })
    expect(made()).toHaveLength(1)
    clock.t += 30_000
    // 그사이 제목을 고쳤어도 같은 방송을 찾아 고친다
    expect(await press('고친 설교')).toMatchObject({ ok: true })
    expect(step('make').text).toContain('이어받았습니다')
    expect(one().snippet.title).toBe('고친 설교｜2026.12.27 주일2부예배')
  },
)

test('답은 받았지만 목록에 아직 안 보이는 방송을 지워진 것으로 보고 또 만들지 않는다', async () => {
  await ready()
  yt.lagMs = 10_000
  yt.failNext('playlists.list', 'error')
  await press()
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('30초 뒤에') })
  expect(made()).toHaveLength(1)
  clock.t += 31_000
  expect(await press()).toMatchObject({ ok: true })
  one()
})

test('만들기가 확실히 안 됐으면 기다리지 않고 바로 다시 만들고, 모르면 30초 뒤에 새로 만든다', async () => {
  await ready()
  yt.failNext('liveBroadcasts.insert', { status: 400, reason: 'invalidCategoryId' })
  expect(await press()).toMatchObject({ text: expect.stringContaining('카테고리를 비우고') })
  expect(await press()).toMatchObject({ ok: true })
  one()
  yt.studio.turn(made()[0].id, 'complete')

  for (const how of ['error', { status: 409, reason: 'ALREADY_EXISTS' }] as const) {
    clock.t += 7 * DAY
    const before = made().length
    yt.failNext('liveBroadcasts.insert', how)
    expect((await press()).ok).toBe(false)
    expect(await press()).toMatchObject({ text: expect.stringContaining('30초 뒤에') })
    expect(made()).toHaveLength(before)
    clock.t += 31_000
    expect(await press()).toMatchObject({ ok: true })
    expect(made()).toHaveLength(before + 1)
    yt.studio.turn(made().at(-1)!.id, 'complete')
  }
})

test('사람이 같은 제목과 시각으로 미리 만들어 둔 방송은 이어받지 않는다', async () => {
  await ready()
  const theirs = yt.studio.add({ title: TITLE, at: at('2026-12-27T11:30') })
  clock.t += 5 * MIN
  yt.failNext('liveBroadcasts.insert', 'error')
  await press()
  clock.t += 31_000
  expect(await press()).toMatchObject({ ok: true })
  expect(one().id).not.toBe(theirs)
  expect(yt.broadcasts.get(theirs)?.contentDetails.boundStreamId).toBeUndefined()
})

test('답을 못 받은 뒤에 생긴 방송이라도 제목·시각·키·주인이 하나라도 다르면 이어받지 않는다', async () => {
  await ready()
  yt.failNext('liveBroadcasts.insert', 'error')
  await press()
  const start = at('2026-12-27T11:30')
  const theirKey = [...yt.streams.values()].find((s) => s.by === 'person')!.id
  const others = [
    yt.studio.add({ title: '다른 제목', at: start }),
    yt.studio.add({ title: TITLE, at: start + MIN }),
    yt.studio.add({ title: TITLE, at: start, stream: theirKey }),
    yt.studio.add({ title: TITLE, at: start }),
  ]
  // 마지막 것은 다른 회차의 방송으로 적혀 있다
  const other = { service: 'sunday2', day: '2026-12-20', state: 'done', data: '{}', at: 0 }
  db.putRun({ ...other, key: '2026-12-20 sunday2', broadcast_id: others[3] })
  restart()
  clock.t += 31_000
  expect(await press()).toMatchObject({ ok: true })
  expect(others).not.toContain(one().id)
})

test('이어받을 만한 방송이 둘이면 고르지 않고 멈춘다', async () => {
  await ready()
  yt.failNext('liveBroadcasts.insert', 'drop')
  await press()
  const theirs = yt.studio.add({ title: TITLE, at: at('2026-12-27T11:30') })
  yt.studio.details(theirs, { enableAutoStart: true, enableAutoStop: false })
  const writes = yt.writes.length
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('둘 이상') })
  clock.t += 31_000
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('둘 이상') })
  expect(yt.writes).toHaveLength(writes)
  yt.studio.remove(theirs)
  expect(await press()).toMatchObject({ ok: true })
  one()
})

test.each([false, true])(
  '준비한 뒤 제목과 시각을 고치면 같은 방송이 고쳐지고, 그사이 사람이 고친 설명은 그대로다(빠진 칸을 지우는 유튜브: %s)',
  async (clears) => {
    await ready()
    yt.updateClears = clears
    set({ category: '29', description: '가상 설명' })
    await press()
    const { id, snippet } = one()
    yt.studio.describe(id, '사람이 고친 설명 🙏')
    snippet.scheduledEndTime = '2026-12-27T04:00:00Z'
    set({ start: '11:00', description: '새 설명' })
    expect(await press('고친 설교')).toMatchObject({ ok: true })
    expect(one()).toMatchObject({
      id,
      snippet: {
        title: '고친 설교｜2026.12.27 주일2부예배',
        scheduledStartTime: '2026-12-27T02:00:00Z',
        description: '사람이 고친 설명 🙏',
        categoryId: '29',
        scheduledEndTime: '2026-12-27T04:00:00Z',
      },
      status: { privacyStatus: 'private' },
    })
    expect(today().broadcast?.title).toBe('고친 설교｜2026.12.27 주일2부예배')
    // 바뀐 것이 없으면 고치지 않는다
    await press('고친 설교')
    expect(wrote('liveBroadcasts.update')).toBe(1)
  },
)

test('송출을 시작한 뒤에는 제목·시각·공개 범위·키를 바꾸지 않고, 끝난 방송은 새로 만들지 않는다', async () => {
  await ready()
  await press()
  const { id } = one()
  yt.studio.turn(id, 'live')
  yt.studio.describe(id, '사람이 고친 설명')
  const before = structuredClone(yt.broadcasts.get(id))
  set({ start: '11:00', privacy: 'public' })
  await broadcast.streamKey.make(true)
  const writes = yt.writes.length
  expect(await press('다른 설교')).toEqual({
    ok: false,
    need: 'no',
    text: '송출을 시작한 방송이라 제목은 [라이브 제목 바꾸기]로 바꿔 주세요.',
  })
  expect(today()).toMatchObject({ state: 'live', broadcast: { title: TITLE } })
  expect(await press()).toMatchObject({ ok: true, already: true })
  // 시작한 뒤에도 썸네일은 바꿀 수 있다
  broadcast.prepare.putPicture(jpg(1))
  expect(await act('thumbnail')).toMatchObject({ ok: true })
  expect(yt.writes.slice(writes).map((w) => w.op)).toEqual(['thumbnails.set'])

  yt.studio.turn(id, 'complete')
  expect(await press('다른 설교')).toMatchObject({
    ok: false,
    text: expect.stringContaining('이미 끝났습니다'),
  })
  expect(today().state).toBe('done')
  expect(yt.writes).toHaveLength(writes + 1)
  const { snippet, ...rest } = yt.broadcasts.get(id)!
  expect({ ...rest.contentDetails, ...snippet, actualEndTime: undefined }).toEqual({
    ...before!.contentDetails,
    ...before!.snippet,
    actualEndTime: undefined,
  })
  expect(rest.status.privacyStatus).toBe('private')
  expect(made()).toHaveLength(1)
  // 끝난 것은 고장이 아니라서 경고하지 않는다
  expect(broadcast.status().alerts).toEqual([])
})

test('공개 범위: 설정을 바꾸고 다시 준비하면 바뀌고, 스튜디오에서 사람이 바꾼 것은 그대로 두고 보여 주기만 한다', async () => {
  await ready()
  await press()
  const b = one()
  set({ privacy: 'public' })
  expect(b.status.privacyStatus).toBe('private')
  expect(await press()).toEqual({ ok: true, text: `방송을 준비했습니다: 「${TITLE}」.` })
  expect(b.status.privacyStatus).toBe('public')
  expect(step('make').text).toContain('공개 범위를 「공개」로')
  yt.studio.share(b.id, 'unlisted')
  await press()
  expect(b.status.privacyStatus).toBe('unlisted')
  expect(today().broadcast?.privacy).toBe('unlisted')
  // 껐다 켜도 이음길이 넣은 값을 기억한다
  restart()
  await press()
  expect(b.status.privacyStatus).toBe('unlisted')
  expect(wrote('liveBroadcasts.update')).toBe(1)
})

test('같은 키에 사람의 방송이 걸려 있으면 아무것도 쓰지 않고 멈춰 무엇인지 알려 준다', async () => {
  await ready()
  yt.scenario = 'conflict'
  const writes = yt.writes.length
  const { text } = await press()
  expect(text).toContain('「같은 키의 다른 방송 확인」에서 멈췄습니다')
  expect(text).toContain('「사람이 만든 다른 방송」(12/29 10:00 예정, 사람이 만든 방송)')
  expect(text).toContain('[새 전용 키로 바꾸기]')
  const [theirs] = [...yt.broadcasts.values()].filter((b) => b.snippet.title.startsWith('사람이'))
  yt.studio.turn(theirs.id, 'live')
  expect((await press()).text).toContain('지금 방송 중')
  expect(yt.writes).toHaveLength(writes)
  // 준비를 마친 뒤에 걸린 것도 찾는다
  yt.scenario = 'normal'
  expect(await press()).toMatchObject({ ok: true })
  yt.scenario = 'conflict'
  expect((await press('고친 설교')).text).toContain('「사람이 만든 다른 방송」')
  expect(one().snippet.title).toBe(TITLE)
})

test('예약 방송이 너무 많아 다 읽지 못하면 같은 키의 방송이 없다고 하지 않는다', async () => {
  await ready()
  for (let n = 0; n < 501; n++) yt.studio.add({ title: `가상 예약 ${n}` })
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('너무 많아') })
  expect(made()).toEqual([])
})

test('재생목록이 없거나 같은 이름이 둘이면 멈추고, 재생목록을 만들지 않는다', async () => {
  await ready()
  const lists = [...yt.playlists.keys()]
  set({ playlist: '없는 재생목록' })
  expect(await press()).toMatchObject({
    ok: false,
    text: expect.stringContaining('재생목록 「없는 재생목록」을(를) 찾지 못했습니다'),
  })
  expect([...yt.playlists.keys()]).toEqual(lists)
  expect(broadcast.status().alerts[0].text).toBe(
    '방송 준비가 「재생목록에 넣기」에서 멈췄습니다. [다시 준비]를 눌러 주세요.',
  )
  const mine = yt.playlists.get(lists.at(-1)!)!
  yt.playlists.set('fake-list-같은-이름', { ...mine, id: 'fake-list-같은-이름' })
  set({ playlist: '2부주일예배' })
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('둘 이상') })
  yt.playlists.delete(mine.id)
  expect(await press()).toMatchObject({ ok: true })
  one()
  // 찾아 둔 재생목록을 사람이 지우고 새로 만들어도 이름으로 다시 찾는다
  yt.studio.turn(made()[0].id, 'complete')
  yt.playlists.delete('fake-list-같은-이름')
  yt.playlists.set(mine.id, mine)
  clock.t += 7 * DAY
  expect(await press()).toMatchObject({ ok: true })
  expect(wrote('playlistItems.insert')).toBe(2)
})

test('유튜브에서 지워진 방송은 새로 만들고, 읽지 못한 것을 지워진 것으로 보지 않는다', async () => {
  await ready()
  broadcast.prepare.putPicture(jpg(1))
  await press()
  const { id } = one()
  clock.t += MIN
  // 앞의 둘은 같은 키 확인, 세 번째가 이 방송 읽기다. 목록에서 봤으면 ID 로 못 찾아도 지워진 것이 아니다
  yt.failNext('liveBroadcasts.list', { status: 404, reason: 'liveBroadcastNotFound' }, 2)
  expect(await press()).toMatchObject({ ok: true })
  expect(one().id).toBe(id)
  yt.studio.remove(id)
  yt.items.clear()
  for (const how of ['error', 'drop'] as const) {
    yt.failNext('liveBroadcasts.list', how, 2)
    expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('잠깐 답하지') })
    expect(made()).toEqual([])
  }
  expect(await press()).toMatchObject({ ok: true })
  expect(step('make').text).toBe('유튜브에서 지워진 방송이라 새로 만들었습니다')
  expect(one().id).not.toBe(id)
  // 새 방송에는 같은 그림이라도 다시 올린다
  expect(yt.thumbnails.has(one().id)).toBe(true)
})

test('토요일에 비공개로 끝까지 시험했으면, 주일 아침에 한 번 더 확인하고 새 방송을 하나 더 만든다', async () => {
  await ready()
  broadcast.prepare.putPicture(jpg(1))
  await press('시험')
  const [test] = made()
  yt.studio.turn(test.id, 'live')
  yt.studio.turn(test.id, 'complete')
  clock.t = at('2026-12-27T10:00')
  // 이음길은 끝난 것을 모르고 있다가 유튜브에서 읽고 안다. 말없이 하나 더 만들지 않는다
  expect((await press()).text).toContain('한 번 더 누르면 새 방송을 하나 더')
  expect(made()).toHaveLength(1)
  expect(action('prepare')).toMatchObject({
    confirm: expect.stringContaining('새 방송을 하나 더 만듭니다'),
    next: true,
  })
  expect(await press()).toMatchObject({ ok: true })
  expect(today()).toMatchObject({ key: '2026-12-27 sunday2 2', state: 'ready', uploaded: true })
  expect(made().map((b) => b.snippet.title)).toEqual(['시험｜2026.12.27 주일2부예배', TITLE])
  expect(test.status.lifeCycleStatus).toBe('complete')
  // 껐다 켜도 나중 것이 지금 회차이고, 다시 눌러도 더 만들지 않는다
  restart()
  expect(today().key).toBe('2026-12-27 sunday2 2')
  expect(await press()).toMatchObject({ ok: true })
  expect(made()).toHaveLength(2)
})

test('지난 회차 정리: 이음길이 만들고 한 번도 송출하지 않은 것만 지우고, 무엇을 지웠는지 답한다', async () => {
  await ready()
  // 네 주를 지난다: 송출하지 않음 / 끝까지 송출함 / 켜진 채로 둠 / 사람이 스튜디오에서 지움
  const ids: string[] = []
  for (const end of ['none', 'complete', 'live', 'removed']) {
    // 앞 주 방송이 같은 키에 걸린 채 남아 있으므로 새 키로 준비한다
    await broadcast.streamKey.make(true)
    expect(await press(`가상 설교 ${end}`)).toMatchObject({ ok: true })
    const { id } = made().at(-1)!
    ids.push(id)
    if (end === 'removed') yt.studio.remove(id)
    else if (end !== 'none') yt.studio.turn(id, end as 'live')
    clock.t += 7 * DAY
  }
  // 이번 주 것은 아직 지난 것이 아니다
  await broadcast.streamKey.make(true)
  await press('이번 주')
  const thisWeek = made().at(-1)!.id
  const { confirm, blocked, auto } = action('cleanup')
  expect({ blocked, auto }).toEqual({ blocked: undefined, auto: false })
  expect(confirm).toContain('지난 예약 방송 4개를 유튜브에서 지웁니다')
  expect(confirm).toContain('· 「가상 설교 none｜2026.12.27 주일2부예배」')
  expect(confirm).not.toContain('이번 주')

  const { text, ok } = await act('cleanup')
  expect(ok).toBe(true)
  expect(text).toContain(
    '지난 방송 1개를 지웠습니다: 「가상 설교 none｜2026.12.27 주일2부예배」(12/27)',
  )
  expect(text).toContain('송출한 방송 2개는 그대로 두었습니다')
  expect(yt.writes.filter((w) => w.op === 'liveBroadcasts.delete').map((w) => w.id)).toEqual([
    ids[0],
  ])
  expect([ids[1], ids[2], thisWeek].every((id) => yt.broadcasts.has(id))).toBe(true)
  // 송출한 것과 지운 것은 다음부터 묻지 않는다. 껐다 켜도 그렇다
  restart()
  expect(action('cleanup').blocked).toBe('지울 지난 방송이 없습니다.')
  expect(await act('cleanup')).toMatchObject({ ok: false, text: '지울 지난 방송이 없습니다.' })
})

test('지난 회차 정리: 지우다 실패하면 거기까지 한 것을 답하고, 다시 누르면 나머지를 지운다', async () => {
  await ready()
  for (const n of [1, 2]) {
    await broadcast.streamKey.make(true)
    await press(`가상 설교 ${n}`)
    clock.t += 7 * DAY
  }
  yt.failNext('liveBroadcasts.delete', 'drop', 1)
  const half = await act('cleanup')
  expect(half.ok).toBe(false)
  expect(half.text).toContain('지난 방송 1개를 지웠습니다: 「가상 설교 1')
  expect(half.text).toContain('잠깐 답하지 않습니다')
  expect(await act('cleanup')).toMatchObject({ ok: true })
  expect(made()).toEqual([])
  expect(wrote('liveBroadcasts.delete')).toBe(2)
})

test('앞 주의 송출하지 않은 방송이 같은 키에 걸려 있으면 정리하라고 하고, 정리한 뒤에는 준비된다', async () => {
  await ready()
  await press()
  clock.t += 7 * DAY
  const { text } = await press('다음 주')
  expect(text).toContain(`「${TITLE}」(12/27 11:30 예정, 이음길이 만든 방송)`)
  expect(text).toContain('[지난 회차 정리]를 누르면 지웁니다')
  expect(await act('cleanup')).toMatchObject({ ok: true })
  expect(await press('다음 주')).toMatchObject({ ok: true })
  expect(made()).toHaveLength(1)
})

test('PC 시계가 며칠 빨라도 앞으로 할 방송을 지난 방송으로 보고 지우지 않는다', async () => {
  await ready()
  await press()
  clock.off = 10 * DAY
  restart()
  expect(action('cleanup').blocked).toBeUndefined()
  await act('cleanup')
  expect(wrote('liveBroadcasts.delete')).toBe(0)
  one()
})

test('겹쳐 눌러도 하나만 돌고, 준비하는 동안에는 유튜브에 쓰는 다른 일도 막는다', async () => {
  await ready()
  broadcast.prepare.putPicture(jpg(1))
  yt.slowMs = 20
  yt.scenario = 'slow'
  const both = [press(), press()]
  expect(today()).toMatchObject({ state: 'preparing' })
  expect(step('key').state).toBe('doing')
  expect(broadcast.status().metrics[0].value).toBe('준비 중')
  const busy = '「방송 준비」을(를) 하는 중입니다. 끝난 뒤 다시 눌러 주세요.'
  expect(action('prepare').blocked).toBe(busy)
  await expect(broadcast.streamKey.make(true)).rejects.toThrow(busy)
  expect(await both[1]).toMatchObject({ ok: false, text: busy })
  expect(await both[0]).toMatchObject({ ok: true })
  expect(action('prepare').blocked).toBeUndefined()
  one()
})

test('오래 걸리면 먼저 답하고 단계는 끝까지 간다. 그동안에도 잠겨 있다', async () => {
  await ready()
  restart({ replyMs: 30 })
  yt.slowMs = 25
  yt.scenario = 'slow'
  expect(await press()).toEqual({
    ok: true,
    text: '방송을 준비하는 중입니다. 단계가 모두 끝날 때까지 기다려 주세요.',
  })
  expect(today().state).toBe('preparing')
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('하는 중입니다') })
  await vi.waitFor(() => expect(today().state).toBe('ready'), { timeout: 3000 })
  one()
  // 먼저 답한 뒤에 실패한 것은 단계와 경고로 보인다
  yt.failNext('playlistItems.list', 'error')
  expect((await press()).ok).toBe(true)
  await vi.waitFor(() => expect(today().state).toBe('stopped'), { timeout: 3000 })
  expect(step('playlist')).toMatchObject({ state: 'failed', text: expect.stringContaining('잠깐') })
  expect(broadcast.status().alerts[0].id).toBe('prepare-failed')
})

test.each<[doing: Op, next: Op]>([
  ['liveBroadcasts.insert', 'liveBroadcasts.bind'],
  ['playlistItems.list', 'playlistItems.insert'],
])(
  '%s 을(를) 하다가 이음길이 꺼지면 %s 부터는 하지 않고, 다시 켜서 누르면 이어진다',
  async (doing, next) => {
    await ready()
    yt.slowMs = 50
    yt.scenario = 'slow'
    const cut = press().catch((e: Error) => e.message)
    // 가상 유튜브가 답하기 전에 꺼야 하므로 자주 본다
    await vi.waitFor(() => expect(count(doing)).toBe(1), { timeout: 2000, interval: 1 })
    broadcast.close()
    expect(await cut).toContain('끄는 중입니다')
    expect(count(next)).toBe(0)
    yt.scenario = 'normal'
    open()
    // 도중에 꺼졌으면 영원히 「준비 중」이 아니라 「멈춤」으로 보인다
    expect(today().state).toBe('stopped')
    clock.t += 31_000
    expect(await press()).toMatchObject({ ok: true })
    one()
  },
)

test('늦게 시작하면 예정 시각은 지금부터 2분 뒤다. 유튜브는 지난 시각을 받지 않는다', async () => {
  clock.t = at('2026-12-27T11:45')
  await ready()
  expect(await press()).toMatchObject({ ok: true })
  expect(one().snippet.scheduledStartTime).toBe('2026-12-27T02:47:00Z')
  clock.t += 5 * MIN
  await press()
  // 시각이 지났다고 자꾸 고치지는 않는다
  expect(wrote('liveBroadcasts.update')).toBe(0)
  expect(await press('고친 설교')).toMatchObject({ ok: true })
  expect(one().snippet.scheduledStartTime).toBe('2026-12-27T02:52:00Z')
})

test('방송을 만든 날은 예배가 끝난 뒤에도 자정까지 그 회차이고, 자정이 지나면 다음 주 회차다', async () => {
  clock.t = at('2026-12-27T10:00')
  await ready()
  await press()
  clock.t = at('2026-12-27T23:59')
  expect(today()).toMatchObject({ day: '2026-12-27', state: 'ready' })
  clock.t = at('2026-12-28T00:00')
  expect(today()).toMatchObject({ day: '2027-01-03', state: 'planned', sermon: '' })
  // 아무것도 만들지 않은 주일에는 끝 시각이 지나면 다음 주로 넘어간다
  clock.t = at('2027-01-03T12:59')
  expect(today().day).toBe('2027-01-03')
  clock.t = at('2027-01-03T13:00')
  expect(today().day).toBe('2027-01-10')
})

test('제목이 100자를 넘거나 < > 가 있으면 유튜브에 묻기 전에 막는다', async () => {
  await ready()
  const before = yt.requests.length
  const rest = TITLE.length - '가상 설교'.length
  for (const [sermon, why] of [
    ['가'.repeat(101 - rest), '너무 깁니다(101자)'],
    ['가상 <설교>', '< 와 >'],
    ['가상\n설교', '줄바꿈'],
  ])
    expect(await press(sermon)).toMatchObject({ ok: false, text: expect.stringContaining(why) })
  expect(yt.requests).toHaveLength(before)
  expect(today().state).toBe('planned')
  expect(await press('가'.repeat(100 - rest))).toMatchObject({ ok: true })
  expect(one().snippet.title).toHaveLength(100)
})

test('준비할 수 없을 때는 이유가 보이고, OBS 가 꺼져 있어도 멈춘 준비는 첫 화면에 알린다', async () => {
  expect(action('prepare').blocked).toContain('유튜브에 로그인해 주세요')
  expect(action('thumbnail').blocked).toContain('유튜브에 로그인해 주세요')
  expect(action('cleanup').blocked).toBe('지울 지난 방송이 없습니다.')
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('로그인해') })
  broadcast.youtube.saveKey(KEY)
  await login()
  expect(action('prepare').blocked).toContain('전용 스트림 키가 없습니다')
  await broadcast.streamKey.make(false)
  expect(action('prepare')).toEqual({
    id: 'prepare',
    label: '방송 준비',
    auto: false,
    next: true,
    params: [
      { id: 'sermon', label: '설교 제목', type: 'text' },
      { id: 'passage', label: '성경 본문', type: 'text', optional: true },
    ],
  })
  expect(broadcast.status().level).toBe('off')
  yt.scenario = 'forbidden'
  expect((await press()).text).toContain('권한이 없습니다')
  expect(overall([{ info: broadcast.info, status: broadcast.status() }])).toEqual({
    level: 'warn',
    title: '살펴볼 것이 있습니다',
    reason: '방송: 방송 준비가 「방송 만들기」에서 멈췄습니다. [다시 준비]를 눌러 주세요.',
  })
  yt.scenario = 'logged-out'
  expect((await press()).text).toContain('로그인이 풀렸습니다')
  expect(action('prepare').blocked).toContain('로그인이 풀렸습니다')
})

test('OBS 가 송출 중이면 준비와 정리는 막고 썸네일은 된다', async () => {
  const obs = await startFakeObs()
  closers.push(() => obs.close())
  await ready()
  broadcast.prepare.putPicture(jpg(1))
  yt.failNext('thumbnails.set', { status: 429, reason: 'uploadRateLimitExceeded' })
  expect((await press()).text).toContain('너무 자주 올렸습니다')
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url })
  await vi.waitFor(() => expect(broadcast.choices()).not.toBeNull(), { timeout: 2000 })
  obs.startStream()
  await vi.waitFor(() => expect(action('prepare').blocked).toContain('송출 중'), { timeout: 2000 })
  const { id } = one()
  yt.studio.turn(id, 'live')
  expect(await act('thumbnail')).toMatchObject({ ok: true })
  expect(yt.thumbnails.has(id)).toBe(true)
  clock.t += 7 * DAY
  expect(action('cleanup').blocked).toContain('송출 중에는 정리할 수 없습니다')
})

test('썸네일: 넣어 둔 그림을 올리고, 같은 그림은 다시 올리지 않으며, 못 올리면 이유를 쉬운 말로 알린다', async () => {
  await ready()
  expect(action('thumbnail').blocked).toBe('먼저 [방송 준비]를 눌러 주세요.')
  await press()
  expect(step('thumbnail')).toMatchObject({ state: 'skipped', text: '넣어 둔 그림이 없습니다' })
  expect(action('thumbnail').blocked).toBe('올릴 그림이 없습니다. 먼저 그림을 넣어 주세요.')
  const { putPicture, picture } = broadcast.prepare
  for (const [bad, why] of [
    ['data:image/gif;base64,R0lGODlh', 'JPG나 PNG'],
    [`data:image/png;base64,${Buffer.from('<svg/>').toString('base64')}`, 'JPG나 PNG'],
    [7, 'JPG나 PNG'],
    [`data:image/jpeg;base64,${'A'.repeat(2_800_000)}`, '2 MB보다 작은'],
  ])
    expect(() => putPicture(bad), String(why)).toThrow(String(why))
  expect(existsSync(folder)).toBe(false)
  putPicture(jpg(1))
  expect(picture()).toBe(jpg(1))
  expect(readdirSync(folder)).toEqual(['2026-12-27 sunday2.jpg'])
  yt.failNext('thumbnails.set', { status: 403, reason: 'forbidden' })
  // 던진 오류는 허브가 이 글로 바꾸어 답한다
  await expect(act('thumbnail')).rejects.toThrow('전화번호 인증')
  expect(today().uploaded).toBe(false)
  expect(await act('thumbnail')).toEqual({ ok: true, text: '썸네일을 올렸습니다.' })
  expect(today().uploaded).toBe(true)
  expect(await act('thumbnail')).toMatchObject({ ok: true, already: true })
  // 준비할 때도 같은 그림은 다시 올리지 않고, 바뀐 그림만 올린다. 형식이 바뀌면 앞의 파일은 지운다
  await press()
  expect(wrote('thumbnails.set')).toBe(1)
  putPicture(png(2))
  expect(readdirSync(folder)).toEqual(['2026-12-27 sunday2.png'])
  expect(today().uploaded).toBe(false)
  restart()
  expect(broadcast.prepare.picture()).toBe(png(2))
  await press()
  expect(wrote('thumbnails.set')).toBe(2)
  // 빈 글이면 뺀다. 유튜브에 올린 것은 그대로다
  broadcast.prepare.putPicture('')
  expect(broadcast.prepare.picture()).toBeNull()
  expect(readdirSync(folder)).toEqual([])
  expect(today()).toMatchObject({ picture: '', uploaded: false })
})

test('채널을 바꾸면 앞 채널에서 만든 방송은 없는 것으로 본다', async () => {
  await ready()
  broadcast.prepare.putPicture(jpg(1))
  await press()
  const { id } = one()
  broadcast.youtube.disconnect()
  yt.consent = 'other'
  await login()
  await broadcast.streamKey.make(false)
  expect(today()).toMatchObject({ state: 'planned', broadcast: null, uploaded: false })
  expect(action('thumbnail').blocked).toContain('먼저 [방송 준비]')
  // 이 채널에는 재생목록이 없어 거기서 멈춘다
  const asked = count('liveBroadcasts.list')
  expect((await press()).text).toContain('재생목록')
  // 같은 키 확인 두 번뿐이고, 앞 채널의 방송 ID 로 묻지 않았다
  expect(count('liveBroadcasts.list')).toBe(asked + 2)
  expect(made().map((b) => b.snippet.channelId)).toEqual([
    'UCfake-church-channel-00',
    'UCfake-other-channel-000',
  ])
  expect(yt.broadcasts.get(id)?.snippet.title).toBe(TITLE)
})

test('지난 회차라도 다른 채널에서 만든 것은 정리하지 않는다', async () => {
  await ready()
  await press()
  clock.t += 7 * DAY
  expect(action('cleanup').blocked).toBeUndefined()
  broadcast.youtube.disconnect()
  yt.consent = 'other'
  await login()
  expect(action('cleanup').blocked).toBe('지울 지난 방송이 없습니다.')
})

test('전용 키를 새로 만들면 다시 준비하라고 알리고, 다시 누르면 새 키에 연결한다', async () => {
  await ready()
  await press()
  await broadcast.streamKey.make(true)
  expect(today().state).toBe('stopped')
  expect(step('bind')).toMatchObject({ state: 'failed', text: expect.stringContaining('바뀌어') })
  expect(broadcast.status().alerts[0].text).toContain('「키에 연결」에서 멈췄습니다')
  expect(await press()).toMatchObject({ ok: true })
  one()
  expect(wrote('liveBroadcasts.bind')).toBe(2)
})

test('지난 방송에서 가져오기: 목록의 차례를 믿지 않고 가장 늦게 시작한 방송의 카테고리와 설명을 읽기만 한다', async () => {
  await ready()
  const writes = yt.writes.length
  expect(await broadcast.prepare.lastBroadcast()).toEqual({
    title: '가상 지난 설교 1｜2026.12.19 주일2부예배',
    category: '29',
    description: '가상 설명 1주 전',
  })
  expect(yt.writes).toHaveLength(writes)
  expect(broadcast.prepare.service()).toEqual(SUNDAY2)
  // 유튜브가 다른 카테고리로 만들었으면 실패가 아니라 확인하라고 적는다
  set({ category: '29' })
  await press()
  one().snippet.categoryId = '24'
  expect(await press()).toMatchObject({ ok: true })
  expect(step('make').text).toContain('카테고리는 스튜디오에서 확인해 주세요')
})

test('상태판은 DB 와 유튜브를 읽지 않고 만든다', async () => {
  await ready()
  await press()
  const before = yt.requests.length
  const read = vi.spyOn(db, 'runs')
  const readService = vi.spyOn(db, 'services')
  for (let n = 0; n < 20; n++) broadcast.status()
  expect(read).not.toHaveBeenCalled()
  expect(readService).not.toHaveBeenCalled()
  expect(yt.requests).toHaveLength(before)
})

async function serve() {
  const server = await startServer({
    db,
    log,
    settings,
    uiDir: folder,
    port: 0,
    modules: [broadcast],
    broadcast,
  })
  closers.push(() => server.close())
  return server
}

test('봉사자는 방송 준비와 썸네일까지, 보기 역할과 자동 실행은 아무것도 못 하고, 예배 종류와 정리는 관리자만 한다', async () => {
  await ready()
  const { api, hub } = await serve()
  const volunteer: Me = { name: '봉사자', role: 'volunteer', local: false }
  const viewer: Me = { name: '보는 사람', role: 'viewer', local: false }
  const phone: Me = { name: '휴대폰 관리자', role: 'admin', local: false }
  const params = { sermon: '가상 설교' }
  const run = (me: Me, id: string) => api.run(me, 'broadcast', id, params, true)
  expect(await run(viewer, 'prepare')).toMatchObject({ ok: false })
  expect(() => api.setThumbnail(viewer, jpg(1))).toThrow('보기만 할 수 있는')
  expect(await hub.run('broadcast', 'prepare', params, { ...ADMIN, how: 'auto' })).toMatchObject({
    ok: false,
    text: '사람이 눌러야 하는 동작입니다.',
  })
  expect(await api.run(volunteer, 'broadcast', 'prepare', {}, false)).toMatchObject({
    text: '설교 제목을(를) 넣어 주세요.',
  })
  expect(made()).toEqual([])

  expect(api.setThumbnail(volunteer, jpg(1))).toBe('썸네일 그림을 넣었습니다.')
  expect(await run(volunteer, 'prepare')).toMatchObject({ ok: true })
  one()
  expect(api.today(viewer)).toMatchObject({ state: 'ready' })
  api.setThumbnail(volunteer, jpg(2))
  expect(await run(volunteer, 'thumbnail')).toMatchObject({ ok: true })
  expect(wrote('thumbnails.set')).toBe(2)

  clock.t += 7 * DAY
  expect(await run(volunteer, 'cleanup')).toMatchObject({
    text: '지난 회차 정리는 관리자만 할 수 있습니다.',
  })
  expect(made()).toHaveLength(1)
  for (const me of [volunteer, viewer]) {
    expect(() => api.services(me)).toThrow('관리자만')
    expect(() => api.saveService(me, SUNDAY2)).toThrow('관리자만')
    expect(() => api.lastBroadcast(me)).toThrow('관리자만')
  }
  expect(await api.saveService(phone, { ...SUNDAY2, privacy: 'public' })).toMatchObject({
    privacy: 'public',
  })
  // 지우기는 확인을 거친다
  expect(await api.run(phone, 'broadcast', 'cleanup', {}, false)).toMatchObject({ need: 'confirm' })
  expect(await run(phone, 'cleanup')).toMatchObject({ ok: true })
  expect(made()).toEqual([])
})

test('기록에 회차가 적히고, 평일에 다른 일을 한 것은 다음 주일 기록에 섞이지 않는다', async () => {
  const { api } = await serve()
  const last = () => db.journal(1)[0]
  // 준비를 누르기 전의 평일
  await api.run(PC, 'broadcast', 'obs.launch', {}, false)
  expect(last()).toMatchObject({ service: '', text: expect.stringContaining('OBS 켜기') })
  await ready()
  api.saveService(PC, { ...SUNDAY2, privacy: 'unlisted', preacher: '김가상 목사' })
  expect(last()).toMatchObject({
    service: '',
    who: '방송실 PC',
    text: '설정: 예배 종류 「주일2부예배」의 공개 범위, 설교자을(를) 바꿨습니다',
  })
  api.setThumbnail(PC, jpg(1))
  expect(last()).toMatchObject({ service: '2026-12-27 sunday2', text: '썸네일 그림을 넣었습니다' })
  await api.run(PC, 'broadcast', 'prepare', { sermon: '가상 설교' }, false)
  expect(last()).toMatchObject({
    service: '2026-12-27 sunday2',
    kind: 'action',
    text: `방송 준비: 방송을 준비했습니다: 「${TITLE}」.`,
  })
  // 준비를 누르지 않았어도 예배 날이면 그 회차다
  clock.t = at('2027-01-03T09:00')
  await api.run(PC, 'broadcast', 'obs.launch', {}, false)
  expect(last().service).toBe('2027-01-03 sunday2')
  clock.t = at('2027-01-04T09:00')
  await api.run(PC, 'broadcast', 'obs.launch', {}, false)
  expect(last().service).toBe('')
})

test('화면으로 가는 모든 글과 DB·로그·오류 글에 비밀값이 없다', async () => {
  const { url } = await serve()
  const { call, seen } = await joinServer(url)
  const ask = async (name: string, ...args: unknown[]) => {
    const { value, error } = await call(name, ...args)
    return error ?? value
  }
  const run = (id: string, params = {}) => ask('run', 'broadcast', id, params, true)
  await ask('saveGoogleKey', KEY)
  await ask('youtubeLogin')
  await ask('youtubeConfirm', (await ask('youtube')).found.id)
  await ask('makeStreamKey', false)
  expect(await ask('saveService', { ...SUNDAY2, start: '스물' })).toContain('시각은')
  expect((await ask('saveService', { ...SUNDAY2, category: '29' })).category).toBe('29')
  expect((await ask('lastBroadcast')).category).toBe('29')
  expect(await ask('setThumbnail', jpg(1))).toContain('넣었습니다')
  expect(await ask('setThumbnail', '그림 아님')).toContain('JPG나 PNG')
  const sermon = { sermon: '가상 설교' }
  for (const op of ASKED.map(([op]) => op)) {
    for (const how of FAILS) {
      if (op === 'token') yt.expireTokens()
      yt.failNext(op, how)
      await run('prepare', sermon)
      if (op === 'token' && typeof how === 'object') await ask('youtubeLogin')
      // 이미 된 일이라 부르지 않은 요청의 실패가 뒤에 터지지 않게
      yt.failNext(op, how, Infinity)
      clock.t += 31_000
    }
  }
  expect(await run('prepare', sermon)).toMatchObject({ ok: true })
  one()
  for (const scenario of ['conflict', 'forbidden', 'quota', 'logged-out'] as const) {
    yt.scenario = scenario
    await run('prepare', { sermon: '고친 설교' })
  }
  yt.scenario = 'normal'
  await ask('youtubeLogin')
  await ask('makeStreamKey', true)
  await run('prepare', sermon)
  await ask('setThumbnail', jpg(2))
  expect(await run('thumbnail')).toMatchObject({ ok: true })
  expect(await ask('today')).toMatchObject({ state: 'ready', uploaded: true })
  expect(await ask('thumbnail')).toBe(jpg(2))
  clock.t += 7 * DAY
  expect(await run('cleanup')).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(seen.journal.at(-1)?.text).toContain('지난 회차 정리'))

  const tables = ['settings', 'services', 'runs', 'journal'].map((t) =>
    db.sql.prepare(`SELECT * FROM ${t}`).all(),
  )
  const everything = [...seen.raw, ...log.read(), JSON.stringify(tables)].join('\n')
  // 시험이 빈 것을 본 것이 아닌지
  for (const word of ['2026-12-27 sunday2', TITLE, 'prepare-fail', '설정: 예배 종류'])
    expect(everything).toContain(word)
  const secrets = [...yt.secrets, 'fake-client-secret', 'fake-client-id']
  expect(secrets.length).toBeGreaterThan(8)
  for (const secret of secrets) expect(everything, secret).not.toContain(secret)
})

test('유튜브에서 전용 키가 바뀌어 있으면 방송을 만들지 않고 알린다', async () => {
  await ready()
  const stream = [...yt.streams.values()].findLast((s) => s.by === 'api')!
  stream.cdn.ingestionInfo.streamName = 'fake-reset-key-0000'
  const r = await press()
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('[새 전용 키로 바꾸기]') })
  expect(r.text).not.toContain('fake-reset-key')
  expect(made()).toEqual([])
})

test('PC 시계가 크게 틀린 채 켜고 바로 누르면 틀린 날짜로 만들지 않고, 다시 누르면 바른 날짜로 만든다', async () => {
  await ready()
  clock.off = -7 * DAY
  restart()
  expect(today().day).toBe('2026-12-20')
  expect(await press()).toMatchObject({
    ok: false,
    text: expect.stringContaining('날짜를 다시 확인'),
  })
  expect(made()).toEqual([])
  expect(today().day).toBe('2026-12-27')
  expect(await press()).toMatchObject({ ok: true })
  expect(one().snippet.title).toBe(TITLE)
})

test('이름이 같은 새 재생목록으로 바꾸면 옛 목록이 아니라 새 목록에 넣는다', async () => {
  await ready()
  await press()
  const old = [...yt.playlists.values()].find((p) => p.snippet.title === '2부주일예배')!
  old.snippet.title = '2부주일예배 지난 것'
  const id = 'fake-list-새-목록'
  const title = '2부주일예배'
  yt.playlists.set(id, { ...old, id, snippet: { ...old.snippet, title } })
  yt.studio.turn(made()[0].id, 'complete')
  clock.t += 7 * DAY
  expect(await press()).toMatchObject({ ok: true })
  expect([...yt.items.values()].at(-1)?.snippet.playlistId).toBe(id)
})

test('날짜가 지난 예약이라도 스튜디오에서 앞날로 미룬 것은 지우지 않는다', async () => {
  await ready()
  await press()
  const [b] = made()
  b.snippet.scheduledStartTime = new Date(at('2027-01-10T11:30')).toISOString()
  clock.t += 4 * DAY
  await act('cleanup')
  expect(made().map((x) => x.id)).toEqual([b.id])
  expect(log.read().length).toBeGreaterThan(0)
})

test('예배 끝 시각이 지난 뒤에도 같은 날 방송을 하나 더 만들 수 있다', async () => {
  await ready()
  clock.t = at('2026-12-27T10:00')
  await press()
  yt.studio.turn(made()[0].id, 'live')
  yt.studio.turn(made()[0].id, 'complete')
  clock.t = at('2026-12-27T14:00')
  // 이음길이 꺼진 사이 끝난 것을 먼저 알게 된다
  await press()
  expect(today().state).toBe('done')
  expect(await press('오후 설교')).toMatchObject({ ok: true })
  expect(today().day).toBe('2026-12-27')
  expect(made().at(-1)!.snippet.title).toBe('오후 설교｜2026.12.27 주일2부예배')
  expect(made()).toHaveLength(2)
})

test('PC 시계가 틀린 채 켜져 지난주 회차를 골랐어도, 그 예약을 고치지 않고 다시 누르게 한다', async () => {
  await ready()
  await press()
  const before = structuredClone(made()[0].snippet)
  clock.t = at('2027-01-02T10:00')
  clock.off = -7 * DAY
  restart()
  expect(today().day).toBe('2026-12-27')
  expect(await press('다음 설교')).toMatchObject({
    ok: false,
    text: expect.stringContaining('날짜를 다시 확인'),
  })
  expect(made().map((b) => b.snippet)).toEqual([before])
  expect(today().day).toBe('2027-01-03')
})

// ── 예배가 여럿일 때(Phase 12) ─────────────────────────────
const add = (patch: Partial<ServiceSettings>) =>
  broadcast.prepare.addService({ ...SUNDAY2, playlist: '', ...patch }, () => undefined)
const first = { name: '가상 1부', start: '09:00', end: '10:20' }
const go = (korean: string) => void (clock.t = at(korean))
const now = () => `${today().day} ${today().service}`
/** 유튜브에서 켜졌다 끝난 것처럼 만든다 */
function finish(korean: string) {
  const run = broadcast.prepare.all().findLast((r) => r.state === 'ready')!
  yt.broadcasts.get(run.broadcastId)!.status.lifeCycleStatus = 'complete'
  Object.assign(run, { state: 'done', startedAt: at(korean) - 60 * MIN, endedAt: at(korean) })
  broadcast.prepare.save(run)
}

test('예배가 여럿이면 때에 맞는 것을 다룬다: 앞 예배의 끝 시각이 지나면 다음, 다 마치면 자정까지 마지막 것', async () => {
  await ready()
  add(first)
  add({ name: '가상 수요', weekday: 3, start: '19:30', end: '20:30' })
  go('2026-12-25T10:00')
  add({ name: '가상 성탄', date: '2026-12-25', start: '11:00', end: '12:00' })
  expect(now()).toBe('2026-12-25 가상 성탄')
  go('2026-12-25T12:00')
  expect(today().turns.map((t) => `${t.day} ${t.name}`)).toEqual([
    '2026-12-27 가상 1부',
    '2026-12-27 주일2부예배',
    '2026-12-30 가상 수요',
  ])
  expect(now()).toBe('2026-12-27 가상 1부')
  expect(await press()).toMatchObject({ ok: true })
  // 재생목록을 정하지 않았으면 넣지 않는다
  expect(step('playlist')).toMatchObject({ state: 'skipped', text: '정한 재생목록이 없습니다' })
  expect(made()[0].snippet.title).toBe('가상 설교｜2026.12.27 가상 1부')
  // 끝 시각 전에 마쳤으면 잘못 끝낸 것일 수 있어 그대로 둔다
  go('2026-12-27T10:10')
  finish('2026-12-27T10:10')
  expect(now()).toBe('2026-12-27 가상 1부')
  go('2026-12-27T10:20')
  expect(now()).toBe('2026-12-27 주일2부예배')
  expect(today()).toMatchObject({ state: 'planned', sermon: '', picked: false })
  expect(await press('둘째 설교')).toMatchObject({ ok: true })
  expect(made().map((b) => b.snippet.title)).toEqual([
    '가상 설교｜2026.12.27 가상 1부',
    '둘째 설교｜2026.12.27 주일2부예배',
  ])
  // 늦게 끝나면 마친 뒤 1분은 그 회차다. 누가 끝냈는지가 다음 예배의 기록에 적히지 않게
  go('2026-12-27T13:20')
  finish('2026-12-27T13:20')
  go('2026-12-27T23:59')
  expect(now()).toBe('2026-12-27 주일2부예배')
  go('2026-12-28T00:00')
  expect(now()).toBe('2026-12-30 가상 수요')
})

test('앞 예배가 끝 시각을 넘겨 끝나면 1분 뒤에 다음 예배로 넘어가고, 그사이 다시 준비하면 그 예배에 머문다', async () => {
  await ready()
  add(first)
  await press()
  go('2026-12-27T10:25')
  finish('2026-12-27T10:25')
  expect(now()).toBe('2026-12-27 가상 1부')
  expect(broadcast.prepare.runKey()).toMatch(/^2026-12-27 s/)
  // 잘못 끝내서 바로 다시 준비한다
  expect(await press()).toMatchObject({ ok: true })
  expect(today()).toMatchObject({ service: '가상 1부', state: 'ready' })
  expect(today().key).toMatch(/ 2$/)
  go('2026-12-27T10:50')
  expect(now()).toBe('2026-12-27 가상 1부')
  // 30분이 지나도 시작하지 않으면 다음 예배를 막지 않는다
  go('2026-12-27T10:56')
  expect(now()).toBe('2026-12-27 주일2부예배')
  // 같은 키에 걸린 채 남은 것은 무엇을 해야 하는지 알려 주고, 정리하면 다음 예배를 준비할 수 있다
  expect(await press()).toMatchObject({
    ok: false,
    text: expect.stringContaining('[지난 회차 정리]'),
  })
  expect(await act('cleanup')).toMatchObject({ ok: true })
  expect(await press()).toMatchObject({ ok: true })
  expect(today()).toMatchObject({ service: '주일2부예배', state: 'ready' })
  expect(made()).toHaveLength(2)
})

test('특별 예배가 있는 날은 시각이 겹치는 매주 예배를 대신한다', async () => {
  await ready()
  add({ name: '가상 연합', date: '2026-12-27', start: '11:00', end: '12:30' })
  add(first)
  expect(today().turns.map((t) => `${t.day} ${t.name}`)).toEqual([
    '2026-12-27 가상 1부',
    '2026-12-27 가상 연합',
    '2027-01-03 주일2부예배',
  ])
  go('2026-12-27T10:30')
  expect(now()).toBe('2026-12-27 가상 연합')
  go('2026-12-27T12:30')
  expect(now()).toBe('2027-01-03 가상 1부')
})

test('다룰 예배를 고르면 껐다 켜도 남고, 그 예배가 끝나면 풀린다. 마친 예배로 돌아간 것은 다음 예배 1시간 전에 풀린다', async () => {
  await ready()
  const one = add(first)
  add({ name: '가상 수요', weekday: 3, start: '19:30', end: '20:30' })
  expect(broadcast.prepare.pick('sunday2')).toBe(
    '「주일2부예배」(12/27 11:30)을(를) 다룹니다. 그 앞의 「가상 1부」(12/27 09:00)은(는) 시간표와 경고가 쉽니다.',
  )
  expect(today()).toMatchObject({ service: '주일2부예배', picked: true })
  restart()
  expect(today()).toMatchObject({ service: '주일2부예배', picked: true })
  await vi.waitFor(() => expect(broadcast.youtube.trouble()).toBe(''))
  expect(await press()).toMatchObject({ ok: true })
  // 때에 맞는 것을 고르면 풀린다. 한 번에 한 예배만 준비할 수 있다
  expect(broadcast.prepare.pick(one.id)).toBe('「가상 1부」(12/27 09:00)을(를) 다룹니다.')
  expect(today().picked).toBe(false)
  expect(await press()).toMatchObject({
    ok: false,
    text: expect.stringContaining('한 번에 한 예배만 준비합니다'),
  })
  expect(made()).toHaveLength(1)

  broadcast.prepare.pick('sunday2')
  go('2026-12-27T13:05')
  finish('2026-12-27T12:55')
  // 고른 예배까지 끝났다
  expect(today()).toMatchObject({ service: '주일2부예배', picked: false })
  // 수요일: 마친 것이 없어 앞의 것으로는 돌아갈 수 없고, 다음 주 것만 있다
  go('2026-12-30T10:00')
  expect(now()).toBe('2026-12-30 가상 수요')
  expect(() => broadcast.prepare.pick('없는 것')).toThrow('찾지 못했습니다')
})

test('마친 앞 예배를 다시 골라 썸네일을 바꿀 수 있지만, 다음 예배 1시간 전에는 저절로 돌아온다', async () => {
  await ready()
  const one = add(first)
  await press()
  go('2026-12-27T10:21')
  finish('2026-12-27T10:15')
  expect(now()).toBe('2026-12-27 주일2부예배')
  expect(broadcast.prepare.pick(one.id)).toBe(
    '「가상 1부」(12/27 09:00)을(를) 다룹니다. 「주일2부예배」(12/27 11:30) 1시간 전에 저절로 돌아갑니다.',
  )
  broadcast.prepare.putPicture(jpg(7))
  expect(await act('thumbnail')).toMatchObject({ ok: true })
  expect(yt.thumbnails.size).toBe(1)
  go('2026-12-27T10:30')
  expect(today()).toMatchObject({ service: '주일2부예배', picked: false, picture: '' })
  expect(() => broadcast.prepare.pick(one.id)).toThrow('1시간이 남지 않았습니다')
  // 오늘 것이 다 끝나면 언제든 돌아갈 수 있다
  await press()
  go('2026-12-27T15:00')
  finish('2026-12-27T13:00')
  broadcast.prepare.pick(one.id)
  go('2026-12-27T23:00')
  expect(now()).toBe('2026-12-27 가상 1부')
})

test('준비하는 도중에 앞 예배의 끝 시각이 지나도 하던 예배를 끝까지 준비한다', async () => {
  await ready()
  add(first)
  go('2026-12-27T10:19')
  let went = 0
  const real = broadcast.prepare.current().key
  const timer = setInterval(() => {
    if (yt.requests.includes('liveBroadcasts.insert') && !went++) go('2026-12-27T10:21')
  }, 1)
  const r = await press()
  clearInterval(timer)
  expect(r).toMatchObject({ ok: true })
  expect(went).toBeGreaterThan(0)
  const run = broadcast.prepare.all().find((x) => x.key === real)!
  expect(run).toMatchObject({ state: 'ready', broadcastId: made()[0].id })
  expect(made()).toHaveLength(1)
})

test('준비한 방송이 있는 예배는 지울 수 없고, 관리자만 더하고 지우며, 이름은 원격 지원에서 가린다', async () => {
  await ready()
  const { api } = await serve()
  const volunteer: Me = { name: '봉사자', role: 'volunteer', local: false }
  const viewer: Me = { name: '보는 사람', role: 'viewer', local: false }
  const input = { ...SUNDAY2, ...first, preacher: '이가상 목사' }
  for (const me of [volunteer, viewer]) {
    expect(() => api.addService(me, input, 'sunday2')).toThrow('관리자만')
    expect(() => api.removeService(me, 'sunday2')).toThrow('관리자만')
  }
  const one = await api.addService(PC, input, 'sunday2')
  expect(db.journal(1)[0].text).toBe('설정: 예배 종류 「가상 1부」을(를) 더했습니다')
  expect(broadcast.names()).toContain('이가상 목사')
  expect(() => api.pickService(viewer, 'sunday2')).toThrow('보기만')
  expect(await api.pickService(volunteer, 'sunday2')).toContain('다룹니다')
  expect(await api.pickService(volunteer, one.id)).toContain('다룹니다')
  await press()
  expect(() => api.removeService(PC, one.id)).toThrow('준비한 방송(12/27)이 있어')
  go('2026-12-28T09:00')
  api.removeService(PC, one.id)
  expect(today().turns).toHaveLength(1)
  // 지운 예배의 남은 방송도 정리할 수 있다
  expect(await act('cleanup')).toMatchObject({ ok: true })
  expect(made()).toEqual([])
})
