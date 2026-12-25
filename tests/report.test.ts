// 예배 요약: 회차와 기록으로 만드는 글. 하루를 처음부터 끝까지 재생한 요약은 automation.test.ts 에 있다.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { openDb } from '../apps/desktop/src/db/db.ts'
import { ON_AIR, PRIVATE } from '../apps/desktop/src/modules/broadcast/onair.ts'
import { newRun, type Run } from '../apps/desktop/src/modules/broadcast/runs.ts'
import { createReport, summarize } from '../apps/desktop/src/report/report.ts'
import type { JournalItem } from '../packages/shared/api.ts'

const at = (hm: string) => Date.parse(`2026-12-27T${hm.length > 5 ? hm : `${hm}:00`}+09:00`)
const run = (more: Partial<Run> = {}): Run => ({
  ...newRun('sunday2', '2026-12-27'),
  ...{ state: 'done', startedAt: at('11:21'), endedAt: at('12:48'), peak: 58 },
  ...more,
})
let id = 0
const row = (hm: string, text: string, more: Partial<JournalItem> = {}): JournalItem => ({
  ...{ id: ++id, at: at(hm), service: '2026-12-27 sunday2', kind: 'alert', module: 'broadcast' },
  ...{ who: '', how: '', text, ok: false },
  ...more,
})
const press = (hm: string, text: string, who: string, how: JournalItem['how'], ok = true) =>
  row(hm, text, { kind: 'action', who, how, ok })
const NET = '인터넷이 느려 방송 화면이 끊깁니다. 인터넷 선과 공유기를 확인해 주세요.'
const gone = (hm: string, text: string) => row(hm, `풀림: ${text}`, { ok: true })

test('문제는 방송 중에 생긴 것만 첫 문장으로 적고, 되풀이된 것은 묶어 이어진 시간을 더한다', () => {
  const items = [
    // 시작 전의 점검은 방송의 문제가 아니다
    row('11:00', 'OBS 연결: OBS와 이어져 있지 않습니다. OBS를 켜 주세요.'),
    row('11:52', NET),
    // 심해져서 또 적힌 것은 같은 일이다
    row('11:52:20', NET),
    // 10초 넘게 사라진 뒤에 적힌다
    gone('11:52:50', NET),
    row('12:10', NET),
    gone('12:11:20', NET),
    row('12:30', '화면이 멈춘 것 같습니다. 캡처 장치와 스위처를 확인해 주세요.'),
    row('12:50', '저장 공간이 적습니다.', { module: 'pc' }),
  ]
  expect(summarize(run(), '주일2부예배', items)).toBe(
    [
      '[이음길] 12/27(주일) 주일2부예배',
      '방송 11:21 – 12:48 (1시간 27분) · 가장 많을 때 58명',
      '문제: 11:52 인터넷이 느려 방송 화면이 끊깁니다(2번, 모두 2분)',
      '문제: 12:30 화면이 멈춘 것 같습니다',
      '남은 일: 썸네일 바꾸기, 부제·설명 넣기',
    ].join('\n'),
  )
})

test('다른 프로그램에서 받은 기록은 프로그램마다 마지막 것 하나를 요약에 넣는다', () => {
  const from = { kind: 'note', module: 'sorijigi', ok: true, about: 'program' } as const
  const items = [
    row('12:20', '소리지기 기록: 옛것', from),
    row('12:48', '소리지기 기록: 마이크 1번을 바꿈', from),
    row('12:48', '사람이 바꾼 설정', { kind: 'note', ok: true }),
  ]
  expect(summarize(run(), '주일2부예배', items).split('\n').slice(2)).toEqual([
    '문제: 없음',
    '소리지기 기록: 마이크 1번을 바꿈',
    '남은 일: 썸네일 바꾸기, 부제·설명 넣기',
  ])
})

test('v0.10.0까지 소리길에서 받아 둔 기록도 지난 예배의 요약에 그대로 나온다: 체크는 이름마다 마지막 것, 메모는 모두', () => {
  const from = (id: string) =>
    ({ kind: 'note', module: 'sorigil', ok: true, about: `program/${id}` }) as const
  const items = [
    row('10:30', '점검: 주일예배 준비 17/18', from('주일예배 준비')),
    row('10:50', '점검: 주일예배 준비 18/18', from('주일예배 준비')),
    row('12:55', '다음 사람에게: 「건전지」', from('r-1')),
    row('12:56', '다음 사람에게: 「케이블」', from('r-2')),
    // 요약에 넣지 않는 기록
    row('12:57', '음향 문제: 하울링이 나요 – 해결', { kind: 'note', module: 'sorigil', ok: true }),
  ]
  expect(summarize(run(), '주일2부예배', items).split('\n').slice(2, -1)).toEqual([
    '문제: 없음',
    '점검: 주일예배 준비 18/18',
    '다음 사람에게: 「건전지」',
    '다음 사람에게: 「케이블」',
  ])
})

test('이어지는 동안 글이 바뀐 문제도 한 번으로 보고, 다른 때에 생긴 것은 따로 적는다', () => {
  const slow = { about: 'frames' }
  const disk = { about: 'disk', module: 'pc' }
  const items = [
    // 시작 전부터 있던 것이 방송 중에 심해졌다
    row('11:00', '저장 공간이 9.8 GB 남았습니다.', disk),
    row('11:30', '저장 공간이 1.9 GB 남았습니다.', disk),
    row('11:52', NET, slow),
    row('11:52:50', '풀림: PC가 버거워 화면이 끊깁니다.', { ok: true, ...slow }),
    row('12:10', NET, slow),
    row('12:10:20', 'PC가 버거워 화면이 끊깁니다.', slow),
    row('12:11:30', '풀림: PC가 버거워 화면이 끊깁니다.', { ok: true, ...slow }),
    row('12:20', 'PC가 버거워 화면이 끊깁니다.', slow),
  ]
  expect(summarize(run(), '주일2부예배', items).split('\n').slice(2, -1)).toEqual([
    '문제: 11:30 저장 공간이 1.9 GB 남았습니다',
    '문제: 11:52 인터넷이 느려 방송 화면이 끊깁니다(2번, 모두 2분)',
    '문제: 12:20 PC가 버거워 화면이 끊깁니다',
  ])
})

test('버튼은 처음 된 시작과 마지막에 된 종료를 누가 눌렀는지 적는다', () => {
  const items = [
    press('11:20', '방송 시작: OBS가 송출을 시작하지 못했습니다.', '김가상', 'button', false),
    press('11:21', '방송 시작: 송출을 시작했습니다.', '이가상', 'ask'),
    press('11:40', '방송 시작: 이미 송출 중입니다.', '박가상', 'button'),
    press('12:48', '방송 종료: 방송을 끝냈습니다.', '이음길', 'auto'),
  ]
  const text = summarize(run({ did: ['thumbnail', 'text'], peak: 0 }), '주일2부예배', items)
  expect(text.split('\n').slice(1)).toEqual([
    '방송 11:21 – 12:48 (1시간 27분)',
    '문제: 없음',
    '버튼: 방송 시작 – 이가상(승인), 방송 종료 – 이음길(자동)',
    '남은 일: 없음',
  ])
})

test('켜지기 전에 그만둔 시도와 이미 송출 중일 때 누른 것은 버튼에 적지 않는다', () => {
  const again = [
    press('11:10', '방송 시작: 송출을 시작했습니다.', '김가상', 'button'),
    press('11:11', '방송 종료: 준비된 상태로 되돌렸습니다.', '김가상', 'button'),
    press('11:20', '방송 시작: 송출을 시작했습니다.', '이가상', 'button'),
  ]
  // 유튜브에서 늦게 켜지면 시작 시각이 누른 때보다 뒤다
  const text = summarize(run({ startedAt: at('11:26') }), '주일2부예배', again)
  expect(text).toContain('버튼: 방송 시작 – 이가상\n')
  // OBS 에서 직접 시작했다
  const late = [press('11:40', `방송 시작: ${ON_AIR}`, '박가상', 'button')]
  expect(summarize(run(), '주일2부예배', late)).not.toContain('버튼')
})

test('비공개 시험 방송은 그렇다고 적고, 비공개라는 알림을 문제로 세지 않는다', () => {
  const seen = { privacy: 'private', at: 1 }
  const text = summarize(run({ seen, day: '2026-12-24' }), '주일2부예배', [row('11:22', PRIVATE)])
  expect(text).toContain('12/24(목) 주일2부예배 · 비공개 시험\n')
  expect(text).toContain('문제: 없음')
})

test('기록은 회차마다 따로 읽고, 보관 기간이 지난 것만 지운다', () => {
  const db = openDb(':memory:')
  for (const [n, service] of ['가', '나', '가'].entries())
    db.addJournal({ ...row('11:00', `${n}`, { service }), at: n + 1 })
  expect(db.journal(10, '가').map((j) => j.text)).toEqual(['2', '0'])
  db.dropJournal(2, 3)
  expect(db.journal(10).map((j) => j.text)).toEqual(['2', '1'])
  // PC 시계가 과거로 돌아간 채 적은 것은 새 기록이다. 시계가 앞선 채 적은 것에 속지도 않는다
  db.addJournal({ ...row('11:00', '과거로 적힘'), at: 1 })
  db.dropJournal(3, 4)
  expect(db.journal(10).map((j) => j.text)).toEqual(['과거로 적힘', '2'])
  db.addJournal({ ...row('11:00', '앞서 적힘'), at: 99 })
  db.addJournal({ ...row('11:00', '새것'), at: 9 })
  db.dropJournal(8, 10)
  expect(db.journal(10).map((j) => j.text)).toEqual(['새것', '앞서 적힘'])
  db.close()
})

test('앞 버전에서 만든 DB 도 열어, 경고가 무엇인지까지 적는다', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ieumgil-')), 'x.db')
  const old = new DatabaseSync(file)
  old.exec(`CREATE TABLE journal (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL,
    module TEXT NOT NULL, who TEXT NOT NULL, how TEXT NOT NULL, text TEXT NOT NULL,
    ok INTEGER NOT NULL) STRICT;
    INSERT INTO journal VALUES (1, 1, '', 'alert', 'pc', '', '', '옛것', 0)`)
  old.close()
  // 두 번 열어도 된다
  openDb(file).close()
  const db = openDb(file)
  db.addJournal(row('11:00', '새것', { about: 'disk' }))
  expect(db.journal(10).map((j) => [j.text, j.about])).toEqual([
    ['새것', 'disk'],
    ['옛것', ''],
  ])
  db.close()
})

test('방송 평균 음량은 잰 시간과 지난번 것을 함께 적고, 재지 않았으면 적지 않는다', () => {
  const before = run({ day: '2026-12-20', loud: { average: -18.25, ms: 0 } })
  const line = (r: Run, last?: Run) =>
    summarize(r, '주일2부예배', [], last)
      .split('\n')
      .filter((l) => l.startsWith('소리'))
  const loud = { average: -16.44, ms: 75 * 60_000 }
  expect(line(run({ loud }), before)).toEqual([
    '소리 평균: -16.4 LUFS (1시간 15분 잼) · 지난번(12/20) -18.3 LUFS',
  ])
  expect(line(run({ loud }))).toEqual(['소리 평균: -16.4 LUFS (1시간 15분 잼)'])
  expect(line(run(), before)).toEqual([])
})

test('음량은 같은 예배의 바로 앞 회차와 견주고, 비공개 시험과 재지 않은 회차는 건너뛴다', () => {
  const on = (day: string, average?: number, more: Partial<Run> = {}): Run => ({
    ...newRun('sunday2', day),
    ...{ state: 'done', startedAt: Date.parse(`${day}T11:20+09:00`) },
    ...(average && { loud: { average, ms: 0 } }),
    ...more,
  })
  const runs = [
    on('2026-12-06', -19),
    on('2026-12-13', -18),
    on('2026-12-20', -10, { seen: { privacy: 'private', at: 0 } }),
    on('2026-12-23', -11, { key: '2026-12-23 wed', service: 'wed' }),
    on('2026-12-26'),
    on('2026-12-27', -16),
  ]
  const db = openDb(':memory:')
  const report = createReport({
    db,
    broadcast: {
      prepare: { all: () => runs, serviceOf: () => ({ name: '예배' }) },
      youtube: { clock: () => at('13:00') },
    } as unknown as Parameters<typeof createReport>[0]['broadcast'],
    steady: () => 0,
    send: () => {},
    gather: async () => [],
    journal: () => {},
  })
  const line = (key: string) =>
    report
      .view(key)
      ?.text.split('\n')
      .find((l) => l.startsWith('소리'))
  expect(line('2026-12-27 sunday2')).toBe('소리 평균: -16.0 LUFS · 지난번(12/13) -18.0 LUFS')
  expect(line('2026-12-06 sunday2')).toBe('소리 평균: -19.0 LUFS')
  db.close()
})
