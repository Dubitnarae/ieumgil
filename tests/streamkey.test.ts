// 이음길 전용 스트림 키를 가상 유튜브와 가상 OBS 에 붙여 확인한다: 만들고, OBS 에 넣고, 사람의 원래 키로 되돌린다.
// 설정 화면이 부르는 서버 기능(누가 부를 수 있는지, 비밀값이 새지 않는지)도 여기서 본다.
// 실제 구글과 OBS 로 나가지 않게 주소를 늘 넣어 준다.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { linkObs, READS, WRITES } from '../apps/desktop/src/modules/broadcast/obs.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Me } from '../packages/shared/api.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { FAKE_SECRET, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PW = 'fake-obs-password'
/** 가상 OBS 에 처음부터 들어 있는, 사람이 쓰던 키 */
const OLD = 'fake-old-key-0000'
let yt: FakeYoutube
let obs: FakeObs
let db: Db
let log: Log
let settings: Settings
let broadcast: ReturnType<typeof createBroadcast>
let server: Awaited<ReturnType<typeof startServer>> | undefined
/** true 면 비밀값을 잠그지 못한다 */
let broken = false

beforeEach(async () => {
  broken = false
  yt = await startFakeYoutube()
  obs = await startFakeObs({ password: PW })
  db = openDb(':memory:')
  settings = openSettings(db, {
    ...FAKE_SECRET,
    seal(text) {
      if (broken) throw new Error('잠금 고장')
      return FAKE_SECRET.seal(text)
    },
  })
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PW })
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  broadcast = createBroadcast({
    ...fakePictures(),
    db,
    folder: join(tmpdir(), 'ieumgil-thumbnails'),
    settings,
    log,
    retry: () => 50,
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
})
afterEach(async () => {
  server?.close()
  server = undefined
  broadcast.close()
  await obs.close()
  await yt.close()
  db.close()
})

async function login() {
  const { youtube } = broadcast
  await youtube.login()
  youtube.confirm(youtube.view().found!.id)
}
const obsUp = () => vi.waitFor(() => expect(broadcast.choices()).not.toBeNull(), { timeout: 2000 })
/** OBS 와 이어지고 유튜브 채널까지 연결된 데서 시작한다 */
async function ready() {
  broadcast.youtube.saveKey(KEY)
  await login()
  await obsUp()
  return broadcast.streamKey
}
/** OBS 가 꺼지고 이음길도 그것을 안 때까지 */
async function off() {
  await obs.kill()
  await vi.waitFor(() => expect(broadcast.choices()).toBeNull())
}
/** 유튜브에 있는 이음길 전용 스트림의 키, 만든 차례대로 */
const made = () =>
  [...yt.streams.values()]
    .filter((s) => s.snippet.title === '이음길 전용')
    .map((s) => s.cdn.ingestionInfo.streamName)
const sets = () => obs.requests.filter((r) => r === 'SetStreamServiceSettings').length

test('전용 키 만들기: 끝 4자리만 보이고, 겹쳐 눌러도 하나만 만들며, 이미 있으면 새로 만들지 않는다', async () => {
  const { streamKey } = broadcast
  await expect(streamKey.make(false)).rejects.toThrow('유튜브에 로그인해 주세요')
  await ready()
  expect(await streamKey.view()).toEqual({
    tail: '',
    otherChannel: false,
    obs: 'other',
    original: false,
  })
  expect(streamKey.streamId()).toBe('')
  const both = await Promise.allSettled([streamKey.make(false), streamKey.make(false)])
  expect(both).toMatchObject([
    { status: 'fulfilled', value: { note: '이음길 전용 스트림 키를 만들었습니다' } },
    { status: 'rejected', reason: { message: expect.stringContaining('하는 중입니다') } },
  ])
  const again = await streamKey.make(false)
  expect(again.text).toContain('이미')
  expect(again.note).toBeUndefined()
  const [key, ...more] = made()
  expect(more).toEqual([])
  const view = await streamKey.view()
  expect(view.tail).toBe(key.slice(-4))
  expect(JSON.stringify(view)).not.toContain(key)
  expect(yt.streams.get(streamKey.streamId())?.cdn.ingestionInfo.streamName).toBe(key)
  // 만들기만 하고 OBS 는 건드리지 않는다
  expect(sets()).toBe(0)
})

test('OBS에 넣기: 사람의 원래 설정을 보관한 뒤 넣고, 두 번째는 이미 되어 있다고 하며, 되돌리면 그대로 돌아온다', async () => {
  const streamKey = await ready()
  await expect(streamKey.put()).rejects.toThrow('먼저 [전용 스트림 키 만들기]')
  await expect(streamKey.restore()).rejects.toThrow('되돌릴 원래 키가 없습니다')
  await streamKey.make(false)
  const before = obs.service
  expect(await streamKey.put()).toMatchObject({ note: 'OBS에 이음길 전용 스트림 키를 넣었습니다' })
  expect(obs.service).toMatchObject({
    type: 'rtmp_common',
    settings: {
      service: 'YouTube - RTMPS',
      server: 'rtmps://a.rtmps.youtube.com:443/live2',
      key: made()[0],
    },
  })
  expect(await streamKey.view()).toMatchObject({ obs: 'ours', original: true })
  const second = await streamKey.put()
  expect(second.text).toContain('이미')
  expect(second.note).toBeUndefined()
  expect(sets()).toBe(1)
  expect(await streamKey.restore()).toMatchObject({ note: 'OBS를 원래 스트림 키로 되돌렸습니다' })
  expect(obs.service).toEqual(before)
  expect(await streamKey.view()).toMatchObject({ obs: 'other', original: true })
  // 이미 되돌렸으면 다시 넣지 않는다
  expect((await streamKey.restore()).note).toBeUndefined()
  expect(sets()).toBe(2)
})

test('전용 키를 새것으로 바꿔 넣은 뒤 되돌려도 사람의 원래 키로 돌아간다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  expect(await streamKey.make(true)).toMatchObject({
    note: '이음길 전용 스트림 키를 새로 만들었습니다',
  })
  const [first, second] = made()
  // OBS 에는 아직 앞의 키가 있다
  expect(obs.service.settings.key).toBe(first)
  expect(await streamKey.view()).toMatchObject({ tail: second.slice(-4), obs: 'other' })
  await streamKey.put()
  expect(obs.service.settings.key).toBe(second)
  await streamKey.restore()
  expect(obs.service.settings.key).toBe(OLD)
})

test('사람이 OBS 의 키를 바꿨으면 되돌리기가 그것을 덮지 않고, 다음에 넣을 때 그것을 원래 설정으로 보관한다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  const mine = {
    type: 'rtmp_custom',
    settings: { server: 'rtmp://live.example/app', key: 'fake-custom-key', use_auth: false },
  }
  obs.setService(mine.type, mine.settings)
  expect((await streamKey.restore()).text).toContain('그대로 두었습니다')
  expect(obs.service).toEqual(mine)
  await streamKey.put()
  expect(obs.service).toMatchObject({ type: 'rtmp_common', settings: { key: made()[0] } })
  await streamKey.restore()
  expect(obs.service).toEqual(mine)
})

test('사람이 다른 방식(HLS)을 쓰고 있었어도 전용 키는 RTMPS 로 나가고, 되돌리면 HLS 로 나간다', async () => {
  const streamKey = await ready()
  const hls = { service: 'YouTube - HLS', server: 'https://a.example/hls', key: 'fake-hls-key' }
  obs.setService('rtmp_common', hls)
  expect(obs.protocol).toBe('HLS')
  await streamKey.make(false)
  await streamKey.put()
  expect(obs.protocol).toBe('RTMPS')
  // 전용 키를 넣은 뒤 사람이 서비스만 바꿔도, 다시 넣으면 바로잡고 원래 설정은 그대로 둔다
  obs.setService('rtmp_common', { ...hls, key: made()[0] })
  expect(await streamKey.view()).toMatchObject({ obs: 'other' })
  await streamKey.put()
  expect(obs.protocol).toBe('RTMPS')
  await streamKey.restore()
  expect(obs.protocol).toBe('HLS')
  expect(obs.service.settings).toMatchObject(hls)
})

test('OBS 의 키가 비어 있으면 앞서 보관한 원래 설정을 빈 것으로 덮지 않고, 되돌릴 수 있다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  const empty = () => obs.setService('rtmp_common', { service: 'YouTube - RTMPS', key: '' })
  empty()
  await streamKey.put()
  empty()
  await streamKey.restore()
  expect(obs.service.settings.key).toBe(OLD)
})

test('송출 중이거나 OBS 가 꺼져 있으면 넣지도 되돌리지도 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  obs.startStream()
  await expect(streamKey.put()).rejects.toThrow('송출 중에는')
  expect(await streamKey.view()).toMatchObject({ obs: 'other', original: false })
  obs.stopStream()
  // 확인한 바로 뒤에 송출이 시작되면 OBS 가 거절하고, 그 이유도 쉬운 말로 알린다
  const { push } = obs.requests
  obs.requests.push = (...names) => {
    if (names[0] === 'SetStreamServiceSettings') obs.startStream()
    return push.apply(obs.requests, names)
  }
  await expect(streamKey.put()).rejects.toThrow('송출 중에는')
  obs.requests.push = push
  expect(obs.service.settings.key).toBe(OLD)
  obs.stopStream()
  await streamKey.put()
  obs.startStream()
  await expect(streamKey.restore()).rejects.toThrow('송출 중에는')
  expect(obs.service.settings.key).toBe(made()[0])
  await off()
  expect(await streamKey.view()).toMatchObject({ obs: 'off', original: true })
  await expect(streamKey.put()).rejects.toThrow('OBS를 켠 뒤 다시 눌러 주세요')
})

test('송출 중에는 전용 키를 새것으로 바꾸지 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await obsUp()
  obs.startStream()
  await vi.waitFor(() => expect(broadcast.air.onAir()).toBe(true))
  await expect(streamKey.make(true)).rejects.toThrow('전용 키를 바꿀 수 없습니다')
  expect(made()).toHaveLength(1)
  obs.stopStream()
  await vi.waitFor(() => expect(broadcast.air.onAir()).toBe(false))
  await streamKey.make(true)
  expect(made()).toHaveLength(2)
})

test('주소도 키도 비어 있는 직접 입력 설정은 사람의 원래 키로 보관하지 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  obs.setService('rtmp_custom', { server: '', key: '' })
  await streamKey.put()
  expect(await streamKey.view()).toMatchObject({ obs: 'ours', original: false })
})

test('원래 설정을 잠가서 보관하지 못하면 OBS 를 바꾸지 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  broken = true
  await expect(streamKey.put()).rejects.toThrow('잠그지 못했습니다')
  expect(sets()).toBe(0)
  expect(obs.service.settings.key).toBe(OLD)
})

test('넣은 뒤 다시 읽어 키가 다르면 됐다고 하지 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  let reads = 0
  const { push } = obs.requests
  obs.requests.push = (...names) => {
    // 넣은 뒤 다시 읽을 때(두 번째 읽기) 다른 키가 들어 있다
    if (names[0] === 'GetStreamServiceSettings' && ++reads === 2)
      obs.setService('rtmp_common', { service: 'YouTube - RTMPS', key: 'fake-someone-else' })
    return push.apply(obs.requests, names)
  }
  await expect(streamKey.put()).rejects.toThrow('OBS의 설정 → 방송을 확인')
})

test('다른 채널로 바꿔 연결하면 앞 채널에서 만든 키는 쓰지 않고, 새로 만들어도 사람의 원래 키를 잃지 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  broadcast.youtube.disconnect()
  expect(streamKey.streamId()).toBe('')
  // 로그인하지 않았을 뿐이면 다른 채널의 키라고 하지 않는다
  expect(await streamKey.view()).toMatchObject({ otherChannel: false, obs: 'ours' })
  yt.consent = 'other'
  await login()
  // OBS 에 앞 채널의 키가 들어 있는 것을 맞게 들어 있다고 하면 방송이 앞 채널로 나간다
  expect(await streamKey.view()).toMatchObject({ otherChannel: true, obs: 'other' })
  expect(streamKey.streamId()).toBe('')
  await expect(streamKey.put()).rejects.toThrow('먼저 [전용 스트림 키 만들기]')
  await streamKey.make(false)
  expect(made()).toHaveLength(2)
  expect(await streamKey.view()).toMatchObject({ otherChannel: false, obs: 'other' })
  await streamKey.put()
  expect(obs.service.settings.key).toBe(made()[1])
  await streamKey.restore()
  expect(obs.service.settings.key).toBe(OLD)
})

test('껐다 켜도 전용 키와 원래 설정을 기억한다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  broadcast.close()
  broadcast = createBroadcast({
    ...fakePictures(),
    db,
    folder: join(tmpdir(), 'ieumgil-thumbnails'),
    settings,
    retry: () => 50,
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
  const again = broadcast.streamKey
  await vi.waitFor(async () => expect((await again.view()).obs).toBe('ours'), { timeout: 2000 })
  expect(yt.streams.get(again.streamId())?.snippet.title).toBe('이음길 전용')
  await again.restore()
  expect(obs.service.settings.key).toBe(OLD)
})

test('전용 키를 다루는 동안 OBS 에 쓰는 요청은 SetStreamServiceSettings 하나뿐이고, 허용하지 않은 요청은 보내지 않는다', async () => {
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  await streamKey.make(true)
  await streamKey.put()
  await streamKey.restore()
  const asked = new Set(obs.requests)
  for (const r of READS) asked.delete(r)
  // 음량 플러그인을 찾아보는 것은 아무것도 바꾸지 않는다
  asked.delete('CallVendorRequest')
  expect(obs.dock.asked.filter((r) => r !== 'get_loudness')).toEqual([])
  expect([...asked]).toEqual(['SetStreamServiceSettings'])
  expect([...WRITES]).toEqual([
    'SetStreamServiceSettings',
    'SetCurrentProgramScene',
    'StartStream',
    'StopStream',
  ])
  const none = () => {}
  const link = linkObs(
    { url: obs.url, password: PW },
    { change: none, meters: none, loudness: none, frames: none, shot: none },
  )
  try {
    await vi.waitFor(() => expect(link.seen.link).toBe('on'), { timeout: 2000 })
    await expect(link.ask('RemoveScene', { sceneName: '본 화면' })).rejects.toThrow(
      '보내지 않는 요청',
    )
    // 다른 플러그인에도 무엇이든 시킬 수 있는 요청이라 이 길로는 보내지 않는다
    const vendor = { vendorName: '다른 플러그인', requestType: '아무것' }
    await expect(link.ask('CallVendorRequest', vendor)).rejects.toThrow('보내지 않는 요청')
  } finally {
    link.close()
  }
  expect(obs.requests).not.toContain('RemoveScene')
})

test('스트림 키는 전용 키도 사람의 키도 저장한 것(잠긴 글)·로그·화면·오류 글에 그대로 나오지 않는다', async () => {
  const streamKey = await ready()
  const said: unknown[] = []
  const tell = async (job: Promise<unknown>) =>
    said.push(await job.catch((e: Error) => [e.message, e.stack]))
  await tell(streamKey.make(false))
  await tell(streamKey.put())
  await tell(streamKey.view())
  await tell(streamKey.make(true))
  await tell(streamKey.restore())
  obs.startStream()
  await tell(streamKey.put())
  obs.stopStream()
  await vi.waitFor(() => expect(broadcast.air.onAir()).toBe(false))
  yt.failNext('liveStreams.insert', 'drop')
  await tell(streamKey.make(true))
  await off()
  await tell(streamKey.put())
  await tell(streamKey.view())
  expect(said).toHaveLength(9)
  const all = JSON.stringify([
    db.sql.prepare('SELECT * FROM settings').all(),
    log.read(),
    broadcast.status(),
    said,
  ])
  expect(made()).toHaveLength(3)
  for (const secret of [...yt.secrets, OLD, PW]) expect(all, secret).not.toContain(secret)
  // 잠긴 글로는 들어 있다(시험이 빈 것을 본 것이 아닌지)
  expect(settings.getSecret('secret.obs.original')).toMatchObject({
    streamServiceSettings: { key: OLD },
  })
})

const serve = async () =>
  (server = await startServer({
    db,
    log,
    settings,
    uiDir: mkdtempSync(join(tmpdir(), 'ieumgil-')),
    port: 0,
    modules: [broadcast],
    broadcast,
  }))

test('설정 화면의 서버 기능: 방송실 PC 에서 처음부터 끝까지 하면 바꾼 것이 기록에 남고, 화면으로 가는 글 어디에도 비밀값이 없다', async () => {
  const { url } = await serve()
  await obsUp()
  const { call, seen } = await joinServer(url)
  const ask = async (name: string, ...args: unknown[]) => {
    const { value, error } = await call(name, ...args)
    return error ?? value
  }
  expect(await ask('youtubeLogin')).toContain('열쇠 파일(JSON)')
  // 깨진 파일의 내용을 오류 글에 옮기지 않는다
  expect(await ask('saveGoogleKey', KEY.slice(0, -5))).toContain('읽지 못했습니다')
  expect(await ask('saveGoogleKey', KEY)).toContain('[구글로 로그인]')
  expect(await ask('youtubeLogin')).toContain('확인해 주세요')
  const { found } = await ask('youtube')
  expect(found.name).toBe('가상 교회 채널')
  expect(await ask('youtubeConfirm', '다른-채널')).toContain('다시 로그인')
  expect(await ask('youtubeConfirm', found.id)).toBe('유튜브 채널을 연결했습니다.')
  expect(await ask('putStreamKey')).toContain('먼저 [전용 스트림 키 만들기]')
  expect(await ask('makeStreamKey', false)).toContain('만들었습니다')
  // 새로 바꾸는 것은 true 라고 분명히 적었을 때만
  expect(await ask('makeStreamKey', 'yes')).toContain('이미')
  expect(await ask('putStreamKey')).toBe('OBS에 이음길 전용 키를 넣었습니다.')
  expect(await ask('putStreamKey')).toContain('이미')
  expect(await ask('streamKey')).toEqual({
    tail: made()[0].slice(-4),
    otherChannel: false,
    obs: 'ours',
    original: true,
  })
  expect(await ask('makeStreamKey', true)).toContain('만들었습니다')
  obs.startStream()
  expect(await ask('restoreStreamKey')).toContain('송출 중에는')
  obs.stopStream()
  expect(await ask('restoreStreamKey')).toContain('되돌렸습니다')
  yt.scenario = 'logged-out'
  expect(await ask('makeStreamKey', true)).toContain('로그인이 풀렸습니다')
  yt.scenario = 'normal'
  yt.consent = 'other'
  expect(await ask('youtubeLogin')).toContain('처음 확인한 채널과 다릅니다')
  expect(await ask('youtubeDisconnect')).toBe('유튜브 연결을 끊었습니다.')
  expect(await ask('youtube')).toMatchObject({ keySet: true, state: 'none', channel: null })

  await vi.waitFor(() =>
    expect(seen.journal.map((j) => j.text)).toEqual([
      '설정: 유튜브 열쇠 파일을 넣었습니다',
      '설정: 유튜브 채널 「가상 교회 채널」을 연결했습니다',
      '설정: 이음길 전용 스트림 키를 만들었습니다',
      '설정: OBS에 이음길 전용 스트림 키를 넣었습니다',
      '설정: 이음길 전용 스트림 키를 새로 만들었습니다',
      '설정: OBS를 원래 스트림 키로 되돌렸습니다',
      '설정: 유튜브 연결을 끊었습니다',
    ]),
  )
  expect(seen.journal[0]).toMatchObject({ kind: 'note', module: 'broadcast', who: '방송실 PC' })
  const everything = [
    ...seen.raw,
    ...log.read(),
    JSON.stringify(db.journal(100)),
    JSON.stringify(db.sql.prepare('SELECT * FROM settings').all()),
  ].join('\n')
  const secrets = [...yt.secrets, OLD, PW, 'fake-client-secret', 'fake-client-id']
  expect(secrets.length).toBeGreaterThan(8)
  for (const secret of secrets) expect(everything, secret).not.toContain(secret)
})

test('휴대폰은 새로 만들거나 연결을 바꾸지 못하고, 관리자가 아닌 사람은 하나도 바꾸지 못한다', async () => {
  const { api } = await serve()
  const streamKey = await ready()
  await streamKey.make(false)
  await streamKey.put()
  const before = [yt.requests.length, obs.requests.length, db.journal(100).length]
  const phone: Me = { name: '휴대폰', role: 'admin', local: false }
  const volunteer: Me = { name: '봉사자', role: 'volunteer', local: true }
  const jobs: [string, (me: Me) => unknown][] = [
    ['saveGoogleKey', (me) => api.saveGoogleKey(me, KEY)],
    ['youtubeLogin', (me) => api.youtubeLogin(me)],
    ['youtubeCancel', (me) => api.youtubeCancel(me)],
    ['youtubeConfirm', (me) => api.youtubeConfirm(me, 'UCfake-church-channel-00')],
    ['youtubeDisconnect', (me) => api.youtubeDisconnect(me)],
    ['makeStreamKey', (me) => api.makeStreamKey(me, true)],
    ['putStreamKey', (me) => api.putStreamKey(me)],
    ['restoreStreamKey', (me) => api.restoreStreamKey(me)],
  ]
  for (const [name, job] of jobs) {
    // OBS 에 넣고 되돌리는 것은 휴대폰의 관리자도 한다(access.test.ts)
    if (!/^(put|restore)/.test(name))
      await expect(job(phone), name).rejects.toThrow('방송실 PC에서만 바꿀 수 있습니다')
    await expect(job(volunteer), name).rejects.toThrow('관리자만 바꿀 수 있습니다')
  }
  expect(yt.requests).toHaveLength(before[0])
  expect(obs.requests.filter((r) => r.startsWith('Set'))).toHaveLength(1)
  expect(db.journal(100)).toHaveLength(before[2])
  expect(api.youtube(phone)).toMatchObject({ state: 'ok', channel: { name: '가상 교회 채널' } })
  expect(await api.streamKey(phone)).toMatchObject({ obs: 'ours', original: true })
})

test('유튜브 로그인 상태는 OBS 가 꺼져 있어도 방송의 숫자 칸에 보인다', async () => {
  const shown = () => broadcast.status().metrics.find((m) => m.id === 'youtube')
  expect(shown()).toEqual({
    id: 'youtube',
    label: '유튜브',
    value: '로그인 필요',
    sub: '설정 → 유튜브',
  })
  await ready()
  expect(shown()).toMatchObject({ value: '로그인됨', sub: '가상 교회 채널' })
  expect(broadcast.status().headline).toBe('송출 안 함')
  await off()
  expect(shown()).toMatchObject({ value: '로그인됨' })
  yt.scenario = 'logged-out'
  await expect(broadcast.youtube.api().playlists()).rejects.toThrow('로그인이 풀렸습니다')
  expect(shown()).toMatchObject({ value: '로그인 풀림', sub: '설정에서 다시 로그인해 주세요' })
})
