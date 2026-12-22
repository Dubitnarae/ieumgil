import { DatabaseSync } from 'node:sqlite'
import type { JournalItem } from '../../../../packages/shared/api.ts'

export type Db = ReturnType<typeof openDb>
export type RunRow = {
  key: string
  service: string
  day: string
  state: string
  broadcast_id: string
  /** 나머지는 JSON 으로 둔다 */
  data: string
  at: number
}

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
    CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS runs (
      key TEXT PRIMARY KEY, service TEXT NOT NULL, day TEXT NOT NULL, state TEXT NOT NULL,
      broadcast_id TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS runs_broadcast ON runs (broadcast_id);
  `)
  const get = sql.prepare('SELECT value FROM settings WHERE key = ?')
  const put = sql.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  const add = sql.prepare(
    'INSERT INTO journal (at, service, kind, module, who, how, text, ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const recent = sql.prepare('SELECT * FROM journal ORDER BY id DESC LIMIT ?')
  const getService = sql.prepare('SELECT data FROM services WHERE id = ?')
  const putService = sql.prepare('INSERT OR REPLACE INTO services (id, data) VALUES (?, ?)')
  const runs = sql.prepare('SELECT * FROM runs ORDER BY key')
  const putRun = sql.prepare(
    'INSERT OR REPLACE INTO runs (key, service, day, state, broadcast_id, data, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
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
    /** 예배 종류의 JSON */
    getService: (id: string) => getService.get(id)?.data as string | undefined,
    putService: (id: string, data: string) => void putService.run(id, data),
    runs: () => runs.all() as unknown as RunRow[],
    putRun: (r: RunRow) =>
      void putRun.run(r.key, r.service, r.day, r.state, r.broadcast_id, r.data, r.at),
    close: () => sql.close(),
  }
}
