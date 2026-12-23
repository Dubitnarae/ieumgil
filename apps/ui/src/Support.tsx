// 원격 지원: 설정의 요청 칸, 지원 중 띠, 지원 쪽이 보낸 글과 제안 카드, 지원 쪽이 쓰는 칸
import { useState } from 'react'
import { encode } from 'uqr'
import type { SupportItem } from '../../../packages/shared/api.ts'
import { clock, Modal } from './parts.tsx'
import { api, ask, settle, toast, useStore } from './store.ts'

const fail = (e: Error) => toast(e.message)
const SHOWN = 5
const STATES: Record<NonNullable<SupportItem['suggestion']>['state'], string> = {
  open: '답을 기다림',
  running: '실행하는 중',
  done: '실행함',
  failed: '실행하지 못함',
  refused: '거절함',
  closed: '시간이 지나 닫힘',
}

const stop = async () => {
  if (await ask('원격 지원을 끝냅니다. 보낸 링크는 더 쓸 수 없습니다.'))
    await api.stopSupport().catch(fail)
}

/** 지원 중에는 모든 화면에 늘 보인다 */
export function SupportBar() {
  const on = useStore((s) => !!s.support)
  const me = useStore((s) => s.me)
  if (!on || !me) return null
  if (me.support)
    return (
      <p className="helping" role="status">
        <b>원격 지원으로 보는 중</b> 버튼을 누르면 실행되지 않고 교회 화면에 제안으로 뜹니다.
        {!me.support.names && ' 이름과 그림은 가려져 있습니다.'}
      </p>
    )
  return (
    <p className="helping" role="status">
      <b>원격 지원 중</b> 개발자가 인터넷으로 이 화면을 볼 수 있습니다.
      {me.role !== 'viewer' && <button onClick={() => void stop()}>끝내기</button>}
    </p>
  )
}

function Card({ item, mine }: { item: SupportItem; mine: boolean }) {
  const { id, at, text, suggestion: g } = item
  const confirm = useStore(
    (s) =>
      g?.state === 'open' &&
      s.board?.modules
        .find((m) => m.info.id === g.module)
        ?.status.actions.find((a) => a.id === g.action)?.confirm,
  )
  const answer = (yes: boolean) => void settle((confirmed) => api.answerSupport(id, yes, confirmed))
  return (
    <li>
      <p>
        {g ? (
          <>
            원격 지원이 <b>[{g.label}]</b>을(를) 제안했습니다 — {text}
          </>
        ) : (
          text
        )}{' '}
        <small>{clock(at)}</small>
      </p>
      {g?.values.map((v) => (
        <p key={v.label}>
          {v.label}: <b>{v.value}</b>
        </p>
      ))}
      {confirm && <p className="notes">{confirm}</p>}
      {g && (g.state !== 'open' || mine) && (
        <small>
          {STATES[g.state]}
          {g.result && `: ${g.result}`}
        </small>
      )}
      {g?.state === 'open' && !mine && (
        <div className="actions">
          {/* 앞의 버튼을 두 번 누른 것의 두 번째는 받지 않는다 */}
          <button className="primary" onClick={(e) => e.detail < 2 && answer(true)}>
            실행
          </button>
          <button onClick={(e) => e.detail < 2 && answer(false)}>거절</button>
        </div>
      )}
    </li>
  )
}

/** 지원 쪽이 보낸 글과 제안. 답을 기다리는 제안을 온 차례대로 맨 위에 두어, 새 글이 와도 [실행]의 자리가 밀리지 않게 한다 */
export function SupportCards() {
  const support = useStore((s) => s.support)
  const me = useStore((s) => s.me)
  const mine = !!me?.support
  if (!support || !me || (!mine && !support.items.length)) return null
  const open = (i: SupportItem) => i.suggestion?.state === 'open'
  const rest = support.items.filter((i) => !open(i)).toReversed()
  const list = [...support.items.filter(open), ...rest.slice(0, SHOWN)]
  return (
    <section className="card" aria-live="polite">
      <h2>원격 지원</h2>
      {mine && support.problem && <p>교회에서 적은 문제: {support.problem}</p>}
      <ul className="support">
        {list.map((i) => (
          <Card key={i.id} item={i} mine={mine || me.role === 'viewer'} />
        ))}
      </ul>
      {mine && <Say />}
    </section>
  )
}

/** 지원 쪽에서 교회 화면으로 글을 보낸다 */
function Say() {
  const [text, setText] = useState('')
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault()
        void api.say(text).then(() => setText(''), fail)
      }}
    >
      <label>
        <span>교회 화면에 보일 글</span>
        <input value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="actions">
        <button className="primary" disabled={!text.trim()}>
          보내기
        </button>
      </div>
    </form>
  )
}

/** 지원 쪽에서 버튼을 눌렀을 때 이유를 적는 창 */
export function Why() {
  const why = useStore((s) => s.why)
  return why && <Reason why={why} />
}
/** 창이 닫히면 함께 사라져, 적다 만 이유가 다음 제안에 남지 않는다 */
function Reason({ why }: { why: { label: string; answer: (reason: string) => void } }) {
  const [text, setText] = useState('')
  const done = why.answer
  return (
    <Modal label="제안" about={why} cancel={() => done('')}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          done(text.trim())
        }}
      >
        <label>
          <span id="dialog-text">
            [{why.label}]을(를) 제안하는 이유. 교회 화면에 그대로 보입니다.
          </span>
          <input
            data-first
            value={text}
            maxLength={1000}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="actions">
          <button className="primary" disabled={!text.trim()}>
            제안 보내기
          </button>
          <button type="button" onClick={() => done('')}>
            취소
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Qr({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 2 })
  const path = data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : '')))
    .join('')
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="링크의 QR 코드">
      <path d={path} />
    </svg>
  )
}

/** 설정의 「원격 지원」 칸. 교회에서 개발자를 부를 때 쓴다 */
export function Support() {
  const local = useStore((s) => s.me?.local)
  const support = useStore((s) => s.support)
  const [problem, setProblem] = useState('')
  const [names, setNames] = useState(false)
  if (!local) return null
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      toast('링크를 복사했습니다. 카카오톡에 붙여 넣어 보내 주세요.')
    } catch (e) {
      fail(e as Error)
    }
  }
  return (
    <section className="card">
      <h2>원격 지원</h2>
      {!support && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            void api.startSupport(problem, names).then(() => setProblem(''), fail)
          }}
        >
          <p>
            개발자에게 이 화면을 인터넷으로 보여 줍니다. 개발자는 보기와 제안만 할 수 있고, 여기서{' '}
            <b>[실행]</b>을 눌러야 실행됩니다. 1시간이 지나면 저절로 끝납니다.
          </p>
          <label>
            <span>어떤 문제인가요?</span>
            <input
              required
              value={problem}
              maxLength={300}
              placeholder="예: 유튜브에 방송이 안 나와요"
              onChange={(e) => setProblem(e.target.value)}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />
            <span>방송 제목, 사람·채널 이름, 화면 그림도 보내기</span>
          </label>
          <small>
            방송 상태, 점검 결과, 최근 기록이 Cloudflare를 거쳐 개발자에게 가고, 개발자가 함께 쓰는
            AI(Claude)도 읽습니다. 비밀번호, 스트림 키, 로그인 정보는 보내지 않습니다. 직접 적은 글
            속의 이름은 다 가려지지 않을 수 있습니다.
          </small>
          <div className="actions">
            <button className="primary" disabled={!problem.trim()}>
              원격 지원 요청
            </button>
          </div>
        </form>
      )}
      {support?.stage === 'starting' && <p role="status">링크를 만드는 중입니다(최대 45초).</p>}
      {support?.stage === 'retrying' && (
        <p role="status">연결이 잘 안 되어 다시 시도하는 중입니다. 그대로 기다려 주세요.</p>
      )}
      {support?.stage === 'on' && (
        <>
          <p>
            아래 링크를 <b>개발자에게만</b> 보내 주세요. 링크가 있으면 누구나 볼 수 있습니다.
          </p>
          <div className="actions">
            <button className="primary" onClick={() => void copy(support.url)}>
              링크 복사
            </button>
          </div>
          <small>이 PC에 카카오톡이 없으면 휴대폰으로 QR 코드를 찍어 공유하세요.</small>
          <Qr text={support.url} />
          <p role="status">
            {support.watching
              ? `개발자 화면 ${support.watching}개가 보고 있습니다`
              : '아직 들어온 화면이 없습니다'}{' '}
            · {clock(support.until).slice(0, 5)}까지
          </p>
        </>
      )}
      {support && (
        <div className="actions">
          <button onClick={() => void stop()}>끝내기</button>
        </div>
      )}
    </section>
  )
}
