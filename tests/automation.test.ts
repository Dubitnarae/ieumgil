// 시간표와 버튼 묶음: 가상 OBS·유튜브·텔레그램을 붙인 서버에서 시계(shift)를 돌려 주일 하루를 재생한다.
// 1초마다 하는 일은 시험이 직접 부른다(server.tick). 서버의 1초 타이머가 같이 돌아도 결과는 같아야 한다.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { openLog } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { startServer, type Options } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Automation, ButtonId, Me, Rule, ServiceSettings } from '../packages/shared/api.ts'
import type { Module } from '../packages/shared/module.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { FAKE_CHAT, FAKE_TOKEN, startFakeTelegram } from '../tools/fake-telegram/telegram.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { action, FAKE_SECRET, fakeModule, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PW = 'pw-가나다-1234'
const DAY = '2026-12-27'
const JPG = `data:image/jpeg;base64,${Buffer.from('ffd8ffe000104a464946', 'hex').toString('base64')}`
const at = (hm: string, day = DAY) => Date.parse(`${day}T${hm.length > 5 ? hm : `${hm}:00`}+09:00`)
const PC: Me = { name: '방송실 PC', role: 'admin', local: true }
const PHONE: Me = { name: '김가상', role: 'volunteer', local: false }
const VIEWER: Me = { name: '이가상', role: 'viewer', local: false }

let shift = 0
const now = () => Date.now() + shift
/** PC 시계가 틀린 만큼 */
let wrong = 0
const pcNow = () => now() + wrong
let obs: FakeObs
let yt: FakeYoutube
let tg: Awaited<ReturnType<typeof startFakeTelegram>>
let db: Db
let settings: Settings
let logs: string
let folder: string
let broadcast: ReturnType<typeof createBroadcast>
let server: Awaited<ReturnType<typeof startServer>>
let light: ReturnType<typeof fakeModule>
/** 다른 프로그램에서 그동안 바꾼 것 */
const facts = vi.fn<NonNullable<Module['journal']>>()
/** 로그를 모으는 일. 무엇을 모으는지는 collect.test.ts 에서 본다 */
const collect = vi.fn<NonNullable<Options['collect']>>()
let launched: number
/** OBS 가 켜지다가 묻는 창에서 멈춤 */
let hangs = false
/** OBS 프로세스가 떠 있음 */
let already = false
/** 시작·종료가 이만큼 지나면 먼저 답한다 */
let replyMs: number | undefined

beforeEach(async () => {
  shift = at('10:30') - Date.now()
  wrong = 0
  replyMs = undefined
  launched = 0
  hangs = false
  already = false
  obs = await startFakeObs({ password: PW })
  yt = await startFakeYoutube({ now })
  tg = await startFakeTelegram()
  Object.assign(obs, { startMs: 30, stopMs: 30 })
  yt.liveMs = 30
  joinFakes(obs, yt)
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  const [waitingScene, mainScene] = ['대기 화면', '본 화면'].map((name) => ({ name, uuid: '' }))
  settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PW, waitingScene, mainScene })
  folder = join(mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')), 'thumbnails')
  logs = mkdtempSync(join(tmpdir(), 'ieumgil-log-'))
  facts.mockReset().mockResolvedValue([])
  collect.mockReset().mockResolvedValue('모음')
  light = fakeModule('light', { actions: [action('on'), action('off', { auto: false })] })
  light.module.journal = facts
  await open()
  broadcast.youtube.saveKey(KEY)
  await broadcast.youtube.login()
  broadcast.youtube.confirm(broadcast.youtube.view().found!.id)
  await broadcast.streamKey.make(false)
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await broadcast.streamKey.put()
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), privacy: 'public' })
  await server.api.saveTelegram(PC, FAKE_TOKEN, FAKE_CHAT)
})
afterEach(async () => {
  server.close()
  await Promise.all([obs.close(), yt.close(), tg.close()])
  db.close()
})

async function open() {
  broadcast = createBroadcast({
    ...fakePictures(),
    ...{ db, settings, folder, log: openLog(logs), now: pcNow },
    // 진짜 시계(performance.now)는 소수점이 있다. DB 의 시각 칸은 정수만 받는다
    steady: () => now() + (performance.now() % 1),
    retry: () => 30,
    waitMs: 1500,
    replyMs,
    readMs: 1500,
    retryMs: [0, 20, 40],
    tickMs: 3_600_000,
    exists: () => true,
    running: async () => already,
    launch: async () => {
      launched++
      if (!hangs) await obs.restart()
    },
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
  server = await startServer({
    ...{ db, settings, broadcast, now: pcNow },
    log: openLog(logs),
    uiDir: folder,
    port: 0,
    telegramUrl: tg.url,
    modules: [broadcast, light.module],
    collect,
  })
}
/** 이음길을 껐다 켠다. DB 는 그대로다 */
async function restart() {
  server.close()
  await open()
  await soon(() => expect(broadcast.choices()).not.toBeNull())
}
const soon = (look: () => void) => vi.waitFor(look, { timeout: 3000, interval: 10 })
/** 시계를 그 시각으로 돌리고 1초마다 하는 일을 한다 */
async function goTo(hm: string, day = DAY) {
  // 가상 유튜브의 시각은 초까지만 와서 1초 안쪽으로 어긋날 수 있다
  shift = at(hm, day) + 1500 - Date.now()
  await broadcast.air.tick()
  server.tick()
}
const view = () => server.api.automation(PC) as Awaited<ReturnType<typeof server.api.automation>>
const result = async (id: ButtonId) => (await view()).results[id]?.result
async function set(rules: Partial<Record<ButtonId, Partial<Rule>>>, steps = {}) {
  const v = await view()
  const next: Automation = {
    rules: v.rules.map((r) => ({ ...r, mode: 'off', ...rules[r.button] })),
    steps: { ...v.steps, ...steps },
  }
  return server.api.saveAutomation(PC, next)
}
const own = (button: ButtonId) => ({
  ...{ module: 'broadcast', action: button, label: '', params: {}, must: true },
})
/** 지금 떠 있는 물음. 화면이 받는 것과 같다 */
async function prompts() {
  const { ws, seen } = await joinServer(server.url)
  await soon(() => expect(seen.board).not.toBeNull())
  ws.close()
  return seen.board!.prompts
}
const answer = (me: Me, id: number, what: 'run' | 'later' | 'skip' = 'run', params = {}) =>
  Promise.resolve().then(() => server.api.answerPrompt(me, id, what, params, true))
const journal = () => db.journal(200).toReversed()
const alerts = () => server.hub.views().at(-1)!.status.alerts
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
const step = (id: string, must: boolean, params = {}) => ({
  ...{ module: 'light', action: id, label: '', params, must },
})
const count = (type: string) => obs.requests.filter((r) => r === type).length
const prepare = () => server.api.press(PC, 'prepare', { sermon: '가상 설교' }, true)

test('주일 하루(10:40–13:30): 물어보기와 자동 실행으로 방송이 처음부터 끝까지 간다', async () => {
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  await set(
    {
      'obs.launch': { mode: 'auto' },
      prepare: { mode: 'ask' },
      start: { mode: 'ask' },
      worship: { mode: 'auto' },
      sermon: { mode: 'auto' },
      sermonEnd: { mode: 'auto' },
      end: { mode: 'auto' },
    },
    {
      worship: [
        { module: 'light', action: 'on', label: '', params: {}, must: false },
        own('worship'),
      ],
    },
  )
  await goTo('10:39')
  expect(await prompts()).toEqual([])
  // 자동은 30초 전부터 알린다
  await goTo('10:39:35')
  expect(await prompts()).toMatchObject([{ button: 'obs.launch', mode: 'auto', at: '10:40' }])
  expect(launched).toBe(0)
  await goTo('10:40:06')
  await soon(() => expect(launched).toBe(1))
  await soon(() => expect(broadcast.choices()).not.toBeNull())

  await goTo('10:50')
  const [ask] = await prompts()
  expect(ask).toMatchObject({ button: 'prepare', mode: 'ask', later: 5, label: '방송 준비' })
  expect(ask.params?.map((p) => p.id)).toContain('sermon')
  // 제목을 비우고 누르면 이유를 보이고 물음은 남는다
  expect(await answer(PHONE, ask.id, 'run', {})).toMatchObject({ ok: false })
  expect((await prompts())[0].problem).toContain('설교 제목')
  expect(await answer(PHONE, ask.id, 'run', { sermon: '가상 설교' })).toMatchObject({ ok: true })
  expect(await result('prepare')).toBe('done')

  await goTo('11:20')
  const [start] = await prompts()
  expect(start).toMatchObject({ button: 'start', text: expect.stringContaining('가상 설교') })
  expect(await answer(PC, start.id)).toMatchObject({ ok: true })
  await soon(() => expect(obs.streaming).toBe(true))
  // 켜지기 전에 시계를 돌리면 「유튜브에서 방송이 켜지지 않았습니다」가 요약에 들어간다
  await soon(() => expect([...yt.broadcasts.values()].at(-1)?.status.lifeCycleStatus).toBe('live'))
  await goTo('11:29:35')
  expect(obs.scene).toBe('대기 화면')
  await goTo('11:30:10')
  await soon(() => expect(obs.scene).toBe('본 화면'))
  expect(light.calls).toMatchObject([{ action: 'on', by: { how: 'auto' } }])
  await soon(async () => expect(await result('worship')).toBe('done'))
  await goTo('11:49:40')
  await goTo('11:50:15')
  await soon(() => expect(broadcast.prepare.current().sermonAt).toBeGreaterThan(0))
  // 40초 동안 이어진 문제. 풀림은 10초 넘게 사라진 뒤에 적힌다
  light.set({
    alerts: [{ id: 'x', level: 'warn', text: '조명이 끊겼습니다. 선을 보세요.', at: 1 }],
  })
  await goTo('11:52')
  light.set({ alerts: [] })
  await goTo('11:52:40')
  await goTo('11:52:51')
  await goTo('12:29:40')
  await goTo('12:30:15')
  await soon(() => expect(broadcast.prepare.current().sermonEnd).toBeGreaterThan(0))

  // 종료는 60초 전부터 알리고, 예배가 길어지면 미룬다
  await goTo('12:59:05')
  const [end] = await prompts()
  expect(end).toMatchObject({ button: 'end', mode: 'auto', later: 10 })
  expect(end.left).toBeGreaterThan(50)
  expect(await answer(PHONE, end.id, 'later')).toMatchObject({ ok: true })
  await goTo('13:05')
  expect(await prompts()).toEqual([])
  expect(obs.streaming).toBe(true)
  await goTo('13:09:20')
  expect(obs.streaming).toBe(true)
  await soon(async () => expect(await prompts()).toHaveLength(1))
  await goTo('13:10:40')
  await soon(async () => expect(await result('end')).toBe('done'))
  expect(obs.streaming).toBe(false)
  await goTo('13:30')
  expect(await prompts()).toEqual([])

  expect(count('StartStream')).toBe(1)
  expect(count('StopStream')).toBe(1)
  const list = journal().filter((j) => j.kind === 'action')
  expect(list.map((j) => `${j.text.split(':')[0]}·${j.how}`)).toEqual([
    'OBS 켜기·auto',
    '방송 준비·ask',
    '방송 시작·ask',
    '동작 on·auto',
    '예배 시작·auto',
    '설교 시작·auto',
    '설교 끝·auto',
    '방송 종료·auto',
  ])
  await soon(() => expect(tg.messages.join('\n')).toContain('방송을 마쳤습니다'))
  expect(tg.messages[0]).toContain('방송이 나가기 시작했습니다')

  // 이 하루의 기록으로 요약을 만든다. 고르지 않았으면 텔레그램으로 보내지 않는다
  const [run] = await server.api.runs(VIEWER)
  expect(run).toMatchObject({ day: DAY, sermon: '가상 설교' })
  const { text, did } = (await server.api.report(VIEWER, run.key))!
  const peak = broadcast.prepare.current().peak
  // 서버의 1초 타이머가 먼저 볼 수 있어 1~2초는 다를 수 있다
  const same = text.replace(/ \(1시간 \d+분\)/, '').replace(/\((39|4[0-2])초\)/, '(40초)')
  expect(same.split('\n')).toEqual([
    '[이음길] 12/27(주일) 주일2부예배',
    `방송 11:20 – 13:10${peak ? ` · 가장 많을 때 ${peak}명` : ''}`,
    '문제: 11:52 조명이 끊겼습니다(40초)',
    '버튼: 방송 시작 – 방송실 PC(승인), 방송 종료 – 이음길(자동)',
    '남은 일: 썸네일 바꾸기, 부제·설명 넣기',
  ])
  expect(did).toEqual([])
  expect(tg.messages.join('\n')).not.toContain('남은 일')
  // 할 일은 사람이 표시한다. 껐다 켜도 남는다
  expect(() => server.api.setTodo(VIEWER, run.key, 'text', true)).toThrow('보기만')
  server.api.setTodo(PHONE, run.key, 'text', true)
  await restart()
  expect((await server.api.report(PC, run.key))?.text).toContain('남은 일: 썸네일 바꾸기')
  // 회차를 골라 그날의 기록만 본다
  const items = await server.api.journal(PC, 500, run.key)
  expect(items.length).toBeGreaterThan(8)
  expect(items.every((i) => i.service === run.key)).toBe(true)
})

test('예배 요약은 고른 때만, 방송을 마친 조금 뒤에 텔레그램으로 한 번 보낸다', async () => {
  expect(() => server.api.setSummary(PHONE, true)).toThrow('관리자')
  expect(await server.api.setSummary(PC, true)).toMatchObject({ set: true, summary: true })
  await set({})
  await goTo('11:20')
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await soon(() => expect(broadcast.prepare.current().state).toBe('live'))
  await soon(() => expect([...yt.broadcasts.values()].at(-1)?.status.lifeCycleStatus).toBe('live'))
  facts.mockResolvedValue([{ at: 1, text: '마이크 1번을 바꿈', ok: true }])
  await goTo('12:50')
  expect(await server.api.press(PHONE, 'end', {}, true)).toMatchObject({ ok: true })
  await goTo('12:50:05')
  const sent = () => tg.messages.filter((m) => m.includes('남은 일'))
  expect(sent()).toEqual([])
  await goTo('12:50:30')
  await goTo('12:51')
  await soon(() => expect(sent()).toHaveLength(1))
  // 종료를 누른 사람까지 적힌 뒤에 보낸다
  expect(sent()[0]).toContain('방송 종료 – 김가상')
  // 다른 프로그램에서 바꾼 것은 방송한 동안만 물어 함께 넣는다
  expect(sent()[0]).toContain('이름 light 기록: 마이크 1번을 바꿈')
  // 마친 뒤에 적은 글은 다시 물어 요약에 넣되, 텔레그램은 또 보내지 않는다
  const { key } = broadcast.prepare.current()
  const rows = () => journal().filter((j) => j.about === 'program').length
  expect(rows()).toBe(1)
  const late = { at: 2, text: '다음 사람에게 「건전지」', ok: true }
  facts.mockResolvedValue([{ at: 1, text: '마이크 1번을 바꿈', ok: true }, late])
  await goTo('12:53')
  await soon(async () =>
    expect((await server.api.report(PC, key))?.text).toContain(
      '이름 light 기록: 마이크 1번을 바꿈\n다음 사람에게 「건전지」\n남은 일',
    ),
  )
  // 달라진 것이 없으면 기록을 늘리지 않는다
  const asked = facts.mock.calls.length
  await goTo('12:55')
  await soon(() => expect(facts.mock.calls.length).toBeGreaterThan(asked))
  expect(rows()).toBe(2)
  expect(sent()).toHaveLength(1)
  // 두 시간이 지나면 그만 묻는다
  await goTo('14:55')
  const stopped = facts.mock.calls.length
  await goTo('14:58')
  expect(facts).toHaveBeenCalledTimes(stopped)
  const [from, to] = facts.mock.calls[0]
  expect(Math.abs(from - at('11:20'))).toBeLessThan(15_000)
  expect(Math.abs(to - at('12:50'))).toBeLessThan(15_000)
  // 마친 뒤에 올린 썸네일은 저절로 한 일이 된다
  await server.api.setThumbnail(PC, JPG)
  await server.api.run(PC, 'broadcast', 'thumbnail', {}, true)
  expect((await server.api.report(PC, key))?.did).toEqual(['thumbnail'])
})

test('1년이 지난 기록은 유튜브의 시각을 안 뒤에 지우고, 그 회차는 목록에서 뺀다', async () => {
  const old = { service: '', kind: 'note', module: 'a', who: '', how: '', ok: true } as const
  // 옛것은 늘 남길 것보다 먼저 적혀 있다
  db.sql.exec('DELETE FROM journal')
  db.addJournal({ ...old, at: at('10:00', '2025-12-26'), text: '옛것' })
  db.addJournal({ ...old, at: at('10:00', '2026-01-02'), text: '남길 것' })
  await restart()
  await goTo('10:31')
  await soon(() => {
    server.tick()
    expect(journal().map((j) => j.text)).not.toContain('옛것')
  })
  expect(journal().map((j) => j.text)).toContain('남길 것')
})

test('로그 파일은 방송실 PC의 관리자가 방송이 끝난 뒤에 모으고, 비밀값은 넣지 않는다', async () => {
  await prepare()
  const ask = (me: Me, ...times: unknown[]) =>
    Promise.resolve(server.api.collectLogs(me, ...(times as [number, number])))
  await expect(ask(PHONE, 1, 2)).rejects.toThrow('관리자')
  await expect(ask({ ...PHONE, role: 'admin' }, 1, 2)).rejects.toThrow('방송실 PC에서만')
  for (const wrong of [[2, 1], [1], ['1', '2'], [NaN, 2], [1, Infinity]])
    await expect(ask(PC, ...wrong)).rejects.toThrow('다시 골라')
  expect(collect).not.toHaveBeenCalled()
  expect(await ask(PC, 1, 2)).toBe('모음')
  const [from, to, about] = collect.mock.calls[0]
  expect([from, to]).toEqual([1, 2])
  expect((about as { journal: unknown[] }).journal.length).toBeGreaterThan(0)
  for (const secret of [FAKE_TOKEN, PW, KEY.match(/"client_secret":\s*"([^"]+)/)![1]])
    expect(JSON.stringify(about)).not.toContain(secret)
  await goTo('11:20')
  await server.api.press(PC, 'start', {}, true)
  await expect(ask(PC, 1, 2)).rejects.toThrow('방송이 끝난 뒤')
})

test('두 화면에서 동시에 [실행]을 눌러도 한 번만 실행하고, 늦은 쪽에는 이미 답했다고 한다', async () => {
  await prepare()
  await set({ start: { mode: 'ask' } })
  await goTo('11:20')
  const [p] = await prompts()
  const both = await Promise.allSettled([answer(PC, p.id), answer(PHONE, p.id)])
  expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(count('StartStream')).toBe(1)
  await expect(answer(PC, p.id)).rejects.toThrow('이미 답했거나')
})

test('사람이 눌러야 하는 동작이 든 버튼은 자동으로 고를 수 없고, 나중에 그렇게 바뀌어도 묻는다', async () => {
  await expect(async () => set({ prepare: { mode: 'auto' } })).rejects.toThrow('자동으로 할 수 없')
  const steps = {
    worship: [
      own('worship'),
      { module: 'light', action: 'off', label: '', params: {}, must: false },
    ],
  }
  await expect(async () => set({ worship: { mode: 'auto' } }, steps)).rejects.toThrow('이름 light')
  // 저장한 뒤에 프로그램이 그 동작을 사람만 누르게 바꿨다
  light.set({ actions: [action('off')] })
  await set({ worship: { mode: 'auto' } }, steps)
  light.set({ actions: [action('off', { auto: false })] })
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await goTo('11:29:40')
  expect(await prompts()).toEqual([])
  await goTo('11:30:05')
  expect(await prompts()).toMatchObject([{ button: 'worship', mode: 'ask' }])
  expect(light.calls).toEqual([])
})

test('늦게 켜면 자동도 묻기로 바뀌고, 껐다 켜도 한 번 한 것은 다시 하지 않는다', async () => {
  await prepare()
  await set({ start: { mode: 'auto', at: '11:00' }, worship: { mode: 'auto' } })
  // 11:00 에서 10분 넘게 지나 켰다
  await goTo('11:15')
  const [p] = await prompts()
  expect(p).toMatchObject({ button: 'start', mode: 'ask' })
  await answer(PC, p.id)
  expect(await result('start')).toBe('done')
  await restart()
  await goTo('11:16')
  expect(await prompts()).toEqual([])
  expect(await result('start')).toBe('done')

  // 몇 분 늦은 것은 알리는 시간을 다 주고 자동으로 한다
  await goTo('11:33')
  expect(await prompts()).toMatchObject([{ button: 'worship', mode: 'auto' }])
  expect((await prompts())[0].left).toBeGreaterThan(25)
  await goTo('11:33:40')
  await soon(async () => expect(await result('worship')).toBe('done'))
  await restart()
  await goTo('11:34')
  expect(await prompts()).toEqual([])
  expect(count('StartStream')).toBe(1)
})

test('실행하다가 이음길이 꺼진 줄은 다시 켜도 또 하지 않는다', async () => {
  await prepare()
  await set({ start: { mode: 'auto' } })
  const run = `${DAY} ${broadcast.prepare.current().service}`
  db.putRuleRun({
    ...{ run, rule: 'start', result: 'running', at: now(), due: '11:20', until: 0, text: '' },
  })
  await restart()
  await goTo('11:20')
  await goTo('11:21')
  expect(await prompts()).toEqual([])
  expect(count('StartStream')).toBe(0)
  // 됐는지 모르는 채로 「실행함」이라고만 보이면 아무도 모른다
  expect(alerts()).toMatchObject([{ id: 'failed-start', text: expect.stringContaining('꺼졌습') }])
})

test('미룬 자동 종료는 껐다 켜도 앞당겨지지 않는다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await set({ end: { mode: 'auto' } })
  await goTo('12:59:30')
  await answer(PC, (await prompts())[0].id, 'later')
  await restart()
  await goTo('13:09')
  expect(await prompts()).toEqual([])
  expect(obs.streaming).toBe(true)
  await goTo('13:09:50')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'auto' }])
  // [멈추기]를 누르면 오늘은 더 하지 않는다
  await answer(PC, (await prompts())[0].id, 'skip')
  await goTo('13:20')
  expect(await result('end')).toBe('skipped')
  expect(obs.streaming).toBe(true)
})

test('답이 없으면 놓친 것으로 적고 알린다. 시각을 바꾸면 다시 묻는다', async () => {
  await prepare()
  await set({ start: { mode: 'ask', lateMin: 5 } })
  await goTo('11:20')
  expect(await prompts()).toHaveLength(1)
  await goTo('11:25:30')
  expect(await prompts()).toEqual([])
  expect(await result('start')).toBe('missed')
  await soon(() => expect(tg.messages.join('\n')).toContain('11:20 [방송 시작] 물음에 답이 없어'))
  expect(server.hub.views().at(-1)!.status).toMatchObject({ level: 'warn' })
  await set({ start: { mode: 'ask', at: '11:27' } })
  await goTo('11:27')
  expect(await prompts()).toMatchObject([{ button: 'start', at: '11:27' }])
})

test('자동 실행이 안 되면 위험으로 알리고 되풀이하지 않는다', async () => {
  await set({ start: { mode: 'auto' } })
  await goTo('11:19:35')
  await goTo('11:20:10')
  await soon(async () => expect(await result('start')).toBe('failed'))
  expect(server.hub.views().at(-1)!.status.alerts).toMatchObject([
    { id: 'failed-start', level: 'bad' },
  ])
  await goTo('11:20:20')
  await soon(() => expect(tg.messages.join('\n')).toContain('🔴 시간표'))
  const tries = journal().filter((j) => j.how === 'auto').length
  await goTo('11:22')
  expect(journal().filter((j) => j.how === 'auto')).toHaveLength(tries)
})

test('사람이 먼저 눌렀으면 묻지 않는다. 예배 날이 아니거나 전용 키가 없으면 돌지 않는다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await set({ start: { mode: 'ask' } })
  await goTo('11:20')
  expect(await prompts()).toEqual([])
  expect(await result('start')).toBe('skipped')
  await server.api.press(PC, 'end', {}, true)
  await goTo('11:20', '2026-12-28')
  expect(await prompts()).toEqual([])
  expect((await view()).when).toBe('1/3에 돕니다')
})

test('예배가 끝난 뒤에 켜면 지난 것을 묻지 않는다', async () => {
  await goTo('15:00')
  // 준비한 방송이 없으면 다음 주 예배를 본다
  expect(await prompts()).toEqual([])
  expect(await view()).toMatchObject({ today: false, when: '1/3에 돕니다' })
  await goTo('10:30')
  await prepare()
  await goTo('15:00')
  expect(await prompts()).toEqual([])
  // 시계가 틀렸던 것일 수 있어 적지는 않는다
  expect(await result('start')).toBeUndefined()
  expect(server.hub.views().at(-1)!.status).toMatchObject({ alerts: [], headline: '오늘 할 일 끝' })
})

test('버튼 묶음: 연결 안 된 프로그램은 건너뛰고, 꼭 해야 하는 단계가 안 되면 멈춘다', async () => {
  light.set({ actions: [action('on'), action('off')] })
  await set({}, { start: [step('on', true), own('start'), step('off', false)] })
  // 방송 단계를 할 수 없으면 앞의 단계도 하지 않는다
  expect(await server.api.press(PC, 'start', {}, true)).toMatchObject({ ok: false })
  expect(light.calls).toEqual([])
  await prepare()
  light.set({ actions: [action('on', { blocked: '전원이 꺼짐' }), action('off')] })
  expect(await server.api.press(PC, 'start', {}, true)).toEqual({
    ...{ ok: false, need: 'no' },
    text: '이름 light 동작 on: 전원이 꺼짐\n여기서 멈췄습니다. 남은 2개는 하지 않았습니다.',
  })
  expect(count('StartStream')).toBe(0)
  // 꼭 해야 하는 단계여도 그 프로그램이 꺼져 있으면 건너뛴다
  light.set({ actions: [] })
  const r = await server.api.press(PC, 'start', {}, true)
  expect(r).toMatchObject({ ok: true, text: expect.stringContaining('동작 off: 연결 안 됨') })
  expect(count('StartStream')).toBe(1)
})

test('시간표는 검사해서 저장한다. 방송을 끝내는 동작을 다른 버튼에 숨길 수 없다', async () => {
  const bad = (rules: Parameters<typeof set>[0], steps?: object) =>
    expect(async () => set(rules, steps)).rejects
  await bad({ start: { at: '25:00' } }).toThrow('11:20 처럼')
  await bad({ start: { lateMin: 0 } }).toThrow('1~60분')
  await bad({}, { sermon: [own('sermon'), own('end')] }).toThrow('다른 버튼에 넣을 수 없')
  await bad({}, { sermon: [] }).toThrow('방송 단계는 하나')
  await bad({}, { sermon: [own('sermon'), { ...own('sermon'), module: '없음' }] }).toThrow(
    '연결되지 않은',
  )
  for (const me of [PHONE, VIEWER])
    await expect(async () => server.api.saveAutomation(me, await view())).rejects.toThrow('관리자')
  await prepare()
  await set({ start: { mode: 'ask' } })
  await goTo('11:20')
  const [p] = await prompts()
  await expect(answer(VIEWER, p.id)).rejects.toThrow('보기만')
  expect(await prompts()).toHaveLength(1)
  // 저장하면 새 시간표로 다시 정한다
  await set({ start: { mode: 'off' } })
  expect(await prompts()).toEqual([])
})

test('[OBS 켜기]를 자동으로 눌렀는데 30초 안에 이어지지 않으면 주의가 뜬다', async () => {
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  hangs = true
  await server.api.press(PC, 'obs.launch', {}, true)
  expect(launched).toBe(1)
  const alert = () => server.hub.views()[0].status.alerts.find((a) => a.id === 'obs-launch')?.level
  await goTo('10:30:20')
  expect(alert()).toBeUndefined()
  await goTo('10:31:10')
  expect(alert()).toBe('warn')
  await obs.restart()
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  expect(alert()).toBeUndefined()
})

test('텔레그램 토큰과 다른 비밀값은 화면·기록·로그에 나오지 않는다', async () => {
  tg.mode = 'down'
  await expect(async () => server.api.testTelegram(PC)).rejects.toThrow('닿지 않습니다')
  tg.mode = 'drop'
  await expect(async () => server.api.testTelegram(PC)).rejects.toThrow('닿지 않습니다')
  await expect(async () => server.api.saveTelegram(PC, `${FAKE_TOKEN} x`, '1')).rejects.toThrow()
  const files = readdirSync(logs).map((f) => readFileSync(join(logs, f), 'utf8'))
  const all = [files, journal(), server.hub.views(), server.api.telegram(PC), settings.view()]
  const secret = FAKE_TOKEN.split(':')[1]
  expect(JSON.stringify(all)).not.toContain(secret)
  expect(String(db.getSetting('secret.telegram'))).not.toContain(secret)
})

test('늦어서 묻기로 바뀐 자동 종료는 [5분 뒤]를 눌러도, 껐다 켜도 저절로 하지 않고 다시 묻는다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await set({ end: { mode: 'auto', lateMin: 10 } })
  await goTo('13:15')
  const [p] = await prompts()
  expect(p).toMatchObject({ button: 'end', mode: 'ask' })
  expect(await answer(PC, p.id, 'later')).toMatchObject({ text: '5분 뒤에 다시 묻습니다.' })
  await goTo('13:19:50')
  expect(await prompts()).toEqual([])
  await restart()
  await goTo('13:20:10')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'ask' }])
  await goTo('13:22')
  expect(obs.streaming).toBe(true)
  expect(count('StopStream')).toBe(0)
})

test('자동 실행 직전에 사람이 같은 버튼을 눌러 하는 중이면 기다린다. 실패했다고 알리지 않는다', async () => {
  await prepare()
  await set({ start: { mode: 'auto' }, end: { mode: 'auto' } })
  await goTo('11:19:50')
  obs.startMs = 400
  const started = server.api.press(PC, 'start', {}, true)
  await goTo('11:20:25')
  expect(await started).toMatchObject({ ok: true })
  await goTo('11:20:30')
  expect(await result('start')).toBe('skipped')
  await goTo('12:59:30')
  obs.stopMs = 400
  const ended = server.api.press(PC, 'end', {}, true)
  await goTo('13:00:35')
  expect(await ended).toMatchObject({ ok: true })
  await goTo('13:00:40')
  expect(await result('end')).toBeUndefined()
  await goTo('13:31')
  expect(await result('end')).toBe('skipped')
  expect(tg.messages.join()).not.toContain('하지 못했습니다')
  expect(count('StopStream')).toBe(1)
})

test('PC 시계가 크게 틀렸다가 맞춰져도 시간표는 유튜브의 시각대로 돌고, 하루치를 미리 끝내지 않는다', async () => {
  await prepare()
  await set({ start: { mode: 'ask' }, end: { mode: 'ask' } })
  for (const hours of [-4, 4]) {
    wrong = hours * 3_600_000
    await restart()
    await goTo('10:40')
    await soon(() => expect(broadcast.youtube.timed()).toBe(true))
    server.tick()
    // Windows 가 시계를 맞춘다. 유튜브의 다음 답이 오기 전에 한 번 돈다
    wrong = 0
    expect(Math.abs(broadcast.youtube.clock() - now())).toBeLessThan(2000)
    server.tick()
    expect((await view()).results).toEqual({})
  }
  await goTo('11:20')
  expect(await prompts()).toMatchObject([{ button: 'start' }])
})

test('자동 실행을 알리는 사이에 PC 가 잠들었다 깨면 하지 않는다', async () => {
  await prepare()
  await set({ start: { mode: 'auto' } })
  await goTo('11:19:35')
  expect(await prompts()).toMatchObject([{ mode: 'auto' }])
  await goTo('11:40')
  await goTo('11:40:01')
  expect(await prompts()).toMatchObject([{ button: 'start', mode: 'ask' }])
  expect(count('StartStream')).toBe(0)
})

test('정한 시각에 되어 있었어도 다시 할 일이 되면 묻는다: 시험 방송 뒤의 준비, 잘못 끝낸 뒤의 종료', async () => {
  const s = broadcast.prepare.service()
  broadcast.prepare.saveService({ ...s, privacy: 'private' })
  await prepare()
  await set({ prepare: { mode: 'ask' }, end: { mode: 'auto' } })
  await goTo('10:45')
  await server.api.press(PC, 'start', {}, true)
  await wait(150)
  await goTo('10:50')
  await goTo('10:52')
  await server.api.press(PC, 'end', {}, true)
  await goTo('10:53')
  expect(await prompts()).toMatchObject([{ button: 'prepare' }])
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await wait(150)
  await goTo('12:58')
  await server.api.press(PC, 'end', {}, true)
  await goTo('13:00')
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await goTo('13:05')
  // 방금 다시 켠 방송을 저절로 끝내지는 않는다
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'ask' }])
})

test('예배 전에 눌러 본 [설교 시작]은 이 예배의 설교로 치지 않는다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await set({ sermon: { mode: 'ask' } })
  await goTo('11:10')
  await server.api.press(PC, 'worship', {}, true)
  await server.api.press(PC, 'sermon', {}, true)
  await server.api.press(PC, 'sermonEnd', {}, true)
  await goTo('11:50')
  expect(await prompts()).toMatchObject([{ button: 'sermon' }])
})

test('자동 묶음에서 방송 단계는 됐는데 뒤의 꼭 해야 하는 단계가 안 되면 알린다', async () => {
  await prepare()
  light.set({ actions: [action('on', { blocked: '전원이 꺼짐' })] })
  await set({ start: { mode: 'auto' } }, { start: [own('start'), step('on', true)] })
  await goTo('11:19:35')
  await goTo('11:20:20')
  await soon(async () => expect(await result('start')).toBe('failed'))
  expect(obs.streaming).toBe(true)
  expect(alerts()).toMatchObject([{ id: 'failed-start', level: 'bad' }])
})

test('물음의 [실행] 도중에 뒤 단계의 확인 글이 달라지면 그 단계는 하지 않는다', async () => {
  const did: string[] = []
  light.module.run = async (id) => {
    did.push(id)
    light.set({ actions: [action('on'), action('off', { confirm: '새 글' })] })
    return { ok: true, text: '했습니다.' }
  }
  light.set({ actions: [action('on'), action('off', { confirm: '옛 글' })] })
  await set(
    { prepare: { mode: 'ask' } },
    { prepare: [step('on', false), step('off', true), own('prepare')] },
  )
  await goTo('10:50')
  const [p] = await prompts()
  const r = await server.api.answerPrompt(PC, p.id, 'run', { sermon: '가상 설교' }, p.text)
  expect(r).toMatchObject({ ok: false, text: expect.stringContaining('확인할 내용이 달라져') })
  expect(did).toEqual(['on'])
})

test('OBS 가 꺼져 있으면 [방송 시작]에 넣은 OBS 켜기는 한다', async () => {
  await prepare()
  await set({}, { start: [{ ...own('obs.launch'), must: false }, own('start')] })
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  expect(await server.api.press(PC, 'start', {}, true)).toMatchObject({ ok: false })
  expect(launched).toBe(1)
})

test('프로그램이 끊긴 채 시각만 바꿔 저장해도 같은 동작 두 단계의 값이 섞이지 않는다', async () => {
  const scene = action('scene', { params: [{ id: 'name', label: '씬', type: 'text' }] })
  light.set({ actions: [scene] })
  const list = [step('scene', false, { name: '무대' }), step('scene', false, { name: '회중석' })]
  await set({}, { sermon: [...list, own('sermon')] })
  light.set({ actions: [] })
  await set({ start: { at: '11:21' } })
  const { steps } = await view()
  expect(steps.sermon.map((x) => x.params.name)).toEqual(['무대', '회중석', undefined])
})

test('답을 받아 하는 동안에는 물음이 하는 중으로 남고, 또 답할 수 없다', async () => {
  await prepare()
  await set({ start: { mode: 'ask' } })
  await goTo('11:20')
  const [p] = await prompts()
  obs.startMs = 500
  const said = answer(PC, p.id)
  await wait(150)
  expect(await prompts()).toMatchObject([{ id: p.id, running: true }])
  expect(server.popups()).toBe(1)
  await expect(answer(PHONE, p.id, 'skip')).rejects.toThrow('이미 답했거나')
  expect(await said).toMatchObject({ ok: true })
  expect(server.popups()).toBe(0)
})

test('시간표가 곧 할 일이 있을 때만 PC 가 잠들지 않게 한다', async () => {
  await prepare()
  await set({ start: { mode: 'auto' } })
  await goTo('08:00')
  expect(server.waiting()).toBe(false)
  await goTo('08:30')
  expect(server.waiting()).toBe(true)
  await goTo('11:19:35')
  await answer(PC, (await prompts())[0].id, 'skip')
  expect(server.waiting()).toBe(false)
})

test('텔레그램: 켜진 적 없이 거둔 방송도 마쳤다고 알리고, 지나서 거둔 실패 경고는 풀렸다고 하지 않는다', async () => {
  yt.scenario = 'not-live'
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await server.api.press(PC, 'end', {}, true)
  await soon(() => expect(tg.messages.at(-1)).toContain('⏹️'))
  await set({ start: { mode: 'auto' } })
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  await goTo('11:19:35')
  await goTo('11:20:10')
  await soon(async () => expect(await result('start')).toBe('failed'))
  await goTo('11:20:20')
  await soon(() => expect(tg.messages.join()).toContain('🔴 시간표'))
  await goTo('11:51')
  await goTo('11:51:20')
  await wait(100)
  expect(alerts()).toEqual([])
  expect(tg.messages.join()).not.toContain('풀림 · 시간표')
})

test('전용 키를 만들지 않은 이음길은 예배 시각이 되어도 창을 띄우지 않는다', async () => {
  server.close()
  db = openDb(':memory:')
  settings = openSettings(db, FAKE_SECRET)
  await open()
  await goTo('11:25')
  expect(server.popups()).toBe(0)
})

test('잘못 끝내고 다시 켠 방송은 이음길을 껐다 켜도 저절로 끝내지 않는다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await set({ end: { mode: 'auto' } })
  await wait(150)
  await goTo('12:58')
  await server.api.press(PC, 'end', {}, true)
  await goTo('13:00')
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await goTo('13:05')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'ask' }])
  await restart()
  await goTo('13:06')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'ask' }])
  await goTo('13:07:10')
  await wait(200)
  expect(obs.streaming).toBe(true)
})

test('물음에서 미룬 뒤 시각과 방식을 바꾸면 바꾼 대로 한다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await set({ end: { mode: 'ask' } })
  await goTo('13:00')
  await answer(PC, (await prompts())[0].id, 'later')
  await set({ end: { mode: 'auto', at: '13:20' } })
  await goTo('13:06')
  expect(await prompts()).toEqual([])
  await goTo('13:19:20')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'auto' }])
  await goTo('13:20:30')
  await soon(async () => expect(await result('end')).toBe('done'))
})

test('PC 시계가 앞선 채 켜졌다 맞춰져도 자동 종료는 자동으로 남는다', async () => {
  await prepare()
  await set({ end: { mode: 'auto' } })
  wrong = 4 * 3_600_000
  server.close()
  await open()
  expect(broadcast.youtube.timed()).toBe(false)
  server.tick()
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await soon(() => expect(broadcast.youtube.timed()).toBe(true))
  wrong = 0
  await goTo('11:20')
  await server.api.press(PC, 'start', {}, true)
  await goTo('12:59:20')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'auto' }])
})

test('사람이 누른 종료가 먼저 답하고 이어지는 동안에는 자동이 기다린다', async () => {
  replyMs = 100
  await restart()
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await soon(() => expect(broadcast.prepare.current().state).toBe('live'))
  await soon(() => expect(broadcast.air.working()).toBe(false))
  await set({ end: { mode: 'auto' } })
  await goTo('12:59:30')
  obs.stopMs = 600
  await server.api.press(PC, 'end', {}, true)
  expect(broadcast.air.working()).toBe(true)
  await goTo('13:00:40')
  expect(await result('end')).toBeUndefined()
  await soon(() => expect(broadcast.prepare.current().state).toBe('done'))
  await goTo('13:00:42')
  expect(tg.messages.join()).not.toContain('하지 못했')
})

test('OBS 켜기가 든 묶음: 자동은 OBS 가 이어진 뒤 방송까지 시작하고, 물음은 OBS 가 꺼져 있어도 누를 수 있다', async () => {
  await prepare()
  const start = [{ ...own('obs.launch'), must: false }, own('start')]
  await set({ start: { mode: 'ask' } }, { start })
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  await goTo('11:20')
  expect(await prompts()).toMatchObject([{ button: 'start', blocked: '' }])
  await set({ start: { mode: 'auto', at: '11:25' } }, { start })
  await goTo('11:24:35')
  await goTo('11:25:10')
  await soon(async () => expect(await result('start')).toBe('done'))
  expect(obs.streaming).toBe(true)
  expect(launched).toBe(1)
})

test('자동으로 OBS 를 켜려는데 사람이 막 켜서 뜨는 중이면 이어지기를 기다린다', async () => {
  await prepare()
  await set(
    { start: { mode: 'auto' } },
    { start: [{ ...own('obs.launch'), must: false }, own('start')] },
  )
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  await goTo('11:19:35')
  already = true
  await goTo('11:20:10')
  await wait(400)
  await obs.restart()
  await soon(async () => expect(await result('start')).toBe('done'))
  expect(obs.streaming).toBe(true)
})

test('PC 시계가 늦은 채 켜져도 자동 종료는 유튜브의 시각을 받은 뒤 60초를 다 알린다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await wait(150)
  await set({ end: { mode: 'auto' } })
  server.close()
  shift = at('13:09:30') - Date.now()
  wrong = -10 * 60_000
  await open()
  server.tick()
  expect(broadcast.youtube.timed()).toBe(false)
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await soon(() => expect(broadcast.youtube.timed()).toBe(true))
  server.tick()
  server.tick()
  const [p] = await prompts()
  expect(p).toMatchObject({ button: 'end', mode: 'auto', running: false })
  expect(p.left).toBeGreaterThan(50)
  expect(obs.streaming).toBe(true)
})

test('안 된 것을 사람이 해냈으면 나중에 화면을 바꿔도 옛 실패 경고가 다시 뜨지 않는다', async () => {
  await prepare()
  await server.api.press(PC, 'start', {}, true)
  await wait(150)
  await set({ worship: { mode: 'auto' } })
  await goTo('11:29:35')
  await obs.kill()
  await soon(() => expect(broadcast.choices()).toBeNull())
  await goTo('11:30:10')
  await soon(async () => expect(await result('worship')).toBe('failed'))
  expect(alerts()).toHaveLength(1)
  await obs.restart()
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await server.api.press(PC, 'start', {}, true)
  await wait(150)
  expect(await server.api.press(PC, 'worship', {}, true)).toMatchObject({ ok: true })
  await goTo('11:32')
  expect(await result('worship')).toBe('done')
  expect(await server.api.run(PC, 'broadcast', 'waiting', {}, true)).toMatchObject({ ok: true })
  await goTo('11:45')
  expect(alerts()).toEqual([])
})

// ── 예배가 여럿일 때(Phase 12) ─────────────────────────────
/** 화면에서 하듯 2부예배를 베껴 1부예배를 더한다 */
const addFirst = async () => {
  const input = { ...broadcast.prepare.serviceOf({ service: 'sunday2' }), playlist: '' }
  const first = { name: '가상 1부', start: '09:00', end: '10:20' }
  return server.api.addService(PC, { ...input, ...first }, 'sunday2')
}
const press = (id: ButtonId) => server.api.press(PC, id, {}, true)
const table = async (id: string) => server.api.automation(PC, id)

test('새 예배의 시간표는 베낀 예배의 것을 시각이 다른 만큼 옮기고, 자동은 물어보기로 두며, 서로 따로 고친다', async () => {
  await set(
    { start: { mode: 'auto', at: '11:15', lateMin: 7 }, end: { mode: 'ask' } },
    { worship: [own('worship'), step('on', false)] },
  )
  const one = await addFirst()
  const made = await table(one.id)
  expect(made).toMatchObject({ service: one.id, name: '가상 1부', when: '1/3에 돕니다' })
  expect(made.rules.map((r) => [r.button, r.at, r.mode])).toEqual([
    ['obs.launch', '08:10', 'off'],
    ['prepare', '08:20', 'off'],
    ['start', '08:45', 'ask'],
    ['worship', '09:00', 'off'],
    ['sermon', '09:20', 'off'],
    ['sermonEnd', '10:00', 'off'],
    ['end', '10:20', 'ask'],
  ])
  expect(made.rules[2].lateMin).toBe(7)
  expect(made.steps.worship).toHaveLength(2)
  // 밤에 시작하는 예배로 옮겨도 하루를 넘지 않는다
  const night = { name: '가상 밤', weekday: 4, start: '23:30', end: '23:59' }
  const { service } = await view()
  const input = broadcast.prepare.serviceOf({ service })
  const late = await server.api.addService(PC, { ...input, ...night }, service)
  expect((await table(late.id)).rules.at(-2)?.at).toBe('23:59')

  await goTo('11:14:45')
  expect(await prompts()).toMatchObject([{ button: 'start', mode: 'auto' }])
  const rules = made.rules.map((r) => ({ ...r, mode: 'off' as const }))
  await server.api.saveAutomation(PC, { ...made, rules }, one.id)
  expect(journal().at(-1)?.text).toBe(
    '설정: 「가상 1부」 시간표 [방송 시작], [방송 종료]을(를) 바꿨습니다',
  )
  // 다른 예배의 것을 고쳐도 떠 있던 물음은 그대로다
  expect(await prompts()).toMatchObject([{ button: 'start', mode: 'auto' }])
  expect((await view()).rules[2].mode).toBe('auto')
  await restart()
  expect((await table(one.id)).rules.every((r) => r.mode === 'off')).toBe(true)
  expect((await view()).rules[2]).toMatchObject({ mode: 'auto', at: '11:15' })
})

test('주일 하루에 두 예배: 1부의 시간표가 돌고, 끝나면 2부의 것이 돌며, 요약과 기록과 사진이 섞이지 않는다', async () => {
  const names = { prepare: { mode: 'ask' }, start: { mode: 'ask' }, end: { mode: 'ask' } } as const
  await set(names)
  await goTo('08:00')
  const one = await addFirst()
  const ran: string[] = []
  /** 물음에 [실행]으로 답한다 */
  const yes = async (button: ButtonId, params = {}) => {
    const [p, ...more] = await prompts()
    expect(more).toEqual([])
    expect(p).toMatchObject({ button, mode: 'ask' })
    const r = await answer(PHONE, p.id, 'run', params)
    expect(r).toMatchObject({ ok: true })
    ran.push(`${p.at} ${button}`)
  }
  const live = () =>
    soon(() => {
      expect(broadcast.prepare.current().state).toBe('live')
    })
  await goTo('08:20')
  await yes('prepare', { sermon: '첫 설교' })
  await goTo('08:50')
  await yes('start')
  await live()
  // 1부가 늦게 끝난다. 2부의 시간표는 아직 돌지 않는다
  await goTo('10:20')
  expect(await prompts()).toMatchObject([{ button: 'end', at: '10:20' }])
  await goTo('10:26')
  facts.mockResolvedValue([{ at: 1, text: '준비 18/18', ok: true }])
  await yes('end')
  expect(broadcast.prepare.current().service).toBe(one.id)
  // 마친 뒤 1분이 지나면 2부로 넘어간다
  await goTo('10:28')
  expect(broadcast.prepare.current().service).toBe('sunday2')
  expect(await prompts()).toEqual([])
  await goTo('10:50')
  await soon(() => expect(facts).toHaveBeenCalled())
  // 준비하기 바로 전에 적은 글까지는 1부의 것이다. 한 번 더 묻고 그친다
  facts.mockClear().mockResolvedValue([{ at: 1, text: '준비 18/18 「건전지」', ok: true }])
  await yes('prepare', { sermon: '둘째 설교' })
  await soon(() => {
    server.tick()
    expect(facts).toHaveBeenCalled()
  })
  // 2부를 준비하며 체크를 다시 하는 것은 1부의 요약에 들어가지 않는다
  facts.mockResolvedValue([{ at: 1, text: '준비 9/18', ok: true }])
  await goTo('10:55')
  await goTo('11:20')
  await yes('start')
  await live()
  await goTo('13:00')
  await yes('end')
  await goTo('13:02')
  expect(ran).toEqual([
    ...['08:20 prepare', '08:50 start', '10:20 end'],
    ...['10:50 prepare', '11:20 start', '13:00 end'],
  ])
  expect(count('StartStream')).toBe(2)

  const list = await server.api.runs(PC)
  expect(list.map((r) => `${r.service} ${r.sermon}`)).toEqual([
    '주일2부예배 둘째 설교',
    '가상 1부 첫 설교',
  ])
  const text = async (n: number) => (await server.api.report(PC, list[n].key))!.text
  expect(await text(1)).toContain('[이음길] 12/27(주일) 가상 1부\n방송 08:50 – 10:26')
  expect(await text(1)).toContain('방송 종료 – 김가상')
  expect(await text(1)).toContain('준비 18/18 「건전지」')
  // 마친 뒤 앞 예배를 다시 골라 봐도(썸네일) 2부의 글은 이어서 받는다
  await server.api.pickService(PHONE, one.id)
  await goTo('13:03')
  facts.mockResolvedValue([{ at: 1, text: '정리 끝', ok: true }])
  await goTo('13:05')
  await soon(async () => expect(await text(0)).toContain('정리 끝'))
  await server.api.pickService(PHONE, 'sunday2')
  expect(await text(0)).toContain('[이음길] 12/27(주일) 주일2부예배\n방송 11:20 – 13:00')
  const kept = await server.api.journal(PC, 200, list[1].key)
  expect(kept.some((i) => i.text.includes('둘째 설교'))).toBe(false)

  // 같은 날이어도 다른 예배의 설교 사진은 나오지 않는다
  const small = Buffer.from('ffd8ff', 'hex')
  const shot = { day: DAY, file: '', subtitle: 0, small }
  db.addShot({ ...shot, run: list[1].key, at: at('09:30') })
  db.addShot({ ...shot, run: list[0].key, at: at('12:00') })
  expect(await server.api.shots(PC)).toMatchObject([{ at: at('12:00') }])
  await server.api.pickService(PHONE, one.id)
  expect(await server.api.shots(PC)).toMatchObject([{ at: at('09:30') }])
})

test('다른 예배를 골라 두었어도, 사람이 OBS 에서 시작하면 실제로 켜지는 준비된 방송을 송출 중으로 적는다', async () => {
  await goTo('08:00')
  const one = await addFirst()
  expect(await prepare()).toMatchObject({ ok: true })
  await server.api.pickService(PC, 'sunday2')
  expect(broadcast.prepare.current().service).toBe('sunday2')
  // 이음길이 보는 예배는 준비되지 않았으므로 버튼으로는 시작할 수 없다
  expect(await press('start')).toMatchObject({ ok: false })
  obs.startStream()
  await soon(() => expect(broadcast.prepare.current().state).toBe('live'))
  expect(broadcast.prepare.current().service).toBe(one.id)
  await expect(async () => server.api.pickService(PC, 'sunday2')).rejects.toThrow('방송이 나가는')
  await expect(async () => server.api.removeService(PC, one.id)).rejects.toThrow('준비한 방송')
  expect(await press('end')).toMatchObject({ ok: true })
})

test('자정을 넘긴 예배도 마칠 때까지 그 회차이고, 누가 끝냈는지가 그 기록에 남는다', async () => {
  const s = broadcast.prepare.service()
  const eve = { name: '가상 송구영신', date: '2026-12-31', start: '23:00', end: '23:59' }
  const made = await server.api.addService(PC, { ...s, ...eve }, s.id)
  await goTo('22:30', '2026-12-31')
  expect(broadcast.prepare.current().service).toBe(made.id)
  await prepare()
  await press('start')
  await soon(() => expect(broadcast.prepare.current().state).toBe('live'))
  await press('worship')
  await goTo('00:20', '2027-01-01')
  expect(broadcast.prepare.current().service).toBe(made.id)
  expect(await press('end')).toMatchObject({ ok: true })
  const [last] = await server.api.runs(PC)
  const { text } = (await server.api.report(PC, last.key))!
  expect(text).toContain('12/31(목) 가상 송구영신\n방송 22:30 – 00:20')
  expect(text).toContain('방송 종료 – 방송실 PC')
  await goTo('00:22', '2027-01-01')
  expect(broadcast.prepare.current()).toMatchObject({ service: 'sunday2', day: '2027-01-03' })
})

// ── v0.7.0 검토에서 나온 것 ─────────────────────────────────
const cur = () => broadcast.prepare.current()
const onAir = () => soon(() => expect(cur().state).toBe('live'))
const only = async (id: string, rules: Partial<Record<ButtonId, Partial<Rule>>>) => {
  const t = await table(id)
  const next = t.rules.map((r) => ({ ...r, mode: 'off' as const, ...rules[r.button] }))
  return server.api.saveAutomation(PC, { ...t, rules: next }, id)
}

test('다른 날 예배를 준비해 둔 채 OBS 에서 바로 시작해도 그 방송을 송출 중으로 적고, [방송 종료]로 끝낸다', async () => {
  await set({})
  await goTo('10:00', '2026-12-26')
  const one = await addFirst()
  await server.api.pickService(PC, 'sunday2')
  expect(await prepare()).toMatchObject({ ok: true })
  await server.api.pickService(PC, one.id)
  obs.startStream()
  await onAir()
  expect(cur().service).toBe('sunday2')
  const made = yt.broadcasts.get(cur().broadcastId)!
  expect(await press('end')).toMatchObject({ ok: true })
  expect(made.status.lifeCycleStatus).toBe('complete')
})

test('앞 예배의 확인 창에 늦게 답하면 다음 예배를 준비하거나 끝내지 않는다', async () => {
  await set({})
  await goTo('08:40')
  await addFirst()
  await prepare()
  await press('start')
  await onAir()
  await goTo('10:24')
  const endAsk = await server.api.press(PC, 'end', {}, false)
  expect(endAsk.text).toContain('12/27 가상 1부')
  expect(await server.api.press(PC, 'end', {}, endAsk.text)).toMatchObject({ ok: true })
  const input = { sermon: '1부 설교' }
  const { size } = yt.broadcasts
  const again = await server.api.press(PC, 'prepare', input, false)
  expect(again).toMatchObject({ ok: false, need: 'confirm' })
  await goTo('10:26')
  expect(cur().service).toBe('sunday2')
  expect(await server.api.press(PC, 'prepare', input, again.text)).toMatchObject({
    ok: false,
    need: 'no',
    text: expect.stringContaining('그사이 상황이 바뀌어'),
  })
  expect(yt.broadcasts.size).toBe(size)
  expect(await prepare()).toMatchObject({ ok: true })
  await press('start')
  await onAir()
  expect(await server.api.press(PHONE, 'end', {}, endAsk.text)).toMatchObject({
    need: 'confirm',
    text: expect.stringContaining('주일2부예배'),
  })
  expect(cur().state).toBe('live')
})

test('끝 시각이 지난 앞 예배의 방송을 켜면, 자동이라도 저절로 끝내지 않고 묻는다', async () => {
  await goTo('08:30')
  const one = await addFirst()
  await only(one.id, { end: { mode: 'auto', lateMin: 30 } })
  await prepare()
  await goTo('10:21')
  expect(cur().service).toBe('sunday2')
  await goTo('10:40')
  obs.startStream()
  await onAir()
  await goTo('10:41')
  expect(await prompts()).toMatchObject([{ button: 'end', mode: 'ask' }])
  await goTo('10:43')
  expect(cur()).toMatchObject({ service: one.id, state: 'live' })
})

test('특별 예배 때문에 스튜디오에서 지운 매주 예배는 되살아나지 않는다', async () => {
  await set({ start: { mode: 'ask' }, worship: { mode: 'ask' } })
  await goTo('08:30')
  await prepare()
  const s = broadcast.prepare.service()
  const day = { name: '가상 절기', date: DAY, start: '11:00', end: '12:30' }
  const special = await server.api.addService(PC, { ...s, ...day }, s.id)
  await goTo('08:32')
  expect(cur().service).toBe(special.id)
  expect((await prepare()).text).toContain('한 번에 한 예배만')
  yt.broadcasts.clear()
  expect(await prepare()).toMatchObject({ ok: true })
  await goTo('11:00')
  await press('start')
  await onAir()
  await goTo('12:31')
  await press('end')
  await goTo('12:34')
  expect(cur().service).toBe(special.id)
  expect(await prompts()).toEqual([])
})

test('앞 예배의 시간표가 모두 꺼져 있어도 다음 예배의 줄이 가까우면 PC 를 재우지 않는다', async () => {
  await set({ 'obs.launch': { mode: 'auto' } })
  await goTo('08:30')
  const one = await addFirst()
  await only(one.id, {})
  expect(cur().service).toBe(one.id)
  expect(server.waiting()).toBe(true)
  await goTo('07:00')
  expect(server.waiting()).toBe(false)
})

test('준비한 뒤 날짜를 고친 예배는 앞의 방송을 지우라고 알리고, 지우면 준비된다', async () => {
  await set({})
  await goTo('09:00', '2026-12-28')
  const s = broadcast.prepare.service()
  const eve = { name: '가상 절기', date: '2026-12-29', start: '19:00', end: '20:00' }
  const made = await server.api.addService(PC, { ...s, ...eve }, s.id)
  await prepare()
  await server.api.saveService(PC, { ...made, date: '2026-12-30' })
  await server.api.pickService(PC, made.id)
  expect((await prepare()).text).toContain('날을 바꾸기 전에 준비한 방송')
  yt.broadcasts.clear()
  expect(await prepare()).toMatchObject({ ok: true })
})

test('스튜디오에서 먼저 끝낸 앞 예배를 나중에 [방송 종료]로 정리해도 그 예배의 기록에 남는다', async () => {
  await set({})
  await goTo('08:40')
  const one = await addFirst()
  await prepare()
  await press('start')
  await onAir()
  await goTo('10:22')
  for (const b of yt.broadcasts.values()) {
    b.status.lifeCycleStatus = 'complete'
    b.snippet.actualEndTime = new Date(now()).toISOString()
  }
  await goTo('10:25')
  expect(await press('end')).toMatchObject({ ok: true })
  const { text } = (await server.api.report(PC, `${DAY} ${one.id}`))!
  expect(text).toContain('방송 종료 – 방송실 PC')
})

test('지난주에 스튜디오에서 끝낸 방송을 이번 주에 켜서 정리하면 바로 이번 주 예배를 다룬다', async () => {
  await set({})
  await goTo('11:00', '2026-12-20')
  await prepare()
  await press('start')
  await onAir()
  const old = yt.broadcasts.get(cur().broadcastId)!
  server.close()
  obs.stopStream()
  old.status.lifeCycleStatus = 'complete'
  old.snippet.actualEndTime = '2026-12-20T04:00:00Z'
  shift = at('10:50') - Date.now()
  await open()
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await vi.waitFor(
    async () => {
      await goTo('10:50')
      expect(broadcast.prepare.all()[0].state).toBe('done')
    },
    { timeout: 3000, interval: 50 },
  )
  expect(cur()).toMatchObject({ day: DAY, state: 'planned' })
})

// ── 1부·수요예배와 자동 실행(Phase 13-5, 13-6) ─────────────
const scene = (name: string) => ({ name, uuid: '' })
/** 2부예배를 베껴 다른 예배를 더하고, 그 시간표에서 [OBS 켜기]만 자동으로 한다 */
async function addWith(patch: Partial<ServiceSettings>) {
  const made = await server.api.addService(
    PC,
    { ...broadcast.prepare.serviceOf({ service: 'sunday2' }), playlist: '', ...patch },
    'sunday2',
  )
  const t = await table(made.id)
  const rules = t.rules.map((r) =>
    r.button === 'obs.launch' ? { ...r, mode: 'auto' as const } : r,
  )
  await server.api.saveAutomation(PC, { ...t, rules }, made.id)
  return made
}

test('[OBS 켜기]만 자동으로 두고 주일(1부 → 2부)과 수요일을 보낸다. 수요예배는 제 장면으로 나간다', async () => {
  const ask = { mode: 'ask' } as const
  await set({
    ...{ 'obs.launch': { mode: 'auto' }, prepare: ask, start: ask, worship: ask, end: ask },
  })
  await goTo('07:00')
  await addWith({ name: '가상 1부', start: '09:00', end: '10:10' })
  await addWith({
    ...{ name: '가상 수요', weekday: 3, start: '19:30', end: '20:30', privacy: 'unlisted' },
    ...{ waitingScene: scene('수요 대기'), mainScene: scene('수요 예배') },
  })
  /** 하루의 예배 하나. 앞의 시각은 [OBS 켜기]부터 방송 종료까지 */
  async function service(
    day: string,
    [launch, prepare, start, worship, end]: string[],
    [name, open, waiting, main]: string[],
  ) {
    const yes = async (hm: string, button: ButtonId, params = {}) => {
      await goTo(hm, day)
      const list = await prompts()
      expect(list, `${hm} ${button}`).toMatchObject([{ button, mode: 'ask', at: hm }])
      expect(await answer(PHONE, list[0].id, 'run', params)).toMatchObject({ ok: true })
    }
    await obs.kill()
    await soon(() => expect(broadcast.choices()).toBeNull())
    const before = launched
    // 30초 전의 예고에 어느 예배인지와 공개 범위가 있다
    shift = at(launch, day) - 25_000 - Date.now()
    server.tick()
    expect(await prompts()).toMatchObject([
      { button: 'obs.launch', mode: 'auto', text: `${name} · 공개 범위: ${open}` },
    ])
    expect(launched).toBe(before)
    await goTo(`${launch}:06`, day)
    await soon(() => expect(launched).toBe(before + 1))
    await soon(() => expect(broadcast.choices()).not.toBeNull())
    await soon(async () => expect(await result('obs.launch')).toBe('done'))
    await yes(prepare, 'prepare', { sermon: '가상 설교' })
    await yes(start, 'start')
    await soon(() => expect(broadcast.prepare.current().state).toBe('live'))
    expect(obs.scene).toBe(waiting)
    await yes(worship, 'worship')
    expect(obs.scene).toBe(main)
    await soon(() => expect(broadcast.prepare.current().onMain).toBe(true))
    await yes(end, 'end')
    expect(obs.streaming).toBe(false)
  }
  const usual = ['대기 화면', '본 화면']
  await service(DAY, ['08:10', '08:20', '08:50', '09:00', '10:10'], ['가상 1부', '공개', ...usual])
  await service(
    DAY,
    ['10:40', '10:50', '11:20', '11:30', '13:00'],
    ['주일2부예배', '공개', ...usual],
  )
  await service(
    '2026-12-30',
    ['18:40', '18:50', '19:20', '19:30', '20:30'],
    ['가상 수요', '일부 공개', '수요 대기', '수요 예배'],
  )
  const list = await server.api.runs(PC)
  expect(list.map((r) => `${r.day} ${r.service}`)).toEqual([
    '2026-12-30 가상 수요',
    '2026-12-27 주일2부예배',
    '2026-12-27 가상 1부',
  ])
})

test('설정과 유튜브의 공개 범위가 다르면 저절로 시작하지 않고 묻는다. 알리는 사이에 달라져도 그렇다', async () => {
  await set({ start: { mode: 'auto' } })
  expect(await prepare()).toMatchObject({ ok: true })
  await goTo('11:19:35')
  const [p] = await prompts()
  expect(p).toMatchObject({ button: 'start', mode: 'auto' })
  expect(p.text).toContain('주일2부예배\n공개 범위: 공개')
  const save = (privacy: 'unlisted' | 'public') =>
    broadcast.prepare.saveService({ ...broadcast.prepare.service(), privacy })
  save('unlisted')
  await goTo('11:19:50')
  expect(await prompts()).toEqual([])
  await goTo('11:20:10')
  await goTo('11:20:12')
  const [q] = await prompts()
  expect(q).toMatchObject({ button: 'start', mode: 'ask' })
  expect(q.text).toContain('설정은 일부 공개, 유튜브는 공개입니다')
  await wait(100)
  expect(count('StartStream')).toBe(0)
  // 사람은 보고 시작할 수 있다
  expect(await answer(PC, q.id)).toMatchObject({ ok: true })
  await soon(() => expect(obs.streaming).toBe(true))
})

test('새 예배에 남은 할 일은 하나씩 됨으로 바뀌고, 비공개가 아닌 방송을 마치면 사라진다', async () => {
  const one = await addWith({ name: '가상 수요', weekday: 3, start: '19:30', end: '20:30' })
  const left = async (id = one.id) =>
    (await server.api.serviceTodos(PC, id)).filter((t) => !t.done).map((t) => t.name)
  const save = (patch: Partial<ServiceSettings>) =>
    server.api.saveService(PC, { ...broadcast.prepare.serviceOf({ service: one.id }), ...patch })
  await save({ privacy: 'private' })
  expect(await left()).toEqual(['재생목록', '비공개 시험', '공개 범위'])
  expect(() => server.api.serviceTodos(PHONE, one.id)).toThrow('관리자만')
  // 예배 시각만 옮기면 시간표가 맞지 않는다
  await save({ start: '18:00', end: '21:00', playlist: '2부주일예배' })
  expect(await left()).toEqual(['시간표 시각', '비공개 시험', '공개 범위'])
  await save({ start: '19:30', end: '20:30' })

  const day = '2026-12-30'
  async function hold(from: string, to: string) {
    await goTo(from, day)
    expect(await prepare()).toMatchObject({ ok: true })
    expect(await press('start')).toMatchObject({ ok: true })
    await soon(() => expect(broadcast.prepare.current().state).toBe('live'))
    await soon(() =>
      expect([...yt.broadcasts.values()].at(-1)?.status.lifeCycleStatus).toBe('live'),
    )
    await goTo(to, day)
    expect(await press('end')).toMatchObject({ ok: true })
  }
  await hold('19:00', '19:10')
  expect(await left()).toEqual(['공개 범위'])
  await save({ privacy: 'public' })
  expect(await left()).toEqual([])
  expect(await server.api.serviceTodos(PC, one.id)).toHaveLength(4)
  await hold('19:20', '20:30')
  expect(await server.api.serviceTodos(PC, one.id)).toEqual([])
})

const share = (p: 'public' | 'unlisted') =>
  yt.studio.share([...yt.broadcasts.values()].at(-1)!.id, p)

test('자동 시작 직전에 스튜디오에서 공개 범위가 바뀌면 실패로 끝내지 않고, 한 번 알리고 묻는다', async () => {
  await set({ start: { mode: 'auto' } })
  await prepare()
  await goTo('11:16')
  await broadcast.air.recheck()
  share('unlisted')
  await goTo('11:19:35')
  const [p] = await prompts()
  expect(p).toMatchObject({ mode: 'auto' })
  await goTo('11:20:06')
  await soon(async () => expect(await result('start')).toBe('again'))
  await goTo('11:20:08')
  const [q] = await prompts()
  expect(q).toMatchObject({ button: 'start', mode: 'ask' })
  // 새 물음이라야 [멈추기]를 누르려던 손이 [실행]을 누르지 않는다
  expect(q.id).not.toBe(p.id)
  expect(count('StartStream')).toBe(0)
  const told = () => tg.messages.filter((m) => JSON.stringify(m).includes('저절로 하지 않았습니다'))
  await soon(() => expect(told()).toHaveLength(1))
  // 껐다 켜도 또 알리지 않고, 저절로 시작하지도 않는다
  await restart()
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), privacy: 'unlisted' })
  await goTo('11:21')
  await wait(100)
  expect(told()).toHaveLength(1)
  expect(count('StartStream')).toBe(0)
  const [r] = await prompts()
  expect(r).toMatchObject({ mode: 'ask' })
  expect(await answer(PC, r.id)).toMatchObject({ ok: true })
})

test('공개 범위가 다르다고 알린 뒤 스튜디오에서 맞추면 1분쯤 안에 알아보고 자동으로 시작한다', async () => {
  await set({ start: { mode: 'auto' } })
  await prepare()
  share('unlisted')
  await broadcast.air.recheck()
  await goTo('11:16')
  const warned = () => broadcast.status().alerts.some((a) => a.id === 'privacy')
  expect(warned()).toBe(true)
  share('public')
  await goTo('11:17:30')
  await soon(() => expect(warned()).toBe(false))
  await goTo('11:19:35')
  expect(await prompts()).toMatchObject([{ button: 'start', mode: 'auto' }])
  await goTo('11:20:06')
  await soon(() => expect(obs.streaming).toBe(true))
})

test('PC 시계가 앞선 채 켜졌을 때 공개 범위가 달라도, 맞춘 뒤에는 제 시각에 저절로 시작한다', async () => {
  await prepare()
  await set({ start: { mode: 'auto' } })
  broadcast.prepare.saveService({ ...broadcast.prepare.service(), privacy: 'unlisted' })
  server.close()
  shift = at('10:35') - Date.now()
  wrong = 60 * 60_000
  await open()
  expect(broadcast.youtube.timed()).toBe(false)
  server.tick()
  expect((await view()).results).toEqual({})
  await soon(() => expect(broadcast.choices()).not.toBeNull())
  await soon(() => expect(broadcast.youtube.timed()).toBe(true))
  wrong = 0
  server.tick()
  await prepare()
  await goTo('10:50')
  await broadcast.air.recheck()
  await goTo('11:19:35')
  expect(await prompts()).toMatchObject([{ button: 'start', mode: 'auto' }])
  await goTo('11:20:06')
  await soon(() => expect(obs.streaming).toBe(true))
  expect(JSON.stringify(tg.messages)).not.toContain('저절로 하지 않았습니다')
})
