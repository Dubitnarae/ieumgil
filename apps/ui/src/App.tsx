import { useEffect, useState } from 'react'
import type { JournalItem, ModuleView, Overall } from '../../../packages/shared/api.ts'
import { HOWS, type Level } from '../../../packages/shared/module.ts'
import { run, useStore } from './store.ts'

const ICONS: Record<Overall['level'], string> = { ok: '✅', warn: '⚠️', bad: '⛔' }
const LABELS: Record<Level, string> = { ok: '정상', warn: '주의', bad: '위험', off: '연결 안 됨' }
const JOURNAL = 'journal'

const clock = (at: number) => new Date(at).toLocaleTimeString('sv')

function Clock() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const day = new Date(now).toLocaleDateString('ko-KR', {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  })
  return (
    <span className="clock">
      {day} <b>{clock(now)}</b>
    </span>
  )
}

function Hero({ overall, modules }: { overall: Overall; modules: ModuleView[] }) {
  const main = modules
    .flatMap((m) =>
      m.status.metrics.filter((x) => x.main).map((x) => ({ ...x, key: `${m.info.id}/${x.id}` })),
    )
    .slice(0, 4)
  return (
    <section className={`hero st-${overall.level}`} aria-live="polite">
      <div className="hero-main">
        <div className="hero-icon" aria-hidden>
          {ICONS[overall.level]}
        </div>
        <div>
          <h1>{overall.title}</h1>
          <p>{overall.reason}</p>
        </div>
      </div>
      <dl className="kpis">
        {main.map((k) => (
          <div key={k.key} className="kpi">
            <dt>{k.label}</dt>
            <dd>{k.value}</dd>
            <small>{k.sub}</small>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Tile({ m, open, onOpen }: { m: ModuleView; open: boolean; onOpen: () => void }) {
  const { level, headline, detail } = m.status
  return (
    <button className={`tile t-${level}`} aria-pressed={open} onClick={onOpen}>
      <span className="name">{m.info.name}</span>
      <b>{headline}</b>
      <small>{detail}</small>
      <i className="dot" role="img" aria-label={LABELS[level]} />
    </button>
  )
}

/** 어떤 모듈이든 이 화면으로 볼 수 있다. 전용 화면이 필요한 모듈만 따로 만든다 */
function ModulePanel({ m }: { m: ModuleView }) {
  const { status, info } = m
  return (
    <section className="card">
      <h2>
        {info.name} {info.version && <small>v{info.version}</small>}
      </h2>
      {status.alerts.map((a) => (
        <p key={a.id} className={`alert a-${a.level}`} role="alert">
          {a.text} <small>{clock(a.at)}부터</small>
        </p>
      ))}
      {status.metrics.length > 0 && (
        <dl className="metrics">
          {status.metrics.map((x) => (
            <div key={x.id}>
              <dt>{x.label}</dt>
              <dd>{x.value}</dd>
              <small>{x.sub}</small>
            </div>
          ))}
        </dl>
      )}
      {status.actions.length > 0 && (
        <div className="actions">
          {status.actions.map((a) => (
            <button
              key={a.id}
              disabled={!!a.blocked}
              title={a.blocked}
              onClick={() => run(info.id, a.id)}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
      {!status.alerts.length && !status.metrics.length && !status.actions.length && (
        <p className="empty">
          {status.headline}. {status.detail}
        </p>
      )}
    </section>
  )
}

function Journal({ items, names }: { items: JournalItem[]; names: Map<string, string> }) {
  return (
    <section className="card">
      <h2>기록</h2>
      {items.length === 0 && <p className="empty">아직 기록이 없습니다.</p>}
      <ul className="journal">
        {items.map((i) => (
          <li key={i.id} className={i.ok ? '' : 'failed'}>
            <time>{clock(i.at)}</time>
            <span>{names.get(i.module) ?? i.module}</span>
            <span className="text">{i.text}</span>
            <small>
              {i.who}
              {i.how && ` · ${HOWS[i.how]}`}
            </small>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Ask() {
  const question = useStore((s) => s.ask)
  if (!question) return null
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="확인">
      <div className="dialog">
        <p>{question.text}</p>
        <div className="actions">
          <button className="primary" autoFocus onClick={() => question.answer(true)}>
            실행
          </button>
          <button onClick={() => question.answer(false)}>취소</button>
        </div>
      </div>
    </div>
  )
}

export function App() {
  const board = useStore((s) => s.board)
  const online = useStore((s) => s.online)
  const journal = useStore((s) => s.journal)
  const toast = useStore((s) => s.toast)
  const [tab, setTab] = useState('pc')
  const modules = board?.modules ?? []
  const picked = modules.find((m) => m.info.id === tab)
  return (
    <>
      <header>
        <strong>이음길</strong>
        <span className="dim">방송실 통합 관제</span>
        <Clock />
      </header>
      {!online && (
        <p className="alert a-bad" role="alert">
          이음길 본체와 연결이 끊겼습니다. 다시 연결하는 중입니다.
        </p>
      )}
      {board && (
        <main>
          <Hero overall={board.overall} modules={modules} />
          <nav className="tiles" aria-label="프로그램과 장비">
            {modules.map((m) => (
              <Tile
                key={m.info.id}
                m={m}
                open={m.info.id === tab}
                onOpen={() => setTab(m.info.id)}
              />
            ))}
          </nav>
          <div className="tabs">
            <button aria-pressed={tab !== JOURNAL} onClick={() => setTab(picked?.info.id ?? 'pc')}>
              자세히
            </button>
            <button aria-pressed={tab === JOURNAL} onClick={() => setTab(JOURNAL)}>
              기록
            </button>
          </div>
          {picked && <ModulePanel m={picked} />}
          {tab === JOURNAL && (
            <Journal
              items={journal}
              names={new Map(modules.map((m) => [m.info.id, m.info.name]))}
            />
          )}
        </main>
      )}
      <footer>개발자 KIM YEONGDO · 이음길 {board && `v${board.version}`}</footer>
      <Ask />
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  )
}
