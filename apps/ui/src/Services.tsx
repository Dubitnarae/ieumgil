// 설정의 「예배 종류」 칸: 방송을 만들 때 쓰는 이름·시각·재생목록·공개 범위. 검사와 저장은 서버(api.saveService)가 한다.
import { useEffect, useState } from 'react'
import { PRIVACIES, type Privacy, type ServiceSettings } from '../../../packages/shared/api.ts'
import { api, toast, useStore } from './store.ts'

/** 고친 칸만 둔다. 10분 뒤 설정이 다시 잠겨도 적던 글이 남게 화면 밖에 두고, 연습 모드의 것은 따로 둔다 */
const drafts = new Map<boolean, Partial<ServiceSettings>>()
/** 저장했거나 되돌렸거나 연습이 끝났을 때 */
export const forgetService = (demo: boolean) => void drafts.delete(demo)

const DAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일']

export function Services() {
  const admin = useStore((s) => s.me?.role === 'admin')
  return (
    <section className="card">
      <h2>예배 종류</h2>
      {admin ? <Service /> : <p className="empty">예배 종류는 관리자만 보고 바꿀 수 있습니다.</p>}
    </section>
  )
}

function Service() {
  const [saved, setSaved] = useState<ServiceSettings | null>(null)
  const demo = useStore((s) => !!s.board?.demo)
  const [, redraw] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    api.service().then(setSaved, (e: Error) => toast(e.message))
  }, [])
  if (!saved) return <p className="empty">예배 종류를 읽는 중입니다.</p>

  const draft = drafts.get(demo)
  const s = { ...saved, ...draft }
  // 유튜브의 답을 기다리는 동안 고친 다른 칸을 되돌리지 않게, 그때의 값에 더한다
  const set = (patch: Partial<ServiceSettings>) => {
    drafts.set(demo, { ...drafts.get(demo), ...patch })
    redraw((n) => n + 1)
  }
  const forget = () => {
    forgetService(demo)
    redraw((n) => n + 1)
  }
  const save = async () => {
    try {
      // 그사이 다른 기기에서 바꾼 칸을 옛값으로 되돌리지 않게, 지금 값에 고친 칸만 얹는다
      setSaved(await api.saveService({ ...(await api.service()), ...draft }))
      forget()
      toast('저장했습니다.')
    } catch (e) {
      toast((e as Error).message)
    }
  }
  const bring = async () => {
    setBusy(true)
    try {
      const { title, category, description } = await api.lastBroadcast()
      set({ category, description })
      toast(`「${title}」에서 가져왔습니다. 확인하고 [저장]을 눌러 주세요.`)
    } catch (e) {
      toast((e as Error).message)
    }
    setBusy(false)
  }
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <label>
        <span>예배 이름</span>
        <input
          required
          maxLength={50}
          value={s.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <small>방송 제목에 들어갑니다: 설교 제목｜2026.12.27 {s.name}</small>
      </label>
      <div className="row">
        <label>
          <span>요일</span>
          <select value={s.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>
            {DAYS.map((name, n) => (
              <option key={name} value={n}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>시작 시각</span>
          <input
            required
            type="time"
            value={s.start}
            onChange={(e) => set({ start: e.target.value })}
          />
        </label>
        <label>
          <span>끝 시각</span>
          <input
            required
            type="time"
            value={s.end}
            onChange={(e) => set({ end: e.target.value })}
          />
        </label>
      </div>
      <label>
        <span>공개 범위</span>
        <select value={s.privacy} onChange={(e) => set({ privacy: e.target.value as Privacy })}>
          {Object.entries(PRIVACIES).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <small>비공개로 한 번 시험해 보고, 잘 되면 공개로 바꿔 주세요.</small>
      </label>
      <label>
        <span>재생목록 이름</span>
        <input
          required
          maxLength={50}
          value={s.playlist}
          onChange={(e) => set({ playlist: e.target.value })}
        />
        <small>유튜브에 있는 재생목록 이름과 똑같이 적습니다. 새로 만들지는 않습니다.</small>
      </label>
      <label>
        <span>설교자</span>
        <input
          maxLength={40}
          value={s.preacher}
          onChange={(e) => set({ preacher: e.target.value })}
        />
      </label>
      <fieldset>
        <legend>썸네일에 쓰는 글</legend>
        <div className="row">
          <label>
            <span>교회 이름</span>
            <input
              maxLength={30}
              value={s.church}
              onChange={(e) => set({ church: e.target.value })}
            />
          </label>
          <label>
            <span>예배 이름</span>
            <input
              maxLength={30}
              value={s.cardName}
              onChange={(e) => set({ cardName: e.target.value })}
            />
          </label>
          <label>
            <span>설교자 직분</span>
            <input maxLength={20} value={s.role} onChange={(e) => set({ role: e.target.value })} />
          </label>
        </div>
        <small>
          교회 이름은 길면 글자가 작아지니 짧게 적어 주세요(일곱 글자까지는 그대로). 이름표에는
          직분을 작게, 위에 적은 설교자를 크게 씁니다. 같은 말을 두 번 적지 마세요.
        </small>
      </fieldset>
      <fieldset>
        <legend>지난 방송과 같게 하는 것</legend>
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => void bring()}>
            지난 방송에서 가져오기
          </button>
        </div>
        <label>
          <span>카테고리 번호</span>
          <input
            inputMode="numeric"
            maxLength={3}
            value={s.category}
            onChange={(e) => set({ category: e.target.value })}
          />
          <small>비워 두면 유튜브가 정합니다.</small>
        </label>
        <label>
          <span>설명</span>
          <textarea
            rows={6}
            value={s.description}
            onChange={(e) => set({ description: e.target.value })}
          />
          <small>지난 설명을 그대로 가져옵니다. 설교마다 바뀌는 부분은 지우고 저장해 주세요.</small>
        </label>
      </fieldset>
      {draft && <p className="alert">아직 저장하지 않은 것이 있습니다.</p>}
      <div className="actions">
        <button className="primary" disabled={!draft}>
          저장
        </button>
        {draft && (
          <button type="button" onClick={forget}>
            되돌리기
          </button>
        )}
      </div>
      <small>
        시간표의 시각은 따로 있습니다. 예배 시각을 바꾸면 첫 화면의 「시간표」도 함께 바꿔 주세요.
        이미 준비한 방송에는 방송 화면에서 [다시 준비]를 눌러야 들어갑니다. 카테고리와 설명은 새로
        만드는 방송에만 들어갑니다.
      </small>
    </form>
  )
}
