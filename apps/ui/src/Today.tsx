// 방송 화면의 「오늘 방송」 칸: 설교 제목을 적어 방송을 준비하고, 어디까지 됐는지 보고, 썸네일 그림을 넣는다.
// 시작하기 전에는 점검한 것을, 끝난 뒤에는 할 일을 보인다.
// 유튜브에 쓰는 일은 모두 방송 모듈의 동작(Hub.run)이고, 여기서는 값을 모아 보내고 결과를 보이기만 한다.
import { useEffect, useRef, useState } from 'react'
import {
  CHECKS,
  privacyName,
  privacyOf,
  RUN_STATES,
  STEPS,
  type Check,
  type ChecksView,
  type RunView,
} from '../../../packages/shared/api.ts'
import type { ActionInfo, Params } from '../../../packages/shared/module.ts'
import { makeTitle, swapSermon, TITLE_MAX, titleProblem } from '../../../packages/shared/title.ts'
import { HEIGHT, sheet, toJpg, WIDTH } from './draw.ts'
import { forgetWorks, Maker, useWork } from './Maker.tsx'
import { Actions, clock, copy, onDay, Openness, usePoll } from './parts.tsx'
import { Report } from './Report.tsx'
import { api, ask, run as start, toast, useCan, useStore } from './store.ts'

const LOAD_MS = 1000
const STEP_STATES: Record<RunView['steps'][number]['state'], string> = {
  done: '끝남',
  skipped: '건너뜀',
  failed: '실패',
  doing: '하는 중',
  left: '남음',
}
const CHECK_STATES: Record<Check['state'], string> = { ok: '됨', warn: '주의', bad: '안 됨' }

const readTime = (at: number) =>
  new Date(at).toLocaleString('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

/** whole: 송출 중에 직접 고친 제목 전체 */
type Draft = { sermon?: string; passage?: string; whole?: string }
/** 적는 중인 글. 다른 탭에 다녀와도 남게 화면 밖에 둔다 */
const drafts = new Map<string, Draft>()
const idOf = (demo: boolean | undefined, run: string) => `${demo} ${run}`
/** 연습이 끝나면 부른다. 연습에서 적던 것이 다음 연습에 섞이지 않게 */
export function forgetDemo() {
  const start = idOf(true, '')
  for (const id of drafts.keys()) if (id.startsWith(start)) drafts.delete(id)
  forgetWorks(start)
}

/** 고른 그림을 1920×1080 안에 맞춘 JPG 로 바꾼다. 작은 그림을 키우지는 않는다 */
async function shrink(file: Blob) {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error('그림을 읽지 못했습니다. JPG나 PNG 파일을 골라 주세요.')
  })
  const scale = Math.min(1, WIDTH / image.width, HEIGHT / image.height)
  const [canvas, g] = sheet(Math.round(image.width * scale), Math.round(image.height * scale))
  // JPG 에는 투명한 곳이 없어, 두면 검게 나온다
  g.fillStyle = '#fff'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.drawImage(image, 0, 0, canvas.width, canvas.height)
  image.close()
  return toJpg(canvas)
}

type Props = {
  module: string
  actions: ActionInfo[]
  /** 늘어나면 설교 제목 칸으로 간다 */
  fill: number
}

export function Today(props: Props) {
  const [run, setRun] = useState<RunView | null>(null)
  // 연결이 끊긴 것은 화면 맨 위에 보이므로 여기서는 마지막에 읽은 것을 둔다
  const load = () => api.today().then(setRun, () => {})
  usePoll(load, LOAD_MS)
  return (
    <section className="card">
      <h2>오늘 방송</h2>
      {/* 회차가 바뀌면(자정) 적던 글을 버리고 새 회차로 시작한다 */}
      {run ? (
        <Run key={run.key} run={run} load={load} {...props} />
      ) : (
        <p className="empty">방송 정보를 읽는 중입니다.</p>
      )}
    </section>
  )
}

function Run(p: Props & { run: RunView; load: () => Promise<void> }) {
  const { run, load, module, actions, fill } = p
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (fill) first.current?.focus()
  }, [fill])
  /** 적는 중인 글. 1초마다 새로 읽는 값으로 덮지 않는다 */
  const id = useStore((s) => idOf(s.board?.demo, run.key))
  const draft = drafts.get(id) ?? {}
  const [, redraw] = useState(0)
  const setDraft = (next: Draft) => {
    drafts.set(id, next)
    redraw((n) => n + 1)
  }
  const admin = useStore((s) => s.me?.role === 'admin')
  const can = useCan()
  const support = useStore((s) => s.me?.support)
  const { work, change, clear } = useWork(id)
  const { sermon, passage } = { ...run, ...draft }
  /** 송출 중이면 유튜브에 있는 제목. 이때는 앞의 설교 제목만 바꾼다 */
  const live = run.state === 'live' ? run.broadcast?.title : undefined
  const swapped = live && swapSermon(live, run.sermon, sermon)
  const title =
    live === undefined ? makeTitle(sermon, run.day, run.service) : swapped || (draft.whole ?? live)
  const problem = titleProblem(title)
  const blocked = actions.find((a) => a.id === (live === undefined ? 'prepare' : 'title'))?.blocked
  const same = title === live && sermon === run.sermon && passage === run.passage
  const only = (id: string) => actions.filter((a) => a.id === id)

  const send = async () => {
    const sent = drafts.get(id)
    const ok =
      live === undefined ? await start(module, 'prepare', { sermon, passage }) : await rename(live)
    await load()
    // 준비하는 사이에 더 적은 것은 지우지 않는다
    if (ok && drafts.get(id) === sent) setDraft({})
  }
  const rename = async (was: string) => {
    const text = `라이브 제목을 바꿉니다. 보고 있는 사람에게도 바로 보입니다.\n지금: 「${was}」\n새로: 「${title}」`
    if (title !== was && !(await ask(text))) return false
    // 이름이 가려진 지원 화면에는 진짜 제목이 없다. 현장에서 지금 제목을 읽어 설교 제목만 바꾼다
    const whole: Params = support?.names === false ? {} : { title, was }
    const ok = await start(module, 'title', { sermon, passage, ...whole })
    const old = '넣어 둔 썸네일에는 앞의 설교 제목이 남아 있습니다. 새 제목으로 다시 만들까요?'
    if (ok && !support && run.picture && sermon !== run.sermon && (await ask(old)))
      change({ open: true })
    return ok
  }

  return (
    <>
      <p>
        <b>
          {onDay(run.day)} {run.start}
        </b>{' '}
        {run.service} · <b className={`run-${run.state}`}>{RUN_STATES[run.state]}</b> ·{' '}
        <Openness name={privacyName(privacyOf(run))} />{' '}
        <small>
          {run.state === 'done'
            ? '새로 준비하면 이 공개 범위로 만듭니다(설정 → 예배 종류)'
            : run.broadcast
              ? '유튜브에 있는 방송의 공개 범위'
              : '설정 → 예배 종류에서 정한 공개 범위'}
        </small>
      </p>
      {can && run.turns.length > 1 && run.state !== 'live' && <Turns run={run} load={load} />}
      {run.state === 'done' ? <After run={run} /> : run.state !== 'live' && <Checks />}
      <div className="today">
        {!can && (
          <div className="form">
            <p>
              설교 제목: <b>{run.sermon || '아직 적지 않음'}</b>
            </p>
            {run.passage && <p>성경 본문: {run.passage}</p>}
            {run.broadcast && <Watch {...run.broadcast} />}
          </div>
        )}
        {can && (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <label>
              <span>설교 제목</span>
              <input
                ref={first}
                required
                value={sermon}
                onChange={(e) => setDraft({ ...draft, sermon: e.target.value })}
              />
            </label>
            <label>
              <span>성경 본문 (비워도 됨)</span>
              <input
                value={passage}
                onChange={(e) => setDraft({ ...draft, passage: e.target.value })}
              />
            </label>
            {swapped === '' && (
              <label>
                <span>라이브 제목 전체</span>
                <input
                  required
                  value={title}
                  onChange={(e) => setDraft({ ...draft, whole: e.target.value })}
                />
                <small>
                  유튜브의 제목에서 앞의 설교 제목을 찾지 못했습니다. 여기서 제목 전체를 고쳐
                  주세요.
                </small>
              </label>
            )}
            <div className="preview">
              <small>
                유튜브 제목 {title.length}/{TITLE_MAX}
              </small>
              <p>{sermon.trim() ? title : '설교 제목을 적으면 여기에 보입니다.'}</p>
              {problem && <p className="wrong">{problem}</p>}
            </div>
            <div className="action">
              <button className="primary" disabled={!!blocked || !!problem || same}>
                {live !== undefined
                  ? '라이브 제목 바꾸기'
                  : run.state === 'planned' || run.state === 'done'
                    ? '방송 준비'
                    : '다시 준비'}
              </button>
              {blocked && <small>{blocked}</small>}
            </div>
            {run.broadcast && <Watch {...run.broadcast} />}
          </form>
        )}
        <div className="form">
          <ol className="steps">
            {run.steps.map((s) => (
              <li key={s.id} className={`s-${s.state}`}>
                <span>{STEPS[s.id]}</span>
                <b>{STEP_STATES[s.state]}</b>
                {s.text && <small>{s.text}</small>}
              </li>
            ))}
          </ol>
          <Thumbnail
            {...{ run, load, module }}
            making={work.open}
            actions={only('thumbnail')}
            make={() => change({ open: !work.open })}
          />
        </div>
      </div>
      {work.open && (
        <Maker
          {...{ run, passage, work, change }}
          // 준비하면 본체가 앞뒤 빈칸을 뺀다. 그것을 제목이 바뀐 것으로 보지 않게 미리 뺀다
          sermon={sermon.trim()}
          use={async (image, shot) => {
            try {
              toast(await api.setThumbnail(image, shot))
              clear()
              await load()
            } catch (e) {
              return toast((e as Error).message)
            }
            // 준비한 방송이 있으면 바로 올린다. 없으면 [방송 준비]가 함께 올린다
            if (run.broadcast) await start(module, 'thumbnail')
          }}
        />
      )}
      {/* 유튜브에서 지우는 일이라 봉사자에게는 보이지 않는다 */}
      {admin && <Actions module={module} list={only('cleanup')} />}
    </>
  )
}

/** 다룰 예배 고르기. 예배가 둘 이상일 때만 나온다 */
function Turns({ run, load }: { run: RunView; load: () => Promise<void> }) {
  return (
    <div className="form">
      <label>
        <span>다룰 예배</span>
        <select
          value={run.serviceId}
          onChange={(e) =>
            void api
              .pickService(e.target.value)
              .then(toast, (e: Error) => toast(e.message))
              .then(load)
          }
        >
          {run.turns.map((t) => (
            <option key={t.id} value={t.id}>
              {`${onDay(t.day)} ${t.start} ${t.name}`}
            </option>
          ))}
        </select>
        <small>
          {run.picked
            ? '직접 고른 예배입니다. 때에 맞는 예배로 돌아가려면 그 예배를 다시 골라 주세요.'
            : '때에 맞춰 저절로 바뀝니다. 방송은 한 번에 한 예배만 준비할 수 있습니다.'}
        </small>
      </label>
    </div>
  )
}

/** 시작 전 점검. 본체가 저절로 다시 보고, 여기서는 마지막 결과를 보인다 */
function Checks() {
  const [view, setView] = useState<ChecksView | null>(null)
  const viewer = useStore((s) => s.me?.role === 'viewer')
  const box = useRef<HTMLDetailsElement>(null)
  usePoll(() => void api.checks().then(setView, () => {}), LOAD_MS)
  const wrong = view?.at ? view.list.filter((c) => c.state !== 'ok') : []
  // 걸린 것이 있으면 펼치고 없으면 접는다. 사람이 접어 두었어도 걸린 것이 달라지면 다시 펼친다.
  // key 로 새로 그리면 누르던 버튼의 초점이 없어진다
  const ids = wrong.map((c) => c.id).join()
  useEffect(() => {
    if (box.current) box.current.open = !!ids
  }, [ids])
  if (!view?.at) return null
  const again = () => void api.recheck().then(setView, (e: Error) => toast(e.message))
  return (
    <details className="checks" ref={box}>
      <summary>
        시작 전 점검 · {wrong.length ? `살펴볼 것 ${wrong.length}개` : '모두 됨'}{' '}
        <small>{clock(view.at)}에 봄</small>
      </summary>
      <ul className="steps">
        {view.list.map((c) => (
          <li key={c.id} className={`c-${c.state}`}>
            <span>{CHECKS[c.id]}</span>
            <b>{CHECK_STATES[c.state]}</b>
            <small>{c.text}</small>
          </li>
        ))}
      </ul>
      {!viewer && (
        <button type="button" disabled={view.busy} onClick={again}>
          {view.busy ? '점검하는 중' : '다시 점검'}
        </button>
      )}
    </details>
  )
}

/** 평소 쓰는 브라우저로 스튜디오의 이 방송을 연다. 연습의 방송은 지어낸 것이라 실제 스튜디오에 없다 */
export function Studio({ href, children }: { href: string; children: string }) {
  const demo = useStore((s) => s.board?.demo)
  if (demo) return <small>연습 모드에서는 스튜디오를 열지 않습니다.</small>
  return (
    <div>
      <a className="button" href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    </div>
  )
}

/** 예배 후 할 일 */
function After({ run }: { run: RunView }) {
  return (
    <div className="preview">
      <p>
        <b>방송을 마쳤습니다.</b>
      </p>
      <Report run={run.key} />
      {run.broadcast && (
        <>
          <p>잘못 끝냈으면 아래 [방송 준비]를 눌러 새 방송으로 이어 갈 수 있습니다.</p>
          <p>부제와 설명은 스튜디오에서 넣습니다.</p>
          <Studio href={run.broadcast.edit}>스튜디오에서 이 영상 열기</Studio>
        </>
      )}
    </div>
  )
}

/** 유튜브에 있는 방송: 시청 주소, 제목, 공개 범위 */
function Watch({ title, url, privacy, readAt }: NonNullable<RunView['broadcast']>) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      {privacy === 'private' && (
        <p className="alert">비공개 방송입니다. 다른 사람은 볼 수 없습니다.</p>
      )}
      <label>
        <span>시청 주소</span>
        <input ref={input} readOnly value={url} />
        {/* 위의 미리보기는 아직 누르지 않은 글일 수 있다 */}
        <small>지금 유튜브에 있는 제목: {title}</small>
        <small>
          공개 범위: {privacyName(privacy)} ({readTime(readAt)}에 유튜브에서 읽음)
        </small>
      </label>
      <div className="actions">
        <button type="button" onClick={() => void copy(input.current, '시청 주소를 복사했습니다.')}>
          주소 복사
        </button>
      </div>
    </>
  )
}

function Thumbnail(p: {
  run: RunView
  load: () => Promise<void>
  module: string
  actions: ActionInfo[]
  making: boolean
  make: () => void
}) {
  const { run, load, module, actions, making, make } = p
  const [image, setImage] = useState<string | null>(null)
  const viewer = useStore((s) => s.me?.role === 'viewer')
  const support = useStore((s) => !!s.me?.support)
  const picker = useRef<HTMLInputElement>(null)
  // 그림은 크므로 바뀌었을 때만 다시 받는다
  useEffect(() => {
    if (run.picture) api.thumbnail().then(setImage, (e: Error) => toast(e.message))
    else setImage(null)
  }, [run.picture])
  const put = async (job: Promise<string>) => {
    try {
      toast(await api.setThumbnail(await job))
      await load()
    } catch (e) {
      toast((e as Error).message)
    }
  }
  const choose = (file: File | undefined) => {
    if (file && !viewer) void put(shrink(file))
  }
  let note = viewer
    ? '아직 그림을 넣지 않았습니다.'
    : '[썸네일 만들기]로 만들거나, 만들어 둔 그림을 여기로 끌어다 놓아 주세요.'
  if (run.uploaded) note = '유튜브에 올렸습니다.'
  else if (run.picture)
    note = run.broadcast
      ? '아직 유튜브에 올리지 않았습니다.'
      : '[방송 준비]를 누르면 유튜브에 함께 올라갑니다.'
  return (
    <fieldset
      className="drop"
      onDrop={(e) => {
        e.preventDefault()
        choose(e.dataTransfer.files[0])
      }}
    >
      <legend>썸네일</legend>
      {image && <img className="shot" src={image} alt="넣어 둔 썸네일" />}
      <p>{note}</p>
      {!viewer && (
        <div className="actions">
          {/* 설교 사진은 원격 지원으로 보내지 않는다 */}
          {!support && (
            <button type="button" aria-expanded={making} onClick={make}>
              {making ? '만들기 닫기' : '썸네일 만들기'}
            </button>
          )}
          <button type="button" onClick={() => picker.current?.click()}>
            그림 고르기
          </button>
          {run.picture && (
            <button type="button" onClick={() => void put(Promise.resolve(''))}>
              그림 빼기
            </button>
          )}
        </div>
      )}
      <input
        ref={picker}
        hidden
        type="file"
        accept="image/jpeg,image/png"
        onChange={(e) => {
          choose(e.target.files?.[0])
          // 같은 파일을 다시 골라도 알아채게 비운다
          e.target.value = ''
        }}
      />
      {run.broadcast && run.picture && <Actions module={module} list={actions} />}
    </fieldset>
  )
}
