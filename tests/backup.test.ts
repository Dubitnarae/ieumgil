// 설정 백업과 되돌리기: 새 PC(빈 DB)에서 되돌리면 같아지고, 비밀값은 파일에 없으며, 틀린 파일은 아무것도 바꾸지 않는다.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { NO_LOG } from '../apps/desktop/src/log.ts'
import { createBroadcast } from '../apps/desktop/src/modules/broadcast/broadcast.ts'
import { fakeGoogle } from '../apps/desktop/src/modules/broadcast/youtube.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from '../apps/desktop/src/settings.ts'
import type { ActionResult, Params } from '../packages/shared/module.ts'
import type { Me, ServiceSettings } from '../packages/shared/api.ts'
import { FAKE_CHAT, FAKE_TOKEN } from '../tools/fake-telegram/telegram.ts'
import { action, FAKE_SECRET, fakeModule, fakePictures } from './fake-module.ts'

const PC: Me = { name: '방송실 PC', role: 'admin', local: true }
const PW = 'pw-가나다-1234'
const PIN = '97531864'
const SCENE = { name: '수요 화면', uuid: '0f6a9d3e-1111-4c4c-9a9a-123456789abc' }

/** 방송실 PC 한 대. light: 조명 프로그램이 이어져 있는지 */
async function pc(light: boolean, demo = false, seed: (db: Db) => void = () => {}) {
  const db = openDb(':memory:')
  seed(db)
  const settings = openSettings(db, FAKE_SECRET)
  // 닿지 않는 주소라 OBS, 유튜브, 텔레그램과는 이어지지 않는다
  settings.saveObs({ ...OBS_DEFAULT, url: 'ws://127.0.0.1:1' })
  const broadcast = createBroadcast({
    ...fakePictures(),
    ...{ db, settings, log: NO_LOG },
    folder: mkdtempSync(join(tmpdir(), 'ieumgil-pictures-')),
    youtube: { openUrl: async () => {}, endpoints: fakeGoogle('http://127.0.0.1:1') },
  })
  const lamp = fakeModule('light', { actions: [action('on')] })
  const server = await startServer({
    ...{ db, settings, broadcast, demo, uiDir: tmpdir(), port: 0 },
    modules: light ? [broadcast, lamp.module] : [broadcast],
    telegramUrl: 'http://127.0.0.1:1',
  })
  return { db, settings, broadcast, server, api: server.api }
}
type Pc = Awaited<ReturnType<typeof pc>>
let all: { db: Db; server: Pc['server']; settings: Settings }[]
let old: Pc
let fresh: Pc

const wednesday = (s: ServiceSettings): ServiceSettings => ({
  ...{ ...s, name: '가상 수요예배', weekday: 3, start: '19:30', end: '20:30' },
  ...{ playlist: '수요', privacy: 'unlisted', mainScene: SCENE, preacher: '홍길동' },
})
const all_ = (p: Pc) => ({
  services: p.broadcast.prepare.services(),
  tables: p.broadcast.prepare.services().map(({ id }) => {
    const { rules, steps } = p.api.automation(PC, id) as Awaited<
      ReturnType<Pc['api']['automation']>
    >
    return { rules, steps }
  }),
  settings: { ...p.settings.view().obs, passwordSet: null, ...p.settings.subtitle() },
  summary: (p.api.telegram(PC) as { summary: boolean }).summary,
})
const stored = (p: Pc) =>
  JSON.stringify(['settings', 'services'].map((t) => p.db.sql.prepare(`SELECT * FROM ${t}`).all()))
const back = async (p: Pc, file: string, confirmed: boolean | string = true) =>
  (await p.api.restoreBackup(PC, file, confirmed)) as ActionResult

beforeEach(async () => {
  old = await pc(true)
  fresh = await pc(false)
  all = [old, fresh]
  const { prepare } = old.broadcast
  await old.api.savePin(PC, 'viewer', PIN)
  old.settings.saveObs({ ...old.settings.obs(), password: PW, exe: 'D:\\obs\\obs64.exe' })
  old.api.saveSubtitle(PC, { host: '192.168.0.50', port: 50002 })
  old.api.saveTelegram(PC, FAKE_TOKEN, FAKE_CHAT)
  old.api.setSummary(PC, true)
  prepare.saveService({ ...prepare.service(), privacy: 'public', church: '가상교회' })
  const made = (await old.api.addService(
    PC,
    wednesday(prepare.service()),
    'sunday2',
  )) as ServiceSettings
  const table = structuredClone(await old.api.automation(PC, made.id))
  table.rules[0].mode = 'auto'
  const params: Params = {}
  table.steps.worship.push({ module: 'light', action: 'on', label: '', params, must: false })
  old.api.saveAutomation(PC, table, made.id)
})
afterEach(() => {
  for (const p of all) {
    p.server.close()
    p.db.close()
  }
})

test('빈 이음길에서 되돌리면 예배 종류, 시간표, OBS, 자막이 같아지고 껐다 켜도 남는다', async () => {
  const file = (await old.api.backup(PC)) as string
  expect(all_(fresh)).not.toEqual(all_(old))
  const first = await back(fresh, file, false)
  expect(first).toMatchObject({ ok: false, need: 'confirm' })
  // 무엇이 바뀌는지 이름으로 보인다. 저장한 OBS 비밀번호를 보낼 곳과 실행할 파일은 값까지 보인다
  for (const text of ['바꿀 예배: 주일2부예배', '더할 예배: 가상 수요예배', 'D:\\obs\\obs64.exe'])
    expect(first.text).toContain(text)
  expect(all_(fresh)).not.toEqual(all_(old))
  expect(await back(fresh, file, first.text)).toMatchObject({ ok: true })
  expect(all_(fresh)).toEqual(all_(old))
  // 이어지지 않은 조명의 단계도 그대로 온다
  const { id } = fresh.broadcast.prepare.services().find((s) => s.weekday === 3)!
  const { steps } = await fresh.api.automation(PC, id)
  expect(steps.worship).toMatchObject([
    {},
    { module: 'light', action: 'on', label: '이름 light 동작 on' },
  ])
  expect(JSON.stringify(fresh.db.journal(10))).toContain('백업 파일')
  // 다시 켠 것처럼 DB 에서 새로 읽는다
  expect(fresh.db.services().map((s) => JSON.parse(s.data).settings)).toEqual(
    expect.arrayContaining(old.broadcast.prepare.services()),
  )
  expect(await back(fresh, file, false)).toMatchObject({ ok: true, already: true })
})

test('비밀값과 PIN, 기록은 파일에 없고, 되돌려도 이 PC 의 비밀값은 그대로다', async () => {
  const file = (await old.api.backup(PC)) as string
  for (const s of [PW, PIN, FAKE_TOKEN, FAKE_CHAT, 'secret', 'hash', 'journal', '잠김'])
    expect(file).not.toContain(s)
  old.settings.saveObs({ ...old.settings.obs(), url: 'ws://127.0.0.1:2' })
  await back(old, file)
  expect(old.settings.obs().url).toBe('ws://127.0.0.1:1')
  expect(old.settings.obsPassword()).toBe(PW)
  expect(await old.api.telegram(PC)).toMatchObject({ set: true })
  expect(await old.api.access(PC)).toMatchObject({ pins: ['viewer'] })
})

test('파일에 없는 예배는 지우고, 전에 지운 예배는 되살린다. 준비한 방송이 있는 예배는 지우지 않는다', async () => {
  const both = (await old.api.backup(PC)) as string
  const { id } = old.broadcast.prepare.services().find((s) => s.weekday === 3)!
  old.api.removeService(PC, id)
  const one = (await old.api.backup(PC)) as string
  expect(one).not.toContain('가상 수요예배')
  await back(old, both)
  expect(old.broadcast.prepare.services()).toHaveLength(2)
  const asked = await back(old, one, false)
  expect(asked.text).toContain('지울 예배: 가상 수요예배')
  await back(old, one)
  expect(old.broadcast.prepare.services().map((s) => s.name)).toEqual(['주일2부예배'])
  const day = '2099-01-07'
  const held = await pc(false, false, (db) => {
    const settings = wednesday({ ...old.broadcast.prepare.service(), id })
    db.putService(id, JSON.stringify({ settings }))
    const run = { key: `${day} ${id}`, service: id, day, state: 'ready', broadcast_id: 'x' }
    db.putRun({ ...run, data: '{}', at: 0 })
  })
  all.push(held)
  const before = stored(held)
  await expect(async () => back(held, one)).rejects.toThrow('준비한 방송')
  expect(stored(held)).toBe(before)
})

test('틀린 파일은 까닭을 말하고 아무것도 바꾸지 않는다', async () => {
  const good = JSON.parse((await old.api.backup(PC)) as string)
  const wrong: [string, (f: any) => unknown][] = [
    ['백업 파일이 아닙니다', () => 'x'],
    ['백업 파일이 아닙니다', () => null],
    ['백업 파일이 아닙니다', () => ({ ...good, app: 'ieumgil-export' })],
    ['새 버전', (f) => (f.v = 99)],
    ['OBS 주소', (f) => (f.obs.url = 'http://example.com')],
    ['OBS 위치', (f) => (f.obs.exe = '\\\\server\\x.exe')],
    // 줄바꿈이나 글자 방향을 뒤집는 글자로 묻는 글에서 진짜 주소와 위치를 감추지 못한다
    ['OBS 주소', (f) => (f.obs.url = `ws://127.0.0.1${'\n'.repeat(99)}.evil.test:4455`)],
    ['OBS 위치', (f) => (f.obs.exe = 'C:\\\u202Eobs.exe')],
    ['너무 많습니다', (f) => (f.services = Array(51).fill(f.services[0]))],
    ['포트', (f) => (f.subtitle.port = 0)],
    ['매주 하는 예배', (f) => (f.services = [])],
    ['매주 하는 예배', (f) => delete f.services],
    ['공개 범위', (f) => (f.services[1].settings.privacy = 'open')],
    ['겹칩니다', (f) => Object.assign(f.services[1].settings, { weekday: 0, start: '11:00' })],
    ['같은 이름', (f) => (f.services[1].settings.name = f.services[0].settings.name)],
    ['번호', (f) => (f.services[1].settings.id = f.services[0].settings.id)],
    ['번호', (f) => (f.services[1].settings.id = '__proto__')],
    ['시각은', (f) => (f.services[1].automation.rules[0].at = '25:00')],
    ['방송 단계', (f) => (f.services[1].automation.steps.start = [])],
    [
      '다른 버튼에 넣을 수 없습니다',
      (f) =>
        f.services[1].automation.steps.sermon.push({
          ...{ module: 'broadcast', action: 'end', label: '', params: {}, must: false },
        }),
    ],
  ]
  const before = stored(fresh)
  for (const [why, spoil] of wrong) {
    const file = structuredClone(good)
    const made = spoil(file)
    const text = typeof made === 'object' && (!made || 'app' in made) ? made : file
    await expect(
      (async () => back(fresh, made === 'x' ? 'x' : JSON.stringify(text)))(),
      why,
    ).rejects.toThrow(why)
  }
  expect(stored(fresh)).toBe(before)
})

test('공개 범위, 자동 실행, 버튼이 할 일이 바뀌면 묻는 글에 보인다', async () => {
  const file = JSON.parse((await old.api.backup(PC)) as string)
  const [sunday, other] = file.services
  sunday.settings.privacy = 'private'
  sunday.settings.mainScene = SCENE
  Object.assign(
    sunday.automation.rules.find((r: any) => r.button === 'start'),
    { mode: 'auto', at: '03:00' },
  )
  sunday.automation.steps.sermon.push({
    ...{ module: 'light', action: 'on', label: 'x', params: {}, must: false },
  })
  file.at = '2026-12-25 10:00:00\n지금과 같습니다'
  const { text } = await back(old, JSON.stringify(file), false)
  for (const s of [
    '2026-12-25 10:00에 저장한',
    '「주일2부예배」 공개 범위: 공개 → 비공개',
    '「주일2부예배」 달라지는 것: 공개 범위, 본 화면, 시간표의 [방송 시작]',
    '「주일2부예배」 자동으로 실행할 것: 03:00 [방송 시작]',
    '「주일2부예배」 [설교 시작]이 할 일:',
    '이름 light 동작 on',
  ])
    expect(text).toContain(s)
  expect(text).not.toContain('지금과 같습니다')
  expect(text).not.toContain(`「${other.settings.name}」`)
})

test('파일에 적힌 이름표로 묻는 글을 꾸미지 못한다', async () => {
  const file = JSON.parse((await old.api.backup(PC)) as string)
  const [step] = file.services[1].automation.steps.worship.slice(-1)
  step.label = '조명\n\n\u202EOBS 위치: 그대로입니다'
  file.services[1].settings.name = '수요\u2028예배'
  const lines = (await back(fresh, JSON.stringify(file), false)).text!.split(/[\n\u2028]/)
  expect(lines[1]).toBe('OBS 위치: D:\\obs\\obs64.exe')
  expect(lines.filter((l) => l.startsWith('OBS 위치'))).toHaveLength(1)
  expect(lines.join()).toContain('조명 OBS 위치: 그대로입니다(연결 전: light/on)')
  expect(lines.join()).not.toMatch(/\p{Bidi_Control}/u)
})

test('자동을 허락하지 않은 프로그램이 이어져 있으면 그 줄만 물어보기로 두고 나머지를 되돌린다', async () => {
  const file = JSON.parse((await old.api.backup(PC)) as string)
  const { settings, automation } = file.services[1]
  const p = await pc(false)
  all.push(p)
  p.server.hub.add(fakeModule('light', { actions: [{ ...action('on'), auto: false }] }).module)
  const n = automation.rules.findIndex((r: any) => r.button === 'worship')
  automation.rules[n].mode = 'auto'
  expect((await back(p, JSON.stringify(file), false)).text).toContain(
    '「가상 수요예배」 자동으로 할 수 없어 물어보기로 둘 것: [예배 시작]',
  )
  expect(await back(p, JSON.stringify(file))).toMatchObject({ ok: true })
  const { rules } = await p.api.automation(PC, settings.id)
  expect(rules[n].mode).toBe('ask')
  expect(rules[0].mode).toBe('auto')
})

test('준비한 방송이 있는 예배의 날을 되돌리기로 옮기지 못한다', async () => {
  const file = (await old.api.backup(PC)) as string
  const s = old.broadcast.prepare.services().find((x) => x.weekday === 3)!
  const held = await pc(false, false, (db) => {
    db.putService(s.id, JSON.stringify({ settings: { ...s, date: '2099-01-08' } }))
    const run = { key: `2099-01-08 ${s.id}`, service: s.id, day: '2099-01-08', state: 'ready' }
    db.putRun({ ...run, broadcast_id: 'x', data: '{}', at: 0 })
  })
  all.push(held)
  const before = stored(held)
  await expect(async () => back(held, file)).rejects.toThrow('날짜나 요일을 바꿀 수 없습니다')
  expect(stored(held)).toBe(before)
})

test('적다가 실패하면 하나도 바뀌지 않고, 다음에 다시 할 수 있다', async () => {
  const file = (await old.api.backup(PC)) as string
  const before = [stored(fresh), all_(fresh)]
  fresh.db.sql.exec(
    "CREATE TRIGGER full BEFORE INSERT ON services BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  )
  await expect(async () => back(fresh, file)).rejects.toThrow('disk full')
  expect([stored(fresh), all_(fresh)]).toEqual(before)
  fresh.db.sql.exec('DROP TRIGGER full')
  expect(await back(fresh, file)).toMatchObject({ ok: true })
  expect(all_(fresh)).toEqual(all_(old))
})

test('방송실 PC 의 관리자만, 방송과 연습 중이 아닐 때만 된다', async () => {
  const file = (await old.api.backup(PC)) as string
  for (const me of [
    { ...PC, local: false },
    { ...PC, role: 'volunteer' as const },
  ]) {
    expect(() => old.api.backup(me)).toThrow('만 바꿀 수 있습니다')
    expect(() => old.api.restoreBackup(me, file, true)).toThrow('만 바꿀 수 있습니다')
  }
  vi.spyOn(old.broadcast.air, 'onAir').mockReturnValue(true)
  expect(() => old.api.restoreBackup(PC, file, true)).toThrow('방송이 끝난 뒤')
  const demo = await pc(false, true)
  all.push(demo)
  expect(() => demo.api.backup(PC)).toThrow('연습 모드')
  expect(() => demo.api.restoreBackup(PC, file, true)).toThrow('연습 모드')
})
