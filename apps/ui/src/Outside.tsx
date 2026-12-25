// 교회 밖에서 보기: 설정의 칸과, 밖에서 링크로 들어온 사람이 보는 화면.
import { useRef, useState } from 'react'
import type { AccessView, OutsideView } from '../../../packages/shared/api.ts'
import { useAccess } from './Access.tsx'
import { clock, copy, Metrics, onDay, Openness, Qr, usePoll, when } from './parts.tsx'
import { api, ask, toast, useStore } from './store.ts'

const LOAD_MS = 5000
const fail = (e: Error) => toast(e.message)

/** 설정의 「교회 밖에서 보기」 칸. 방송실 PC 의 관리자만 */
export function OutsideDoor() {
  const [view, setView] = useAccess()
  const local = useStore((s) => s.me?.local)
  const demo = useStore((s) => s.board?.demo)
  if (!local || !view) return null
  const ready = view.pins.includes('viewer')
  const { on } = view.outside
  const turn = async () => {
    if (on && !(await ask('교회 밖에서 보기를 끌까요? 보낸 링크는 더 쓸 수 없습니다.'))) return
    await api.setOutside(!on).then(setView, fail)
  }
  return (
    <section className="card">
      <h2>교회 밖에서 보기</h2>
      <p>
        밖에서 휴대폰으로 방송이 나가는지 봅니다. 상태와 경고, 방송 제목, 시청자 수, 방송 중인
        화면의 작은 그림이 보이고, 버튼은 없습니다.
      </p>
      {demo ? (
        <p className="empty">연습 모드에서는 닫혀 있습니다. 연습을 끝내면 새 주소로 열립니다.</p>
      ) : (
        <div className="form">
          <div className="actions">
            <button
              className={on ? undefined : 'primary'}
              disabled={!on && !ready}
              onClick={() => void turn()}
            >
              {on ? '교회 밖에서 보기 끄기' : '교회 밖에서 보기 켜기'}
            </button>
          </div>
          {!ready && <p className="alert">먼저 위에서 보기 PIN을 6자리 이상으로 정해 주세요.</p>}
          {on && <Link {...view.outside} />}
          <small>
            켜 두면 이음길을 켤 때마다 주소가 바뀌고, 새 주소는 텔레그램으로 보냅니다. 링크를 열고
            이름과 보기 PIN을 넣어야 보입니다. 화면은 Cloudflare를 거쳐 갑니다.
          </small>
        </div>
      )}
    </section>
  )
}

function Link({ url, problem }: AccessView['outside']) {
  const field = useRef<HTMLInputElement>(null)
  if (problem)
    return (
      <p className="alert" role="alert">
        {problem}
      </p>
    )
  if (!url) return <p role="status">주소를 여는 중입니다. 1분쯤 걸릴 수 있습니다.</p>
  return (
    <>
      <label>
        <span>지금 링크</span>
        <input ref={field} readOnly value={url} />
      </label>
      <div className="actions">
        <button
          onClick={() =>
            void copy(field.current, '링크를 복사했습니다. 볼 사람에게만 보내 주세요.')
          }
        >
          링크 복사
        </button>
      </div>
      <Qr text={url} />
    </>
  )
}

/** 밖에서 들어온 사람의 화면. 받은 것만 보이고 누를 것은 [나가기]뿐이다 */
export function OutsideScreen() {
  const [view, setView] = useState<OutsideView | null>(null)
  const online = useStore((s) => s.online)
  const me = useStore((s) => s.me)
  usePoll(() => void api.outside().then(setView, () => {}), LOAD_MS)
  return (
    <>
      <header>
        <strong>이음길</strong>
        <span className="dim">교회 밖에서 보기</span>
      </header>
      {!online && (
        <p className="alert a-bad" role="alert">
          교회 이음길과 연결이 끊겼습니다. 1분 넘게 이어지지 않으면 새로 받은 링크를 열어 주세요.
        </p>
      )}
      {!view ? (
        <p className="empty">읽는 중입니다.</p>
      ) : (
        <main>
          <section className={`hero st-${view.overall.level}`}>
            <div className="hero-main" aria-live="polite">
              <div>
                <h1>{view.headline}</h1>
                <p>{view.overall.title}</p>
              </div>
            </div>
          </section>
          {view.alerts.map((a) => (
            <p key={`${a.at} ${a.text}`} className={`alert a-${a.level}`}>
              {a.text} <small>{when(a.at)}부터</small>
            </p>
          ))}
          <section className="card">
            <h2>{view.title || `${view.service} (아직 준비하지 않음)`}</h2>
            <p>
              {onDay(view.day)} {view.start} <Openness name={view.privacy} />
            </p>
            {view.picture && (
              <img className="shot" src={view.picture} alt="지금 송출 화면의 작은 미리보기" />
            )}
            <Metrics list={view.metrics} />
          </section>
          <p className="dim">{clock(view.at)}의 상태입니다. 5초마다 새로 읽습니다.</p>
        </main>
      )}
      <footer>
        <p>
          {me?.name} <button onClick={() => void api.logout().catch(() => {})}>나가기</button>
        </p>
        개발자 KIM YEONGDO
      </footer>
    </>
  )
}
