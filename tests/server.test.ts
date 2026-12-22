import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { startServer, uiFile } from '../apps/desktop/src/server/server.ts'
import type { Board, JournalItem, Me, ServerMessage } from '../packages/shared/api.ts'
import { action, fakeModule } from './fake-module.ts'

let db: Db
let server: Awaited<ReturnType<typeof startServer>>
let a: ReturnType<typeof fakeModule>
beforeEach(async () => {
  db = openDb(':memory:')
  const uiDir = mkdtempSync(join(tmpdir(), 'ieumgil-'))
  writeFileSync(join(uiDir, 'index.html'), '<p>화면</p>')
  a = fakeModule('a', { actions: [action('go'), action('stop', { confirm: '끝낼까요?' })] })
  server = await startServer({ db, uiDir, port: 0, version: '1.2.3', modules: [a.module] })
})
afterEach(() => {
  server.close()
  db.close()
})

async function join1() {
  const ws = new WebSocket(server.url.replace('http', 'ws'), { origin: server.url })
  const seen = { me: null as Me | null, board: null as Board | null, journal: [] as JournalItem[] }
  const waiting = new Map<number, (m: { value?: any; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'me') seen.me = m.me
    if (m.t === 'board') seen.board = m.board
    if (m.t === 'journal') seen.journal.push(m.item)
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  return { ws, seen, call }
}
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
