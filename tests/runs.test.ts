// 방송 제목, 예배 종류의 검사와 저장, 어느 날의 회차를 다룰지(한국 시각).
import { expect, test } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import {
  kst,
  newRun,
  openRuns,
  runDay,
  SUNDAY2,
} from '../apps/desktop/src/modules/broadcast/runs.ts'
import type { ServiceSettings } from '../packages/shared/api.ts'
import { makeTitle, TITLE_MAX, titleProblem } from '../packages/shared/title.ts'

test('제목은 「설교제목｜2026.12.27 주일2부예배」이고 앞뒤 빈칸은 지운다', () => {
  expect(makeTitle('  가상 설교 제목 ', '2026-12-27', '주일2부예배')).toBe(
    '가상 설교 제목｜2026.12.27 주일2부예배',
  )
  // 맥에서 복사한 글은 자모가 풀려 있어 글자 수가 두세 배로 세어진다
  expect(makeTitle('가상'.normalize('NFD'), '2026-12-27', '예배')).toBe('가상｜2026.12.27 예배')
})

test('제목은 100자까지이고 < > 와 줄바꿈은 쓸 수 없다. 이모지는 엄하게 둘로 센다', () => {
  expect(titleProblem('가'.repeat(TITLE_MAX))).toBe('')
  expect(titleProblem('가'.repeat(TITLE_MAX + 1))).toContain('너무 깁니다(101자)')
  expect(titleProblem('🙏'.repeat(50))).toBe('')
  expect(titleProblem('🙏'.repeat(51))).toContain('너무 깁니다')
  for (const bad of ['<', '>']) expect(titleProblem(`가${bad}나`)).toContain('쓸 수 없습니다')
  for (const bad of ['\n', '\t', '\u0000', '\u2028'])
    expect(titleProblem(`가${bad}나`), JSON.stringify(bad)).toContain('줄바꿈')
})

test('회차는 한국 시각으로 오늘이 그 요일이고 끝나기 전이면 오늘, 아니면 다음 그 요일이다', () => {
  const none = () => false
  const made = (day: string) => day === '2026-12-27'
  const cases: [at: string, made: (day: string) => boolean, day: string][] = [
    ['2026-12-23T09:00:00', none, '2026-12-27'],
    ['2026-12-26T23:59:59', none, '2026-12-27'],
    // UTC 로는 아직 토요일이다
    ['2026-12-27T00:00:00', none, '2026-12-27'],
    ['2026-12-27T08:59:59', none, '2026-12-27'],
    ['2026-12-27T12:59:59', none, '2026-12-27'],
    ['2026-12-27T13:00:00', none, '2027-01-03'],
    // 방송을 만든 날은 늦게 끝나거나 끝난 뒤 썸네일을 바꾸므로 자정까지 오늘이다
    ['2026-12-27T13:00:00', made, '2026-12-27'],
    ['2026-12-27T23:59:59', made, '2026-12-27'],
    ['2026-12-28T00:00:00', made, '2027-01-03'],
  ]
  for (const [at, had, day] of cases)
    expect(runDay(Date.parse(`${at}+09:00`), SUNDAY2, had), at).toBe(day)
  expect(kst(Date.parse('2026-12-26T15:00:00Z'))).toBe('2026-12-27T00:00:00+09:00')
})

const open = (db: Db = openDb(':memory:')) => ({ db, runs: openRuns(db, () => 1000) })

test('예배 종류의 처음 값은 비공개이고, 바꾸면 무엇이 바뀌었는지 알려 주며 껐다 켜도 남는다', () => {
  const { db, runs } = open()
  expect(runs.of('sunday2')).toEqual(SUNDAY2)
  expect(SUNDAY2).toMatchObject({
    name: '주일2부예배',
    playlist: '2부주일예배',
    privacy: 'private',
  })
  expect(runs.saveService(SUNDAY2)).toEqual([])
  const next: ServiceSettings = {
    ...SUNDAY2,
    name: ' 가상 예배 ',
    weekday: 3,
    start: '19:30',
    end: '20:30',
    privacy: 'public',
    category: '29',
    description: '첫 줄\n둘째 줄',
    preacher: '김가상 목사',
  }
  expect(runs.saveService({ ...next, more: '모르는 칸' })).toEqual([
    '이름',
    '요일',
    '시작 시각',
    '끝 시각',
    '공개 범위',
    '카테고리',
    '설명',
    '설교자',
  ])
  expect(open(db).runs.of('sunday2')).toEqual({ ...next, name: '가상 예배' })
})

test('예배마다 장면과 소리 입력을 따로 고르고, 같은 것을 다시 저장하면 바뀐 것이 없다', () => {
  const { db, runs } = open()
  const mainScene = { name: '가상 장면', uuid: 'a' }
  expect(runs.saveService({ ...SUNDAY2, mainScene })).toEqual(['본 화면'])
  const again = open(db).runs
  expect(again.of('sunday2')).toEqual({ ...SUNDAY2, mainScene })
  expect(again.saveService({ ...SUNDAY2, mainScene: { ...mainScene } })).toEqual([])
  expect(again.saveService(SUNDAY2)).toEqual(['본 화면'])
})

test('예배 종류는 하나라도 틀리면 쉬운 말로 거절하고 아무것도 저장하지 않는다', () => {
  const { runs } = open()
  const bad: [Partial<Record<keyof ServiceSettings, unknown>>, string][] = [
    [{ name: ' ' }, '예배 이름은 1~50자'],
    [{ name: '가'.repeat(51) }, '예배 이름은 1~50자'],
    [{ name: '가<나' }, '예배 이름은 1~50자'],
    [{ name: '가\n나' }, '예배 이름은 1~50자'],
    [{ weekday: 7 }, '요일'],
    [{ weekday: '0' }, '요일'],
    [{ start: '9:30' }, '시각'],
    [{ start: '24:00' }, '시각'],
    [{ end: '11:30' }, '끝 시각은 시작 시각보다 뒤'],
    [{ playlist: '가'.repeat(51) }, '재생목록 이름은 50자까지'],
    [{ date: '2026-02-30' }, '날짜를 골라'],
    [{ date: 20261225 }, '날짜를 골라'],
    [{ id: 'other' }, '찾지 못했습니다'],
    [{ privacy: 'secret' }, '공개 범위'],
    [{ category: '스물아홉' }, '카테고리'],
    [{ description: '가'.repeat(5001) }, '설명은 5,000자까지'],
    [{ description: '<b>' }, '설명은 5,000자까지'],
    [{ preacher: '가'.repeat(41) }, '설교자는 40자까지'],
    [{ preacher: 7 }, '설교자는 40자까지'],
    [{ mainScene: '본 화면' }, '장면과 소리 입력을 다시'],
    [{ audioInput: { name: '', uuid: '' } }, '장면과 소리 입력을 다시'],
  ]
  for (const [patch, why] of bad)
    expect(() => runs.saveService({ ...SUNDAY2, preacher: '김가상 목사', ...patch }), why).toThrow(
      why,
    )
  for (const odd of [null, undefined, '글', 3]) expect(() => runs.saveService(odd)).toThrow()
  expect(runs.of('sunday2')).toEqual(SUNDAY2)
  // 설명의 한도는 글자 수라 이모지도 하나로 센다. 지난 방송에서 가져온 긴 설명도 저장되어야 한다
  expect(runs.saveService({ ...SUNDAY2, description: '🙏'.repeat(5000) })).toEqual(['설명'])
  // 가장 긴 이름이어도 설교 제목을 적을 자리가 남는다
  expect(TITLE_MAX - makeTitle('', '2026-12-27', '가'.repeat(50)).length).toBeGreaterThan(30)
})

test('하루만 하는 예배는 그날에만 있고, 시각이 겹치는 매주 예배는 그날 쉰다', () => {
  const none = () => false
  const day = (
    at: string,
    patch: Partial<ServiceSettings>,
    made = none as (d: string) => boolean,
  ) => runDay(Date.parse(`${at}+09:00`), { ...SUNDAY2, ...patch }, made)
  const xmas = { date: '2026-12-25', start: '11:00', end: '12:00' }
  expect(day('2026-12-01T09:00:00', xmas)).toBe('2026-12-25')
  expect(day('2026-12-25T11:59:59', xmas)).toBe('2026-12-25')
  expect(day('2026-12-25T12:00:00', xmas)).toBe('')
  expect(day('2026-12-25T23:00:00', xmas, () => true)).toBe('2026-12-25')
  expect(day('2026-12-26T00:00:00', xmas, () => true)).toBe('')
  // 쉬는 날은 건너뛰지만, 이미 방송을 만든 날은 그대로 둔다
  const off = (d: string) => d === '2026-12-27'
  const t = Date.parse('2026-12-26T09:00:00+09:00')
  expect(runDay(t, SUNDAY2, none, off)).toBe('2027-01-03')
  expect(runDay(t, SUNDAY2, off, off)).toBe('2026-12-27')

  const { runs } = open()
  const make = (patch: Partial<ServiceSettings>) =>
    runs.addService({ ...SUNDAY2, ...patch }, () => undefined)
  make({ name: '가상 성탄', date: '2026-12-27', start: '11:00', end: '12:00' })
  make({ name: '가상 저녁', date: '2027-01-03', start: '19:00', end: '20:00' })
  expect(runs.off(runs.of('sunday2'), '2026-12-27')).toBe(true)
  expect(runs.off(runs.of('sunday2'), '2027-01-03')).toBe(false)
})

test('예배 종류를 더하고 지운다. 겹치거나 이름이 같으면 받지 않고, 지운 뒤에도 지난 회차의 이름은 보인다', () => {
  const { db, runs } = open()
  const add = (patch: Partial<ServiceSettings>, table: unknown = { rules: [] }) =>
    runs.addService({ ...SUNDAY2, ...patch }, () => table)
  const first = { name: '가상 1부', start: '09:00', end: '10:20' }
  expect(() => add({ start: '07:00', end: '08:00' })).toThrow('같은 이름')
  expect(() => add({ ...first, end: '11:31' })).toThrow('「주일2부예배」(11:30–13:00)과(와) 시각이')
  expect(() => add({ ...first, date: '1969-12-31' })).toThrow('지난 날짜')
  expect(runs.list()).toEqual([SUNDAY2])
  const one = add({ ...first, id: 'sunday2' }, { rules: ['표'] })
  expect(one.id).not.toBe('sunday2')
  // 요일이 다르면 겹치지 않고, 끝과 시작이 맞닿는 것도 괜찮다
  const wed = add({ name: '가상 수요', weekday: 3 })
  const next = add({ name: '가상 오후', start: '13:00', end: '14:00' })
  const once = add({ name: '가상 성탄', date: '2026-12-25' })
  const order = [one.id, 'sunday2', next.id, wed.id, once.id]
  expect(runs.list().map((s) => s.id)).toEqual(order)
  expect(new Set(order).size).toBe(5)
  // 고칠 때도 같은 것을 본다
  expect(() => runs.saveService({ ...one, name: '가상 수요' })).toThrow('같은 이름')
  expect(() => runs.saveService({ ...one, weekday: 3, end: '12:00' })).toThrow('「가상 수요」')
  expect(runs.saveService({ ...one, end: '10:30' })).toEqual(['끝 시각'])

  for (const id of [one.id, wed.id, next.id]) runs.removeService(id)
  expect(() => runs.removeService('sunday2')).toThrow('매주 하는 예배가 하나는')
  expect(() => runs.saveService({ ...SUNDAY2, date: '2026-12-27' })).toThrow('매주 하는 예배가')
  expect(() => runs.saveService(one)).toThrow('이미 지운')
  expect(() => runs.saveAutomation(one.id, {})).toThrow('이미 지운')

  runs.pick({ service: once.id, day: '2026-12-25' })
  const again = open(db).runs
  expect(again.list().map((s) => s.id)).toEqual(['sunday2', once.id])
  expect(again.of(one.id).name).toBe('가상 1부')
  expect(again.automation(one.id)).toEqual({ rules: ['표'] })
  expect(again.picked()).toEqual({ service: once.id, day: '2026-12-25' })
  // 지운 것과 같은 시각과 이름으로 다시 더할 수 있다
  expect(again.addService({ ...SUNDAY2, ...first }, () => null).id).not.toBe(one.id)
})

test('회차는 껐다 켜도 그대로다', () => {
  const { db, runs } = open()
  const run = newRun('sunday2', '2026-12-27')
  runs.put(Object.assign(run, { broadcastId: 'fake-1', sermon: '가상 설교', state: 'ready' }))
  expect(runs.get('sunday2', '2026-12-27')).toBe(run)
  expect(open(db).runs.all()).toEqual([run])
  expect(run).toMatchObject({ key: '2026-12-27 sunday2', at: 1000 })
  expect(db.sql.prepare('SELECT key, day, state, broadcast_id, at FROM runs').all()).toEqual([
    { key: run.key, day: run.day, state: 'ready', broadcast_id: 'fake-1', at: 1000 },
  ])
  // 저장하지 못해도 알게 된 것은 켜져 있는 동안 기억한다. 방송 ID 를 잊으면 방송이 둘 생긴다
  db.close()
  run.broadcastId = 'fake-2'
  expect(() => runs.put(run)).toThrow('저장하지 못했습니다')
  expect(runs.get('sunday2', '2026-12-27')?.broadcastId).toBe('fake-2')
})
