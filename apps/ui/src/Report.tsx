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

/** 개발자에게 줄 파일로 저장한다 */
async function save() {
  try {
    const url = URL.createObjectURL(new Blob([await api.exportJournal()]))
    const link = document.createElement('a')
    link.href = url
    link.download = `이음길_기록_${new Date().toLocaleDateString('sv')}.json`
    link.click()
    // 바로 지우면 저장이 시작되지 않을 수 있다
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  } catch (e) {
    fail(e as Error)
  }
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
      {me?.local && me.role === 'admin' && (
        <div className="action">
          <button onClick={() => void save()}>개발자에게 줄 기록 저장</button>
          <small>문제가 생겼을 때 보낼 파일입니다. 사람·교회 이름과 제목은 가립니다.</small>
        </div>
      )}
    </section>
  )
}
