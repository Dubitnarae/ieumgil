// 유튜브 로그인과 API 부르기를 가상 유튜브에 붙여 확인한다. 실제 구글로 나가지 않게 주소를 늘 넣어 준다.
// 시간이 지나야 되는 일은 실제로 기다리지 않고 시계(clock)를 돌린다. 가상 유튜브도 같은 시계를 쓴다.
import { mkdtempSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import {
  createYoutube,
  fakeGoogle,
  type Youtube,
} from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { YoutubeError, youtubeApi } from '../apps/desktop/src/modules/broadcast/youtube-api.ts'
import { openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import { startFakeYoutube, type Consent, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { FAKE_SECRET } from './fake-module.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const MIN = 60_000
const HOUR = 60 * MIN
const clock = { t: 0 }
let fake: FakeYoutube
let db: Db
let log: Log
let settings: Settings
const closers: (() => unknown)[] = []

beforeEach(async () => {
  clock.t = Date.parse('2026-12-24T01:00:00Z')
  fake = await startFakeYoutube({ now: () => clock.t })
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
})
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  await fake.close()
  db.close()
})

/** openUrl 은 브라우저 대신 fetch 로 따라간다. 가상 유튜브가 사람이 고른 것처럼 바로 돌려보낸다 */
function make(more: Partial<Parameters<typeof createYoutube>[0]> = {}) {
  const youtube = createYoutube({
    settings,
    log,
    openUrl: (url) => fetch(url),
    endpoints: fakeGoogle(fake.url),
    now: () => clock.t,
    tickMs: 10,
    ...more,
  })
  closers.push(() => youtube.close())
  return youtube
}
async function connected(more: Parameters<typeof make>[0] = {}) {
  const youtube = make(more)
  youtube.saveKey(KEY)
  await youtube.login()
  youtube.confirm(youtube.view().found!.id)
  return youtube
}
const state = (y: Youtube, want: string) =>
  vi.waitFor(() => expect(y.view().state).toBe(want), { timeout: 2000 })
/** 저장한 것, 로그, 화면으로 가는 것을 모두 모은 글 */
const everything = (...more: unknown[]) =>
  JSON.stringify([
    db.sql.prepare('SELECT * FROM settings').all(),
    db.journal(100),
    log.read(),
    ...more,
  ])
const count = (op: string) => fake.requests.filter((r) => r === op).length

test('로그인 전체: 브라우저로 로그인하고, 사람이 채널을 확인해야 저장하며, 다시 켜면 저절로 이어진다', async () => {
  const opened: string[] = []
  const youtube = make({
    openUrl: (url) => {
      opened.push(url)
      return fetch(url)
    },
  })
  expect(youtube.view()).toEqual({
    keySet: false,
    state: 'none',
    channel: null,
    waiting: false,
    found: null,
    problem: '',
  })
  await expect(youtube.login()).rejects.toThrow('열쇠 파일')
  expect(youtube.saveKey(KEY)).toMatchObject({ note: '유튜브 열쇠 파일을 넣었습니다' })
  // 확인하기 전에는 바꾼 것이 없으므로 기록(note)에 남길 것이 없다
  expect(await youtube.login()).toEqual({ text: '채널 이름과 그림이 맞는지 확인해 주세요.' })
  const q = Object.fromEntries(new URL(opened[0]).searchParams)
  expect(q).toMatchObject({
    response_type: 'code',
    access_type: 'offline',
    code_challenge_method: 'S256',
    scope: 'https://www.googleapis.com/auth/youtube',
    redirect_uri: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/),
    state: expect.stringMatching(/^[\w-]{40,}$/),
  })
  expect(q.prompt.split(' ')).toContain('consent')
  const found = youtube.view().found!
  expect(found).toMatchObject({
    name: '가상 교회 채널',
    picture: expect.stringMatching(/^data:image\/png;base64,/),
  })
  expect(youtube.view()).toMatchObject({ state: 'none', channel: null })
  expect(() => youtube.api()).toThrow('유튜브에 로그인해 주세요')
  // 화면에서 본 채널이 아니면 저장하지 않는다
  expect(() => youtube.confirm('UC-다른-채널')).toThrow('다시 로그인')
  expect(youtube.confirm(found.id)).toMatchObject({
    note: '유튜브 채널 「가상 교회 채널」을 연결했습니다',
  })
  expect(youtube.view()).toMatchObject({ state: 'ok', channel: found, found: null })
  youtube.close()
  const again = make()
  expect(again.view()).toMatchObject({ state: 'checking', channel: found })
  await state(again, 'ok')
  expect((await again.api().playlists()).items).toHaveLength(7)
})

/** 브라우저가 돌아온 것처럼 두드린다. Host 머리글도 바꿀 수 있게 fetch 를 쓰지 않는다 */
const knock = (address: string, headers = {}, method = 'GET') =>
  new Promise<{ status?: number; type?: string; text: string }>((done, fail) => {
    const req = request(address, { method, headers }, async (res) => {
      let text = ''
      for await (const c of res) text += c
      done({ status: res.statusCode, type: res.headers['content-type'], text })
    })
    req.on('error', fail)
    req.end()
  })

test('돌아온 요청은 우리 것(state, Host) 하나만 받고, 파비콘이나 다른 요청에는 404 로 답하며 계속 기다린다', async () => {
  let opened = ''
  const youtube = make({ openUrl: async (url) => void (opened = url) })
  youtube.saveKey(KEY)
  const login = youtube.login()
  await vi.waitFor(() => expect(opened).not.toBe(''))
  expect(youtube.view().waiting).toBe(true)
  const back = new URL(opened).searchParams.get('redirect_uri')!
  const good = (await fetch(opened, { redirect: 'manual' })).headers.get('location')!
  const refused = [
    await knock(`${back}/favicon.ico`),
    await knock(good.replace(/state=[^&]+/, 'state=wrong')),
    await knock(good.replace(/state=[^&]+&/, '')),
    await knock(good, { host: 'evil.example' }),
    await knock(good, {}, 'POST'),
  ]
  expect(refused.map((r) => r.status)).toEqual([404, 404, 404, 404, 404])
  expect(youtube.view()).toMatchObject({ waiting: true, found: null })
  const page = await knock(good)
  expect(page).toMatchObject({ status: 200, type: 'text/html; charset=utf-8' })
  expect(page.text).toContain('이음길로 돌아가 주세요. 이 창은 닫아도 됩니다')
  expect(page.text).not.toContain(new URL(good).searchParams.get('code'))
  await login
  expect(youtube.view()).toMatchObject({ waiting: false, found: { name: '가상 교회 채널' } })
  // 문은 한 번 쓰고 닫는다
  await expect(knock(good)).rejects.toThrow('ECONNREFUSED')
})

test('취소, 채널 없음, 권한 빠짐, refresh 없음이면 쉬운 말로 알리고 아무것도 저장하지 않는다', async () => {
  const youtube = make()
  youtube.saveKey(KEY)
  const bad: [Consent, string][] = [
    ['denied', '구글 로그인을 취소했습니다'],
    ['no-channel', '이 구글 계정에는 유튜브 채널이 없습니다'],
    ['partial', '유튜브 관리 권한에 체크'],
    ['no-refresh', '다시 로그인해 주세요'],
  ]
  for (const [consent, why] of bad) {
    fake.consent = consent
    await expect(youtube.login(), consent).rejects.toThrow(why)
    expect(youtube.view(), consent).toMatchObject({
      state: 'none',
      found: null,
      waiting: false,
      problem: expect.stringContaining(why),
    })
  }
  fake.consent = 'ok'
  fake.failNext('channels.list', { status: 401, reason: 'youtubeSignupRequired' })
  await expect(youtube.login()).rejects.toThrow('이 구글 계정에는 유튜브 채널이 없습니다')
  // 구글 클라우드에서 API 를 켜지 않고 로그인한 때
  fake.failNext('channels.list', { status: 403, reason: 'accessNotConfigured' })
  await expect(youtube.login()).rejects.toThrow('YouTube Data API v3')
  expect(settings.getSecret('secret.youtube')).toBeNull()
  // 다시 하면 앞의 이유는 지워진다
  await youtube.login()
  expect(youtube.view()).toMatchObject({ problem: '', found: { name: '가상 교회 채널' } })
})

test('같은 채널로 다시 로그인하면 묻지 않고, 다른 채널은 거절하며, 연결을 끊은 뒤에야 바꿀 수 있다', async () => {
  const youtube = await connected()
  const first = settings.getSecret('secret.youtube')
  expect(first).toMatchObject({ refresh: expect.stringMatching(/^fake-refresh-/) })
  expect(await youtube.login()).toEqual({
    text: '다시 로그인했습니다.',
    note: '유튜브에 다시 로그인했습니다',
  })
  expect(youtube.view()).toMatchObject({ state: 'ok', found: null })
  const second = settings.getSecret('secret.youtube')
  expect(second).not.toEqual(first)
  fake.consent = 'other'
  await expect(youtube.login()).rejects.toThrow('처음 확인한 채널과 다릅니다')
  // 하던 로그인은 그대로 이어진다
  expect(settings.getSecret('secret.youtube')).toEqual(second)
  expect((await youtube.api().playlists()).items).toHaveLength(7)
  expect(youtube.disconnect()).toMatchObject({ note: '유튜브 연결을 끊었습니다' })
  expect(youtube.view()).toMatchObject({ keySet: true, state: 'none', channel: null })
  expect(settings.getSecret('secret.youtube')).toBeNull()
  await youtube.login()
  youtube.confirm(youtube.view().found!.id)
  expect(youtube.view()).toMatchObject({ state: 'ok', channel: { name: '가상 다른 채널' } })
  youtube.close()
  // 켜자마자 확인하는 동안 연결을 끊으면, 늦게 온 답이 되살리지 않는다
  fake.scenario = 'slow'
  fake.slowMs = 50
  const again = make()
  expect(again.view().state).toBe('checking')
  again.disconnect()
  await new Promise((r) => setTimeout(r, 200))
  expect(again.view().state).toBe('none')
})

test('로그인은 5분, 채널 확인은 10분까지만 기다리고, 그만두거나 다시 누르면 앞의 것을 그만둔다', async () => {
  const urls: string[] = []
  const youtube = make({ openUrl: async (url) => void urls.push(url) })
  youtube.saveKey(KEY)
  const press = async () => {
    const n = urls.length
    const login = youtube.login()
    login.catch(() => {})
    await vi.waitFor(() => expect(urls).toHaveLength(n + 1))
    return { login }
  }
  const first = await press()
  clock.t += 5 * MIN - 1
  await new Promise((r) => setTimeout(r, 50))
  expect(youtube.view().waiting).toBe(true)
  clock.t += 1
  await expect(first.login).rejects.toThrow('5분')
  const second = await press()
  youtube.cancel()
  await expect(second.login).rejects.toThrow('로그인을 그만두었습니다')
  const third = await press()
  const fourth = await press()
  await expect(third.login).rejects.toThrow('다시 눌러')
  // 앞의 것이 끝나도 새로 누른 것은 이어서 기다린다
  expect(youtube.view()).toMatchObject({ waiting: true, problem: '' })
  await fetch(urls[3])
  await fourth.login
  // 쉬지 않고 두 번 누르면 브라우저는 뒤의 것만 연다
  const twice = [youtube.login(), youtube.login()]
  await expect(twice[0]).rejects.toThrow('다시 눌러')
  await vi.waitFor(() => expect(urls).toHaveLength(5))
  await fetch(urls[4])
  await twice[1]
  const found = youtube.view().found!
  clock.t += 10 * MIN
  await vi.waitFor(() => expect(youtube.view().found).toBeNull())
  expect(youtube.view().problem).toContain('10분')
  expect(() => youtube.confirm(found.id)).toThrow('다시 로그인')
  expect(settings.getSecret('secret.youtube')).toBeNull()
})

test('브라우저를 열지 못하면 알린다', async () => {
  const youtube = make({ openUrl: () => Promise.reject(new Error('0x80004005')) })
  youtube.saveKey(KEY)
  await expect(youtube.login()).rejects.toThrow('브라우저를 열지 못했습니다')
  expect(youtube.view().waiting).toBe(false)
})

test('켤 때 로그인이 풀려 있으면 expired 이고, 다시 로그인하면 채널을 묻지 않고 풀린다', async () => {
  ;(await connected()).close()
  fake.scenario = 'logged-out'
  const youtube = make()
  await state(youtube, 'expired')
  expect(() => youtube.api()).toThrow('유튜브 로그인이 풀렸습니다. 설정에서 다시 로그인해 주세요.')
  expect(youtube.view().channel).toMatchObject({ name: '가상 교회 채널' })
  // 상태가 바뀔 때만 한 줄
  expect(log.read().filter((l) => l.includes('"state":"expired"'))).toHaveLength(1)
  fake.scenario = 'normal'
  await youtube.login()
  expect(youtube.view()).toMatchObject({ state: 'ok', found: null })
})

test('인터넷이 안 되면 로그인 풀림이 아니라 offline 이고, 1분마다 다시 보아 되살아나면 ok', async () => {
  ;(await connected()).close()
  const before = count('token')
  fake.failNext('token', 'drop')
  const youtube = make()
  await state(youtube, 'offline')
  // 라이브러리가 혼자 여러 번 다시 하지 않는다. 다시 하는 것은 1분 뒤다
  await new Promise((r) => setTimeout(r, 50))
  expect(count('token')).toBe(before + 1)
  fake.failNext('channels.list', 'error')
  clock.t += MIN
  await vi.waitFor(() => expect(count('channels.list')).toBe(2))
  await new Promise((r) => setTimeout(r, 50))
  expect(youtube.view().state).toBe('offline')
  clock.t += MIN
  await state(youtube, 'ok')
  expect(log.read().filter((l) => l.includes('"state":"offline"'))).toHaveLength(1)
  // 그 뒤로는 6시간마다 본다
  const seen = count('token')
  clock.t += 6 * HOUR - 1
  await new Promise((r) => setTimeout(r, 50))
  expect(count('token')).toBe(seen)
  fake.scenario = 'logged-out'
  clock.t += 1
  await state(youtube, 'expired')
})

test('사용량을 다 써 채널을 못 읽어도 로그인은 살아 있는 것이고, 채널이 없어졌으면 other 다', async () => {
  ;(await connected()).close()
  fake.scenario = 'quota'
  const youtube = make()
  await state(youtube, 'ok')
  youtube.close()
  fake.scenario = 'normal'
  fake.failNext('channels.list', { status: 401, reason: 'youtubeSignupRequired' })
  const gone = make()
  await state(gone, 'other')
  expect(() => gone.api()).toThrow('처음 확인한 채널')
})

test('토큰이 만료되면 한 번 새로 받아 이어지고, 겹친 요청도 새로 받기는 한 번이다', async () => {
  const youtube = await connected()
  const api = youtube.api()
  fake.expireTokens()
  const from = fake.requests.length
  expect((await api.playlists()).items).toHaveLength(7)
  expect(fake.requests.slice(from)).toEqual(['playlists.list', 'token', 'playlists.list'])
  fake.expireTokens()
  const before = count('token')
  await Promise.all([api.playlists(), api.broadcasts('upcoming'), api.broadcasts('completed')])
  expect(count('token')).toBe(before + 1)
  // 옛 토큰으로 보낸 요청의 답(401)이 새로 받은 뒤에 늦게 와도 또 받지 않는다
  fake.expireTokens()
  fake.scenario = 'slow'
  fake.slowMs = 100
  const asked = fake.requests.length
  const late = api.broadcasts('active')
  await vi.waitFor(() => expect(fake.requests).toHaveLength(asked + 1))
  fake.scenario = 'normal'
  await api.playlists()
  await late
  expect(count('token')).toBe(before + 2)
  // 새 토큰도 받지 않으면 더 두드리지 않고 로그인 풀림으로 본다
  fake.scenario = 'logged-out'
  await expect(api.playlists()).rejects.toThrow('유튜브 로그인이 풀렸습니다')
  expect(youtube.view().state).toBe('expired')
})

test('유튜브 오류는 쉬운 말로 바꾸고, 됐는지 모르는 것(5xx·끊김·시간 초과)을 따로 알린다', async () => {
  const youtube = await connected({ askMs: 200 })
  const api = youtube.api()
  const fail = async (job: Promise<unknown>) => {
    const e = await job.then(
      () => undefined,
      (e: unknown) => e as YoutubeError,
    )
    expect(e).toBeInstanceOf(YoutubeError)
    return { text: e!.message, status: e!.status, reason: e!.reason, maybe: e!.maybe }
  }
  const make = () => api.insertStream('이음길 전용')
  const slow = '유튜브가 잠깐 답하지 않습니다. 잠시 뒤 다시 눌러 주세요.'
  fake.scenario = 'no-live'
  expect(await fail(make())).toEqual({
    text: '이 채널은 아직 라이브를 켜지 않았습니다. 유튜브 스튜디오에서 라이브를 신청하면 하루쯤 뒤에 됩니다.',
    status: 403,
    reason: 'liveStreamingNotEnabled',
    maybe: false,
  })
  fake.scenario = 'quota'
  expect((await fail(make())).text).toContain('오후 4~5시에 다시 채워집니다')
  fake.scenario = 'normal'
  fake.failNext('liveStreams.insert', 'error')
  expect(await fail(make())).toMatchObject({ text: slow, status: 503, maybe: true })
  fake.failNext('liveStreams.insert', 'drop')
  expect(await fail(make())).toMatchObject({ text: slow, status: 0, maybe: true })
  fake.scenario = 'slow'
  fake.slowMs = 400
  expect(await fail(make())).toMatchObject({ text: slow, status: 0, maybe: true })
  // 만들었는데 답만 못 받은 것이 둘이다. 그래서 '확실히 안 됨'으로 알리면 안 된다
  expect(fake.writes.filter((w) => w.op === 'liveStreams.insert')).toHaveLength(2)
  fake.scenario = 'normal'
  fake.failNext('liveBroadcasts.list', { status: 400, reason: 'someNewReason' })
  expect((await fail(api.broadcasts('active'))).text).toBe(
    '유튜브가 요청을 받지 않았습니다(400 someNewReason).',
  )
  fake.failNext('liveBroadcasts.list', { status: 403, reason: '이상한 글 <b>' })
  expect((await fail(api.broadcasts('active'))).reason).toBe('')
  // 토큰을 못 받아 보내지도 못한 것은 확실히 안 된 것이다
  fake.expireTokens()
  fake.failNext('token', 'error')
  expect(await fail(make())).toMatchObject({ text: slow, maybe: false })
  fake.scenario = 'slow'
  expect(await fail(make())).toMatchObject({ text: slow, maybe: false })
  expect(fake.writes.filter((w) => w.op === 'liveStreams.insert')).toHaveLength(2)
  expect(
    log
      .read()
      .filter((l) => l.includes('youtube-fail'))
      .at(-1),
  ).toContain('"ask":"liveStreams.insert","status":0')
})

test('방송 도우미: 만들고, 걸고, 고치고, 지우고, 빈 스트림 ID 로는 걸지 않는다', async () => {
  const youtube = await connected()
  const api = youtube.api()
  const stream = await api.insertStream('이음길 전용')
  expect(stream.key).toMatch(/^fake-/)
  expect(await api.stream(stream.id)).toEqual(stream)
  expect(await api.stream('없음')).toBeUndefined()
  const made = await api.insertBroadcast({
    title: '가상 설교｜2026.12.27 주일2부예배',
    description: '설명',
    categoryId: '29',
    scheduledStartTime: '2026-12-27T11:30:00+09:00',
    privacyStatus: 'private',
  })
  expect(made).toMatchObject({
    title: '가상 설교｜2026.12.27 주일2부예배',
    scheduledStartTime: '2026-12-27T02:30:00Z',
    lifeCycleStatus: 'created',
    privacyStatus: 'private',
    boundStreamId: '',
  })
  // 자동 시작은 켜고, 자동 끝과 모니터 화면은 끈다(PLAN 「방송 준비」)
  expect(fake.broadcasts.get(made.id)?.contentDetails).toMatchObject({
    enableAutoStart: true,
    enableAutoStop: false,
    monitorStream: { enableMonitorStream: false },
  })
  await expect(api.bindBroadcast(made.id, '')).rejects.toThrow('전용 스트림 키')
  expect(count('liveBroadcasts.bind')).toBe(0)
  expect(await api.bindBroadcast(made.id, stream.id)).toMatchObject({
    boundStreamId: stream.id,
    lifeCycleStatus: 'ready',
  })
  // 사람이 한도까지 적은 설명도 잘리지 않고 그대로 돌아가야 한다. 이모지는 코드로 세면 두 글자다
  const long = '\u{1F3B5}'.repeat(5000)
  fake.studio.describe(made.id, long)
  const seen = (await api.broadcast(made.id))!
  // 빠진 칸을 지우는 유튜브라도 설명과 카테고리가 남게 모두 보낸다
  fake.updateClears = true
  await api.editBroadcast(made.id, { ...seen, title: '고친 제목' })
  expect(await api.broadcast(made.id)).toMatchObject({
    title: '고친 제목',
    description: long,
    categoryId: '29',
    privacyStatus: 'private',
  })
  expect(await api.setPrivacy(made.id, 'unlisted')).toMatchObject({ privacyStatus: 'unlisted' })
  const upcoming = await api.broadcasts('upcoming')
  expect(upcoming.more).toBe(false)
  expect(upcoming.items.map((b) => b.title)).toEqual(['가상 특별집회', '고친 제목'])
  await api.deleteBroadcast(made.id)
  expect(await api.broadcast(made.id)).toBeUndefined()
  expect(fake.writes.every((w) => w.by === 'api')).toBe(true)
})

test('재생목록·영상·썸네일 도우미: 다음 쪽까지 읽고, 10쪽이 넘으면 다 못 봤다고 알린다', async () => {
  const youtube = await connected()
  const api = youtube.api()
  const list = (await api.playlists()).items.find((p) => p.title === '2부주일예배')!
  const past = (await api.broadcasts('completed')).items
  expect(past).toHaveLength(7)
  const latest = past.toSorted((a, b) => b.actualStartTime.localeCompare(a.actualStartTime))[0]
  expect(await api.video(latest.id)).toMatchObject({
    categoryId: '29',
    description: '가상 설명 1주 전',
  })
  const { id } = await api.insertBroadcast({
    title: '가상 설교',
    scheduledStartTime: '2026-12-27T11:30:00+09:00',
    privacyStatus: 'private',
  })
  expect(await api.inPlaylist(list.id, id)).toBe(false)
  await api.addToPlaylist(list.id, id)
  expect(await api.inPlaylist(list.id, id)).toBe(true)
  // 이미 있다는 답은 된 것이다
  fake.failNext('playlistItems.insert', { status: 409, reason: 'videoAlreadyInPlaylist' })
  await api.addToPlaylist(list.id, id)
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)])
  await api.setThumbnail(id, 'image/png', png)
  expect(fake.thumbnails.get(id)).toBe(png.length)
  fake.failNext('thumbnails.set', { status: 403, reason: 'forbidden' })
  await expect(api.setThumbnail(id, 'image/png', png)).rejects.toThrow('전화번호 인증')
  for (let i = 0; i < 500; i++) fake.studio.add({ title: `예약 ${i}` })
  expect(await api.broadcasts('upcoming')).toMatchObject({ more: true })
})

test('유튜브 시계: PC 시계가 틀려도 유튜브 기준 지금 시각을 안다', async () => {
  const pc = { ahead: 0 }
  const youtube = await connected({ now: () => clock.t + pc.ahead })
  pc.ahead = HOUR
  await youtube.api().playlists()
  expect(Math.abs(youtube.clock() - clock.t)).toBeLessThan(1000)
})

test('열쇠 파일은 데스크톱 앱 것만 받고, 다른 열쇠로 바꾸면 채널은 두고 다시 로그인하게 한다', async () => {
  const youtube = make()
  const key = (id: string, secret: string) =>
    JSON.stringify({ installed: { client_id: id, client_secret: secret } })
  const bad: [unknown, string][] = [
    ['그냥 글 fake-client-secret', '열쇠 파일을 읽지 못했습니다'],
    [KEY.replace('installed', 'web'), '데스크톱 앱'],
    ['[]', '열쇠 파일이 아닙니다'],
    [key('', 'fake-client-secret'), '열쇠 파일이 아닙니다'],
    [key('fake-client-id', '줄\n바꿈 있는 값'), '열쇠 파일이 아닙니다'],
    [key('fake-client-id', 'a'.repeat(300)), '열쇠 파일이 아닙니다'],
    [undefined, '열쇠 파일을 읽지 못했습니다'],
  ]
  for (const [text, why] of bad) {
    const e = (() => {
      try {
        youtube.saveKey(text)
      } catch (e) {
        return (e as Error).message
      }
    })()
    expect(e).toContain(why)
    expect(e).not.toContain('fake-client-secret')
  }
  expect(youtube.view().keySet).toBe(false)
  youtube.saveKey(KEY)
  await youtube.login()
  youtube.confirm(youtube.view().found!.id)
  // 같은 파일을 또 넣으면 바뀐 것이 없다
  expect(youtube.saveKey(KEY)).toEqual({ text: '이미 넣은 열쇠 파일입니다.' })
  expect(youtube.view().state).toBe('ok')
  // 같은 열쇠의 비밀값만 새로 받았으면 로그인이 이어지고, 맞는지 바로 확인한다
  const before = count('token')
  youtube.saveKey(key('fake-client-id.apps.googleusercontent.com', 'fake-new-secret'))
  await vi.waitFor(() => expect(count('token')).toBe(before + 1))
  expect(youtube.view().state).toBe('ok')
  youtube.saveKey(key('fake-other-client-id', 'fake-other-secret'))
  expect(youtube.view()).toMatchObject({ state: 'expired', channel: { name: '가상 교회 채널' } })
  await youtube.login()
  expect(youtube.view()).toMatchObject({ state: 'ok', found: null })
})

test('겹쳐 할 수 없는 일은 앞의 것이 끝날 때까지 막는다', async () => {
  const youtube = make()
  let finish = () => {}
  const first = youtube.alone('전용 스트림 키 만들기', () => new Promise<void>((r) => (finish = r)))
  await expect(youtube.alone('방송 준비', async () => {})).rejects.toThrow('전용 스트림 키 만들기')
  finish()
  await first
  expect(await youtube.alone('방송 준비', async () => '됨')).toBe('됨')
  await expect(youtube.alone('방송 준비', () => Promise.reject(new Error('실패')))).rejects.toThrow(
    '실패',
  )
  expect(await youtube.alone('방송 준비', async () => '됨')).toBe('됨')
})

test('열쇠와 토큰은 저장한 것(잠긴 글)·로그·화면 어디에도 그대로 나오지 않는다', async () => {
  const youtube = await connected()
  fake.expireTokens()
  await youtube.api().playlists()
  fake.failNext('token', { status: 401, reason: 'invalid_client' })
  fake.expireTokens()
  await expect(youtube.api().playlists()).rejects.toThrow('열쇠 파일을 받지 않습니다')
  expect(youtube.view().state).toBe('expired')
  await expect(youtube.login()).resolves.toBeTruthy()
  const all = everything(youtube.view())
  const secrets = [...fake.secrets, 'fake-client-secret', 'fake-client-id']
  expect(secrets.length).toBeGreaterThan(5)
  for (const secret of secrets) expect(all, secret).not.toContain(secret)
  // 잠긴 글로는 들어 있다(시험이 빈 것을 본 것이 아닌지)
  expect(settings.getSecret('secret.google')).toMatchObject({ secret: 'fake-client-secret' })
  expect(log.read().join()).toContain('invalid_client')
})

test('ID 로 물었는데 다른 것이 오면 쓰지 않는다. 그 ID 로 고치거나 지우면 사람의 방송이 바뀐다', async () => {
  const api = youtubeApi({
    base: fake.url,
    token: async () => 'fake-token',
    askMs: 1000,
    log,
    date: () => {},
    lost: () => {},
  })
  const answer = vi.spyOn(globalThis, 'fetch')
  closers.push(() => answer.mockRestore())
  const both = () => Response.json({ items: [{ id: 'theirs' }, { id: 'mine' }] })
  answer.mockImplementation(async () => both())
  expect((await api.broadcast('mine'))?.id).toBe('mine')
  expect(await api.broadcast('gone')).toBeUndefined()
})
