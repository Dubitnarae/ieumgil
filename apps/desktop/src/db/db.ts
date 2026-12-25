import { DatabaseSync } from 'node:sqlite'
import type { JournalItem, NewJournal } from '../../../../packages/shared/api.ts'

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

export type ShotRow = {
  id: number
  run: string
  /** 예배 날 */
  day: string
  at: number
  /** 사진 파일의 위치 */
  file: string
  /** 1 자막이 있었음, 0 없었음, null 모름 */
  subtitle: number | null
  small: Uint8Array
  /** 1 이면 썸네일로 썼음 */
  used: number
}

/** 시간표 한 줄이 그날 어떻게 됐는지 */
export type RuleRow = {
  /** 예배 날과 예배 종류 */
  run: string
  rule: string
  result: string
  at: number
  /** 그때 시간표에 적혀 있던 시각 */
  due: string
  /** 미룬 것이면 다시 물을 때 */
  until: number
  text: string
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
    CREATE TABLE IF NOT EXISTS shots (
      id INTEGER PRIMARY KEY, run TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL,
      file TEXT NOT NULL, subtitle INTEGER, small BLOB NOT NULL, used INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS shots_day ON shots (day);
    CREATE TABLE IF NOT EXISTS rule_runs (
      run TEXT NOT NULL, rule TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL,
      due TEXT NOT NULL, until INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (run, rule)
    ) STRICT;
  `)
  // 0.4.0 까지의 DB 에는 없던 칸
  if (!sql.prepare("SELECT 1 FROM pragma_table_info('journal') WHERE name = 'about'").get())
    sql.exec("ALTER TABLE journal ADD COLUMN about TEXT NOT NULL DEFAULT ''")
  const get = sql.prepare('SELECT value FROM settings WHERE key = ?')
  const put = sql.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
  const add = sql.prepare(
    'INSERT INTO journal (at, service, kind, module, who, how, text, ok, about) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const recent = sql.prepare('SELECT * FROM journal ORDER BY id DESC LIMIT ?')
  const ofRun = sql.prepare('SELECT * FROM journal WHERE service = ? ORDER BY id DESC LIMIT ?')
  const dropJournal = sql.prepare(`
    DELETE FROM journal WHERE at < ?1
      AND id < (SELECT min(id) FROM journal WHERE at BETWEEN ?1 AND ?2)`)
  const services = sql.prepare('SELECT id, data FROM services ORDER BY id')
  const putService = sql.prepare('INSERT OR REPLACE INTO services (id, data) VALUES (?, ?)')
  const runs = sql.prepare('SELECT * FROM runs ORDER BY key')
  const putRun = sql.prepare(
    'INSERT OR REPLACE INTO runs (key, service, day, state, broadcast_id, data, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const addShot = sql.prepare(
    'INSERT INTO shots (run, day, at, file, subtitle, small) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const shots = sql.prepare(
    'SELECT id, run, at, subtitle, used FROM shots WHERE day = ? ORDER BY at',
  )
  const shot = sql.prepare('SELECT * FROM shots WHERE id = ?')
  const lastShot = sql.prepare('SELECT max(at) AS at FROM shots')
  const oldShots = sql.prepare('SELECT id, file FROM shots WHERE at < ? AND used = 0')
  const useShot = sql.prepare('UPDATE shots SET used = 1 WHERE id = ?')
  const removeShot = sql.prepare('DELETE FROM shots WHERE id = ?')
  const ruleRuns = sql.prepare('SELECT * FROM rule_runs WHERE run = ?')
  const putRuleRun = sql.prepare(
    'INSERT OR REPLACE INTO rule_runs (run, rule, result, at, due, until, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  return {
    sql,
    getSetting: (key: string) => get.get(key)?.value as string | undefined,
    setSetting: (key: string, value: string) => void put.run(key, value),
    addJournal(i: NewJournal & { at: number }): JournalItem {
      const { at, service, kind, module, who, how, text, ok, about = '' } = i
      const r = add.run(at, service, kind, module, who, how, text, ok ? 1 : 0, about)
      return { ...i, id: Number(r.lastInsertRowid) }
    },
    /** 새것부터. limit 이 -1 이면 모두, run 을 주면 그 회차의 것만 */
    journal: (limit: number, run = '') =>
      (run ? ofRun.all(run, limit) : recent.all(limit)).map(
        (r) => ({ ...r, ok: r.ok === 1 }) as unknown as JournalItem,
      ),
    /** before 보다 오래된 기록을 지운다. PC 시계가 과거로 돌아간 채 방금 적은 것까지 지우지 않게,
     *  남길 기록보다 먼저 적은 것만 지운다 */
    dropJournal: (before: number, now: number) => void dropJournal.run(before, now),
    /** 예배 종류마다 JSON 하나 */
    services: () => services.all() as unknown as { id: string; data: string }[],
    putService: (id: string, data: string) => void putService.run(id, data),
    /** 모두 적거나 하나도 적지 않는다 */
    putServices(list: { id: string; data: string }[]) {
      sql.exec('BEGIN')
      try {
        for (const { id, data } of list) putService.run(id, data)
        sql.exec('COMMIT')
      } catch (e) {
        sql.exec('ROLLBACK')
        throw e
      }
    },
    runs: () => runs.all() as unknown as RunRow[],
    putRun: (r: RunRow) =>
      void putRun.run(r.key, r.service, r.day, r.state, r.broadcast_id, r.data, r.at),
    addShot: (s: Omit<ShotRow, 'id' | 'used'>) =>
      void addShot.run(s.run, s.day, s.at, s.file, s.subtitle, s.small),
    shots: (day: string) =>
      shots.all(day) as unknown as Pick<ShotRow, 'id' | 'run' | 'at' | 'subtitle' | 'used'>[],
    shot: (id: number) => shot.get(id) as unknown as ShotRow | undefined,
    /** 마지막으로 찍은 때. 없으면 0 */
    lastShotAt: () => Number(lastShot.get()?.at ?? 0),
    oldShots: (before: number) => oldShots.all(before) as unknown as Pick<ShotRow, 'id' | 'file'>[],
    useShot: (id: number) => void useShot.run(id),
    removeShot: (id: number) => void removeShot.run(id),
    ruleRuns: (run: string) => ruleRuns.all(run) as unknown as RuleRow[],
    putRuleRun: (r: RuleRow) =>
      void putRuleRun.run(r.run, r.rule, r.result, r.at, r.due, r.until, r.text),
    close: () => sql.close(),
  }
}
