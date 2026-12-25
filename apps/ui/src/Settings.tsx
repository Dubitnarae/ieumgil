// 설정 화면. 검사와 저장은 서버(api.saveObs)가 하고, 여기서는 값을 모아 보내기만 한다.
// 비밀번호는 화면으로 오지 않는다. 넣어 두었는지만 알고, 바꿀 때만 새로 적는다.
import { useEffect, useState } from 'react'
import {
  findRef,
  type ObsChoices,
  type ObsInput,
  type ObsRef,
  type ObsSettings,
  type SettingsView,
} from '../../../packages/shared/api.ts'
import { Demo, Update } from './About.tsx'
import { Lock, Phones, Unlock } from './Access.tsx'
import { AutoStart, Telegram } from './Notices.tsx'
import { useUnsaved } from './parts.tsx'
import { Services } from './Services.tsx'
import { api, ask, toast, useStore } from './store.ts'
import { Subtitle } from './Subtitle.tsx'
import { Support } from './Support.tsx'
import { Youtube } from './Youtube.tsx'

const CHOICES_MS = 5000
const key = (r: ObsRef) => r.uuid || r.name

/** OBS 목록에서 고르기. 저장한 것이 목록에 없으면(지웠거나 다른 OBS) 그대로 보여 준다 */
function Pick(p: {
  label: string
  hint: string
  value: ObsRef | null
  list: ObsRef[]
  onChange: (r: ObsRef | null) => void
}) {
  const found = findRef(p.list, p.value)
  const all = p.value && !found ? [...p.list, p.value] : p.list
  const shown = found ?? p.value
  return (
    <label>
      <span>{p.label}</span>
      <select
        value={shown ? key(shown) : ''}
        onChange={(e) => p.onChange(all.find((r) => key(r) === e.target.value) ?? null)}
      >
        <option value="">고르지 않음</option>
        {all.map((r) => (
          <option key={key(r)} value={key(r)}>
            {`${r.name}${r === p.value && !found ? ' (OBS에 없음)' : ''}`}
          </option>
        ))}
      </select>
      <small>{p.hint}</small>
    </label>
  )
}

/** again: 「오늘 방송」의 [다시 준비]로 데려간다 */
export function Settings({ again }: { again: () => void }) {
  const admin = useStore((s) => s.me?.role === 'admin')
  // 방송실 PC 의 설정을 잠가 둠. 도움을 청하고 연습하는 것은 누구나 한다
  if (!admin)
    return (
      <>
        <Unlock />
        <Phones />
        <Support />
        <Demo />
      </>
    )
  return (
    <>
      <Obs />
      <Youtube />
      <Services again={again} />
      <Subtitle />
      <Telegram />
      <AutoStart />
      <Phones />
      <Lock />
      <Support />
      <Demo />
      <Update />
    </>
  )
}

function Obs() {
  const [saved, setSaved] = useState<SettingsView | null>(null)
  const [draft, setDraft] = useState<Partial<ObsSettings> | null>(null)
  const [password, setPassword] = useState('')
  const [choices, setChoices] = useState<ObsChoices | null>(null)
  const [why, setWhy] = useState('')
  // 휴대폰은 암호화되지 않은 Wi-Fi 로 붙는다. 서버가 거절하기 전에 비밀번호가 나가지 않게 칸을 두지 않는다
  const local = useStore((s) => s.me?.local === true)
  useEffect(() => {
    api.settings().then(setSaved, (e: Error) => toast(e.message))
  }, [])
  // OBS 와 붙거나 장면을 더하면 목록이 바뀌므로, 이 화면이 열려 있는 동안 다시 읽는다
  useEffect(() => {
    const load = () =>
      api.obsChoices().then(
        (c) => {
          setChoices(c)
          setWhy('')
        },
        (e: Error) => {
          setChoices(null)
          setWhy(e.message)
        },
      )
    void load()
    const timer = setInterval(load, CHOICES_MS)
    return () => clearInterval(timer)
  }, [])
  /** 그사이 다른 기기에서 바꾼 칸을 옛값으로 되돌리지 않게, 지금 값에 고친 칸만 얹는다 */
  const save = async (patch: Partial<ObsInput>) =>
    setSaved(await api.saveObs({ ...(await api.settings()).obs, ...patch }))
  const drop = () => {
    setDraft(null)
    setPassword('')
  }
  const send = () =>
    save({ ...draft, ...(password ? { password } : {}) }).then(
      () => {
        drop()
        toast('저장했습니다.')
        return true
      },
      (e: Error) => {
        toast(e.message)
        return false
      },
    )
  useUnsaved('obs', draft || password ? { name: 'OBS', save: send, drop } : null)
  if (!saved)
    return (
      <section className="card">
        <p className="empty">설정을 읽는 중입니다.</p>
      </section>
    )

  const obs = { ...saved.obs, ...draft }
  const set = (patch: Partial<ObsSettings>) => setDraft({ ...draft, ...patch })
  /** 비밀번호만 지운다. 적던 다른 칸은 저장하지도 버리지도 않는다 */
  const forget = async () => {
    if (!(await ask('넣어 둔 OBS 비밀번호를 지울까요? 다시 넣을 때까지 OBS와 이어지지 않습니다.')))
      return
    await save({ password: '' }).then(
      () => toast('비밀번호를 지웠습니다.'),
      (e: Error) => toast(e.message),
    )
  }
  return (
    <section className="card">
      <h2>OBS</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {local ? (
          <>
            <label>
              <span>OBS 주소</span>
              <input
                value={obs.url}
                spellCheck={false}
                onChange={(e) => set({ url: e.target.value })}
              />
              <small>
                OBS가 이 PC에 있으면 그대로 둡니다. 지우고 저장하면 기본값으로 돌아갑니다.
              </small>
            </label>
            <label>
              <span>비밀번호{saved.obs.passwordSet && ' · 넣어 둠'}</span>
              <input
                type="password"
                autoComplete="off"
                value={password}
                placeholder={
                  saved.obs.passwordSet ? '넣어 둠 — 바꿀 때만 적기' : '비밀번호 붙여 넣기'
                }
                onChange={(e) => setPassword(e.target.value)}
              />
              <small>OBS 메뉴 도구 → WebSocket 서버 설정 → 서버 정보 표시에서 복사합니다.</small>
            </label>
            <label>
              <span>OBS 위치</span>
              <input
                value={obs.exe}
                spellCheck={false}
                onChange={(e) => set({ exe: e.target.value })}
              />
              <small>
                [OBS 켜기]가 이 파일을 실행합니다. 지우고 저장하면 기본값으로 돌아갑니다.
              </small>
            </label>
          </>
        ) : (
          <p className="empty">OBS 주소·비밀번호·위치는 방송실 PC에서만 바꿀 수 있습니다.</p>
        )}
        <fieldset>
          <legend>장면과 소리</legend>
          {choices ? (
            <>
              <Pick
                label="대기 화면"
                hint="예배 전에 띄우는 장면"
                value={obs.waitingScene}
                list={choices.scenes}
                onChange={(r) => set({ waitingScene: r })}
              />
              <Pick
                label="본 화면"
                hint="예배 중에 나가는 장면"
                value={obs.mainScene}
                list={choices.scenes}
                onChange={(r) => set({ mainScene: r })}
              />
              <Pick
                label="소리 입력"
                hint="유튜브로 나가는 소리가 들어오는 입력"
                value={obs.audioInput}
                list={choices.inputs}
                onChange={(r) => set({ audioInput: r })}
              />
            </>
          ) : (
            <p className="empty">{why || 'OBS와 연결된 뒤에 고를 수 있습니다.'}</p>
          )}
        </fieldset>
        <div className="actions">
          <button className="primary" disabled={!draft && !password}>
            저장
          </button>
          {local && saved.obs.passwordSet && (
            <button type="button" onClick={() => void forget()}>
              비밀번호 지우기
            </button>
          )}
        </div>
      </form>
    </section>
  )
}
