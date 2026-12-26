// 예배 기록과 요약: 마친 회차에 적힌 것과 그 회차의 기록으로 규칙에 따라 글을 만든다. AI 는 쓰지 않는다.
// 저장하지 않고 볼 때마다 새로 만든다. 할 일을 표시하거나 뒤늦게 적힌 것이 바로 보인다.
import {
  BUTTONS,
  TODOS,
  type JournalItem,
  type NewJournal,
  type ReportView,
  type RunItem,
  type TodoId,
} from '../../../../packages/shared/api.ts'
import { HOWS } from '../../../../packages/shared/module.ts'
import type { Db } from '../db/db.ts'
import type { BroadcastModule } from '../modules/broadcast/broadcast.ts'
import { ON_AIR, PRIVATE } from '../modules/broadcast/onair.ts'
import { short } from '../modules/broadcast/prepare.ts'
import { kst, lufs, type Run } from '../modules/broadcast/runs.ts'
import { GONE, GONE_MS } from '../notify/notify.ts'

const DAYS = ['주일', '월', '화', '수', '목', '금', '토']
const TODO_IDS = Object.keys(TODOS) as TodoId[]
/** 기록과 회차 목록을 두는 기간 */
const KEEP_MS = 365 * 86_400_000
/** 마친 뒤 이만큼 있다가 보낸다. 누가 끝냈는지와 풀린 문제가 그 뒤에 적힌다 */
const SEND_MS = 15_000
/** 방송을 마친 뒤에 적은 「다음 사람에게」도 들어가게 이만큼마다, 이만큼 동안 다시 묻는다 */
const AGAIN_MS = 60_000
const AGAIN_FOR_MS = 2 * 60 * 60_000
const TELEGRAM = 'report.telegram'
/** 다른 프로그램에서 받은 기록이라는 표시. v0.10.0까지의 소리길 기록은 뒤에 /와 이름이 붙어 있고, 이름마다 하나씩 요약에 넣는다 */
const FROM_PROGRAM = 'program'

const hm = (t: number) => kst(t).slice(11, 16)
const secret = (run: Run) => run.seen?.privacy === 'private'
function length(ms: number) {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}초`
  const m = Math.round(s / 60)
  const rest = m % 60 ? ` ${m % 60}분` : ''
  return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${rest}`
}

/** 방송 중에 생긴 문제. 같은 것은 묶는다 */
function problems({ startedAt, endedAt }: Run, items: JournalItem[]) {
  type Problem = { text: string; at: number; count: number; ms: number }
  const all = new Map<string, Problem>()
  /** 아직 풀리지 않은 것과 생긴 때 */
  const open = new Map<string, { p: Problem; from: number }>()
  for (const { kind, module, ok, at, text, about } of items) {
    if (kind !== 'alert') continue
    const id = `${module}/${about || (ok ? text.slice(GONE.length) : text)}`
    const was = open.get(id)
    if (ok && was) {
      was.p.ms += Math.max(0, at - GONE_MS - was.from)
      open.delete(id)
    }
    // 심해지면 풀리기 전에 또 적힌다
    if (ok || was || at < startedAt || at > endedAt || text === PRIVATE) continue
    const key = `${module}/${text}`
    const p = all.get(key) ?? { text, at, count: 0, ms: 0 }
    p.count++
    all.set(key, p)
    open.set(id, { p, from: at })
  }
  const left = new Set([...open.values()].map((o) => o.p))
  return [...all.values()].map((p) => {
    // 뒤의 문장은 그때 할 일이라 지난 뒤에는 필요 없다
    const what = p.text.split('. ')[0].replace(/\.$/, '')
    // 끝까지 풀리지 않은 것은 얼마나 이어졌는지 모른다
    const time = left.has(p) ? '' : length(p.ms)
    const more = p.count > 1 ? [`${p.count}번`, time && `모두 ${time}`] : [time]
    const note = more.filter(Boolean).join(', ')
    return `문제: ${hm(p.at)} ${what}${note && `(${note})`}`
  })
}

/** items 는 그 회차의 기록, 오래된 것부터. before 는 견줄 지난번 회차 */
export function summarize(run: Run, service: string, items: JournalItem[], before?: Run) {
  const is = (i: JournalItem, label: string) =>
    i.kind === 'action' && i.module === 'broadcast' && i.text.startsWith(`${label}:`)
  // 켜지기 전에 끝내면 같은 회차로 다시 시작한다. 그만둔 시도는 이 방송의 것이 아니다
  const gaveUp = items.findLastIndex((i) => is(i, BUTTONS.end) && i.at < run.startedAt)
  const pressed = (label: string) =>
    items.slice(gaveUp + 1).filter((i) => i.ok && is(i, label) && !i.text.endsWith(ON_AIR))
  const who = (label: string, i: JournalItem | undefined) =>
    i ? [`${label} – ${i.who}${i.how && i.how !== 'button' ? `(${HOWS[i.how]})` : ''}`] : []
  const buttons = [
    ...who(BUTTONS.start, pressed(BUTTONS.start)[0]),
    ...who(BUTTONS.end, pressed(BUTTONS.end).at(-1)),
  ]
  const bad = problems(run, items)
  // 방송을 다시 이어 두 번 마쳤으면 나중 것이 처음부터의 기록이다
  const others = new Map(
    items
      .filter((i) => i.kind === 'note' && i.about?.split('/')[0] === FROM_PROGRAM)
      .map((i) => [`${i.module}/${i.about}`, i.text] as const),
  )
  const left = TODO_IDS.filter((id) => !run.did.includes(id)).map((id) => TODOS[id])
  const day = `${short(run.day)}(${DAYS[new Date(`${run.day}T00:00Z`).getUTCDay()]})`
  const { loud } = run
  const sound = loud && [
    `소리 평균: ${lufs(loud.average)}${loud.ms ? ` (${length(loud.ms)} 잼)` : ''}`,
    ...(before?.loud ? [`지난번(${short(before.day)}) ${lufs(before.loud.average)}`] : []),
  ]
  return [
    `[이음길] ${day} ${service}${secret(run) ? ' · 비공개 시험' : ''}`,
    `방송 ${hm(run.startedAt)} – ${hm(run.endedAt)} (${length(run.endedAt - run.startedAt)})` +
      (run.peak ? ` · 가장 많을 때 ${run.peak}명` : ''),
    ...(sound ? [sound.join(' · ')] : []),
    ...(bad.length ? bad : ['문제: 없음']),
    // OBS 에서 직접 시작하고 끝냈으면 누가 했는지 모른다
    ...(buttons.length ? [`버튼: ${buttons.join(', ')}`] : []),
    ...others.values(),
    `남은 일: ${left.join(', ') || '없음'}`,
  ].join('\n')
}

type Options = {
  db: Db
  broadcast: BroadcastModule
  /** 흐른 시간만 재는 시계 */
  steady: () => number
  send: (text: string) => unknown
  /** 그동안 다른 프로그램에서 바꾼 것과 남긴 글. 프로그램마다 하나 */
  gather: (from: number, to: number) => Promise<{ module: string; text: string }[]>
  journal: (item: NewJournal) => void
}

export function createReport({ db, broadcast, steady, send, gather, journal }: Options) {
  const { prepare, youtube, air } = broadcast
  let cleaned = false
  // shortcut: 기억만 한다. 마치고 15초 안에 이음길을 끄면 보내지 않는다. 그래서 놓치는 일이 잦으면 DB 에 적는다
  // 다시 묻는 것(until)도 이음길을 끄거나 연습 모드를 켜면 그친다
  let due: { key: string; at: number; until?: number } | undefined

  /** 마친 회차, 새것부터. 기록을 지운 회차는 문제가 없었던 것처럼 보이므로 뺀다 */
  const finished = () =>
    prepare
      .all()
      .filter((r) => r.state === 'done' && r.startedAt > youtube.clock() - KEEP_MS)
      .toSorted((a, b) => b.startedAt - a.startedAt)
  const find = (key: unknown) => finished().find((r) => r.key === key)
  /** 음량을 견줄 지난번: 같은 예배에서 이보다 먼저 한, 비공개 시험이 아닌 것 */
  const last = (run: Run) =>
    finished().find(
      (r) => r.service === run.service && r.startedAt < run.startedAt && r.loud && !secret(r),
    )
  /** 그 회차와 같은 날에 다른 방송을 준비해 두었는지. 이미 마친 것(아침의 시험, 다시 고른 앞 예배)은 아니다 */
  const preparedAfter = (key: string) => {
    const { key: next, day, broadcastId, state } = prepare.current()
    return next !== key && day === find(key)?.day && !!broadcastId && state !== 'done'
  }
  const textOf = (run: Run) =>
    summarize(run, prepare.serviceOf(run).name, db.journal(-1, run.key).toReversed(), last(run))
  const view = (run: Run): ReportView => ({ text: textOf(run), did: run.did })
  const sends = () => db.getSetting(TELEGRAM) === '1'

  /** 다른 프로그램은 나중에 꺼질 수 있어, 마친 직후에 받아 기록에 남긴다. 다시 물은 것은 달라졌을 때만 남긴다 */
  async function finish(run: Run, again: boolean) {
    const { key: service, startedAt, endedAt } = run
    const got = await gather(startedAt, endedAt)
    const old = db.journal(-1, service)
    for (const { module, text } of got) {
      const last = old.find((i) => i.module === module && i.about === FROM_PROGRAM)
      if (last?.text === text) continue
      journal({
        ...{ service, kind: 'note', module, who: '이음길', how: '', text, ok: true },
        about: FROM_PROGRAM,
      })
    }
    if (!again && sends()) send(textOf(run))
  }

  return {
    sends,
    setSends: (on: boolean) => db.setSetting(TELEGRAM, on ? '1' : ''),
    list: (): RunItem[] =>
      finished().map((r) => ({
        ...{ key: r.key, day: r.day, service: prepare.serviceOf(r).name, sermon: r.sermon },
        ...{ at: r.startedAt, secret: secret(r) },
      })),
    view(key: unknown) {
      const run = find(key)
      return run ? view(run) : null
    },
    setTodo(key: unknown, id: unknown, on: boolean): ReportView {
      const run = find(key)
      const todo = TODO_IDS.find((t) => t === id)
      if (!run || !todo) throw new Error('이 회차를 찾지 못했습니다.')
      prepare.did(run, todo, on)
      return view(run)
    },
    /** 방송을 마쳤다. 켜진 적이 없어 준비된 상태로 되돌린 것은 요약하지 않는다 */
    ended(run: Run) {
      if (run.state === 'done') due = { key: run.key, at: steady() + SEND_MS }
    },
    /** 1초마다 부른다 */
    tick() {
      // 다음 방송이 나가면 그만 묻는다. 그 예배의 글이 앞 예배에 들어가지 않게
      if (due?.until && (steady() > due.until || air.onAir())) due = undefined
      // 소리지기의 체크는 하루에 하나라, 다음 예배를 준비하며 고친 것이 앞 예배의 것을 덮지 않게
      // 같은 날의 다음 방송을 준비하면 바로 한 번만 더 묻고 그친다
      const over = !!due?.until && preparedAfter(due.key)
      if (due && (over || steady() >= due.at)) {
        const { key, until } = due
        const run = find(key)
        due = undefined
        if (run && !over)
          due = { key, at: steady() + AGAIN_MS, until: until ?? steady() + AGAIN_FOR_MS }
        // 받는 사이에 이음길을 끄면 DB 가 닫혀 적지 못한다
        if (run) void finish(run, !!until).catch(() => {})
      }
      // PC 시계가 앞서 있으면 남길 기록까지 지우므로 유튜브의 시각을 안 뒤에, 켤 때마다 한 번 한다
      if (cleaned || !youtube.timed() || air.onAir()) return
      cleaned = true
      db.dropJournal(youtube.clock() - KEEP_MS, youtube.clock())
    },
  }
}
