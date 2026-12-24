// 예배 요약: 회차와 기록으로 만드는 글. 하루를 처음부터 끝까지 재생한 요약은 automation.test.ts 에 있다.
import { expect, test } from 'vitest'
import { openDb } from '../apps/desktop/src/db/db.ts'
import { PRIVATE } from '../apps/desktop/src/modules/broadcast/onair.ts'
import { newRun, type Run } from '../apps/desktop/src/modules/broadcast/runs.ts'
import { summarize } from '../apps/desktop/src/report/report.ts'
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
  db.dropJournal(2)
  expect(db.journal(10).map((j) => j.text)).toEqual(['2', '1'])
  db.close()
})
