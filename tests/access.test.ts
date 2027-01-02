// 휴대폰·태블릿과 권한: 교회 안쪽 주소에서 PIN 을 넣은 기기만 들어오고, 보기 역할은 아무것도 못 하며,
// 비밀값은 휴대폰으로 나가지도, 휴대폰에서 바꿀 수도 없다.
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { createAccess, isLan } from '../apps/desktop/src/server/access.ts'
import { startServer, VIEWER_CAN } from '../apps/desktop/src/server/server.ts'
import { localTunnel } from '../apps/desktop/src/server/support.ts'
import { OBS_DEFAULT, openSettings } from '../apps/desktop/src/settings.ts'
import type { AccessView } from '../packages/shared/api.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { FAKE_CHAT, FAKE_TOKEN } from '../tools/fake-telegram/telegram.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { action, FAKE_SECRET, fakeModule, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PW = 'pw-가나다-1234'
const ADMIN = '135790'
const HELPER = '24681357'
const VIEWER = '97531864'

let obs: FakeObs
let yt: FakeYoutube
let db: Db
let log: Log
let a: ReturnType<typeof fakeModule>
let broadcast: ReturnType<typeof createBroadcast>
let server: Awaited<ReturnType<typeof startServer>>
let pc: Awaited<ReturnType<typeof joinServer>>
let shift = 0
const setDemo = vi.fn(() => '연습 모드를 켜는 중입니다.')
const updater = {
  ...{ state: () => null, onChange: () => () => undefined },
  ...{ check: vi.fn(async () => true), download: vi.fn(async () => {}) },
}

async function boot() {
  const settings = openSettings(db, FAKE_SECRET)
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PW })
  broadcast = createBroadcast({
    ...fakePictures(),
    ...{ db, settings, log },
    folder: mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')),
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
  a = fakeModule('a', { actions: [action('go'), action('stop', { confirm: '끝낼까요?' })] })
  const uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-ui-'))
  writeFileSync(join(uiDir, 'index.html'), '<p>화면</p>')
  server = await startServer({
    ...{ db, log, uiDir, port: 0, settings, broadcast },
    modules: [broadcast, a.module],
    access: createAccess(db, () => performance.now() + shift),
    phone: { host: '127.0.0.1', port: 0 },
    ...{ setDemo, updater, openTunnel: localTunnel },
    // 닿지 않는 주소라 아무것도 보내지 못한다
    telegramUrl: 'http://127.0.0.1:1',
  })
  pc = await joinServer(server.url)
}
beforeEach(async () => {
  shift = 0
  obs = await startFakeObs({ password: PW })
  yt = await startFakeYoutube()
  joinFakes(obs, yt)
  db = openDb(':memory:')
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  await boot()
})
afterEach(async () => {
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
const view = async () => (await ok('access')) as AccessView
async function opened() {
  await ok('savePin', 'admin', ADMIN)
  await ok('savePin', 'volunteer', HELPER)
  await ok('savePin', 'viewer', VIEWER)
  await ok('setDoor', true)
  return (await view()).urls[0]
}
async function phone(name: string, pin: string) {
  const p = await joinServer((await view()).urls[0])
  const { value, error } = await p.call('login', name, pin)
  expect(error).toBeUndefined()
  await vi.waitFor(() => expect(p.seen.board).not.toBeNull())
  return { ...p, token: value as string }
}

test('교회 안쪽 주소만 안쪽으로 본다', () => {
  for (const ip of ['192.168.0.7', '10.1.2.3', '172.16.0.1', '172.31.9.9', '127.0.0.1'])
    expect(isLan(ip), ip).toBe(true)
  for (const ip of [
    '8.8.8.8',
    '172.32.0.1',
    '192.169.0.1',
    '100.64.0.1',
    '10.evil.test',
    '',
    '::1',
  ])
    expect(isLan(ip), ip).toBe(false)
})

test('문은 켰을 때만 열리고, PIN 없이는 켤 수 없으며, 다시 켜도 이어진다', async () => {
  expect(await view()).toMatchObject({ on: false, urls: [], pins: [], devices: [], lock: false })
  expect((await pc.call('setDoor', true)).error).toContain('PIN')
  const url = await opened()
  expect((await fetch(url)).status).toBe(200)
  const p = await phone('앞 휴대폰', HELPER)
  // 답보다 먼저 끊길 수 있어 미리 기다린다
  const closed = once(p.ws, 'close')
  await ok('setDoor', false)
  await closed
  await expect(fetch(url)).rejects.toThrow()
  await ok('setDoor', true)
  server.close()
  await boot()
  await vi.waitFor(async () => expect((await view()).on).toBe(true))
  await phone('앞 휴대폰', HELPER)
})

test('이 서버가 내준 화면과 숫자로 된 안쪽 주소만 받는다', async () => {
  const url = await opened()
  const { port } = new URL(url)
  for (const origin of ['http://example.com', undefined, server.url])
    await once(new WebSocket(url.replace('http', 'ws'), { origin }), 'error')
  // 다른 웹사이트의 이름이나 공유기의 바깥 주소가 이 PC 를 가리키게 꾸민 경우
  for (const host of [`evil.test:${port}`, `10.evil.test:${port}`, `203.0.113.5:${port}`]) {
    const page = request({ port, host: '127.0.0.1', headers: { host } }).end()
    await once(page, 'error')
    const headers = {
      ...{ host, origin: `http://${host}`, connection: 'Upgrade', upgrade: 'websocket' },
      ...{ 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' },
    }
    const [res] = await once(request({ port, host: '127.0.0.1', headers }).end(), 'response')
    expect(res.statusCode, host).toBe(401)
  }
})

test('PIN 없이는 아무것도 볼 수 없고, 5번 틀리면 1분 동안 잠긴다', async () => {
  const x = await joinServer(await opened())
  for (const name of Object.keys(server.api).filter((n) => !['login', 'resume'].includes(n)))
    expect((await x.call(name)).error, name).toContain('PIN')
  expect((await x.call('resume', '없는 값')).value).toBe(false)
  expect((await x.call('login', ' ', HELPER)).error).toContain('이름')
  const wrong = await Promise.all(Array.from({ length: 7 }, () => x.call('login', 'x', '0000')))
  expect(wrong.filter((r) => r.error!.includes('맞지 않'))).toHaveLength(5)
  expect((await x.call('login', 'x', HELPER)).error).toContain('1분')
  expect(x.seen).toMatchObject({ me: null, board: null, journal: [], support: null })
  await vi.waitFor(() =>
    expect(pc.seen.journal.filter((j) => j.text.includes('5번 틀려'))).toHaveLength(1),
  )
  shift += 61_000
  expect((await x.call('login', 'x', HELPER)).error).toBeUndefined()
})

test('낮은 역할의 PIN 을 알아도 다른 PIN 을 끝없이 맞혀 볼 수 없다', async () => {
  await opened()
  const p = await joinServer((await view()).urls[0])
  for (let n = 0; n < 4; n++)
    expect((await p.call('login', 'x', '000000')).error).toContain('맞지 않')
  await phone('보는 사람', VIEWER)
  expect((await p.call('login', 'x', '000000')).error).toContain('맞지 않')
  expect((await p.call('login', 'x', '000000')).error).toContain('1분')
})

test('보기 역할로는 어떤 동작도 되지 않는다', async () => {
  await opened()
  const v = await phone('보는 사람', VIEWER)
  expect(v.seen.me).toEqual({ name: '보는 사람', role: 'viewer', local: false })
  const tries = Object.keys(server.api).filter((n) => !VIEWER_CAN.has(n))
  expect(tries).toEqual(expect.arrayContaining(['run', 'press', 'answerPrompt', 'setThumbnail']))
  for (const name of tries) {
    const args = { run: ['a', 'go', {}, true], press: ['start', {}, true], kick: [1] }[name] ?? []
    expect((await v.call(name, ...args)).error, name).toContain('보기만')
  }
  expect(a.calls).toEqual([])
  expect(obs.streaming).toBe(false)
  // 보는 것은 된다
  for (const name of VIEWER_CAN)
    if (name !== 'logout')
      expect((await v.call(name, name === 'automation' ? '' : 'a')).error, name).toBeUndefined()
})

test('봉사자는 버튼을 누르고, 확인도 한 번 더 묻고, 설정은 못 바꾼다', async () => {
  await opened()
  const p = await phone('김가상', HELPER)
  expect((await p.call('run', 'a', 'stop', {}, false)).value).toMatchObject({ need: 'confirm' })
  expect((await p.call('run', 'a', 'stop', {}, '끝낼까요?')).value).toMatchObject({ ok: true })
  expect(a.calls[0].by).toEqual({ name: '김가상', role: 'volunteer', how: 'button' })
  await vi.waitFor(() =>
    expect(pc.seen.journal.map((j) => j.who)).toEqual(expect.arrayContaining(['김가상'])),
  )
  for (const [name, ...args] of [
    ['access'],
    ['kick', 1],
    ['saveObs', OBS_DEFAULT],
    ['services'],
    ['saveService', {}],
    ['addService', {}, 'sunday2'],
    ['removeService', 'sunday2'],
    ['saveAutomation', {}],
    ['savePin', 'viewer', ''],
    ['saveSubtitle', { host: '', port: 1 }],
    ['putStreamKey'],
    ['restoreStreamKey'],
    ['collectLogs', 1, 2],
    ['checkUpdate'],
    ['downloadUpdate'],
    ['setDemo', true],
    ['startSupport', 'x', true],
  ] as [string, ...unknown[]][])
    expect((await p.call(name, ...args)).error, name).toContain('관리자만')
  expect((await p.call('run', 'broadcast', 'cleanup', {}, true)).value).toMatchObject({ ok: false })
})

test('휴대폰의 관리자도 비밀값과 PIN, 문, 잠금은 바꿀 수 없다', async () => {
  await opened()
  const p = await phone('관리자 폰', ADMIN)
  const sayPc = [
    ['savePin', 'viewer', ''],
    ['setDoor', false],
    ['setLock', true],
    ['unlock', ADMIN],
    ['lockNow'],
    ['collectLogs', 1, 2],
    ['saveObs', { ...OBS_DEFAULT, url: obs.url, password: 'x' }],
    ['saveTelegram', '', ''],
    ['testTelegram'],
    ['setAutoStart', true],
    ['saveGoogleKey', KEY],
    ['youtubeLogin'],
    ['youtubeCancel'],
    ['youtubeConfirm', 'x'],
    ['youtubeDisconnect'],
    ['makeStreamKey', true],
  ] as [string, ...unknown[]][]
  for (const [name, ...args] of sayPc)
    expect((await p.call(name, ...args)).error, name).toContain('방송실 PC에서만')
  expect((await view()).pins).toEqual(['admin', 'volunteer', 'viewer'])
})

test('비밀값은 휴대폰으로 나가지 않는다', async () => {
  await opened()
  await vi.waitFor(async () => expect(await ok('obsChoices')).not.toBeNull())
  await ok('saveGoogleKey', KEY)
  await ok('youtubeLogin')
  await ok('youtubeConfirm', broadcast.youtube.view().found!.id)
  await ok('makeStreamKey', false)
  await ok('putStreamKey')
  await ok('saveTelegram', FAKE_TOKEN, FAKE_CHAT)
  const other = await phone('김가상', HELPER)
  const p = await phone('관리자 폰', ADMIN)
  const reads = ['access', 'settings', 'obsChoices', 'telegram', 'youtube', 'streamKey', 'services']
  const more = ['automation', 'today', 'checks', 'journal', 'shots', 'cutState', 'update']
  for (const name of [...reads, ...more]) expect((await p.call(name)).error, name).toBeUndefined()
  // 휴대폰의 관리자에게 연 기능(13-4). 하나씩 해 보고, 그 답과 뒤따라 온 상태에도 비밀값이 없는지 본다
  const old = String(obs.service.settings.key)
  const allowed: [string, ...unknown[]][] = [
    ['saveSubtitle', { host: '192.168.0.50', port: 50001 }],
    ['restoreStreamKey'],
    ['putStreamKey'],
    ['setDemo', true],
    ['checkUpdate'],
    ['downloadUpdate'],
    ['startSupport', '화면이 안 나와요', false],
    ['phoneScreen', 'a'],
  ]
  for (const [name, ...args] of allowed)
    expect((await p.call(name, ...args)).error, name).toBeUndefined()
  expect(setDemo).toHaveBeenCalledWith(true)
  expect(updater.download).toHaveBeenCalled()
  expect(obs.service.settings.key).toBe(old)
  // 원격 지원 링크는 요청할 수 있는 관리자에게만 간다
  await vi.waitFor(() => expect(p.seen.support?.url).toContain('/#'))
  await vi.waitFor(() => expect(other.seen.support).toMatchObject({ stage: 'on', url: '' }))
  const [, key] = p.seen.support!.url.split('/#')
  expect([...other.seen.raw, ...log.read()].join('\n')).not.toContain(key)
  const { client_id, client_secret } = JSON.parse(KEY).installed
  const secrets = [
    ...[PW, FAKE_TOKEN, FAKE_CHAT, ADMIN, HELPER, VIEWER, other.token, client_id, client_secret],
    'fake-old-key-0000',
    ...yt.secrets,
    ...[...yt.streams.values()].map((s) => s.cdn.ingestionInfo.streamName),
  ]
  expect(secrets.every(Boolean)).toBe(true)
  const raw = p.seen.raw.join('\n')
  const kept = [...log.read(), JSON.stringify(db.journal(100)), db.getSetting('access')].join('\n')
  for (const s of secrets) {
    expect(raw).not.toContain(s)
    expect(kept).not.toContain(s)
  }
})

test('다시 들어올 때는 PIN 이 필요 없고, 12시간이 지나거나 끊거나 PIN 을 바꾸면 끝난다', async () => {
  const url = await opened()
  const one = await phone('앞 휴대폰', HELPER)
  const twin = await phone('앞 휴대폰', HELPER)
  const pretender = await phone('방송실 PC', HELPER)
  expect([twin.seen.me!.name, pretender.seen.me!.name]).toEqual(['앞 휴대폰 2', '방송실 PC 2'])
  const back = await joinServer(url)
  expect((await back.call('resume', one.token)).value).toBe(true)
  expect(back.seen.me).toEqual({ name: '앞 휴대폰', role: 'volunteer', local: false })

  const { devices } = await view()
  expect(devices).toMatchObject([{ name: '앞 휴대폰', ip: '127.0.0.1', online: true }, {}, {}])
  const kicked = [once(one.ws, 'close'), once(back.ws, 'close')]
  await ok('kick', devices[0].id)
  for (const [code] of await Promise.all(kicked)) expect(code).toBe(4001)
  expect((await (await joinServer(url)).call('resume', one.token)).value).toBe(false)

  const changed = once(twin.ws, 'close')
  await ok('savePin', 'volunteer', '8642')
  expect((await changed)[0]).toBe(4001)

  const admin = await phone('관리자 폰', ADMIN)
  const left = await phone('보는 사람', VIEWER)
  const out = once(left.ws, 'close')
  await left.call('logout')
  await out
  expect((await view()).devices).toHaveLength(1)
  const late = once(admin.ws, 'close')
  shift += 12 * 3_600_000
  expect((await admin.call('run', 'a', 'go', {}, true)).error).toContain('PIN')
  expect((await late)[0]).toBe(4001)
  expect(a.calls).toEqual([])
})

test('PIN 규칙', async () => {
  expect((await pc.call('savePin', 'admin', '1234')).error).toContain('6–12')
  expect((await pc.call('savePin', 'viewer', '12a4')).error).toContain('4–12')
  expect((await pc.call('savePin', '__proto__', '123456')).error).toContain('모르는')
  await ok('savePin', 'volunteer', HELPER)
  expect((await pc.call('savePin', 'viewer', HELPER)).error).toContain('다른 PIN')
  expect((await view()).pins).toEqual(['volunteer'])
})

test('PIN 을 바꾸는 동안 옛 PIN 으로 들어온 기기는 남지 않는다', async () => {
  const access = createAccess(db)
  await access.savePin('volunteer', HELPER)
  let done = false
  const change = access.savePin('volunteer', '8642').then(() => (done = true))
  const old: Promise<unknown>[] = []
  while (!done) {
    old.push(access.login(`10.0.0.${old.length}`, 'x', HELPER, () => {}).catch(() => {}))
    await new Promise((next) => setTimeout(next, 5))
  }
  await Promise.all([change, ...old])
  expect(old.length).toBeGreaterThan(1)
  expect(access.sessions()).toEqual([])
})

test('두 역할의 PIN 을 함께 저장해도 둘 다 남고, 같은 PIN 은 하나만 된다', async () => {
  const access = createAccess(db)
  await Promise.all([access.savePin('admin', ADMIN), access.savePin('viewer', VIEWER)])
  expect(access.pins().toSorted()).toEqual(['admin', 'viewer'])
  const same = [access.savePin('volunteer', '864209'), access.savePin('viewer', '864209')]
  const results = await Promise.allSettled(same)
  expect(results.map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected'])
})

test('PIN 을 넣지 않은 접속이 많아도 봉사자가 들어오고, 큰 글은 받지 않는다', async () => {
  const url = await opened()
  const inside = await phone('김가상', HELPER)
  const crowd = []
  for (let n = 0; n < 50; n++) crowd.push(await joinServer(url))
  await phone('이가상', HELPER)
  expect(inside.ws.readyState).toBe(WebSocket.OPEN)
  // 한 기기가 새로 열기를 되풀이해도 PIN 을 적던 다른 기기는 밀려나지 않는다
  const { port } = new URL(url)
  const other = new WebSocket(`ws://127.0.0.1:${port}`, {
    ...{ origin: `http://127.0.0.1:${port}`, localAddress: '127.0.0.2' },
  })
  await once(other, 'open')
  for (let n = 0; n < 30; n++) crowd.push(await joinServer(url))
  expect(other.readyState).toBe(WebSocket.OPEN)
  const last = crowd.at(-1)!
  const gone = once(last.ws, 'close')
  last.ws.send(JSON.stringify({ id: 1, name: 'login', args: ['x'.repeat(10_000), '1'] }))
  await gone
})

test('보기 역할이 몰아 부르면 끊고, 문제 기록을 다 채우지 못하게 한다', async () => {
  await opened()
  const errors = () => log.read().filter((l) => l.includes('ui-error')).length
  const p = await phone('김가상', HELPER)
  await Promise.all(Array.from({ length: 300 }, () => p.call('logError', 'x')))
  // 나갔다 다시 들어와도 이어서 센다
  await (await phone('김가상', HELPER)).call('logError', 'x')
  expect(errors()).toBe(100)
  expect(p.ws.readyState).toBe(WebSocket.OPEN)
  const v = await phone('보는 사람', VIEWER)
  const gone = once(v.ws, 'close')
  for (let n = 0; n < 1000; n++)
    v.ws.send(JSON.stringify({ id: 10_000 + n, name: 'journal', args: [500] }))
  await gone
  expect(v.seen.raw.length).toBeLessThan(250)
  expect((await p.call('run', 'a', 'go', {})).value).toMatchObject({ ok: true })
})

test('설정 잠금: 관리자 PIN 을 넣어야 방송실 PC 에서도 설정을 바꾸고, 10분 쉬면 다시 잠긴다', async () => {
  expect((await pc.call('setLock', true)).error).toContain('관리자 PIN')
  await ok('savePin', 'admin', ADMIN)
  await ok('savePin', 'volunteer', HELPER)
  await ok('setDoor', true)
  await ok('setLock', true)
  // 켜면 바로 잠긴다
  await vi.waitFor(() =>
    expect(pc.seen.me).toEqual({ name: '방송실 PC', role: 'volunteer', local: true }),
  )
  for (const [name, ...args] of [
    ['saveObs', OBS_DEFAULT],
    ['savePin', 'viewer', VIEWER],
    ['setLock', false],
    ['makeStreamKey', true],
    ['saveTelegram', '', ''],
  ] as [string, ...unknown[]][])
    expect((await pc.call(name, ...args)).error, name).toContain('관리자만')
  // 휴대폰을 붙일 주소는 보이고, PIN 과 기기는 보이지 않는다
  await phone('김가상', HELPER)
  expect(await view()).toMatchObject({ on: true, pins: [], lock: true, devices: [] })
  expect((await view()).urls).toHaveLength(1)
  // 예배 버튼은 그대로 된다
  expect((await pc.call('run', 'a', 'go', {})).value).toMatchObject({ ok: true })
  expect((await pc.call('unlock', HELPER)).error).toContain('맞지 않')
  await ok('unlock', ADMIN)
  await vi.waitFor(() => expect(pc.seen.me?.role).toBe('admin'))
  expect((await pc.call('savePin', 'admin', '')).error).toContain('잠금')
  shift += 9 * 60_000
  await ok('savePin', 'viewer', VIEWER)
  shift += 9 * 60_000
  // 화면이 저절로 되풀이해 읽는 것은 쓰는 것으로 치지 않는다
  await view()
  shift += 2 * 60_000
  expect((await pc.call('savePin', 'viewer', '')).error).toContain('관리자만')
  // 껐다 켜도 잠겨 있다
  server.close()
  await boot()
  expect(pc.seen.me?.role).toBe('volunteer')
})

test('PIN 을 잊었을 때는 이음길을 --reset-pin 으로 켜서 모두 지운다', async () => {
  await opened()
  await ok('setLock', true)
  server.close()
  createAccess(db).reset()
  await boot()
  expect(pc.seen.me?.role).toBe('admin')
  expect(await view()).toMatchObject({ on: false, pins: [], lock: false })
})

test('휴대폰에는 1초에 한 번만 보내고, 바뀐 것이 없어도 5초마다 보내 끊긴 것을 알게 한다', async () => {
  await opened()
  const p = await phone('김가상', HELPER)
  const boards = () => p.seen.raw.filter((r) => r.startsWith('{"t":"board"')).length
  const [before, from] = [boards(), performance.now()]
  for (let n = 0; n < 15; n++) {
    a.set({ headline: String(n) })
    await new Promise((done) => setTimeout(done, 100))
  }
  await vi.waitFor(() => expect(p.seen.board!.modules[1].status.headline).toBe('14'), 3000)
  expect(boards() - before).toBeLessThanOrEqual((performance.now() - from) / 1000 + 1)
  const quiet = boards()
  await vi.waitFor(() => expect(boards()).toBeGreaterThan(quiet), 7000)
}, 15_000)
