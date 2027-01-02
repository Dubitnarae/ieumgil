import { useEffect, useState } from 'react'
import { SUPPORT_NAME, type ModuleView, type Overall } from '../../../packages/shared/api.ts'
import { ROLES, type Level } from '../../../packages/shared/module.ts'
import { setDemo } from './About.tsx'
import { Login } from './Access.tsx'
import { Automation, forgetTable } from './Automation.tsx'
import { Broadcast } from './Broadcast.tsx'
import { Flow } from './Flow.tsx'
import { Guide } from './Guide.tsx'
import { OutsideScreen } from './Outside.tsx'
import { Recording } from './Notices.tsx'
import { Actions, Alerts, Bar, clock, Metrics, Modal } from './parts.tsx'
import { Band, Popups, useCalm } from './Popups.tsx'
import { Program } from './Program.tsx'
import { Journal } from './Report.tsx'
import { forgetService } from './Services.tsx'
import { Settings } from './Settings.tsx'
import { api, ask, leave, toast as say, useStore } from './store.ts'
import { SupportBar, SupportCards, Why } from './Support.tsx'
import { forgetDemo } from './Today.tsx'
import { forgetEdits, type Choice } from './unsaved.ts'

const ICONS: Record<Overall['level'], string> = { ok: '✅', warn: '⚠️', bad: '⛔' }
const LABELS: Record<Level, string> = { ok: '정상', warn: '주의', bad: '위험', off: '연결 안 됨' }
const JOURNAL = 'journal'
const SETTINGS = 'settings'
const GUIDE = 'guide'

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

/** brief: 휴대폰에서는 예배 버튼이 바로 보이게 숫자 칸을 뺀다 */
function Hero(p: { overall: Overall; modules: ModuleView[]; brief: boolean }) {
  const { overall, modules, brief } = p
  const main = (brief ? [] : modules)
    .flatMap((m) =>
      m.status.metrics.filter((x) => x.main).map((x) => ({ ...x, key: `${m.info.id}/${x.id}` })),
    )
    .slice(0, 4)
  return (
    <section className={`hero st-${overall.level}`}>
      {/* 숫자 칸은 송출 중 1초에 10번 바뀌므로, 읽어 주는 프로그램에는 판정만 알린다 */}
      <div className="hero-main" aria-live="polite">
        <div className="hero-icon" aria-hidden>
          {ICONS[overall.level]}
        </div>
        <div>
          <h1>{overall.title}</h1>
          <p title={overall.reason}>{overall.reason}</p>
        </div>
      </div>
      {main.length > 0 && (
        <dl className="kpis">
          {main.map((k) => (
            <div key={k.key} className="kpi">
              <dt>{k.label}</dt>
              <dd>{k.value}</dd>
              {k.bar !== undefined && <Bar value={k.bar} />}
              <small>{k.sub}</small>
            </div>
          ))}
        </dl>
      )}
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
      <Alerts module={info.id} list={status.alerts} />
      <Metrics list={status.metrics} />
      <Actions module={info.id} list={status.actions} />
      {info.ui && <Program id={info.id} name={info.name} />}
      {!status.alerts.length && !status.metrics.length && !status.actions.length && (
        <p className="empty">
          {status.headline}. {status.detail}
        </p>
      )}
    </section>
  )
}

function Ask() {
  const question = useStore((s) => s.ask)
  const calm = useCalm(question)
  if (!question) return null
  return (
    <Modal label="확인" about={question} cancel={() => question.answer(false)}>
      <p id="dialog-text">{question.text}</p>
      <div className="actions">
        {/* 앞의 버튼을 두 번 누른 것의 두 번째는 확인으로 받지 않는다. 휴대폰에서는 [실행]이 방금 누른
            손가락 밑에 뜰 수 있어, 천천히 두 번 두드린 것도 받지 않게 잠깐 기다린다 */}
        <button
          className="primary"
          aria-disabled={!calm}
          onClick={(e) => calm && e.detail < 2 && question.answer(true)}
        >
          실행
        </button>
        {/* 엔터를 두 번 눌러 방송이 끝나지 않게 처음에는 취소에 둔다 */}
        <button data-first onClick={() => question.answer(false)}>
          취소
        </button>
      </div>
    </Modal>
  )
}

/** 저장하지 않은 것이 있는데 다른 곳으로 가거나 방송을 준비·시작할 때 */
function Unsaved() {
  const question = useStore((s) => s.unsaved)
  const calm = useCalm(question)
  if (!question) return null
  const { text, verb, answer } = question
  const press = (choice: Choice) => (e: { detail: number }) =>
    calm && e.detail < 2 && answer(choice)
  return (
    <Modal label="저장하지 않은 것" about={question} cancel={() => answer('stay')}>
      <p id="dialog-text">{text}</p>
      <div className="actions">
        <button className="primary" aria-disabled={!calm} onClick={press('save')}>
          저장하고 {verb}
        </button>
        <button aria-disabled={!calm} onClick={press('drop')}>
          저장하지 않고 {verb}
        </button>
        <button data-first onClick={() => answer('stay')}>
          머무르기
        </button>
      </div>
    </Modal>
  )
}

/** 이음길 창이 가려져 있을 때 화면 구석에 뜨는 작은 창 */
export function PopupWindow() {
  const toast = useStore((s) => s.toast)
  const demo = useStore((s) => s.board?.demo)
  return (
    <>
      {demo && <p className="demo">연습 모드 — 실제 방송이 아닙니다.</p>}
      <Popups alone />
      {toast && (
        <p className="popup-said" role="status">
          {toast}
        </p>
      )}
      <Ask />
    </>
  )
}

export function App() {
  const board = useStore((s) => s.board)
  const online = useStore((s) => s.online)
  const journal = useStore((s) => s.journal)
  const toast = useStore((s) => s.toast)
  const ended = useStore((s) => s.ended)
  const me = useStore((s) => s.me)
  const needPin = useStore((s) => s.needPin)
  /** 휴대폰처럼 좁은 화면에서는 판정, 예배 버튼, 경고만 먼저 보인다 */
  const [more, setMore] = useState(() => !matchMedia('(max-width: 700px)').matches)
  const [tab, setTab] = useState('broadcast')
  /** 줄에서 [방송 준비]를 누른 횟수. 늘어나면 설교 제목 칸으로 간다 */
  const [fill, setFill] = useState(0)
  const go = async (to: string) => {
    if (to !== tab && !(await leave())) return
    setFill(0)
    setTab(to)
  }
  const toPrepare = async () => {
    if (tab !== 'broadcast' && !(await leave())) return
    setFill(fill + 1)
    setTab('broadcast')
    setMore(true)
  }
  const demo = board?.demo
  useEffect(() => {
    if (demo === false) {
      forgetDemo()
      forgetTable(true)
      forgetService(true)
      forgetEdits('true ')
    }
  }, [demo])
  // 휴대폰에서 나가면, 다음에 들어온 사람의 저장에 앞사람이 적던 값이 섞이지 않게 버린다
  useEffect(() => {
    if (!needPin) return
    for (const d of [true, false]) {
      forgetService(d)
      forgetTable(d)
    }
    forgetEdits('')
  }, [needPin])
  const modules = board?.modules ?? []
  const picked = modules.find((m) => m.info.id === tab)
  /** 설정은 관리자만 바꾼다. 방송실 PC 는 잠겨 있어도 여는 칸이 보이게 둔다 */
  const settings = !me?.support && (me?.local || me?.role === 'admin')
  if (ended)
    return (
      <main>
        <p className="card">
          원격 지원이 끝났거나 링크가 맞지 않습니다. 교회에서 새 링크를 받아 주세요.
        </p>
      </main>
    )
  if (needPin && online) return <Login />
  if (me?.outside) return <OutsideScreen />
  const logout = async () => {
    if (!(await leave())) return
    if (await ask('이 기기에서 나갈까요? 다시 들어올 때 PIN을 넣어야 합니다.'))
      await api.logout().catch((e: Error) => say(e.message))
  }
  return (
    <>
      <header>
        <strong>이음길</strong>
        <span className="dim">방송실 통합 관제</span>
        <Recording />
        <Clock />
      </header>
      {!online && (
        <p className="alert a-bad" role="alert">
          이음길 본체와 연결이 끊겼습니다. 다시 연결하는 중입니다.
        </p>
      )}
      <div className="bars">
        {board?.demo && (
          <p className="demo" role="status">
            <b>연습 모드 — 실제 방송이 아닙니다.</b> OBS와 유튜브로 아무것도 나가지 않습니다.
            {(me?.local || me?.role === 'admin') && !me.support && (
              <button onClick={() => void setDemo(false, me?.local)}>연습 끝내기</button>
            )}
          </p>
        )}
        <SupportBar />
      </div>
      {board && (
        // 연습과 실제가 바뀌면 화면에 남아 있던 값(적던 글, 읽어 둔 설정)을 버린다
        <main key={String(board.demo)}>
          <Hero overall={board.overall} modules={modules} brief={!more} />
          <Flow {...{ modules, fill: toPrepare }} />
          {/* 예배 버튼 아래에 두어, 카드가 떠도 누르려던 버튼의 자리가 밀리지 않게 한다 */}
          <Band />
          <SupportCards />
          <button
            className="more"
            aria-expanded={more}
            onClick={async () => (!more || (await leave())) && setMore(!more)}
          >
            {more ? '간단히 보기' : '자세히 보기'}
          </button>
          {more && (
            <>
              <nav className="tiles" aria-label="프로그램과 장비">
                {modules.map((m) => (
                  <Tile
                    key={m.info.id}
                    m={m}
                    open={m.info.id === tab}
                    onOpen={() => void go(m.info.id)}
                  />
                ))}
              </nav>
              <div className="tabs">
                <button
                  aria-pressed={!!picked}
                  onClick={() => void go(picked?.info.id ?? 'broadcast')}
                >
                  자세히
                </button>
                <button aria-pressed={tab === JOURNAL} onClick={() => void go(JOURNAL)}>
                  기록
                </button>
                {settings && (
                  <button aria-pressed={tab === SETTINGS} onClick={() => void go(SETTINGS)}>
                    설정
                  </button>
                )}
                <button aria-pressed={tab === GUIDE} onClick={() => void go(GUIDE)}>
                  도움말
                </button>
              </div>
              {/* 전용 화면이 필요한 모듈만 따로 두고, 나머지는 공통 화면으로 본다 */}
              {picked?.info.id === 'broadcast' && <Broadcast m={picked} fill={fill} />}
              {picked?.info.id === 'automation' && <Automation m={picked} modules={modules} />}
              {picked && !['broadcast', 'automation'].includes(picked.info.id) && (
                <ModulePanel key={picked.info.id} m={picked} />
              )}
              {tab === SETTINGS && settings && <Settings again={toPrepare} />}
              {tab === GUIDE && <Guide />}
              {tab === JOURNAL && (
                <Journal
                  recent={journal}
                  names={
                    new Map([
                      ['support', SUPPORT_NAME],
                      ['access', '접속'],
                      ['record', '로그 수집'],
                      // v0.10.0까지 남긴 기록
                      ['sorigil', '점검 · 소리길'],
                      ...modules.map(({ info }) => [info.id, info.name] as const),
                    ])
                  }
                />
              )}
            </>
          )}
        </main>
      )}
      <footer>
        {me && !me.local && !me.support && (
          <p>
            {me.name} ({ROLES[me.role]}) <button onClick={() => void logout()}>나가기</button>
          </p>
        )}
        개발자 KIM YEONGDO · 이음길 {board && `v${board.version}`}
        {board?.newVersion && ` · 새 버전이 있습니다: ${board.newVersion} (설정 → 업데이트)`}
      </footer>
      <Popups band={!more} />
      <Unsaved />
      <Ask />
      <Why />
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  )
}
