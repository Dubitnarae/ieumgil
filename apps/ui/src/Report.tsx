// 예배 요약과 할 일, 그리고 「기록」 탭: 최근 기록이나 지난 회차 하나를 골라 본다.
import { useEffect, useRef, useState } from 'react'
import {
  TODOS,
  type JournalItem,
  type ReportView,
  type RunItem,
  type TodoId,
} from '../../../packages/shared/api.ts'
import { HOWS } from '../../../packages/shared/module.ts'
import { copy, usePoll, when } from './parts.tsx'
import { api, toast, useCan, useStore } from './store.ts'

const LOAD_MS = 5000
const ITEMS = 500
const fail = (e: Error) => toast(e.message)

/** 마친 회차의 요약. 다른 회차를 보일 때는 key 를 바꾼다 */
export function Report({ run }: { run: string }) {
  const [view, setView] = useState<ReportView | null>(null)
  const can = useCan()
  const field = useRef<HTMLTextAreaElement>(null)
  // 원격 지원에는 사람 이름이 든 요약을 보내지 않는다. 그때는 아무것도 보이지 않는다
  usePoll(() => void api.report(run).then(setView, () => {}), LOAD_MS)
  if (!view) return null
  return (
    <div className="form">
      <label>
        <span>예배 요약</span>
        <textarea ref={field} readOnly rows={view.text.split('\n').length + 1} value={view.text} />
      </label>
      <div className="actions">
        <button
          type="button"
          onClick={() =>
            void copy(field.current, '요약을 복사했습니다. 카카오톡에 붙여 넣어 보내 주세요.')
          }
        >
          요약 복사
        </button>
      </div>
      <fieldset>
        <legend>예배 후 할 일</legend>
        {(Object.keys(TODOS) as TodoId[]).map((id) => (
          <label key={id} className="check">
            <input
              type="checkbox"
              disabled={!can}
              checked={view.did.includes(id)}
              onChange={(e) => void api.setTodo(run, id, e.target.checked).then(setView, fail)}
            />
            <span>{TODOS[id]}</span>
          </label>
        ))}
      </fieldset>
    </div>
  )
}

const HOUR = 3_600_000
/** datetime-local 칸에 넣는 글 */
const typed = (ms: number) => new Date(ms).toLocaleString('sv').slice(0, 16).replace(' ', 'T')

/** 이음길·소리지기·빛길의 기록을 파일 하나로 모은다. at 은 방송을 시작한 때이고, 없으면 오늘 하루 */
function Collect({ at }: { at?: number }) {
  const [today] = useState(() => new Date().setHours(0, 0, 0, 0))
  const [from, setFrom] = useState(typed(at ? at - HOUR : today))
  const [to, setTo] = useState(typed(at ? at + 3 * HOUR : today + 24 * HOUR - 1))
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const collect = async () => {
    setBusy(true)
    setDone('')
    await api.collectLogs(Date.parse(from), Date.parse(to)).then(setDone, fail)
    setBusy(false)
  }
  return (
    <fieldset>
      <legend>로그 파일 수집</legend>
      <label>
        <span>시작</span>
        <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
      </label>
      <label>
        <span>끝</span>
        <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
      </label>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => void collect()}>
          {busy ? '모으는 중입니다' : '로그 파일 수집'}
        </button>
      </div>
      {done && <p role="status">{done}</p>}
      <small>
        이 시간에 쌓인 이음길·소리지기·빛길의 기록을 압축 파일 하나로 「다운로드」 폴더에
        저장합니다. 마지막 1분은 빠질 수 있습니다. 사람 이름, 제목, 대화가 그대로 들어 있으니 공개된
        곳에 올리지 마세요.
      </small>
    </fieldset>
  )
}

export function Journal({ recent, names }: { recent: JournalItem[]; names: Map<string, string> }) {
  const me = useStore((s) => s.me)
  const [runs, setRuns] = useState<RunItem[]>([])
  const [run, setRun] = useState('')
  const [old, setOld] = useState<JournalItem[]>([])
  const support = !!me?.support
  useEffect(() => {
    if (!support) api.runs().then(setRuns, fail)
  }, [support])
  useEffect(() => {
    setOld([])
    if (!run) return
    let gone = false
    api.journal(ITEMS, run).then((list) => gone || setOld(list), fail)
    return () => void (gone = true)
  }, [run])
  const items = run ? old : recent
  /** 로그를 모을 예배: 고른 것, 아니면 오늘 마친 것 */
  const chosen = runs.find((r) =>
    run ? r.key === run : new Date(r.at).toDateString() === new Date().toDateString(),
  )
  return (
    <section className="card">
      <h2>기록</h2>
      {runs.length > 0 && (
        <div className="form">
          <label>
            <span>지난 예배</span>
            <select value={run} onChange={(e) => setRun(e.target.value)}>
              <option value="">최근 기록</option>
              {runs.map((r) => (
                <option key={r.key} value={r.key}>
                  {`${r.day} ${new Date(r.at).toLocaleTimeString('sv').slice(0, 5)} ${r.service} · ${r.sermon || '제목 없음'}${r.secret ? ' (비공개 시험)' : ''}`}
                </option>
              ))}
            </select>
            <small>1년 동안 볼 수 있습니다.</small>
          </label>
        </div>
      )}
      {run && <Report key={run} run={run} />}
      {items.length === 0 && <p className="empty">아직 기록이 없습니다.</p>}
      <ul className="journal">
        {items.map((i) => (
          <li key={i.id} className={i.ok ? '' : 'failed'}>
            <time>{when(i.at)}</time>
            <span>{names.get(i.module) ?? i.module}</span>
            <span className="text">{i.text}</span>
            <small>
              {i.who}
              {i.how && ` · ${HOWS[i.how]}`}
            </small>
          </li>
        ))}
      </ul>
      {me?.role === 'admin' && me.local && (
        <div className="form">
          <Collect key={chosen?.key ?? ''} at={chosen?.at} />
        </div>
      )}
    </section>
  )
}
