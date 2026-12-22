import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openDb } from '../apps/desktop/src/db/db.ts'

test('껐다 켜도 설정과 기록이 남고, 새 기록부터 보인다', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'ieumgil-')), 'a.db')
  const item = { service: '', kind: 'action', module: 'a', who: '나', how: 'button' } as const
  let db = openDb(file)
  db.setSetting('x', '1')
  db.addJournal({ ...item, at: 1, text: '첫째', ok: true })
  db.addJournal({ ...item, at: 2, text: '둘째', ok: false })
  db.close()
  db = openDb(file)
  expect(db.getSetting('x')).toBe('1')
  expect(db.journal(10).map((j) => [j.text, j.ok])).toEqual([
    ['둘째', false],
    ['첫째', true],
  ])
  expect(db.journal(1)).toHaveLength(1)
  db.close()
})
