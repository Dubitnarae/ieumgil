// 바깥 프로그램 잇기: 가짜 프로그램을 껐다 켜고, 갑자기 끄고, 규격을 어기게 해도 그 타일만 바뀐다.
import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { Hub } from '../apps/desktop/src/hub/hub.ts'
import { BITGIL, createLinked, readStatus, SORIJIGI } from '../apps/desktop/src/modules/linked.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { openSettings } from '../apps/desktop/src/settings.ts'
import type { Me } from '../packages/shared/api.ts'
import type { By, Module } from '../packages/shared/module.ts'
import { startFakeProgram, type FakeProgram } from '../tools/fake-program/program.ts'
import { checkProgram } from '../tools/ieum-check.ts'
import { FAKE_SECRET, fakeModule } from './fake-module.ts'

const EXE = 'C:\\가상\\sorijigi\\소리지기.exe'
const UI = 'http://127.0.0.1:8932/'
const BY: By = { name: '김가상', role: 'volunteer', how: 'button' }
const PC: Me = { name: '방송실 PC', role: 'admin', local: true }
const PHONE: Me = { name: '김가상', role: 'admin', local: false }

let folder: string
let fake: FakeProgram | undefined
let db: Db
const closers: (() => unknown)[] = []
const launch = vi.fn(async () => {})
let already = false

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'ieumgil-links-'))
  launch.mockClear()
  already = false
  db = openDb(':memory:')
})
afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close()
  await fake?.kill()
  fake = undefined
  db.close()
})

function link(more: Partial<Parameters<typeof createLinked>[0]> = {}): Module {
  const m = createLinked({
    ...{ program: SORIJIGI, folder, everyMs: 20, askMs: 200, launch },
    exists: () => true,
    running: async () => already,
    ...more,
  })
  closers.push(() => m.close())
  return m
}
const open = async () => (fake = await startFakeProgram({ folder, exe: EXE, ui: UI }))
const soon = (look: () => void) => vi.waitFor(look, { timeout: 3000, interval: 10 })
const headline = (m: Module, text: string) => soon(() => expect(m.status().headline).toBe(text))
const ids = (m: Module) => m.status().actions.map((a) => a.id)

test('한 번도 켠 적이 없으면 연결 전이고, 켜면 저절로 이어져 상태와 화면 주소가 나온다', async () => {
  const m = link()
  const changed = vi.fn()
  m.onChange(changed)
  await headline(m, '연결 전')
  expect(m.status()).toMatchObject({ level: 'off', actions: [] })
  expect(m.info.ui).toBeUndefined()
  await open()
  await headline(m, '예배 모드 꺼짐')
  expect(changed).toHaveBeenCalled()
  expect(m.info).toMatchObject({ version: '9.9.9', ui: UI })
  expect(ids(m)).toEqual(['ieum.launch', 'service.on', 'service.off', 'precheck'])
  // 누가 어떻게 눌렀는지까지 그대로 전한다
  expect(await m.run('service.on', {}, BY)).toEqual({ ok: true, text: '예배 모드를 켰습니다.' })
  expect(fake!.calls).toEqual([{ action: 'service.on', params: {}, by: BY }])
  await headline(m, '예배 모드')
  fake!.facts = [{ at: 5, text: '마이크 1번을 바꿈', ok: true }]
  expect(await m.journal!(1, 9)).toEqual(fake!.facts)
  expect(fake!.asked).toEqual([{ from: 1, to: 9 }])
})

test('정상으로 끄면 바로, 갑자기 꺼지면 3번 뒤에 꺼짐이 되고, 새 주소와 열쇠로 켜져도 다시 이어진다', async () => {
  await open()
  const m = link()
  await headline(m, '예배 모드 꺼짐')
  await fake!.close()
  await headline(m, '꺼짐')
  expect(m.info.ui).toBeUndefined()
  expect(await m.run('service.on', {}, BY)).toMatchObject({ ok: false })
  expect(await m.journal!(1, 9)).toEqual([])
  await fake!.start()
  await headline(m, '예배 모드 꺼짐')
  await fake!.kill()
  await headline(m, '꺼짐')
  expect(ids(m)).toEqual(['ieum.launch'])
  await fake!.start()
  await headline(m, '예배 모드 꺼짐')
})

test('실제 간격으로도 갑자기 꺼지거나 답이 없으면 10초 안에 꺼짐이 된다', async () => {
  await open()
  const m = link({ everyMs: undefined, askMs: undefined })
  await headline(m, '예배 모드 꺼짐')
  // 가장 오래 걸리는 때: 꺼진 것이 아니라 얼어붙어 답이 없음
  fake!.slowMs = 60_000
  const from = performance.now()
  await vi.waitFor(() => expect(m.status().headline).toBe('꺼짐'), { timeout: 10_000 })
  expect(performance.now() - from).toBeLessThan(10_000)
}, 15_000)

test('한 번 늦은 답으로는 타일이 바뀌지 않는다', async () => {
  await open()
  const m = link({ everyMs: 100, askMs: 100 })
  await headline(m, '예배 모드 꺼짐')
  fake!.slowMs = 5000
  await new Promise((r) => setTimeout(r, 150))
  fake!.slowMs = 0
  const seen = new Set<string>()
  for (let i = 0; i < 30; i++) {
    seen.add(m.status().headline)
    await new Promise((r) => setTimeout(r, 10))
  }
  expect([...seen]).toEqual(['예배 모드 꺼짐'])
})

test('규격을 어기면 그 타일만 주의가 되고, 바로잡으면 돌아온다', async () => {
  await open()
  const m = link()
  await headline(m, '예배 모드 꺼짐')
  for (const broken of ['{"level":"?"}', '[]', '글', `"${'x'.repeat(600_000)}"`]) {
    fake!.broken = broken
    await headline(m, '규격이 맞지 않음')
    expect(m.status().level).toBe('warn')
    fake!.broken = undefined
    await headline(m, '예배 모드 꺼짐')
  }
})

test('다른 PC 의 주소, 다른 프로그램의 카드, 깨진 카드에는 붙지 않는다', async () => {
  await open()
  const m = link()
  await headline(m, '예배 모드 꺼짐')
  for (const more of [
    { url: 'http://192.168.0.9:8932' },
    { url: 'http://127.0.0.1:1@evil.test' },
    { ui: 'https://evil.test/' },
    { id: 'bitgil' },
    { ieum: 2 },
  ]) {
    fake!.card(more)
    await headline(m, '규격이 맞지 않음')
    fake!.card()
    await headline(m, '예배 모드 꺼짐')
  }
  writeFileSync(join(folder, 'sorijigi.json'), '{')
  await headline(m, '규격이 맞지 않음')
})

test('[켜기]는 그 프로그램의 실행 파일만 켜고, 켜는 중이거나 이미 떠 있으면 또 켜지 않는다', async () => {
  await open()
  await fake!.close()
  const m = link()
  await headline(m, '꺼짐')
  already = true
  expect(await m.run('ieum.launch', {}, BY)).toMatchObject({ ok: false })
  already = false
  expect(await m.run('ieum.launch', {}, BY)).toMatchObject({ ok: true })
  expect(await m.run('ieum.launch', {}, BY)).toMatchObject({ already: true })
  expect(launch.mock.calls).toEqual([[EXE, 'C:\\가상\\sorijigi']])
  await fake!.start()
  await headline(m, '예배 모드 꺼짐')
  expect(await m.run('ieum.launch', {}, BY)).toMatchObject({ already: true })
  // 카드에 다른 실행 파일이 적혀 있으면 [켜기]가 없다
  await fake!.kill()
  fake!.card({ url: '', exe: 'C:\\Windows\\System32\\cmd.exe' })
  await soon(() => expect(ids(m)).toEqual([]))
  expect(await m.run('ieum.launch', {}, BY)).toMatchObject({ ok: false })
  expect(launch).toHaveBeenCalledTimes(1)
})

test('빛길은 고른 씬까지 전하고, 한 번 더 묻고, 사람 없이는 바꾸지 않는다', async () => {
  const lamp = await startFakeProgram({ folder, id: 'bitgil', exe: 'C:\\가상\\빛길.exe', ui: UI })
  closers.push(() => lamp.kill())
  const m = link({ program: BITGIL })
  const hub = new Hub({ journal: () => {}, onChange: () => {} })
  hub.add(m)
  await headline(m, '「예배 전」')
  expect(m.status().actions.find((a) => a.id === 'scene')!.params![0]!.options).toHaveLength(3)
  const go = { scene: 'U-03' }
  expect(await hub.run('bitgil', 'scene', go, BY)).toMatchObject({ need: 'confirm' })
  expect(await hub.run('bitgil', 'scene', {}, BY, true)).toMatchObject({ ok: false })
  const auto: By = { ...BY, how: 'auto' }
  expect(await hub.run('bitgil', 'scene', go, auto)).toMatchObject({ ok: false })
  expect(lamp.calls).toEqual([])
  expect(await hub.run('bitgil', 'scene', go, BY, true)).toMatchObject({ ok: true })
  expect(lamp.calls).toEqual([{ action: 'scene', params: go, by: BY }])
  await headline(m, '「말씀」')
  // 소리지기를, 빛길을
  await lamp.close()
  await headline(m, '꺼짐')
  expect(m.status().detail).toBe('빛길을 켜면 저절로 이어집니다')
  expect(link().status().detail).toContain('소리지기')
  expect(await m.run('scene', go, BY)).toMatchObject({ text: '빛길이 꺼져 있습니다.' })
})

test('화면 주소에는 접속 코드가 있을 수 있어, 상태판에는 화면이 있는지만 나간다', async () => {
  fake = await startFakeProgram({ folder, exe: EXE, ui: `${UI}app/?code=secret-code` })
  const m = link()
  await headline(m, '예배 모드 꺼짐')
  expect(m.info.ui).toContain('secret-code')
  const hub = new Hub({ journal: () => {}, onChange: () => {} })
  hub.add(m)
  expect(hub.views()[0]!.info.ui).toBe(true)
  expect(JSON.stringify(hub.views())).not.toContain('secret-code')
})

test('모르는 칸은 버리고 글은 자르고 막대는 0과 1 사이로 둔다', () => {
  const s = readStatus({
    ...{
      level: 'ok',
      headline: '가'.repeat(500),
      detail: '',
      secret: 'x',
      alerts: [],
      actions: [],
    },
    metrics: [{ id: 'a', label: '소리', value: '-3 dB', bar: 7, evil: 1 }],
  })
  expect(s.headline).toHaveLength(60)
  expect(s).not.toHaveProperty('secret')
  expect(s.metrics).toEqual([{ id: 'a', label: '소리', value: '-3 dB', bar: 1 }])
})

test('서버를 거쳐도 자동 금지가 지켜지고, 화면 열기는 방송실 PC 에서만 되며, 끄면 닫는다', async () => {
  await open()
  const m = link()
  await headline(m, '예배 모드 꺼짐')
  const other = fakeModule('light')
  const show = vi.fn()
  const server = await startServer({
    ...{ db, settings: openSettings(db, FAKE_SECRET), uiDir: folder, port: 0 },
    modules: [m, other.module],
    showProgram: show,
  })
  const box = { x: 1.4, y: 2, width: 300, height: 200 }
  expect(() => server.api.showProgram(PHONE, 'sorijigi', box, true)).toThrow('방송실 PC')
  server.api.showProgram(PC, 'sorijigi', box, true)
  expect(show).toHaveBeenLastCalledWith('sorijigi', UI, { ...box, x: 1 }, true, false)
  // 화면이 없는 모듈과 이상한 자리는 닫기로 본다
  server.api.showProgram(PC, 'light', box, true)
  expect(show).toHaveBeenLastCalledWith('light', '', { ...box, x: 1 }, true, false)
  server.api.showProgram(PC, 'sorijigi', { ...box, x: Number.NaN }, true)
  expect(show).toHaveBeenLastCalledWith('sorijigi', UI, null, true, false)
  expect(await server.api.run(PC, 'sorijigi', 'service.on', {}, true)).toMatchObject({ ok: true })
  expect(await server.api.run(PC, 'sorijigi', 'fader.set', {}, true)).toMatchObject({ ok: false })
  expect(fake!.calls.map((c) => c.action)).toEqual(['service.on'])
  // 갑자기 꺼져도 다른 모듈은 그대로 눌린다
  await fake!.kill()
  await headline(m, '꺼짐')
  expect(other.module.status().level).toBe('ok')
  show.mockClear()
  server.close()
  expect(show).toHaveBeenCalledWith('sorijigi', '', null, false, false)
})

test('규격 검사는 가짜 프로그램을 통과시키고, 어긴 것을 찾아내며, 동작은 실행하지 않는다', async () => {
  await open()
  const good = await checkProgram(folder, 'sorijigi')
  expect(good.filter((r) => r.error)).toEqual([])
  expect(good.length).toBeGreaterThan(6)
  expect(fake!.on).toBe(false)
  fake!.broken = '{}'
  const bad = await checkProgram(folder, 'sorijigi')
  expect(bad.filter((r) => r.error).map((r) => r.what)).toEqual(['상태를 1초 안에 규격대로 답한다'])
  await fake!.close()
  await expect(checkProgram(folder, 'sorijigi')).rejects.toThrow('꺼져 있습니다')
})

test('휴대폰에서 열 화면은 그 프로그램에서 원격을 켜 두었을 때만 주소가 나온다', async () => {
  let status = 200
  const remote = createServer((_, res) => res.writeHead(status).end('화면'))
  remote.listen(0, '127.0.0.1')
  await once(remote, 'listening')
  closers.push(() => void remote.close())
  const url = `:${(remote.address() as AddressInfo).port}/app/`
  const m = link({ program: { ...BITGIL, phone: { url, need: '코드', how: '켜는 법' } } })
  expect(await m.phone!()).toEqual({ url, note: '코드' })
  status = 404
  expect(await m.phone!()).toEqual({ url: '', note: '켜는 법' })
  remote.close()
  remote.closeAllConnections()
  expect(await m.phone!()).toEqual({ url: '', note: '켜는 법' })
})
