// 휴대폰이 처음 들어올 때의 화면과, 설정의 「휴대폰·태블릿」·「설정 잠금」 칸.
// PIN 은 서버가 검사하고 저장한다. 화면으로는 정해 두었는지만 온다.
import { useState, type ReactNode } from 'react'
import type { AccessView } from '../../../packages/shared/api.ts'
import { ROLES, type Role } from '../../../packages/shared/module.ts'
import { Qr, usePoll, when } from './parts.tsx'
import { api, ask, leave, login, OUTSIDE, toast, useStore } from './store.ts'

const LOAD_MS = 2000
const PIN_MAX = 12
const CAN: Record<Role, string> = {
  admin: '버튼과 설정. 비밀번호, 유튜브 로그인, PIN은 방송실 PC에서만 바꿉니다. 숫자 6자리 이상',
  volunteer: '예배 버튼, 시간표 승인, 썸네일. 숫자 4자리 이상',
  viewer: '상태와 기록 보기만. 숫자 4자리 이상(교회 밖에서 보기를 쓰면 6자리)',
}
const fail = (e: Error) => toast(e.message)

const PinInput = (p: { value: string; onChange: (pin: string) => void }) => (
  <input
    type="password"
    inputMode="numeric"
    autoComplete="off"
    maxLength={PIN_MAX}
    value={p.value}
    onChange={(e) => p.onChange(e.target.value)}
  />
)

/** PIN 을 적어 보내는 칸. 안 되면 까닭을 그 자리에 보인다 */
function Enter(p: {
  title: string
  label: string
  button: string
  send: (pin: string) => Promise<unknown>
  children?: ReactNode
}) {
  const [pin, setPin] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <section className="card">
      <h2>{p.title}</h2>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setProblem('')
          await p.send(pin).catch((error: Error) => setProblem(error.message))
          setPin('')
          setBusy(false)
        }}
      >
        {p.children}
        <label>
          <span>{p.label}</span>
          <PinInput value={pin} onChange={setPin} />
        </label>
        {problem && (
          <p className="wrong" role="alert">
            {problem}
          </p>
        )}
        <div className="actions">
          <button className="primary" disabled={busy || !pin}>
            {p.button}
          </button>
        </div>
      </form>
    </section>
  )
}

/** 휴대폰·태블릿이 처음 들어올 때 */
export function Login() {
  const away = location.hash.startsWith(OUTSIDE)
  const [name, setName] = useState(localStorage.getItem('name') ?? '')
  return (
    <main className="login">
      <Enter
        title="이음길 들어가기"
        label={away ? '보기 PIN' : 'PIN'}
        button="들어가기"
        send={(pin) => login(name, pin)}
      >
        <label>
          <span>이름</span>
          <input
            required
            maxLength={20}
            value={name}
            placeholder={away ? '예: 홍길동' : '예: 앞자리 태블릿'}
            onChange={(e) => setName(e.target.value)}
          />
          <small>{away ? '누가 들어왔는지' : '누가 눌렀는지'} 기록에 남습니다.</small>
        </label>
      </Enter>
    </main>
  )
}

/** 잠긴 방송실 PC 의 설정 탭 */
export const Unlock = () => (
  <Enter
    title="설정이 잠겨 있습니다"
    label="관리자 PIN"
    button="설정 열기"
    send={(pin) => api.unlock(pin)}
  >
    <p>예배 버튼과 시간표 승인은 잠겨 있어도 그대로 쓸 수 있습니다.</p>
  </Enter>
)

export function useAccess() {
  const [view, setView] = useState<AccessView | null>(null)
  usePoll(() => void api.access().then(setView, () => {}), LOAD_MS)
  return [view, setView] as const
}

function Pin({ role, set, done }: { role: Role; set: boolean; done: (v: AccessView) => void }) {
  const [pin, setPin] = useState('')
  const save = (value: string) =>
    api.savePin(role, value).then((v) => {
      done(v)
      setPin('')
      toast(`${ROLES[role]} PIN을 ${value ? '저장했습니다' : '지웠습니다'}.`)
    }, fail)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void save(pin)
      }}
    >
      <label>
        <span>
          {ROLES[role]} PIN{set && ' · 정해 둠'}
        </span>
        <PinInput value={pin} onChange={setPin} />
        <small>{CAN[role]}</small>
      </label>
      <div className="actions">
        <button disabled={!pin}>저장</button>
        {set && (
          <button
            type="button"
            onClick={async () => {
              const text = `${ROLES[role]} PIN을 지울까요? 그 역할로 들어온 기기는 바로 끊깁니다.`
              if (await ask(text)) await save('')
            }}
          >
            지우기
          </button>
        )}
      </div>
    </form>
  )
}

export function Phones() {
  const [view, setView] = useAccess()
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const local = useStore((s) => s.me?.local)
  const demo = useStore((s) => s.board?.demo)
  /** 설정을 잠가 둔 방송실 PC 의 봉사자에게는 휴대폰을 붙일 주소만 보인다 */
  const admin = useStore((s) => s.me?.role === 'admin')
  if (!view) return null
  const { on, urls, pins, devices, problem } = view
  if (!admin && !on && !problem) return null
  const url = urls.find((u) => u === picked) ?? urls[0]
  const turn = async () => {
    if (on && !(await ask('휴대폰 접속을 끄면 들어온 기기가 모두 끊깁니다. 끌까요?'))) return
    setBusy(true)
    await api.setDoor(!on).then(setView, fail)
    setBusy(false)
  }
  return (
    <section className="card">
      <h2>휴대폰·태블릿</h2>
      {!local && <p className="empty">PIN과 켜기·끄기는 방송실 PC에서만 바꿀 수 있습니다.</p>}
      {local && admin && demo && (
        <p className="empty">연습 모드에서는 PIN과 켜기·끄기를 바꿀 수 없습니다.</p>
      )}
      {local && admin && !demo && (
        <div className="form">
          <p>
            같은 Wi-Fi에 있는 휴대폰과 태블릿에서 이음길을 봅니다. 쓸 역할의 PIN을 정하고 켜 주세요.
            PIN을 바꾸면 그 역할로 들어온 기기는 다시 넣어야 합니다.
          </p>
          {(Object.keys(ROLES) as Role[]).map((r) => (
            <Pin key={r} role={r} set={pins.includes(r)} done={setView} />
          ))}
          <div className="actions">
            <button
              className={on ? undefined : 'primary'}
              disabled={busy || (!on && !pins.length)}
              onClick={() => void turn()}
            >
              {on ? '휴대폰 접속 끄기' : '휴대폰 접속 켜기'}
            </button>
          </div>
        </div>
      )}
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      {on && !url && (
        <p className="alert">이 PC가 공유기에 연결되어 있지 않아 접속할 주소가 없습니다.</p>
      )}
      {on && url && (
        <>
          <p>
            휴대폰 카메라로 QR 코드를 비추거나 주소를 적어 주세요: <b>{url}</b>
          </p>
          <Qr text={url} />
          {urls.length > 1 && (
            <div className="actions">
              {urls.map((u) => (
                <button key={u} aria-pressed={u === url} onClick={() => setPicked(u)}>
                  {new URL(u).hostname}
                </button>
              ))}
              <small>안 열리면 다른 주소로 해 봅니다.</small>
            </div>
          )}
          <small>
            처음 켤 때 Windows가 네트워크 접속을 묻는 창을 띄우면 허용해 주세요. 그 창을 취소했으면
            Windows 보안 → 방화벽 및 네트워크 보호 → 방화벽에서 앱 허용에서 이음길을 체크해 주세요.
            손님용 Wi-Fi에서는 열리지 않을 수 있습니다.
          </small>
        </>
      )}
      {devices.length > 0 && (
        <ul className="devices" aria-label="들어온 기기">
          {devices.map((d) => (
            <li key={d.id}>
              <span>
                <b>{d.name}</b> · {ROLES[d.role]}{' '}
                <small>
                  {d.online ? '보고 있음' : '화면을 닫음'} · {when(d.at)}에 들어옴 · {d.ip}
                </small>
              </span>
              <button onClick={() => void api.kick(d.id).catch(fail)}>내보내기</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function Lock() {
  const [view, setView] = useAccess()
  const local = useStore((s) => s.me?.local)
  const demo = useStore((s) => s.board?.demo)
  if (!local || !view) return null
  const ready = view.pins.includes('admin')
  // 잠그면 설정 화면과 함께 적던 칸이 사라진다
  const lock = async (on: boolean) => {
    if (!on || (await leave('잠그기'))) await api.setLock(on).then(setView, fail)
  }
  const lockNow = async () => {
    if (await leave('잠그기')) await api.lockNow().catch(fail)
  }
  return (
    <section className="card">
      <h2>설정 잠금</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={view.lock}
          disabled={demo || !ready}
          onChange={(e) => void lock(e.target.checked)}
        />
        <span>방송실 PC의 설정을 관리자 PIN으로 잠그기</span>
      </label>
      <p className="dim">
        {ready
          ? '켜면 바로 잠깁니다. 예배 버튼은 그대로 쓰고, 설정과 시간표 고치기만 관리자 PIN을 넣어야 됩니다. 관리자가 10분 동안 아무것도 저장하지 않으면 다시 잠깁니다.'
          : '먼저 위에서 관리자 PIN을 정해 주세요.'}
      </p>
      {view.lock && (
        <div className="actions">
          <button onClick={() => void lockNow()}>지금 잠그기</button>
        </div>
      )}
    </section>
  )
}
