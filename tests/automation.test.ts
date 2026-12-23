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
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { Automation, ButtonId, Me, Rule } from '../packages/shared/api.ts'
import { joinFakes } from '../tools/fake-join.ts'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'
import { FAKE_CHAT, FAKE_TOKEN, startFakeTelegram } from '../tools/fake-telegram/telegram.ts'
import { startFakeYoutube, type FakeYoutube } from '../tools/fake-youtube/youtube.ts'
import { action, FAKE_SECRET, fakeModule, fakePictures } from './fake-module.ts'
import { joinServer } from './join.ts'

const KEY = readFileSync(new URL('../tools/fake-youtube/fake-client.json', import.meta.url), 'utf8')
const PW = 'pw-가나다-1234'
const DAY = '2026-12-27'
const at = (hm: string, day = DAY) => Date.parse(`${day}T${hm.length > 5 ? hm : `${hm}:00`}+09:00`)
const PC: Me = { name: '방송실 PC', role: 'admin', local: true }
const PHONE: Me = { name: '김가상', role: 'volunteer', local: false }
const VIEWER: Me = { name: '이가상', role: 'viewer', local: false }

let shift = 0
const now = () => Date.now() + shift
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
let launched: number
/** OBS 가 켜지다가 묻는 창에서 멈춤 */
let hangs = false

beforeEach(async () => {
  shift = at('10:30') - Date.now()
  launched = 0
  hangs = false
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
  light = fakeModule('light', { actions: [action('on'), action('off', { auto: false })] })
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
    ...{ db, settings, folder, log: openLog(logs), now },
    retry: () => 30,
    waitMs: 1500,
    readMs: 1500,
    retryMs: [0, 20, 40],
    tickMs: 3_600_000,
    exists: () => true,
    running: async () => false,
    launch: async () => {
      launched++
      if (!hangs) await obs.restart()
    },
    youtube: { openUrl: (url) => fetch(url), endpoints: fakeGoogle(yt.url) },
  })
  server = await startServer({
    ...{ db, settings, broadcast, now },
    log: openLog(logs),
    uiDir: folder,
    port: 0,
    telegramUrl: tg.url,
    modules: [broadcast, light.module],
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
  await goTo('11:29:35')
  expect(obs.scene).toBe('대기 화면')
  await goTo('11:30:10')
  await soon(() => expect(obs.scene).toBe('본 화면'))
  expect(light.calls).toMatchObject([{ action: 'on', by: { how: 'auto' } }])
  await soon(async () => expect(await result('worship')).toBe('done'))
  await goTo('11:49:40')
  await goTo('11:50:15')
  await soon(() => expect(broadcast.prepare.current().sermonAt).toBeGreaterThan(0))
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
  expect(await result('start')).toBe('skipped')
  expect(server.hub.views().at(-1)!.status.alerts).toEqual([])
})

test('버튼 묶음: 연결 안 된 프로그램은 건너뛰고, 꼭 해야 하는 단계가 안 되면 멈춘다', async () => {
  const step = (id: string, must: boolean) => ({
    ...{ module: 'light', action: id, label: '', params: {}, must },
  })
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
  light.set({ actions: [action('on')] })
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
