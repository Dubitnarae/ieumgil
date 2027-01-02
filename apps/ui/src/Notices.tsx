// 설정의 「알림」(텔레그램), 「로그 수집」, 「PC를 켤 때」 칸. 토큰은 화면으로 오지 않고, 바꿀 때만 새로 적는다.
import { useEffect, useState } from 'react'
import type { TelegramView } from '../../../packages/shared/api.ts'
import { useUnsaved } from './parts.tsx'
import { api, ask, toast, useStore } from './store.ts'

const fail = (e: Error) => toast(e.message)
const useMine = () => useStore((s) => !!s.me?.local && s.me.role === 'admin')

export function Telegram() {
  const mine = useMine()
  const demo = useStore((s) => s.board?.demo)
  const [view, setView] = useState<TelegramView | null>(null)
  const [token, setToken] = useState('')
  const [chat, setChat] = useState('')
  useEffect(() => {
    api.telegram().then(setView, fail)
  }, [])
  const drop = () => {
    setToken('')
    setChat('')
  }
  const save = async (t: string, c: string, done: string) => {
    try {
      setView(await api.saveTelegram(t, c))
      drop()
      toast(done)
      return true
    } catch (e) {
      fail(e as Error)
      return false
    }
  }
  const put = () => save(token, chat, '저장했습니다. [시험 메시지]를 눌러 확인해 주세요.')
  useUnsaved('telegram', token || chat ? { name: '텔레그램', save: put, drop } : null)
  if (!mine || !view) return null
  const test = async () => {
    await api.testTelegram().then(toast, fail)
    await api.telegram().then(setView, fail)
  }
  return (
    <section className="card">
      <h2>알림 (텔레그램)</h2>
      <p>
        위험 경고와 풀림, 방송 시작과 종료, 시간표를 놓친 것을 보냅니다. 보내기만 하고 텔레그램에서
        온 명령은 받지 않습니다.
      </p>
      {demo ? (
        <p className="empty">연습 모드에서는 보내지 않습니다.</p>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            void put()
          }}
        >
          {view.problem && <p className="wrong">{view.problem}</p>}
          <label>
            <span>봇 토큰{view.set && ' · 넣어 둠'}</span>
            <input
              type="password"
              required
              autoComplete="off"
              value={token}
              placeholder={view.set ? '넣어 둠 — 바꿀 때만 적기' : '토큰 붙여 넣기'}
              onChange={(e) => setToken(e.target.value)}
            />
            <small>
              텔레그램의 @BotFather에서 이음길만 쓸 새 봇을 만들어 받은 토큰입니다. 명령을 받는 다른
              프로그램의 봇은 넣지 마세요.
            </small>
          </label>
          <label>
            <span>채팅 ID</span>
            <input
              required
              maxLength={21}
              autoComplete="off"
              spellCheck={false}
              value={chat}
              placeholder={view.set ? '넣어 둠 — 바꿀 때만 적기' : ''}
              onChange={(e) => setChat(e.target.value)}
            />
            <small>
              받을 사람이나 단체방의 번호입니다. 바꿀 때는 토큰과 함께 다시 적습니다. 먼저 새 봇과의
              대화에서 [시작]을 눌러 주세요.
            </small>
          </label>
          <div className="actions">
            <button className="primary" disabled={!token || !chat}>
              저장
            </button>
            {view.set && (
              <>
                <button type="button" onClick={() => void test()}>
                  시험 메시지
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (await ask('텔레그램으로 보내지 않게 토큰과 채팅 ID를 지울까요?'))
                      await save('', '', '지웠습니다.')
                  }}
                >
                  지우기
                </button>
              </>
            )}
          </div>
          {view.set && (
            <label className="check">
              <input
                type="checkbox"
                checked={view.summary}
                onChange={(e) => void api.setSummary(e.target.checked).then(setView, fail)}
              />
              <span>방송이 끝나면 예배 요약도 보내기</span>
            </label>
          )}
        </form>
      )}
    </section>
  )
}

/** 머리말에 늘 보이는 것: 프로그램마다 상세 기록을 적고 있는지 */
export function Recording() {
  const list = useStore((s) => s.board?.record)
  if (!list) return null
  return (
    <span className="rec">
      로그 수집{' '}
      {list.map((r) => (
        <span key={r.id} className={r.ok ? 'on' : ''}>
          {r.name} {r.value}
        </span>
      ))}
    </span>
  )
}

export function Collect() {
  const demo = useStore((s) => s.board?.demo)
  const on = useStore((s) => s.board?.record[0]?.value !== '꺼짐')
  /** 누른 것이 반영되기까지 몇 초 걸린다. 그동안 체크가 되돌아가 보이지 않게 */
  const [want, setWant] = useState<boolean | null>(null)
  useEffect(() => {
    if (want === null) return
    if (want === on) return setWant(null)
    const timer = setTimeout(() => setWant(null), 10_000)
    return () => clearTimeout(timer)
  }, [want, on])
  const change = (next: boolean) => {
    setWant(next)
    api.setRecord(next).catch((e: Error) => {
      setWant(null)
      fail(e)
    })
  }
  return (
    <section className="card">
      <h2>로그 수집</h2>
      <p>
        예배 때의 상태를 나중에 그대로 되살려 볼 수 있게, 화면의 값과 장비의 값, 누른 버튼을 이 PC에
        모두 적습니다. 비밀번호, PIN, 스트림 키는 적지 않습니다. 90일이 지나면 지웁니다.
      </p>
      {demo ? (
        <p className="empty">연습 모드에서는 바꿀 수 없습니다.</p>
      ) : (
        <label className="check">
          <input
            type="checkbox"
            checked={want ?? on}
            disabled={want !== null}
            onChange={(e) => change(e.target.checked)}
          />
          <span>{want === null ? '로그 수집 켜기' : '바꾸는 중입니다.'}</span>
        </label>
      )}
      <p className="dim">
        이음길, 소리지기, 빛길이 함께 바뀌고 몇 초 걸립니다. 방송 중에 바꿔도 되고, 꺼도 이미 모은
        기록은 남습니다.
      </p>
    </section>
  )
}

export function AutoStart() {
  const mine = useMine()
  /** null 이면 설치한 앱이 아니다 */
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    api.autoStart().then(setOn, fail)
  }, [])
  if (!mine || on === null) return null
  return (
    <section className="card">
      <h2>PC를 켤 때</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => void api.setAutoStart(e.target.checked).then(setOn, fail)}
        />
        <span>이음길도 함께 켜기</span>
      </label>
      <p className="dim">이음길이 꺼져 있으면 시간표가 돌지 않고 경고도 오지 않습니다.</p>
    </section>
  )
}
