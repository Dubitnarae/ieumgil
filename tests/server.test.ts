import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog, type Log } from '../apps/desktop/src/log.ts'
import { startServer, uiFile } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings } from '../apps/desktop/src/settings.ts'
import type { Me } from '../packages/shared/api.ts'
import { action, FAKE_SECRET, fakeModule } from './fake-module.ts'
import { joinServer } from './join.ts'

let db: Db
let log: Log
let server: Awaited<ReturnType<typeof startServer>>
let a: ReturnType<typeof fakeModule>
beforeEach(async () => {
  db = openDb(':memory:')
  log = openLog(mkdtempSync(join(tmpdir(), 'ieumgil-log-')))
  const uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-'))
  writeFileSync(join(uiDir, 'index.html'), '<p>화면</p>')
  a = fakeModule('a', { actions: [action('go'), action('stop', { confirm: '끝낼까요?' })] })
  server = await startServer({
    db,
    log,
    uiDir,
    port: 0,
    version: '1.2.3',
    modules: [a.module],
    settings: openSettings(db, FAKE_SECRET),
  })
})
afterEach(() => {
  server.close()
  db.close()
})

const join1 = () => joinServer(server.url)
const refused = (origin?: string) =>
  new Promise<boolean>((done) => {
    const ws = new WebSocket(server.url.replace('http', 'ws'), { origin })
    ws.on('open', () => done(false))
    ws.on('error', () => done(true))
  })

test('들어오면 상태판을 받고, 모듈이 바뀌면 새로 받는다', async () => {
  const { seen } = await join1()
  await vi.waitFor(() => expect(seen.board?.version).toBe('1.2.3'))
  expect(seen.me).toEqual({ name: '방송실 PC', role: 'admin', local: true })
  a.set({ level: 'bad', headline: '끊김' })
  await vi.waitFor(() => expect(seen.board?.overall.level).toBe('bad'))
})

test('다른 웹사이트와 출처를 숨긴 접속은 받지 않는다', async () => {
  expect(await refused('http://evil.example')).toBe(true)
  expect(await refused()).toBe(true)
})

test('동작을 실행하면 결과가 오고 모든 화면에 기록이 뜬다', async () => {
  const one = await join1()
  const two = await join1()
  expect((await one.call('run', 'a', 'stop', {}, false)).value).toMatchObject({ need: 'confirm' })
  expect((await one.call('run', 'a', 'stop', {}, true)).value).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(two.seen.journal).toHaveLength(1))
  expect((await two.call('journal', 10)).value).toMatchObject([
    { module: 'a', who: '방송실 PC', how: 'button', ok: true },
  ])
})

test('이상한 요청은 오류로 답하고 계속 돈다', async () => {
  const { ws, call } = await join1()
  ws.send('깨진 글')
  expect((await call('constructor')).error).toBe('모르는 요청입니다.')
  // 밖에서 온 값은 글자로만 넘어간다
  expect((await call('run', 'a', 'go', { n: 3, s: null })).value).toMatchObject({ ok: true })
  expect(a.calls[0].params).toEqual({ n: '3', s: '' })
})

test('화면 파일만 내주고 바깥 폴더는 내주지 않는다', async () => {
  const get = async (path: string) => (await fetch(server.url + path)).status
  expect(await get('/')).toBe(200)
  expect(await get('/%2e%2e/%2e%2e/etc/passwd')).toBe(404)
  expect(await get('/없는파일.js')).toBe(404)
  expect(await get('/..%2f..%2fetc%2fpasswd')).toBe(404)
})

test('Windows 식 주소를 섞어도 화면 폴더 밖을 가리키지 못한다', () => {
  const dir = 'C:\\앱\\out\\renderer'
  expect(uiFile(dir, '/', win32)).toBe(`${dir}\\index.html`)
  expect(uiFile(dir, '/assets/a.js?v=1', win32)).toBe(`${dir}\\assets\\a.js`)
  for (const bad of ['/..%5c..%5cx', '/%5c..%5c..%5cx', '/a/..%5c..%5cx', '/..%2f..%2fx'])
    expect(uiFile(dir, bad, win32)).toBeUndefined()
})

const PW = 'pw-가나다-1234'

test('OBS 설정을 바꾸면 기록에 남고, 비밀번호는 화면·기록·로그·오류 어디에도 나오지 않는다', async () => {
  const { seen, call } = await join1()
  const saved = await call('saveObs', { ...OBS_DEFAULT, password: PW })
  expect(saved.value.obs).toEqual({ ...OBS_DEFAULT, passwordSet: true })
  expect((await call('settings')).value).toEqual(saved.value)
  await vi.waitFor(() =>
    expect(seen.journal).toMatchObject([
      { kind: 'note', module: 'broadcast', text: '설정: OBS 비밀번호을(를) 바꿨습니다', ok: true },
    ]),
  )
  // 틀린 값과 함께 보내도 오류 글에 섞이지 않는다
  const bad = await call('saveObs', { ...OBS_DEFAULT, url: 'http://x', password: PW })
  expect(bad.error).toBe('OBS 주소는 ws://127.0.0.1:4455 처럼 적어 주세요.')
  a.set({ headline: '바뀜' })
  await vi.waitFor(() => expect(seen.board?.modules[0].status.headline).toBe('바뀜'))
  const everything = [
    ...seen.raw,
    JSON.stringify(db.journal(100)),
    JSON.stringify(db.sql.prepare('SELECT * FROM settings').all()),
    ...log.read(),
  ].join('\n')
  expect(log.read().join()).toContain('OBS 주소')
  expect(everything).not.toContain(PW)
})

test('휴대폰처럼 이 PC 가 아니면 OBS 주소·비밀번호·위치를 못 바꾸고, 보기 역할은 설정을 못 바꾼다', () => {
  const phone: Me = { name: '휴대폰', role: 'admin', local: false }
  const { saveObs } = server.api
  expect(() => saveObs(phone, { ...OBS_DEFAULT, password: PW })).toThrow('방송실 PC에서만')
  expect(() => saveObs(phone, { ...OBS_DEFAULT, exe: 'C:\\다른\\프로그램.exe' })).toThrow(
    '방송실 PC에서만',
  )
  // 주소를 바꾸면 저장된 비밀번호가 그 주소로 가므로 주소도 이 PC 에서만 바꾼다
  expect(() => saveObs(phone, { ...OBS_DEFAULT, url: 'ws://192.168.0.50:4455' })).toThrow(
    'OBS 주소·비밀번호·위치는 방송실 PC에서만 바꿀 수 있습니다.',
  )
  const input = { name: '송출 소리', uuid: '' }
  expect(saveObs(phone, { ...OBS_DEFAULT, audioInput: input })).toMatchObject({
    obs: { url: OBS_DEFAULT.url, audioInput: input, passwordSet: false },
  })
  expect(() => saveObs({ ...phone, local: true, role: 'viewer' }, OBS_DEFAULT)).toThrow('관리자만')
})

test('자막 주소는 방송실 PC 의 관리자만 바꾸고, 기록에는 주소를 적지 않는다', async () => {
  const { seen, call } = await join1()
  const input = { host: '192.168.0.50', port: 50002 }
  expect((await call('saveSubtitle', input)).value.subtitle).toEqual(input)
  await vi.waitFor(() =>
    expect(seen.journal.at(-1)?.text).toBe('설정: 자막 주소, 포트을(를) 바꿨습니다'),
  )
  const phone: Me = { name: '휴대폰', role: 'admin', local: false }
  expect(() => server.api.saveSubtitle(phone, input)).toThrow('방송실 PC에서만')
  expect(() =>
    server.api.saveSubtitle({ ...phone, local: true, role: 'volunteer' }, input),
  ).toThrow('관리자만')
})

test('미리보기는 내주는 모듈에서만 받고, OBS 목록은 연결 전이면 null 이며 오류로 적지 않는다', async () => {
  a.module.preview = () => 'data:image/jpeg;base64,AAAA'
  const { call } = await join1()
  expect((await call('preview', 'a')).value).toBe('data:image/jpeg;base64,AAAA')
  expect((await call('preview', '없는 모듈')).value).toBeNull()
  // 설정 탭이 5초마다 부르므로 OBS 가 꺼져 있는 동안 기록이 같은 줄로 덮이지 않게
  expect((await call('obsChoices')).value).toBeNull()
  expect(log.read().filter((l) => l.includes('"kind":"error"'))).toEqual([])
})

test('기록을 저장하지 못해도 한 일은 한 일로 답한다', async () => {
  const { call } = await join1()
  db.addJournal = () => {
    throw new Error('디스크가 가득 참')
  }
  expect((await call('run', 'a', 'go', {})).value).toMatchObject({ ok: true })
  expect(log.read().at(-1)).toContain('journal-fail')
})

test('텔레그램과 함께 켜기는 방송실 PC의 관리자만 바꾸고, 경고는 보기 역할이 끄지 못한다', async () => {
  const phone: Me = { name: '김가상', role: 'admin', local: false }
  const viewer: Me = { name: '이가상', role: 'viewer', local: true }
  for (const me of [phone, viewer]) {
    expect(() => server.api.saveTelegram(me, '', '')).toThrow()
    await expect(async () => server.api.testTelegram(me)).rejects.toThrow()
    expect(() => server.api.setAutoStart(me, true)).toThrow()
  }
  expect(server.api.autoStart(phone)).toBeNull()
  a.set({ level: 'bad', alerts: [{ id: 'x', level: 'bad', text: '끊김', at: 1 }] })
  expect(server.popups()).toBe(1)
  expect(() => server.api.hushAlert(viewer, 'a', 'x')).toThrow('보기만')
  const { seen } = await join1()
  await vi.waitFor(() => expect(seen.board?.alerts).toMatchObject([{ module: 'a', id: 'x' }]))
  server.api.hushAlert(phone, 'a', 'x')
  await vi.waitFor(() => expect(seen.board?.alerts).toEqual([]))
  expect(server.popups()).toBe(0)
  // 모듈의 상태에는 그대로 남는다
  expect(seen.board?.overall.level).toBe('bad')
})
