// 설정의 「예배 종류」 칸: 예배마다 방송을 만들 때 쓰는 이름·시각·재생목록·공개 범위. 더하고 지우는 것도 여기서 한다.
// 검사와 저장은 서버(api.saveService, addService)가 한다.
import { useEffect, useState } from 'react'
import {
  PRIVACIES,
  type Privacy,
  type ServiceSettings,
  type ServiceTodo,
} from '../../../packages/shared/api.ts'
import { DAYS, onDay, Pick, useObsChoices, useUnsaved } from './parts.tsx'
import { api, leave, settle, toast, useStore } from './store.ts'
import { noteEdit } from './unsaved.ts'

/** 고친 칸만 둔다. 10분 뒤 설정이 다시 잠겨도 적던 글이 남게 화면 밖에 두고, 연습 모드의 것은 따로 둔다 */
const drafts = new Map<string, Partial<ServiceSettings>>()
/** 고치던 예배(id)와, 새로 더하는 중이면 베낀 예배(from). 다른 탭에 다녀와도 그 칸이 다시 열리게 한다 */
const opened = new Map<boolean, { id: string; from: string }>()
/** 마지막으로 저장한 것이 준비해 둔 방송에 아직 안 들어갔는지. 열쇠는 drafts 와 같다 */
const lates = new Map<string, boolean>()
/** 아직 더하지 않은 예배의 id */
const NEW = ''
const SAME = 'OBS 설정과 같게'
const OLD = '저장했습니다. 이미 준비한 방송에는 [다시 준비]를 눌러야 들어갑니다. 아직 옛값입니다.'
/** 연습이 끝났거나 휴대폰에서 나갔을 때 */
export function forgetService(demo: boolean) {
  for (const key of drafts.keys()) if (key.startsWith(`${demo} `)) drafts.delete(key)
  opened.delete(demo)
}
const fail = (e: unknown) => toast((e as Error).message)
/** 이미 준비한 방송에는 [다시 준비]를 눌러야 들어가는 칸 */
const IN_BROADCAST = ['name', 'start', 'playlist', 'privacy'] as const
/** 이 예배로 준비해 두고 아직 시작하지 않은 방송이 있는지 */
const prepared = (id: string) =>
  api.today().then(
    (r) => r.serviceId === id && !!r.broadcast && r.state !== 'live' && r.state !== 'done',
    () => false,
  )

export function Services({ again }: { again: () => void }) {
  const admin = useStore((s) => s.me?.role === 'admin')
  return (
    <section className="card">
      <h2>예배 종류</h2>
      {admin ? (
        <List again={again} />
      ) : (
        <p className="empty">예배 종류는 관리자만 보고 바꿀 수 있습니다.</p>
      )}
    </section>
  )
}

function List({ again }: { again: () => void }) {
  const [list, setList] = useState<ServiceSettings[] | null>(null)
  const demo = useStore((s) => !!s.board?.demo)
  const [, redraw] = useState(0)
  /** from 은 새 예배가 시간표와 값을 베낄 예배. 새로 더하는 중이 아니면 빈 글 */
  const { id, from } = opened.get(demo) ?? { id: '', from: '' }
  const load = () => api.services().then(setList, fail)
  useEffect(() => void load(), [])
  if (!list) return <p className="empty">예배 종류를 읽는 중입니다.</p>

  const source = list.find((s) => s.id === from)
  const saved = list.find((s) => s.id === id) ?? list[0]
  const open = (next: string, copy = '') => {
    opened.set(demo, { id: next, from: copy })
    redraw((n) => n + 1)
  }
  const move = async (next: string, copy = '') => {
    if (await leave('이동', 'service ')) open(next, copy)
  }
  const remove = async () => {
    const ok = await settle(async (confirmed) => {
      if (!confirmed) {
        const text = `「${saved.name}」을(를) 지웁니다. 이 예배의 시간표도 없어집니다. 지난 방송과 기록은 남습니다.`
        return { ok: false, need: 'confirm', text }
      }
      await api.removeService(saved.id)
      drafts.delete(`${demo} ${saved.id}`)
      noteEdit(`${demo} service ${saved.id}`, null)
      return { ok: true, text: `「${saved.name}」을(를) 지웠습니다.` }
    })
    if (ok) await load()
  }
  if (source)
    return (
      <Service
        key={NEW}
        saved={{ ...source, id: NEW, name: '', playlist: '', privacy: 'private' }}
        {...{ from: source, again }}
        done={(made) => load().then(() => open(made?.id ?? source.id))}
      />
    )
  return (
    <>
      <div className="form">
        <label>
          <span>예배</span>
          <select value={saved.id} onChange={(e) => void move(e.target.value)}>
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                {`${s.name} · ${s.date ? onDay(s.date) : `매주 ${DAYS[s.weekday]}`} ${s.start}`}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button type="button" onClick={() => void move(saved.id, saved.id)}>
            복사해서 새 예배 더하기
          </button>
          {list.length > 1 && (
            <button type="button" onClick={() => void remove()}>
              이 예배 지우기
            </button>
          )}
        </div>
      </div>
      <Todos id={saved.id} list={list} />
      {/* 저장하면 차례가 바뀔 수 있어, 고치던 예배를 고른 것으로 둔다 */}
      <Service
        key={saved.id}
        {...{ saved, again }}
        done={() => load().then(() => open(saved.id))}
      />
    </>
  )
}

/** 새 예배를 더한 뒤 남은 할 일. list 는 저장할 때마다 새것이라 그때 다시 읽는다 */
function Todos({ id, list }: { id: string; list: ServiceSettings[] }) {
  const [read, setRead] = useState<{ id: string; todos: ServiceTodo[] }>()
  useEffect(() => {
    let gone = false
    api.serviceTodos(id).then((todos) => gone || setRead({ id, todos }), fail)
    return () => void (gone = true)
  }, [id, list])
  if (read?.id !== id || !read.todos.length) return null
  return (
    <>
      <h3>이 예배에 남은 할 일</h3>
      <ul className="steps">
        {read.todos.map((t) => (
          <li key={t.name} className={`r-${t.done ? 'done' : 'missed'}`}>
            <span>{t.name}</span>
            <b>{t.done ? '됨' : '남음'}</b>
            {!t.done && <small className="notes">{t.text}</small>}
          </li>
        ))}
      </ul>
      <small>공개나 일부 공개로 방송을 한 번 마치면 이 목록은 사라집니다.</small>
    </>
  )
}

/** 예배 하나를 고친다. from 이 있으면 그것을 베껴 새로 더한다 */
function Service(p: {
  saved: ServiceSettings
  from?: ServiceSettings
  /** 저장했거나, 더하지 않고 그만두었을 때 */
  done: (saved?: ServiceSettings) => Promise<void>
  again: () => void
}) {
  const { saved, from, done, again } = p
  const demo = useStore((s) => !!s.board?.demo)
  const [, redraw] = useState(0)
  const [busy, setBusy] = useState(false)
  const { choices, why } = useObsChoices()
  /** 저장했지만 준비해 둔 방송에는 아직 들어가지 않음 */
  const [behind, setBehind] = useState(false)

  const key = `${demo} ${saved.id}`
  const draft = drafts.get(key)
  const s = { ...saved, ...draft }
  // 유튜브의 답을 기다리는 동안 고친 다른 칸을 되돌리지 않게, 그때의 값에 더한다
  const set = (patch: Partial<ServiceSettings>) => {
    drafts.set(key, { ...drafts.get(key), ...patch })
    redraw((n) => n + 1)
  }
  const forget = () => {
    drafts.delete(key)
    redraw((n) => n + 1)
  }
  const save = async () => {
    const changed = drafts.get(key)
    // 물음이 떠 있는 사이에 앞의 [저장]이 끝났다
    if (!changed) {
      const late = lates.get(key)
      if (late) toast(OLD)
      return late ? 'again' : true
    }
    if (from) setBusy(true)
    try {
      let next
      if (from) next = await api.addService({ ...saved, ...changed }, from.id)
      else {
        // 그사이 다른 기기에서 바꾼 칸을 옛값으로 되돌리지 않게, 지금 값에 고친 칸만 얹는다
        const now = (await api.services()).find((x) => x.id === saved.id) ?? saved
        next = await api.saveService({ ...now, ...changed })
      }
      const late = IN_BROADCAST.some((k) => k in changed) && (await prepared(saved.id))
      lates.set(key, late)
      const rest = drafts.get(key)
      forget()
      // 저장하는 사이에 더 고친 것은 지우지 않는다. 새로 더한 예배면 그 예배의 것이 된다
      if (rest && rest !== changed) drafts.set(`${demo} ${next.id}`, rest)
      setBehind((was) => was || late)
      await done(next)
      if (late) toast(OLD)
      else toast(from ? '더했습니다. 시간표의 시각도 확인해 주세요.' : '저장했습니다.')
      return late ? 'again' : true
    } catch (e) {
      fail(e)
      return false
    } finally {
      if (from) setBusy(false)
    }
  }
  const name = from ? '새로 더하는 예배' : `예배 종류 「${saved.name}」`
  useUnsaved(`service ${saved.id}`, draft ? { name, save, drop: forget } : null, true)
  const bring = async () => {
    setBusy(true)
    try {
      const { title, category, description } = await api.lastBroadcast()
      // 그사이 새 예배를 더했거나 그만두었으면 넣을 곳이 없다
      if (from && opened.get(demo)?.from !== from.id) return
      set({ category, description })
      // 그사이 다른 화면으로 갔으면 적어 둘 화면이 없다
      noteEdit(`${demo} service ${saved.id}`, { name, save, drop: forget })
      toast(`「${title}」에서 가져왔습니다. 확인하고 [저장]을 눌러 주세요.`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="form"
      // 새 예배는 더하거나 가져오는 동안 고치면 갈 곳 없는 글이 남는다
      inert={!!from && busy}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {from && (
        <p>
          새 예배입니다. 「{from.name}」의 값을 베껴 왔으니 다른 것만 고쳐 주세요. 시간표와 함께
          하는 일은 시각에 맞춰 옮겨 둡니다. 재생목록은 비워 두었고, 「썸네일에 쓰는 글」의 예배
          이름과 설명은 앞 예배의 것이니 꼭 확인해 주세요.
        </p>
      )}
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
          <span>하는 날</span>
          <select
            value={s.date ? 'once' : s.weekday}
            onChange={(e) =>
              set(
                e.target.value === 'once'
                  ? { date: new Date().toLocaleDateString('sv') }
                  : { weekday: Number(e.target.value), date: '' },
              )
            }
          >
            {DAYS.map((name, n) => (
              <option key={name} value={n}>
                매주 {name}
              </option>
            ))}
            <option value="once">하루만(특별 예배)</option>
          </select>
        </label>
        {s.date && (
          <label>
            <span>날짜</span>
            <input
              required
              type="date"
              value={s.date}
              // 지우면 매주 하는 예배로 바뀌므로 빈 값은 받지 않는다
              onChange={(e) => e.target.value && set({ date: e.target.value })}
            />
          </label>
        )}
      </div>
      <div className="row">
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
        <span>재생목록 이름 (비워도 됨)</span>
        <input
          maxLength={50}
          value={s.playlist}
          onChange={(e) => set({ playlist: e.target.value })}
        />
        <small>
          유튜브에 있는 재생목록 이름과 똑같이 적습니다. 새로 만들지는 않습니다. 비워 두면 넣지
          않습니다.
        </small>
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
        <legend>이 예배의 장면과 소리</legend>
        {choices ? (
          <>
            <Pick
              label="대기 화면"
              hint="예배 전에 띄우는 장면"
              none={SAME}
              value={s.waitingScene}
              list={choices.scenes}
              onChange={(r) => set({ waitingScene: r })}
            />
            <Pick
              label="본 화면"
              hint="예배 중에 나가는 장면"
              none={SAME}
              value={s.mainScene}
              list={choices.scenes}
              onChange={(r) => set({ mainScene: r })}
            />
            <Pick
              label="소리 입력"
              hint="유튜브로 나가는 소리가 들어오는 입력"
              none={SAME}
              value={s.audioInput}
              list={choices.inputs}
              onChange={(r) => set({ audioInput: r })}
            />
          </>
        ) : (
          <p className="empty">{why || 'OBS와 연결된 뒤에 고를 수 있습니다.'}</p>
        )}
        <small>
          방송 중에 바꾸면 지금 나가는 방송에도 바로 적용됩니다. 다음 예배 것은 방송이 끝난 뒤에
          바꿔 주세요.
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
      {s.date && (
        <small>
          하루만 하는 예배는 그날 시각이 겹치는 매주 예배를 대신합니다. 자정을 넘기는 예배는 끝
          시각을 23:59로 적고, 자정이 지나면 [방송 종료]를 직접 눌러 주세요.
        </small>
      )}
      {draft && <p className="alert">아직 저장하지 않은 것이 있습니다.</p>}
      <div className="actions">
        <button className="primary" disabled={!draft}>
          {from ? '더하기' : '저장'}
        </button>
        {(draft || from) && (
          <button
            type="button"
            onClick={() => {
              forget()
              if (from) void done()
            }}
          >
            {from ? '그만두기' : '되돌리기'}
          </button>
        )}
      </div>
      {behind && !draft && (
        <div className="alert">
          <p>
            <b>저장했지만 이미 준비한 방송은 아직 옛값입니다.</b> [다시 준비]를 눌러야 들어갑니다.
          </p>
          <div className="actions">
            <button type="button" onClick={again}>
              [다시 준비]하러 가기
            </button>
          </div>
        </div>
      )}
      <small>
        시간표의 시각은 따로 있습니다. 예배 시각을 바꾸면 첫 화면의 「시간표」도 함께 바꿔 주세요.
        이미 준비한 방송에는 방송 화면에서 [다시 준비]를 눌러야 들어갑니다. 카테고리와 설명은 새로
        만드는 방송에만 들어갑니다.
      </small>
    </form>
  )
}
