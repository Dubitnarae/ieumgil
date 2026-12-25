// 썸네일 만들기: 설교 사진을 고르고, 사람을 네모로 잡아 배경을 지우고, 색과 줄바꿈을 정해 그린다.
// 배경 지우기는 서버(따로 띄운 프로세스)가, 그리기는 이 화면이 한다.
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  CUT_MODELS,
  type CutModel,
  type CutView,
  type RunView,
  type ShotView,
} from '../../../packages/shared/api.ts'
import { COLORS, LINES_MAX, type Color } from '../../../packages/shared/thumb.ts'
import { draw, HEIGHT, loadImage, toJpg, WIDTH } from './draw.ts'
import { clock, usePoll } from './parts.tsx'
import { api, toast } from './store.ts'

const LOAD_MS = 1000
type Box = Parameters<typeof api.cutOut>[1]
/** 처음 잡아 두는 네모. 설교자는 대개 가운데에 선다 */
const MIDDLE: Box = { x: 0.25, y: 0.05, w: 0.5, h: 0.95 }
const MARKS = { true: '자막 있음', false: '자막 없음', null: '자막 모름' }
type Person = { image: HTMLImageElement; shot?: number }
type Work = {
  open: boolean
  person: Person | null
  /** 직접 고친 제목. 고칠 때의 설교 제목(of)이 바뀌면 쓰지 않는다. 옛 제목이 썸네일에 남지 않게 */
  typed: { of: string; text: string } | null
  color: Color
  flip: boolean
}
const NEW: Work = { open: false, person: null, typed: null, color: 'purple', flip: false }
/** 만들던 것. 설정에 가서 교회 이름을 적고 와도 남게 화면 밖에 둔다 */
const works = new Map<string, Work>()

/** 연습을 마치면 연습에서 만들던 것을 버린다. 다음 연습도 같은 날이면 id 가 같다 */
export function forgetWorks(start: string) {
  for (const id of works.keys()) if (id.startsWith(start)) works.delete(id)
}

/** id 가 회차마다 달라, 지난 회차나 연습에서 만들던 사람이 섞이지 않는다 */
export function useWork(id: string) {
  const [, redraw] = useState(0)
  return {
    work: works.get(id) ?? NEW,
    /** 늘 마지막 것에 더한다. 배경을 지우는 사이에 바꾼 색이나 제목이 되돌아가지 않게 */
    change(more: Partial<Work>) {
      works.set(id, { ...(works.get(id) ?? NEW), ...more })
      redraw((n) => n + 1)
    },
    /** 다 만들었으면 비운다 */
    clear() {
      works.delete(id)
      redraw((n) => n + 1)
    },
  }
}

export function Maker(p: {
  run: RunView
  sermon: string
  passage: string
  work: Work
  change: (more: Partial<Work>) => void
  /** 만든 그림을 넣는다 */
  use: (image: string, shot?: number) => Promise<void>
}) {
  const { run, sermon, passage, change } = p
  const { person, typed, color, flip } = p.work
  const [busy, setBusy] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const title = typed?.of === sermon ? typed.text : sermon
  const { card } = run
  useEffect(() => {
    draw(canvas.current!, {
      card,
      title,
      passage,
      color,
      flip,
      person: person?.image ?? null,
    }).catch((e: Error) => toast(e.message))
    // card 는 1초마다 새로 읽혀 늘 다른 것으로 보이므로 속의 글로 견준다
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(card), title, passage, color, flip, person])

  const last = async () => {
    try {
      const url = await api.lastPerson()
      if (url) change({ person: { image: await loadImage(url) } })
      else
        toast(
          '지난번에 쓴 사람 사진이 없습니다. 설교 사진으로 한 번 만들면 다음부터 쓸 수 있습니다.',
        )
    } catch (e) {
      toast((e as Error).message)
    }
  }
  const use = async () => {
    setBusy(true)
    await p.use(toJpg(canvas.current!), person?.shot)
    setBusy(false)
  }
  return (
    <fieldset className="maker">
      <legend>썸네일 만들기</legend>
      <div className="today">
        <Photos live={run.state === 'live'} done={(person) => change({ person })} />
        <div className="form">
          <canvas
            ref={canvas}
            className="shot"
            width={WIDTH}
            height={HEIGHT}
            role="img"
            aria-label="만들고 있는 썸네일 미리보기"
          />
          <div className="actions">
            <button type="button" onClick={() => void last()}>
              지난번 사람 쓰기
            </button>
            <button type="button" disabled={!person} onClick={() => change({ person: null })}>
              사람 빼기
            </button>
            <button type="button" aria-pressed={flip} onClick={() => change({ flip: !flip })}>
              좌우 바꾸기
            </button>
          </div>
          <div className="colors" role="group" aria-label="배경색">
            {Object.entries(COLORS).map(([id, { name, stops }]) => (
              <button
                key={id}
                type="button"
                aria-pressed={id === color}
                onClick={() => change({ color: id as Color })}
              >
                <i style={{ background: `linear-gradient(90deg, ${stops.join()})` }} />
                {name}
              </button>
            ))}
          </div>
          <label>
            <span>썸네일에 쓸 제목</span>
            <textarea
              rows={LINES_MAX}
              value={title}
              onChange={(e) => change({ typed: { of: sermon, text: e.target.value } })}
            />
            <small>줄을 바꾸고 싶은 곳에서 Enter를 누르세요. {LINES_MAX}줄까지 됩니다.</small>
          </label>
          {!card.church && (
            <small>교회 이름과 직분은 관리자가 설정의 「예배 종류」에서 적으면 들어갑니다.</small>
          )}
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={busy || !title.trim()}
              onClick={() => void use()}
            >
              이 그림을 썸네일로 쓰기
            </button>
          </div>
        </div>
      </div>
    </fieldset>
  )
}

/** 설교 사진에서 사람을 오려 낸다 */
function Photos({ live, done }: { live: boolean; done: (p: Person) => void }) {
  const [shots, setShots] = useState<ShotView[] | null>(null)
  const [cutter, setCutter] = useState<CutView | null>(null)
  const [shot, setShot] = useState<{ id: number; url: string } | null>(null)
  const [box, setBox] = useState(MIDDLE)
  const [model, setModel] = useState<CutModel>('isnet')
  const look = () => void api.cutState().then(setCutter, () => {})
  usePoll(() => {
    void api.shots().then(setShots, () => {})
    look()
  }, LOAD_MS)
  if (!shots || !cutter) return <p className="empty">설교 사진을 읽는 중입니다.</p>
  const pick = (id: number) =>
    void api.shotImage(id, false).then(
      (url) => setShot({ id, url }),
      (e: Error) => toast(e.message),
    )
  // 누르자마자 버튼이 「하는 중」으로 바뀌게, 시키고 나서 바로 상태를 읽는다
  const cut = async (id: number) => {
    try {
      const job = api.cutOut(id, box, model)
      look()
      done({ image: await loadImage(await job), shot: id })
    } catch (e) {
      toast((e as Error).message)
    }
  }
  const get = () => {
    void api.loadCutter(model).then(
      () => toast('다 받았습니다. 이제 [배경 지우기]를 눌러 주세요.'),
      (e: Error) => toast(e.message),
    )
    look()
  }
  const idle = cutter.stage === 'idle'
  const load = (
    <button type="button" disabled={live || !idle} onClick={get}>
      {cutter.stage === 'loading'
        ? `받는 중 ${cutter.percent}%`
        : '배경 지우는 파일 받기(180 MB, 처음 한 번)'}
    </button>
  )
  if (!shots.length)
    return (
      <div className="form">
        <p className="empty">
          설교 사진이 없습니다. 방송 중에 [설교 시작]을 누르면 30초마다 저장됩니다. 사진 없이도 만들
          수 있습니다.
        </p>
        {!cutter.ready.includes(model) && !live && (
          <div className="action">
            {load}
            <small>
              방송 중에는 받을 수 없습니다. 방송 중에 사람을 넣은 썸네일을 만들려면 미리 받아
              주세요.
            </small>
          </div>
        )}
      </div>
    )
  return (
    <div className="form">
      <p>1. 사진을 고르세요. 자막이 없는 사진이 앞에 있습니다.</p>
      <ul className="photos">
        {shots.map((s) => (
          <li key={s.id}>
            <button type="button" aria-pressed={s.id === shot?.id} onClick={() => pick(s.id)}>
              <Small id={s.id} />
              <span>{clock(s.at)}</span>
              <small>
                {MARKS[`${s.subtitle}`]}
                {s.used && ' · 썼음'}
              </small>
            </button>
          </li>
        ))}
      </ul>
      {shot && (
        <>
          <p>2. 사람이 다 들어가게 네모를 그리세요. 자막은 빼고 그립니다.</p>
          <Frame url={shot.url} box={box} set={setBox} />
          <label>
            <span>지우는 방법</span>
            <select value={model} onChange={(e) => setModel(e.target.value as CutModel)}>
              {Object.entries(CUT_MODELS).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <small>사람이 깔끔하게 나오지 않으면 다른 방법으로 다시 해 보세요.</small>
          </label>
          <div className="action">
            {cutter.ready.includes(model) ? (
              <button type="button" disabled={!idle} onClick={() => void cut(shot.id)}>
                {cutter.stage === 'cutting' ? '배경을 지우는 중(10초쯤)' : '배경 지우기'}
              </button>
            ) : (
              load
            )}
            {live && (
              <small>
                {cutter.ready.includes(model)
                  ? '방송 중에는 PC에 부담이 됩니다. 화면이 끊기기 시작하면 저절로 그만두고, 그때는 방송이 끝난 뒤에 해 주세요.'
                  : '방송 중에는 받을 수 없습니다. 방송이 끝난 뒤에 받아 주세요.'}
              </small>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function Small({ id }: { id: number }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    void api.shotImage(id, true).then(setUrl, () => {})
  }, [id])
  return url ? <img src={url} alt="" /> : <span className="blank" />
}

/** 사진 위에 끌어서 그리는 네모. 화살표 키로 옮기고 Shift 와 함께 누르면 크기를 바꾼다 */
function Frame({ url, box, set }: { url: string; box: Box; set: (b: Box) => void }) {
  const start = useRef<{ x: number; y: number } | null>(null)
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const inside = (n: number) => Math.min(Math.max(n, 0), 1)
    return { x: inside((e.clientX - r.left) / r.width), y: inside((e.clientY - r.top) / r.height) }
  }
  const move = (dx: number, dy: number, size: boolean) => {
    const keep = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max)
    const { x, y, w, h } = box
    set(
      size
        ? { x, y, w: keep(w + dx, 0.05, 1 - x), h: keep(h + dy, 0.05, 1 - y) }
        : { x: keep(x + dx, 0, 1 - w), y: keep(y + dy, 0, 1 - h), w, h },
    )
  }
  const KEYS: Record<string, [number, number]> = {
    ArrowLeft: [-0.02, 0],
    ArrowRight: [0.02, 0],
    ArrowUp: [0, -0.02],
    ArrowDown: [0, 0.02],
  }
  return (
    <div
      className="frame"
      role="application"
      tabIndex={0}
      aria-label="사람 부분을 잡는 네모. 화살표로 옮기고 Shift와 화살표로 크기를 바꿉니다."
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = at(e)
      }}
      onPointerMove={(e) => {
        const from = start.current
        if (!from) return
        const to = at(e)
        const [w, h] = [Math.abs(to.x - from.x), Math.abs(to.y - from.y)]
        // 살짝 누른 것만으로 네모가 없어지지 않게 한다
        if (w >= 0.05 && h >= 0.05)
          set({ x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w, h })
      }}
      onPointerUp={() => (start.current = null)}
      onPointerCancel={() => (start.current = null)}
      onKeyDown={(e) => {
        const by = KEYS[e.key]
        if (!by) return
        e.preventDefault()
        move(...by, e.shiftKey)
      }}
    >
      <img src={url} alt="고른 설교 사진" draggable={false} />
      <i
        style={{
          left: `${box.x * 100}%`,
          top: `${box.y * 100}%`,
          width: `${box.w * 100}%`,
          height: `${box.h * 100}%`,
        }}
      />
    </div>
  )
}
