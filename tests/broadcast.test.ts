// 방송 모듈을 가상 OBS 에 붙여 Phase 1 완료 기준을 확인한다.
// 시간이 지나야 뜨는 경고는 실제로 기다리지 않고 시계(clock)를 돌린다.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { Hub } from '../apps/desktop/src/hub/hub.ts'
import { overall } from '../apps/desktop/src/hub/overall.ts'
import { openLog } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { READS, retryMs } from '../apps/desktop/src/modules/broadcast/obs.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Board, NewJournal, ObsInput, ServerMessage } from '../packages/shared/api.ts'
import type { By } from '../packages/shared/module.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { FAKE_SECRET, fakePictures } from './fake-module.ts'

const PW = 'pw-가나다-1234'
let fake: FakeObs
let db: Db
let settings: Settings
let broadcast: ReturnType<typeof createBroadcast>
const clock = { t: 0 }
const closers: (() => unknown)[] = []

beforeEach(async () => {
  clock.t = 1_000_000
  fake = await startFakeObs({ password: PW })
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  save({ password: PW })
})
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  await fake.close()
  db.close()
})

const save = (patch: Partial<ObsInput>) =>
  settings.saveObs({ ...OBS_DEFAULT, ...settings.obs(), url: fake.url, ...patch })
function make(more: Partial<Parameters<typeof createBroadcast>[0]> = {}) {
  broadcast = createBroadcast({
    ...fakePictures(),
    db,
    settings,
    folder: join(tmpdir(), 'ieumgil-thumbnails'),
    retry: () => 50,
    now: () => clock.t,
    ...more,
  })
  closers.push(() => broadcast.close())
  return broadcast
}
const status = () => broadcast.status()
const metric = (id: string) => status().metrics.find((m) => m.id === id)
const up = (headline = '송출 안 함') =>
  vi.waitFor(() => expect(status().headline).toBe(headline), { timeout: 2000 })

test('가상 OBS에서 장면을 바꾸면 1초 안에 화면의 상태판에 보인다', async () => {
  make()
  const uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-'))
  writeFileSync(join(uiDir, 'index.html'), '')
  const server = await startServer({
    db,
    settings,
    uiDir,
    port: 0,
    modules: [broadcast],
    broadcast,
  })
  closers.push(() => server.close())
  const ws = new WebSocket(server.url.replace('http', 'ws'), { origin: server.url })
  closers.push(() => ws.close())
  let board: Board | undefined
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'board') board = m.board
  })
  const scene = () => board?.modules[0].status.metrics.find((m) => m.id === 'scene')?.value
  await vi.waitFor(() => expect(scene()).toBe('대기 화면'), { timeout: 2000 })
  const start = performance.now()
  fake.setScene('본 화면')
  await vi.waitFor(() => expect(scene()).toBe('본 화면'), { timeout: 1000, interval: 10 })
  expect(performance.now() - start).toBeLessThan(1000)
})

test('다시 붙는 간격은 2초부터 두 배씩 늘어 10초에서 멈춘다', () => {
  expect([0, 1, 2, 3, 4, 5, 30].map(retryMs)).toEqual([
    2000, 4000, 8000, 10000, 10000, 10000, 10000,
  ])
  // 그래서 OBS 가 다시 켜진 뒤 길어야 10초 안에 붙어 보고, 이 PC 안의 연결과 첫 읽기는 1초가 안 걸리므로
  // 기본 간격으로도 15초 안에 다시 붙는다. 아래 시험은 간격만 짧게 바꿔 같은 길을 지난다
})

test('OBS가 갑자기 꺼지면 꺼짐으로 보이고, 다시 켜면 저절로 다시 붙는다', async () => {
  make()
  await up()
  await fake.kill()
  await vi.waitFor(() => expect(status()).toMatchObject({ level: 'off', headline: 'OBS 꺼짐' }))
  expect(broadcast.choices()).toBeNull()
  await fake.restart()
  await up()
  expect(broadcast.choices()).toMatchObject({
    scenes: expect.arrayContaining(
      ['대기 화면', '본 화면'].map((name) => expect.objectContaining({ name })),
    ),
    inputs: expect.arrayContaining([
      { name: '송출 소리', uuid: expect.any(String), kind: 'wasapi_input_capture' },
    ]),
  })
})

test('송출 중에 OBS와 끊기면 5초 뒤 위험, 다시 붙으면 풀린다', async () => {
  make()
  await up()
  fake.startStream()
  await up('송출 중')
  expect(metric('time')).toMatchObject({ main: true })
  await fake.kill()
  await vi.waitFor(() => expect(status().headline).toBe('OBS 연결 끊김'))
  expect(status()).toMatchObject({ level: 'warn', alerts: [] })
  clock.t += 5000
  expect(status()).toMatchObject({ level: 'bad', alerts: [{ id: 'obs-lost', level: 'bad' }] })
  await fake.restart()
  // 실제 OBS 처럼 다시 켜진 OBS 는 송출하지 않는다
  await up()
  expect(status().alerts).toEqual([])
})

test('송출 중에 OBS가 얼어붙어 답하지 않으면 끊긴 것으로 보고, 다시 답하면 붙는다', async () => {
  // 라이브러리는 답을 끝없이 기다리므로 이음길이 정한 시간(여기서는 0.2초)이 지나면 실패로 본다
  make({ askMs: 200 })
  await up()
  fake.startStream()
  await up('송출 중')
  fake.scenario = 'hang'
  await vi.waitFor(() => expect(status().headline).toBe('OBS 연결 끊김'), { timeout: 4000 })
  clock.t += 5000
  expect(status()).toMatchObject({ level: 'bad', alerts: [{ id: 'obs-lost' }] })
  fake.scenario = 'normal'
  await up('송출 중')
  expect(status().alerts).toEqual([])
})

test('비밀번호가 틀리면 같은 값으로 다시 두드리지 않고, 설정에서 고치면 바로 붙는다', async () => {
  const log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  save({ password: '틀린-비밀번호' })
  make({ log })
  await vi.waitFor(() =>
    expect(status()).toMatchObject({ level: 'warn', alerts: [{ id: 'obs-password' }] }),
  )
  await new Promise((r) => setTimeout(r, 300))
  expect(fake.joins).toBe(1)
  save({ password: PW })
  await up()
  const written = log.read().join('\n')
  expect(written).toContain('"state":"password"')
  expect(written).toContain('"state":"connected"')
  expect(written).not.toContain(PW)
  expect(written).not.toContain('틀린-비밀번호')
})

/** 꺼진 OBS 를 같은 포트에서 다른 비밀번호로 다시 켠 것처럼 */
async function reopen(password: string) {
  await fake.close()
  fake = await startFakeObs({ port: fake.port, password })
}

test('비밀번호가 틀린 뒤 OBS 쪽을 맞추고 같은 값을 다시 저장하면 한 번 다시 붙어 본다', async () => {
  save({ password: '틀린-비밀번호' })
  make()
  await vi.waitFor(() => expect(status().headline).toBe('OBS 비밀번호 틀림'))
  await reopen('틀린-비밀번호')
  await new Promise((r) => setTimeout(r, 300))
  expect(fake.joins).toBe(0)
  // 바뀐 것은 없으므로 기록에는 남기지 않는다
  expect(save({ password: '틀린-비밀번호' })).toEqual([])
  await up()
  expect(fake.joins).toBe(1)
})

test('송출 중에 OBS가 다른 비밀번호로 다시 켜지면 비밀번호 틀림이면서 끊김 위험으로 보인다', async () => {
  make()
  await up()
  fake.startStream()
  await up('송출 중')
  await reopen('새-비밀번호')
  await vi.waitFor(() => expect(status().headline).toBe('OBS 비밀번호 틀림'))
  clock.t += 5000
  expect(status()).toMatchObject({
    level: 'bad',
    alerts: [{ id: 'obs-password' }, { id: 'obs-lost', level: 'bad' }],
  })
  expect(overall([{ info: broadcast.info, status: status() }])).toMatchObject({
    title: '바로 확인이 필요합니다',
    reason: expect.stringContaining('OBS와 연결이 끊겼습니다'),
  })
})

test('송출 중에 OBS 주소를 틀리게 바꿔도 송출 중이던 것을 기억해 끊김 위험을 띄운다', async () => {
  make()
  await up()
  fake.startStream()
  await up('송출 중')
  save({ url: 'ws://127.0.0.1:1' })
  expect(status()).toMatchObject({ level: 'warn', headline: 'OBS 연결 끊김' })
  clock.t += 5000
  expect(status()).toMatchObject({ level: 'bad', alerts: [{ id: 'obs-lost' }] })
})

test('연결·읽기·장면 바꾸기·꺼졌다 켜기를 다 거쳐도 OBS에 읽는 요청만 보낸다', async () => {
  make()
  await up()
  fake.setScene('본 화면')
  fake.startStream()
  await up('송출 중')
  await vi.waitFor(() => expect(broadcast.preview?.()).toMatch(/^data:image\/jpeg;base64,\/9j\//))
  await fake.kill()
  await fake.restart()
  await up()
  // 스트림 키가 든 설정은 전용 키를 다룰 때만 읽는다(tests/streamkey.test.ts)
  const asked = fake.requests.filter((r) => r !== 'CallVendorRequest')
  expect(new Set([...asked, 'GetStreamServiceSettings'])).toEqual(READS)
  // 이음길의 방송이 아니면 음량 플러그인도 읽기만 한다
  expect(new Set(fake.dock.asked)).toEqual(new Set(['get_loudness']))
  expect(fake.requests).not.toContain('GetStreamServiceSettings')
  expect([...READS].every((r) => r.startsWith('Get'))).toBe(true)
})

test('송출 중에 유튜브로 다시 연결하는 중이 5초 이어지면 위험, 다시 붙으면 풀린다(가상 OBS)', async () => {
  make()
  await up()
  fake.startStream()
  await up('송출 중')
  fake.scenario = 'reconnecting'
  await up('다시 연결 중')
  expect(status().alerts).toEqual([])
  // 실제 OBS 는 다시 시도할 때마다 RECONNECTING(outputActive false)을 또 보낸다. 처음부터 다시 세지 않는다
  fake.scenario = 'reconnecting'
  await new Promise((r) => setTimeout(r, 100))
  expect(status().headline).toBe('다시 연결 중')
  clock.t += 5000
  expect(status()).toMatchObject({
    level: 'bad',
    headline: '다시 연결 중',
    alerts: [{ id: 'stream-reconnecting' }],
  })
  fake.scenario = 'normal'
  await up('송출 중')
  expect(status().alerts).toEqual([])
})

test('본 화면에서 송출 중 소리가 60초 없으면 위험, 소리가 돌아오면 풀린다(가상 OBS)', async () => {
  make()
  await up()
  const { scenes, inputs } = broadcast.choices()!
  const pick = <T extends { name: string }>(list: T[], name: string) =>
    list.find((x) => x.name === name)
  save({
    waitingScene: pick(scenes, '대기 화면'),
    mainScene: pick(scenes, '본 화면'),
    audioInput: pick(inputs, '송출 소리'),
  })
  await vi.waitFor(() =>
    expect(metric('sound0')).toMatchObject({ label: '소리 왼쪽', main: false }),
  )
  expect(metric('sound0')?.bar).toBeGreaterThan(0)
  expect(metric('scene')).toMatchObject({ value: '대기 화면', sub: '대기 화면' })
  fake.startStream()
  await up('송출 중')
  // 대기 화면에서는 소리가 없어도 알리지 않는다
  fake.scenario = 'silent'
  await vi.waitFor(() => expect(metric('sound')).toMatchObject({ value: '-100 dB', main: true }))
  clock.t += 61_000
  expect(status().alerts).toEqual([])
  fake.setScene('본 화면')
  await vi.waitFor(() => expect(metric('scene')).toMatchObject({ sub: '본 화면' }))
  clock.t += 59_000
  expect(status().alerts).toEqual([])
  clock.t += 1000
  expect(status()).toMatchObject({ level: 'bad', alerts: [{ id: 'silence' }] })
  fake.scenario = 'normal'
  await vi.waitFor(() => expect(status().alerts).toEqual([]))
})

test('[OBS 켜기]: 이미 붙었으면 이미 됨, 못 켜면 이유를 알리고, 꺼져 있으면 설치 폴더에서 켠다', async () => {
  const exe = 'C:\\가상\\obs-studio\\bin\\64bit\\obs64.exe'
  const launched: string[][] = []
  const pc = { present: true, running: false, broken: false }
  save({ exe })
  make({
    exists: (file) => pc.present && file === exe,
    running: async (image) => pc.running && image === 'obs64.exe',
    launch: async (file, cwd) => {
      if (pc.broken) throw new Error('spawn UNKNOWN')
      launched.push([file, cwd])
    },
  })
  const journal: NewJournal[] = []
  const hub = new Hub({ journal: (i) => journal.push(i), onChange: () => {} })
  hub.add(broadcast)
  const by: By = { name: '방송실 PC', role: 'admin', how: 'button' }
  const press = (how: By['how'] = 'button') =>
    hub.run('broadcast', 'obs.launch', {}, { ...by, how })
  await up()
  expect(await press()).toEqual({ ok: true, already: true, text: 'OBS가 이미 켜져 있습니다.' })
  await fake.kill()
  await vi.waitFor(() => expect(status().level).toBe('off'))
  pc.present = false
  expect(await press()).toMatchObject({
    ok: false,
    text: expect.stringContaining('OBS를 찾지 못했습니다'),
  })
  pc.present = true
  pc.running = true
  // 비정상 종료 뒤의 OBS 는 안전 모드를 묻는 창에서 기다리므로 그 창부터 보라고 한다
  expect(await press()).toMatchObject({
    ok: false,
    text: expect.stringMatching(/켜져 있는데.*\[일반 모드로 실행\]/),
  })
  pc.running = false
  // 실행하지 못하면(깨진 파일, 권한) 켰다고 하지 않는다
  pc.broken = true
  expect(await press()).toEqual({
    ok: false,
    need: 'no',
    text: 'OBS를 켜지 못했습니다. 설정에서 OBS 위치를 확인해 주세요.',
  })
  pc.broken = false
  // 켜기만 하고 송출은 하지 않으므로 시간표가 자동으로 눌러도 된다
  expect(await press('auto')).toMatchObject({ ok: true, text: expect.stringContaining('켰습니다') })
  expect(launched).toEqual([[exe, 'C:\\가상\\obs-studio\\bin\\64bit']])
  // OBS 가 뜨는 동안(30초) 또 누르면 켜는 중이라고만 하고, 지나면 원래 안내로 돌아간다
  pc.running = true
  expect(await press()).toEqual({
    ok: true,
    already: true,
    text: 'OBS를 켜는 중입니다. 잠시 기다려 주세요.',
  })
  clock.t += 30_000
  expect(await press()).toMatchObject({ ok: false, text: expect.stringContaining('켜져 있는데') })
  expect(launched).toHaveLength(1)
  expect(journal.map((j) => [j.who, j.ok])).toEqual([
    ['방송실 PC', true],
    ['방송실 PC', false],
    ['방송실 PC', false],
    ['방송실 PC', false],
    ['이음길', true],
    ['방송실 PC', true],
    ['방송실 PC', false],
  ])
  expect(journal[0].text).toBe('OBS 켜기: OBS가 이미 켜져 있습니다.')
})

test('음량 플러그인: 송출 중에만 최근 3초를 보이고, 옛 이름으로도 찾는다', async () => {
  fake.dock.name = 'obs-loudness-dock'
  make()
  await up()
  await vi.waitFor(() => expect(broadcast.choices()).toMatchObject({ loudness: true }))
  expect(metric('lufs-short')).toBeUndefined()
  // OBS 를 끄는 때와 겹치지 않게, 찾은 뒤에는 송출 중에만 묻는다
  await new Promise((r) => setTimeout(r, 1200))
  expect(fake.dock.asked).toEqual(['get_loudness'])
  fake.startStream()
  await up('송출 중')
  await vi.waitFor(() => expect(metric('lufs-short')?.value).toMatch(/^-1[5-9]\.\d LUFS$/), {
    timeout: 3000,
  })
  // 이음길의 방송이 아니면 평균은 재지 않는다
  expect(metric('lufs')).toBeUndefined()
  // 값이 오지 않으면 옛 값을 두지 않는다
  fake.scenario = 'silent'
  await vi.waitFor(() => expect(metric('lufs-short')?.value).toBe('–'), { timeout: 3000 })
})

test('음량 플러그인이 없으면 한 번만 찾아보고, 음량 칸 없이 그대로 돈다', async () => {
  fake.dock.name = ''
  make()
  await up()
  fake.startStream()
  await up('송출 중')
  await new Promise((r) => setTimeout(r, 1200))
  expect(broadcast.choices()).toMatchObject({ loudness: false })
  expect(fake.requests.filter((r) => r === 'CallVendorRequest')).toHaveLength(2)
  expect(status().metrics.filter((m) => m.id.startsWith('lufs'))).toEqual([])
  expect(status()).toMatchObject({ level: 'ok', alerts: [] })
  // 플러그인을 깔고 OBS 를 다시 켜면 찾는다
  await fake.kill()
  fake.dock.name = 'loudness-dock'
  await fake.restart()
  await up()
  await vi.waitFor(() => expect(broadcast.choices()).toMatchObject({ loudness: true }))
})
