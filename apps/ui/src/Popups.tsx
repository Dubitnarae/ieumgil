// 시간표의 물음과 위험 경고를 오른쪽 아래에 띄운다. 이음길 창이 가려져 있으면 같은 것이 작은 창으로 뜬다(?popup).
import { useEffect, useState } from 'react'
import type { BoardAlert, Prompt } from '../../../packages/shared/api.ts'
import type { Params } from '../../../packages/shared/module.ts'
import { Fill, when } from './parts.tsx'
import { api, ready, settle, toast, useStore } from './store.ts'

/** 떠오르거나 자리가 바뀐 직후에 누른 것은 다른 곳을 누르려던 것이라 받지 않는다 */
const CALM_MS = 700
/** about 이 바뀌고 잠깐 지났는지 */
export function useCalm(about: unknown) {
  const [settled, setSettled] = useState<unknown>()
  useEffect(() => {
    const timer = setTimeout(() => setSettled(about), CALM_MS)
    return () => clearTimeout(timer)
  }, [about])
  return settled === about
}

const hush = (a: BoardAlert) =>
  void api.hushAlert(a.module, a.id).catch((e: Error) => toast(e.message))

/** 답할 수 있는 사람인지. 원격 지원 쪽은 보기만 한다 */
const useAnswers = () => useStore((s) => !!s.me && s.me.role !== 'viewer' && !s.me.support)

function Question({ p, calm, answers }: { p: Prompt; calm: boolean; answers: boolean }) {
  const [busy, setBusy] = useState(false)
  const answer = async (what: 'run' | 'later' | 'skip', params: Params = {}) => {
    if (what === 'run' && !(await ready('broadcast', p.button))) return false
    setBusy(true)
    // 화면에 보이는 글을 보고 누른 것이다. 그사이 달라졌으면 새 글로 다시 묻는다
    const ok = await settle((c) => api.answerPrompt(p.id, what, params, c || p.text))
    setBusy(false)
    return ok
  }
  const press = (what: 'run' | 'later' | 'skip') => (e: { detail: number }) => {
    if (calm && !waiting && e.detail < 2) void answer(what)
  }
  const waiting = busy || p.running
  const auto = p.mode === 'auto'
  const others = (
    <>
      {p.later > 0 && (
        <button type="button" disabled={waiting} onClick={press('later')}>
          {auto ? `${p.later}분 미루기` : `${p.later}분 뒤`}
        </button>
      )}
      <button
        type="button"
        className={auto ? 'primary' : undefined}
        disabled={waiting}
        onClick={press('skip')}
      >
        {auto ? '멈추기' : '이번에는 안 함'}
      </button>
    </>
  )
  return (
    <li className="ask">
      <p>
        <b>
          {p.at} {p.label}
        </b>{' '}
        {p.running
          ? '하는 중입니다…'
          : auto
            ? `${p.left}초 뒤에 저절로 실행합니다.`
            : '할 시각입니다.'}
      </p>
      {p.problem && <p className="wrong notes">{p.problem}</p>}
      {!p.running && (p.blocked || p.text) && <p className="notes">{p.blocked || p.text}</p>}
      {answers &&
        (p.params && !auto ? (
          // 하는 동안에도 칸을 그대로 둔다. 안 됐을 때 적은 것이 남아 있게
          <Fill
            a={{ ...p, blocked: waiting ? '하는 중' : p.blocked }}
            send={(values) => (calm && !waiting ? answer('run', values) : undefined)}
          >
            {others}
          </Fill>
        ) : (
          <div className="actions">
            {!auto && (
              <button className="primary" disabled={!!p.blocked || waiting} onClick={press('run')}>
                실행
              </button>
            )}
            {others}
          </div>
        ))}
    </li>
  )
}

/** alone: 작은 창에 혼자 뜰 때. band: 경고 띠가 바로 보이는 휴대폰이라 위험은 띠에만 둘 때 */
export function Popups({ alone = false, band = false }: { alone?: boolean; band?: boolean }) {
  const ready = useStore((s) => !!s.board)
  const prompts = useStore((s) => s.board?.prompts) ?? []
  const alerts = useStore((s) => s.board?.alerts) ?? []
  const answers = useAnswers()
  // [괜찮음]을 누를 수 없는 사람에게는 치울 길이 없어 화면을 계속 가린다
  const bad = band || !answers ? [] : alerts.filter((a) => a.level === 'bad')
  const about = [...prompts.map((p) => p.id), ...bad.map((a) => `${a.module}/${a.id}`)].join(' ')
  const calm = useCalm(about)
  if (!about) return alone && ready ? <p className="popups alone">끝났습니다.</p> : null
  return (
    <ul className={alone ? 'popups alone' : 'popups'} aria-label="알림">
      {prompts.map((p) => (
        <Question key={p.id} {...{ p, calm, answers }} />
      ))}
      {bad.map((a) => (
        <li key={`${a.module}/${a.id}`} className="bad">
          <p>
            <b>{a.name}</b> {a.text}
          </p>
          {answers && (
            <div className="actions">
              <button onClick={(e) => calm && e.detail < 2 && hush(a)}>괜찮음</button>
              <small>30분 동안 다시 띄우지 않습니다.</small>
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

/** 경고 띠: 어느 화면을 보고 있어도 지금 이어지는 경고가 보인다. 예배 버튼 아래에 두어 버튼의 자리가 밀리지 않게 한다 */
export function Band() {
  const alerts = useStore((s) => s.board?.alerts) ?? []
  const answers = useAnswers()
  // 위험이 새로 끼어들면 누르려던 자리에 그 위험의 버튼이 온다
  const calm = useCalm(alerts.map((a) => `${a.module}/${a.id}`).join(' '))
  if (!alerts.length) return null
  return (
    <ul className="band" aria-label="지금 이어지는 경고">
      {alerts.map((a) => (
        <li key={`${a.module}/${a.id}`} className={`alert a-${a.level}`} role="alert">
          <span>
            <b>{a.name}</b> {a.text} <small>{when(a.at)}부터</small>
          </span>
          {answers && <button onClick={(e) => calm && e.detail < 2 && hush(a)}>괜찮음</button>}
        </li>
      ))}
    </ul>
  )
}
