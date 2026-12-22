import { DatabaseSync } from 'node:sqlite'
import type { JournalItem } from '../../../../packages/shared/api.ts'

export type Db = ReturnType<typeof openDb>

export function openDb(path: string) {
  const sql = new DatabaseSync(path)
  sql.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS journal (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL,
      module TEXT NOT NULL, who TEXT NOT NULL, how TEXT NOT NULL, text TEXT NOT NULL,
      ok INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS journal_at ON journal (at);
  `)
  const get = sql.prepare('SELECT value FROM settings WHERE key = ?')
  const put = sql.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  const add = sql.prepare(
    'INSERT INTO journal (at, service, kind, module, who, how, text, ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const recent = sql.prepare('SELECT * FROM journal ORDER BY id DESC LIMIT ?')
  return {
    sql,
    getSetting: (key: string) => get.get(key)?.value as string | undefined,
    setSetting: (key: string, value: string) => void put.run(key, value),
    addJournal(i: Omit<JournalItem, 'id'>): JournalItem {
      const r = add.run(i.at, i.service, i.kind, i.module, i.who, i.how, i.text, i.ok ? 1 : 0)
      return { ...i, id: Number(r.lastInsertRowid) }
    },
    journal: (limit: number) =>
      recent.all(limit).map((r) => ({ ...r, ok: r.ok === 1 }) as unknown as JournalItem),
    close: () => sql.close(),
  }
}
