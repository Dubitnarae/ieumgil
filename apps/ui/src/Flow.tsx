// 예배 버튼 줄: 예배 때 누르는 버튼을 누르는 차례대로 늘어놓는다. 자리와 크기가 바뀌지 않아 두 번 눌러도 옆 버튼이 눌리지 않는다.
import type { ModuleView } from '../../../packages/shared/api.ts'
import { Openness } from './parts.tsx'
import { run, useCan } from './store.ts'

/** 이 줄에 놓는 방송 모듈의 동작, 누르는 차례대로 */
export const FLOW = ['prepare', 'start', 'worship', 'sermon', 'sermonEnd', 'waiting', 'end']

/** fill: 값을 적어야 하는 동작을 눌렀을 때. 적는 칸으로 데려간다 */
export function Flow({ modules, fill }: { modules: ModuleView[]; fill: () => void }) {
  const can = useCan()
  const broadcast = modules.find((m) => m.info.id === 'broadcast')
  const list = FLOW.flatMap((id) => broadcast?.status.actions.find((a) => a.id === id) ?? [])
  if (!list.length || !can) return null
  const turn = list.find((a) => a.next)
  const metric = (id: string) => broadcast?.status.metrics.find((x) => x.id === id)
  const [today, privacy] = [metric('today'), metric('privacy')]
  return (
    <section className="flow" aria-label="예배 버튼">
      <div className="flow-row">
        {list.map((a) => (
          <button
            key={a.id}
            className={a.id === 'end' ? 'last' : undefined}
            aria-current={a.next ? 'step' : undefined}
            // 막힌 버튼도 눌리게 두고, 누르면 이유를 알려 준다
            aria-disabled={!!a.blocked}
            onClick={() => (a.params && !a.blocked ? fill() : void run('broadcast', a.id))}
          >
            {a.label}
          </button>
        ))}
      </div>
      {/* 예배가 여럿이면 지금 누르는 버튼이 어느 예배의 것인지 알아야 한다 */}
      {today?.sub && (
        <p>
          <b>{today.sub}</b> {privacy && <Openness name={privacy.value} />}
        </p>
      )}
      {turn?.blocked && <p>{turn.blocked}</p>}
    </section>
  )
}
