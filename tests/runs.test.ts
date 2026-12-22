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
  expect(runs.service()).toEqual(SUNDAY2)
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
  expect(runs.saveService({ ...next, id: 'other', more: '모르는 칸' })).toEqual([
    '이름',
    '요일',
    '시작 시각',
    '끝 시각',
    '공개 범위',
    '카테고리',
    '설명',
    '설교자',
  ])
  expect(open(db).runs.service()).toEqual({ ...next, name: '가상 예배' })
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
    [{ playlist: '' }, '재생목록 이름은 1~50자'],
    [{ privacy: 'secret' }, '공개 범위'],
    [{ category: '스물아홉' }, '카테고리'],
    [{ description: '가'.repeat(5001) }, '설명은 5,000자까지'],
    [{ description: '<b>' }, '설명은 5,000자까지'],
    [{ preacher: '가'.repeat(41) }, '설교자는 40자까지'],
    [{ preacher: 7 }, '설교자는 40자까지'],
  ]
  for (const [patch, why] of bad)
    expect(() => runs.saveService({ ...SUNDAY2, preacher: '김가상 목사', ...patch }), why).toThrow(
      why,
    )
  for (const odd of [null, undefined, '글', 3]) expect(() => runs.saveService(odd)).toThrow()
  expect(runs.service()).toEqual(SUNDAY2)
  // 설명의 한도는 글자 수라 이모지도 하나로 센다. 지난 방송에서 가져온 긴 설명도 저장되어야 한다
  expect(runs.saveService({ ...SUNDAY2, description: '🙏'.repeat(5000) })).toEqual(['설명'])
  // 가장 긴 이름이어도 설교 제목을 적을 자리가 남는다
  expect(TITLE_MAX - makeTitle('', '2026-12-27', '가'.repeat(50)).length).toBeGreaterThan(30)
})

test('찾아 둔 재생목록은 이름이나 채널이 바뀌면 잊고, 회차는 껐다 켜도 그대로다', () => {
  const { db, runs } = open()
  runs.setPlaylist({ id: 'fake-list', name: '2부주일예배', channelId: 'UC-가상' })
  expect(open(db).runs.playlist('2부주일예배', 'UC-가상')).toBe('fake-list')
  expect(runs.playlist('2부주일예배', 'UC-다른')).toBe('')
  expect(runs.playlist('다른 목록', 'UC-가상')).toBe('')

  const run = newRun('sunday2', '2026-12-27')
  runs.put(Object.assign(run, { broadcastId: 'fake-1', sermon: '가상 설교', state: 'ready' }))
  expect(runs.get('2026-12-27')).toBe(run)
  expect(open(db).runs.all()).toEqual([run])
  expect(run).toMatchObject({ key: '2026-12-27 sunday2', at: 1000 })
  expect(db.sql.prepare('SELECT key, day, state, broadcast_id, at FROM runs').all()).toEqual([
    { key: run.key, day: run.day, state: 'ready', broadcast_id: 'fake-1', at: 1000 },
  ])
  // 저장하지 못해도 알게 된 것은 켜져 있는 동안 기억한다. 방송 ID 를 잊으면 방송이 둘 생긴다
  db.close()
  run.broadcastId = 'fake-2'
  expect(() => runs.put(run)).toThrow('저장하지 못했습니다')
  expect(runs.get('2026-12-27')?.broadcastId).toBe('fake-2')
})
