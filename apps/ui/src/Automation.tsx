// 시간표 전용 화면: 오늘 어떻게 됐는지 보고, 관리자는 시각과 방식, 버튼 묶음을 고친다. 검사와 저장은 서버(api.saveAutomation)가 한다.
import { useState } from 'react'
import {
  BUTTONS,
  MODES,
  RULE_RESULTS,
  type Automation as Table,
  type AutomationView,
  type ButtonId,
  type Mode,
  type ModuleView,
  type Rule,
  type ServiceSettings,
  type Step,
} from '../../../packages/shared/api.ts'
import { Alerts, clock, usePoll, useUnsaved } from './parts.tsx'
import { api, leave, toast, useStore } from './store.ts'

const LOAD_MS = 1000
/** 시간표에서 고친 칸. 그사이 다른 기기에서 바꾼 칸을 옛값으로 되돌리지 않게, 고친 것만 두고 지금 값에 얹는다 */
type Draft = {
  rules: Partial<Record<ButtonId, Partial<Rule>>>
  steps: Partial<Table['steps']>
}
/** 다른 탭에 다녀와도 남게 화면 밖에 둔다. 예배마다, 그리고 연습 모드의 것은 따로 둔다 */
const drafts = new Map<string, Draft>()
/** 연습이 끝났거나 휴대폰에서 나갔을 때 */
export function forgetTable(demo: boolean) {
  for (const key of drafts.keys()) if (key.startsWith(`${demo} `)) drafts.delete(key)
}
const byTime = (a: Rule, b: Rule) => a.at.localeCompare(b.at)
const key = (s: Pick<Step, 'module' | 'action'>) => `${s.module}/${s.action}`

export function Automation({ m, modules }: { m: ModuleView; modules: ModuleView[] }) {
  const [view, setView] = useState<AutomationView | null>(null)
  const admin = useStore((s) => s.me?.role === 'admin')
  usePoll(() => void api.automation().then(setView, () => {}), LOAD_MS)
  return (
    <>
      <section className="card">
        <h2>
          오늘 시간표{' '}
          {view && (
            <small>
              {view.name} · {view.when}
            </small>
          )}
        </h2>
        <Alerts module={m.info.id} list={m.status.alerts} />
        {view ? <Results view={view} /> : <p className="empty">시간표를 읽는 중입니다.</p>}
        <p className="dim">이음길이 켜져 있어야 시간표가 돕니다.</p>
      </section>
      {view && admin && <Choose first={view.service} modules={modules} />}
    </>
  )
}

const Results = ({ view }: { view: AutomationView }) => (
  <ul className="steps">
    {[...view.rules].sort(byTime).map((r) => {
      const done = view.results[r.button]
      return (
        <li key={r.button} className={`r-${done?.result ?? r.mode}`}>
          <span>
            {r.at} {BUTTONS[r.button]}
          </span>
          <b>{done ? RULE_RESULTS[done.result] : MODES[r.mode]}</b>
          {done && (
            <small className="notes">
              {clock(done.at).slice(0, 5)} {done.text}
            </small>
          )}
        </li>
      )
    })}
  </ul>
)

/** 어느 예배의 시간표를 고칠지. 처음에는 그때 다루던 예배이고, 고치는 사이에 저절로 바뀌지 않는다 */
function Choose({ first, modules }: { first: string; modules: ModuleView[] }) {
  const [list, setList] = useState<ServiceSettings[]>([])
  const [chosen, setChosen] = useState(first)
  usePoll(() => void api.services().then(setList, () => {}), LOAD_MS)
  // 고르고 있던 예배를 지웠으면 지금 다루는 예배로 돌아간다
  const id = !list.length || list.some((s) => s.id === chosen) ? chosen : first
  return (
    <section className="card">
      <h2>시간표 고치기</h2>
      {list.length > 1 && (
        <div className="form">
          <label>
            <span>예배</span>
            <select
              value={id}
              onChange={async (e) => {
                const next = e.target.value
                if (await leave('이동', 'table ')) setChosen(next)
              }}
            >
              {list.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <OneTable key={id} {...{ id, modules }} />
    </section>
  )
}
function OneTable({ id, modules }: { id: string; modules: ModuleView[] }) {
  const [view, setView] = useState<AutomationView | null>(null)
  usePoll(() => void api.automation(id).then(setView, () => {}), LOAD_MS)
  return view ? (
    <Edit {...{ view, modules }} saved={setView} />
  ) : (
    <p className="empty">시간표를 읽는 중입니다.</p>
  )
}

function Edit(p: {
  view: AutomationView
  modules: ModuleView[]
  saved: (view: AutomationView) => void
}) {
  const { view, modules, saved } = p
  const demo = useStore((s) => !!s.board?.demo)
  const [, redraw] = useState(0)
  const key = `${demo} ${view.service}`
  const draft = drafts.get(key)
  const change = (patch: Partial<Draft>) => {
    drafts.set(key, { rules: {}, steps: {}, ...draft, ...patch })
    redraw((n) => n + 1)
  }
  const forget = () => {
    drafts.delete(key)
    redraw((n) => n + 1)
  }
  const merge = (now: Table): Table => ({
    rules: now.rules.map((r) => ({ ...r, ...draft?.rules[r.button] })),
    steps: { ...now.steps, ...draft?.steps },
  })
  const { rules, steps } = merge(view)
  const setRule = (button: ButtonId, patch: Partial<Rule>) =>
    change({ rules: { ...draft?.rules, [button]: { ...draft?.rules[button], ...patch } } })
  const save = async () => {
    try {
      const { service } = view
      saved(await api.saveAutomation(merge(await api.automation(service)), service))
      // 저장하는 사이에 더 고친 것은 지우지 않는다
      if (drafts.get(key) === draft) forget()
      toast('저장했습니다.')
      return true
    } catch (e) {
      toast((e as Error).message)
      return false
    }
  }
  const edit = draft && { name: `「${view.name}」 시간표`, save, drop: forget }
  useUnsaved(`table ${view.service}`, edit ?? null, true)
  const actionOf = (s: Step) =>
    modules.find((m) => m.info.id === s.module)?.status.actions.find((a) => a.id === s.action)
  return (
    <form
      className="form wide"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {rules.map((r) => {
        const human = steps[r.button].some((s) => actionOf(s)?.auto === false)
        const name = BUTTONS[r.button]
        return (
          <fieldset key={r.button}>
            <legend>{name}</legend>
            <div className="row">
              <label>
                <span>시각</span>
                <input
                  required
                  type="time"
                  value={r.at}
                  onChange={(e) => setRule(r.button, { at: e.target.value })}
                />
              </label>
              <label>
                <span>방식</span>
                <select
                  value={r.mode}
                  onChange={(e) => setRule(r.button, { mode: e.target.value as Mode })}
                >
                  {Object.entries(MODES).map(([id, label]) => (
                    <option key={id} value={id} disabled={id === 'auto' && human}>
                      {label}
                      {id === 'auto' && human && ' (사람이 눌러야 함)'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>기다리는 시간(분)</span>
                <input
                  required
                  type="number"
                  min={1}
                  max={60}
                  value={r.lateMin}
                  onChange={(e) => setRule(r.button, { lateMin: Number(e.target.value) })}
                />
              </label>
            </div>
            <Bundle
              {...{ button: r.button, modules, actionOf }}
              list={steps[r.button]}
              change={(next) => change({ steps: { ...draft?.steps, [r.button]: next } })}
            />
          </fieldset>
        )
      })}
      <small>
        물어보기는 정한 시각에 모든 화면에 묻고, 기다리는 시간 안에 답이 없으면 하지 않고
        지나갑니다. 자동 실행은 30초(방송 종료는 60초) 전부터 알린 뒤 저절로 하고, 기다리는 시간보다
        늦게 켜졌으면 묻습니다.
      </small>
      {draft && <p className="alert">아직 저장하지 않은 것이 있습니다.</p>}
      <div className="actions">
        <button className="primary" disabled={!draft}>
          저장
        </button>
        {draft && (
          <button type="button" onClick={forget}>
            되돌리기
          </button>
        )}
      </div>
    </form>
  )
}

/** 버튼 묶음: 이 버튼을 누르면 차례대로 하는 일 */
function Bundle(p: {
  button: ButtonId
  list: Step[]
  modules: ModuleView[]
  actionOf: (s: Step) => ModuleView['status']['actions'][number] | undefined
  change: (list: Step[]) => void
}) {
  const { button, list, modules, actionOf, change } = p
  const own = key({ module: 'broadcast', action: button })
  // 다른 예배 버튼은 넣을 수 없다. OBS 켜기만 된다
  const choices = modules.flatMap((m) =>
    m.status.actions
      .filter(
        (a) => m.info.id !== 'broadcast' || (a.id === 'obs.launch' && button !== 'obs.launch'),
      )
      .map((a) => ({ module: m.info.id, action: a.id, label: `${m.info.name} ${a.label}` })),
  )
  const set = (n: number, patch: Partial<Step>) =>
    change(list.map((s, i) => (i === n ? { ...s, ...patch } : s)))
  const move = (n: number, by: number) => {
    const next = [...list]
    next.splice(n + by, 0, ...next.splice(n, 1))
    change(next)
  }
  return (
    <details>
      <summary>
        함께 하는 일{' '}
        <small>{list.length > 1 ? list.map((s) => s.label).join(' → ') : '방송만'}</small>
      </summary>
      <ol className="bundle">
        {list.map((s, n) => (
          // 같은 동작을 두 번 넣을 수 있어 자리로 구별한다
          <li key={`${n} ${key(s)}`}>
            <b>
              {n + 1}. {s.label}
              {!actionOf(s) && ' (연결 안 됨)'}
            </b>
            <div className="actions">
              <button
                type="button"
                aria-label={`${s.label} 위로`}
                disabled={n === 0}
                onClick={() => move(n, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`${s.label} 아래로`}
                disabled={n === list.length - 1}
                onClick={() => move(n, 1)}
              >
                ↓
              </button>
              {key(s) !== own && (
                <button type="button" onClick={() => change(list.filter((_, i) => i !== n))}>
                  빼기
                </button>
              )}
            </div>
            {key(s) !== own && (
              <>
                {actionOf(s)?.params?.map((x) => (
                  <label key={x.id}>
                    <span>{x.label}</span>
                    {x.type === 'choice' ? (
                      <select
                        value={s.params[x.id] ?? ''}
                        onChange={(e) =>
                          set(n, { params: { ...s.params, [x.id]: e.target.value } })
                        }
                      >
                        <option value="">고르지 않음</option>
                        {x.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={s.params[x.id] ?? ''}
                        onChange={(e) =>
                          set(n, { params: { ...s.params, [x.id]: e.target.value } })
                        }
                      />
                    )}
                  </label>
                ))}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={s.must}
                    onChange={(e) => set(n, { must: e.target.checked })}
                  />
                  <span>안 되면 여기서 멈추기</span>
                </label>
              </>
            )}
          </li>
        ))}
      </ol>
      {choices.length ? (
        <label>
          <span>더하기</span>
          <select
            value=""
            onChange={(e) => {
              const found = choices.find((c) => key(c) === e.target.value)
              if (found) change([...list, { ...found, params: {}, must: false }])
            }}
          >
            <option value="">함께 할 동작 고르기</option>
            {choices.map((c) => (
              <option key={key(c)} value={key(c)}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="empty">지금 더할 수 있는 동작이 없습니다. 다른 프로그램을 이으면 생깁니다.</p>
      )}
    </details>
  )
}
