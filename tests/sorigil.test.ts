// 소리길: 이음길 창에 연 화면이 알려 온 기록을 검사해 한 줄로 적고, 오늘 체크를 했는지 타일에 보인다.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openDb } from '../apps/desktop/src/db/db.ts'
import { openLog } from '../apps/desktop/src/log.ts'
import { createSorigil, readRecord } from '../apps/desktop/src/modules/sorigil.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { mask } from '../apps/desktop/src/server/support.ts'
import { openSettings } from '../apps/desktop/src/settings.ts'
import { FAKE_SECRET } from './fake-module.ts'

const base = { id: 'r-1', at: '2026-12-27T01:10:00.000Z', date: '2026-12-27' }
const CHECK = {
  ...{ ...base, kind: 'check', title: '주일예배 준비', service: '주일 2부' },
  ...{ done: 18, total: 18, who: '김가상' },
}
const MEMO = { ...base, id: 'r-2', kind: 'memo', who: '', text: '예비 건전지\n두 개 남음' }

test('기록을 한 줄로 만들고, 사람이 적은 글은 이름을 가릴 때 함께 가려지게 싼다', () => {
  expect(readRecord(CHECK)).toMatchObject({
    who: '김가상',
    text: '점검: 주일예배 준비 18/18',
    sum: '주일예배 준비',
  })
  const { text } = readRecord({ ...CHECK, done: 17, note: '박가상이 2번 교체', next: 'AUX2 확인' })
  expect(text).toBe(
    '점검: 주일예배 준비 17/18 · 특이사항 「박가상이 2번 교체」 · 다음 사람에게 「AUX2 확인」',
  )
  expect(mask(text, [])).not.toMatch(/박가상|AUX2/)
  expect(readRecord(MEMO)).toEqual({
    ...{ who: '소리길', text: '다음 사람에게: 「예비 건전지 두 개 남음」', sum: 'r-2' },
  })
  // 문제 해결은 기록에만 남고 요약에는 넣지 않는다
  const trouble = { ...base, kind: 'trouble', title: '하울링이 나요', path: [], result: 'solved' }
  expect(readRecord(trouble)).toEqual({ who: '소리길', text: '음향 문제: 하울링이 나요 – 해결' })
})

test('모양이 어긋난 기록은 던진다', () => {
  for (const bad of [
    ...[null, 'check', [], {}, { ...CHECK, kind: 'evil' }, { ...CHECK, done: -1 }],
    ...[
      { ...CHECK, total: '18' },
      { ...CHECK, note: {} },
      { ...MEMO, text: 3 },
    ],
    { ...base, kind: 'trouble', title: '하울링', path: [], result: 'constructor' },
  ])
    expect(() => readRecord(bad)).toThrow()
})

test('오늘 체크하면 정상으로 바뀌고, 껐다 켜도 남으며, 다음 날에는 처음으로 돌아간다', () => {
  const db = openDb(':memory:')
  let t = Date.parse('2026-12-27T10:10:00+09:00')
  const m = createSorigil({ db, now: () => t })
  const tell = vi.fn()
  m.onChange(tell)
  expect(m.status()).toMatchObject({ level: 'off', headline: '오늘 체크 전' })
  m.report!(MEMO)
  expect(m.status().level).toBe('off')
  m.report!(CHECK)
  expect(tell).toHaveBeenCalledOnce()
  const done = { level: 'ok', headline: '주일예배 준비 18/18', detail: '오늘 10:10에 마쳤습니다' }
  expect(m.status()).toMatchObject(done)
  expect(createSorigil({ db, now: () => t }).status()).toMatchObject(done)
  t += 14 * 3_600_000
  expect(m.status().level).toBe('off')
  db.close()
})

test('서버는 기록을 적고, 어긋난 것과 모르는 모듈의 것은 적지 않는다', async () => {
  const db = openDb(':memory:')
  const folder = mkdtempSync(join(tmpdir(), 'ieumgil-sorigil-'))
  const log = openLog(folder)
  const server = await startServer({
    ...{ db, log, settings: openSettings(db, FAKE_SECRET), uiDir: folder, port: 0 },
    modules: [createSorigil({ db })],
  })
  server.report('sorigil', CHECK)
  server.report('sorigil', { ...CHECK, done: null })
  server.report('light', CHECK)
  expect(db.journal(10)).toMatchObject([
    { kind: 'note', module: 'sorigil', who: '김가상', about: 'program/주일예배 준비' },
  ])
  expect(log.read().join('\n')).toContain('report-odd')
  server.close()
  db.close()
})
