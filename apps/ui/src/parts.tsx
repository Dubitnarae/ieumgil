// 모듈 화면들이 함께 쓰는 부품: 경고, 숫자 칸, 막대, 동작 버튼, 되풀이해 읽기
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { encode } from 'uqr'
import { findRef, type ObsChoices, type ObsRef } from '../../../packages/shared/api.ts'
import type { ActionInfo, Alert, Metric, Params } from '../../../packages/shared/module.ts'
import { api, run, toast, useCan, useStore } from './store.ts'
import { noteEdit, type Edit } from './unsaved.ts'

export const DAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일']
/** '2026-12-27' → '12월 27일 (일)' */
export const onDay = (day: string) =>
  new Date(`${day}T00:00`).toLocaleDateString('ko-KR', {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  })
export const clock = (at: number) => new Date(at).toLocaleTimeString('sv')
/** 오늘 일이면 시각만, 아니면 날짜도 */
export function when(at: number) {
  const d = new Date(at)
  return d.toDateString() === new Date().toDateString()
    ? clock(at)
    : `${d.getMonth() + 1}/${d.getDate()} ${clock(at).slice(0, 5)}`
}

/** 답할 때까지 뒤의 화면을 누르거나 탭 키로 갈 수 없는 창. 닫히면(Esc) cancel. about 이 바뀌면 처음 자리로 돌아간다 */
export function Modal(p: {
  label: string
  about: unknown
  cancel: () => void
  children: ReactNode
}) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    box.current?.showModal()
    box.current?.querySelector<HTMLElement>('[data-first]')?.focus()
  }, [p.about])
  return (
    <dialog
      ref={box}
      className="dialog"
      aria-label={p.label}
      aria-describedby="dialog-text"
      onClose={p.cancel}
    >
      {p.children}
    </dialog>
  )
}

/** 칸에 든 글을 복사한다. 휴대폰은 http 로 붙어 있어 브라우저가 막으므로 글을 골라 두기만 한다 */
export async function copy(field: HTMLInputElement | HTMLTextAreaElement | null, said: string) {
  try {
    await navigator.clipboard.writeText(field?.value ?? '')
    toast(said)
  } catch {
    field?.select()
    toast('복사하지 못했습니다. 골라 둔 글을 길게 눌러 복사해 주세요.')
  }
}

/** 글을 파일로 내려받는다. 파일 이름 뒤에 오늘 날짜가 붙는다 */
export function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text]))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name}_${new Date().toLocaleDateString('sv')}.json`
  link.click()
  // 바로 지우면 저장이 시작되지 않을 수 있다
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** 이 화면이 보이는 동안만 ms 마다 부른다. 다른 창에 가렸다가 돌아오면 다음 차례를 기다리지 않고 바로 부른다 */
export function usePoll(load: () => void, ms: number) {
  const latest = useEffectEvent(load)
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') latest()
    }
    tick()
    const timer = setInterval(tick, ms)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [ms])
}

const CHOICES_MS = 5000
/** 고를 장면과 입력. OBS 와 붙거나 장면을 더하면 바뀌므로, 화면이 열려 있는 동안 다시 읽는다. 아직 못 읽었으면 choices 가 null */
export function useObsChoices() {
  const [read, setRead] = useState<{ choices: ObsChoices | null; why: string }>({
    choices: null,
    why: '',
  })
  usePoll(
    () =>
      void api.obsChoices().then(
        (choices) => setRead({ choices, why: '' }),
        (e: Error) => setRead({ choices: null, why: e.message }),
      ),
    CHOICES_MS,
  )
  return read
}
const keyOf = (r: ObsRef) => r.uuid || r.name

/** OBS 목록에서 고르기. 저장한 것이 목록에 없으면(지웠거나 다른 OBS) 그대로 보여 준다 */
export function Pick(p: {
  label: string
  hint: string
  /** 고르지 않은 것의 이름 */
  none?: string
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
        value={shown ? keyOf(shown) : ''}
        onChange={(e) => p.onChange(all.find((r) => keyOf(r) === e.target.value) ?? null)}
      >
        <option value="">{p.none ?? '고르지 않음'}</option>
        {all.map((r) => (
          <option key={keyOf(r)} value={keyOf(r)}>
            {`${r.name}${r === p.value && !found ? ' (OBS에 없음)' : ''}`}
          </option>
        ))}
      </select>
      <small>{p.hint}</small>
    </label>
  )
}

/** 저장하지 않은 칸이 있는 동안 적어 둔다. 없으면 edit 이 null. stays: 화면에서 사라져도 적던 글이 남는 것 */
export function useUnsaved(id: string, edit: Edit | null, stays = false) {
  const key = useStore((s) => `${!!s.board?.demo} ${id}`)
  useEffect(() => noteEdit(key, edit))
  useEffect(() => () => (stays ? undefined : noteEdit(key, null)), [key, stays])
}

/** 공개 범위의 이름을 저마다 다른 색으로. 글을 읽지 않고 지나쳐도 다른 때와 다른 것이 보이게 */
export const Openness = ({ name }: { name: string }) => (
  <b className="open" data-name={name}>
    {name}
  </b>
)

export function Qr({ text }: { text: string }) {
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

/** 0–1 막대. 색은 칸에 고정하고 보이는 길이만 바꿔, 커질수록 초록→노랑→빨강이 된다(OBS 막대와 같은 자리).
 *  옆의 숫자 글이 같은 내용을 말하므로 읽어 주는 프로그램에는 숨긴다 */
export const Bar = ({ value }: { value: number }) => (
  <div className="bar" aria-hidden>
    <i style={{ clipPath: `inset(0 ${(1 - value) * 100}% 0 0)` }} />
  </div>
)

/** 모듈 화면의 경고. 위의 띠에 이미 있는 것은 빼서, [괜찮음]을 누른 것만 남는다 */
export function Alerts({ module, list }: { module: string; list: Alert[] }) {
  const band = useStore((s) => s.board?.alerts)
  return list
    .filter((a) => !band?.some((b) => b.module === module && b.id === a.id))
    .map((a) => (
      <p key={a.id} className={`alert a-${a.level}`}>
        {a.text} <small>{when(a.at)}부터</small>
      </p>
    ))
}

export function Metrics({ list }: { list: Metric[] }) {
  if (!list.length) return null
  return (
    <dl className="metrics">
      {list.map((x) => (
        <div key={x.id}>
          <dt>{x.label}</dt>
          <dd>{x.value}</dd>
          {x.bar !== undefined && <Bar value={x.bar} />}
          <small>{x.sub}</small>
        </div>
      ))}
    </dl>
  )
}

/** 값을 넣어야 하는 동작의 칸. children 은 [실행] 옆에 둘 버튼 */
export function Fill(p: {
  a: Pick<ActionInfo, 'label' | 'params' | 'blocked'>
  send: (values: Params) => unknown
  children: ReactNode
}) {
  const { a, send, children } = p
  const [values, setValues] = useState<Params>({})
  return (
    <form
      className="form"
      aria-label={a.label}
      onSubmit={(e) => {
        e.preventDefault()
        void send(values)
      }}
    >
      {a.params?.map((p) => {
        const field = {
          required: !p.optional,
          value: values[p.id] ?? '',
          onChange: (e: { target: { value: string } }) =>
            setValues({ ...values, [p.id]: e.target.value }),
        }
        return (
          <label key={p.id}>
            <span>
              {p.label}
              {p.optional && ' (비워도 됨)'}
            </span>
            {p.type === 'choice' ? (
              <select {...field}>
                <option value="">고르지 않음</option>
                {p.options?.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <input {...field} />
            )}
          </label>
        )
      })}
      <div className="actions">
        <button className="primary" disabled={!!a.blocked}>
          실행
        </button>
        {children}
      </div>
    </form>
  )
}

/** 누르면 서버의 Hub.run 을 지난다. 화면에서 모듈을 직접 부르지 않는다 */
export function Actions({ module, list }: { module: string; list: ActionInfo[] }) {
  /** 값을 넣는 칸을 펼친 동작 */
  const [open, setOpen] = useState('')
  const can = useCan()
  if (!list.length || !can) return null
  const filling = list.find((a) => a.id === open)
  return (
    <>
      <div className="actions">
        {list.map((a) => (
          <div key={a.id} className="action">
            <button
              disabled={!!a.blocked}
              aria-expanded={a.params && a.id === open}
              onClick={() => (a.params ? setOpen(a.id) : void run(module, a.id))}
            >
              {a.label}
            </button>
            {/* 손가락으로 쓰는 화면에는 마우스를 올려 보는 설명이 없다 */}
            {a.blocked && <small>{a.blocked}</small>}
          </div>
        ))}
      </div>
      {filling && (
        <Fill
          key={open}
          a={filling}
          send={(values) => run(module, open, values).then((ok) => ok && setOpen(''))}
        >
          <button type="button" onClick={() => setOpen('')}>
            취소
          </button>
        </Fill>
      )}
    </>
  )
}
