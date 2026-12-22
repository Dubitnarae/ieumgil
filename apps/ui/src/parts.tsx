// 모듈 화면들이 함께 쓰는 부품: 경고, 숫자 칸, 막대, 동작 버튼
import type { ActionInfo, Alert, Metric } from '../../../packages/shared/module.ts'
import { run } from './store.ts'

export const clock = (at: number) => new Date(at).toLocaleTimeString('sv')

/** 0–1 막대. 색은 칸에 고정하고 보이는 길이만 바꿔, 커질수록 초록→노랑→빨강이 된다(OBS 막대와 같은 자리).
 *  옆의 숫자 글이 같은 내용을 말하므로 읽어 주는 프로그램에는 숨긴다 */
export const Bar = ({ value }: { value: number }) => (
  <div className="bar" aria-hidden>
    <i style={{ clipPath: `inset(0 ${(1 - value) * 100}% 0 0)` }} />
  </div>
)

export const Alerts = ({ list }: { list: Alert[] }) =>
  list.map((a) => (
    <p key={a.id} className={`alert a-${a.level}`} role="alert">
      {a.text} <small>{clock(a.at)}부터</small>
    </p>
  ))

export function Metrics({ list }: { list: Metric[] }) {
  if (!list.length) return null
  return (
    <dl className="metrics">
      {list.map((x) => (
        <div key={x.id}>
          <dt>{x.label}</dt>
          <dd>{x.value}</dd>
          {x.bar !== undefined && <Bar value={x.bar} />}
          <small>{x.sub}</small>
        </div>
      ))}
    </dl>
  )
}

/** 누르면 서버의 Hub.run 을 지난다. 화면에서 모듈을 직접 부르지 않는다 */
export function Actions({ module, list }: { module: string; list: ActionInfo[] }) {
  if (!list.length) return null
  return (
    <div className="actions">
      {list.map((a) => (
        <button
          key={a.id}
          disabled={!!a.blocked}
          title={a.blocked}
          onClick={() => run(module, a.id)}
        >
          {a.label}
        </button>
      ))}
    </div>
  )
}
