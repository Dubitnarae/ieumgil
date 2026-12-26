// 방송 준비: 유튜브에 방송을 만들어 전용 키에 걸고, 재생목록에 넣고, 썸네일을 올린다. 썸네일 바꾸기와 지난 회차 정리도 여기서 한다.
// 유튜브에 쓰는 것은 회차에 ID 를 적어 둔 방송에만 한다. 목록에서 본 다른 방송은 읽기만 한다(절대 규칙 5).
// 단계가 끝날 때마다 저장하고, 이미 된 일은 유튜브에 물어보고 건너뛴다. 그래서 실패하거나 이음길이 꺼져도 다시 누르면
// 이어서 하고, 방송은 하나만 생긴다.
import {
  PRIVACIES,
  privacyName,
  RUN_STATES,
  STEPS,
  type LastBroadcast,
  type RunView,
  type ServiceSettings,
  type StepId,
  type StepResult,
  type TodoId,
} from '../../../../../packages/shared/api.ts'
import type {
  ActionInfo,
  ActionResult,
  Alert,
  By,
  Metric,
  Param,
  Params,
} from '../../../../../packages/shared/module.ts'
import { makeTitle, swapSermon, titleProblem } from '../../../../../packages/shared/title.ts'
import type { Db } from '../../db/db.ts'
import { scrub, type Log } from '../../log.ts'
import { openPictures } from './pictures.ts'
import {
  dayOf,
  kst,
  newRun,
  noBroadcast,
  openRuns,
  runDay,
  timeOf,
  type Attempt,
  type Kept,
  type Run,
} from './runs.ts'
import { YoutubeError, type Broadcast, type YoutubeApi } from './youtube-api.ts'
import type { Youtube } from './youtube.ts'

const MIN = 60_000
/** Hub 는 20초까지만 기다린다. 그 전에 먼저 답하고 일은 끝까지 한다 */
const REPLY_MS = 15_000
/** 방금 만든 방송이 유튜브 목록에 나올 때까지 기다려 주는 시간 */
const SHOW_MS = 30_000
/** 시작한 지 이만큼 지난 송출 중 회차는 끝내는 것을 잊은 것으로 본다 */
const LEFT_MS = 480 * MIN
/** 방송을 마치고 이만큼은 다음 예배로 넘어가지 않는다. 누가 끝냈는지와 풀린 경고가 그 회차에 적히게 */
const SETTLE_MS = MIN
/** 끝 시각이 지났어도 방금 만든 방송은 이만큼 기다린다. 잘못 끝내고 다시 준비한 것이 넘어가지 않게 */
const AGAIN_MS = 30 * MIN
/** 마친 예배를 다시 골라 둔 것은 다음 예배보다 이만큼 앞서 푼다 */
const BACK_MS = 60 * MIN
const ORDER = Object.keys(STEPS) as StepId[]
/** 송출을 시작하기 전의 상태. 이때만 고치고 지운다 */
const BEFORE = ['created', 'ready']
const OVER = ['complete', 'revoked']
const PARAMS: Param[] = [
  { id: 'sermon', label: '설교 제목', type: 'text' },
  // 토요일에 미리 준비할 때는 아직 모를 수 있다
  { id: 'passage', label: '성경 본문', type: 'text', optional: true },
]

const NO_KEY = '이음길 전용 스트림 키가 없습니다. 설정 → 유튜브에서 먼저 만들어 주세요.'
const NOT_YET =
  '방금 만든 방송이 유튜브 목록에 아직 안 보일 수 있습니다. 30초 뒤에 다시 눌러 주세요.'
const STARTED = '송출을 시작한 방송이라 제목은 [라이브 제목 바꾸기]로 바꿔 주세요.'
/** 지난번에 끝내지 않고 둔 방송 */
export const LEFT =
  '지난번에 끝내지 않은 방송이 있습니다. [방송 종료]를 누르고 [방송 준비]부터 해 주세요.'
const KEY_CHANGED =
  '유튜브에서 이음길 전용 스트림 키가 바뀌었습니다. 설정 → 유튜브에서 [새 전용 키로 바꾸기]와 [OBS에 넣기]를 누른 뒤 다시 눌러 주세요.'
const FINISHED = '이 회차의 방송은 이미 끝났습니다. 한 번 더 누르면 새 방송을 하나 더 만듭니다.'

const no = (text: string): ActionResult => ({ ok: false, need: 'no', text })
const done = (text = ''): StepResult => ({ state: 'done', text })
const skipped = (text: string): StepResult => ({ state: 'skipped', text })
/** '2026-12-27' → '12/27' */
export const short = (day: string) => day.slice(5).split('-').map(Number).join('/')

/** 이음길이 만든 방송을 읽는다. 유튜브에 없으면 undefined 이고, 끊김처럼 못 읽은 것은 오류다 */
export const find = (api: YoutubeApi, id: string) =>
  api.broadcast(id).catch((e: YoutubeError) => {
    if (e.status === 404) return undefined
    throw e
  })
/** 유튜브의 상태를 회차의 상태로 */
export const stateAt = ({ lifeCycleStatus: s }: Pick<Broadcast, 'lifeCycleStatus'>) =>
  BEFORE.includes(s) ? 'planned' : OVER.includes(s) ? 'done' : 'live'

/** job 이 ms 안에 끝나지 않으면 먼저 답하고, 일은 끝까지 한다. 그 뒤의 결과는 later 로 준다 */
export async function early(
  job: Promise<ActionResult>,
  ms: number,
  text: string,
  later: (r: ActionResult) => void = () => {},
) {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<ActionResult>((answer) => {
    timer = setTimeout(() => {
      job.then(later, (e: Error) => later(no(e.message)))
      answer({ ok: true, text })
    }, ms)
  })
  try {
    return await Promise.race([job, late])
  } finally {
    clearTimeout(timer)
  }
}

type Options = {
  db: Db
  /** 넣어 둔 썸네일 그림을 두는 폴더 */
  folder: string
  youtube: Youtube
  /** 전용 스트림의 ID. 쓸 수 있는 전용 키가 없으면 빈 글 */
  streamId: () => string
  /** 유튜브에서 읽은 전용 스트림의 키가 보관한 것과 같은지 */
  sameKey: (key: string) => boolean
  /** OBS 가 송출 중인지 */
  streaming: () => boolean
  log: Log
  now: () => number
  /** 보이는 것이 바뀌었을 때 */
  change: () => void
  replyMs?: number
}
/** [방송 준비]를 한 번 누른 일. 로그인이나 설정이 도중에 바뀌어도 처음 값으로 끝까지 한다 */
type Job = {
  api: YoutubeApi
  run: Run
  service: ServiceSettings
  /** 전용 스트림의 ID */
  stream: string
  title: string
  /** 유튜브에 있는 예정 방송과 지금 방송 중인 것 */
  all: Broadcast[]
  /** all 을 읽기 시작한 때(유튜브 시계) */
  readAt: number
  /** 이 회차의 방송 */
  mine?: Broadcast
}
type Action = Pick<ActionInfo, 'label' | 'params'> & {
  /** 지금 할 수 없는 이유. 할 수 있으면 빈 글 */
  blocked: () => string
  confirm?: () => string | undefined
  run: (params: Params) => Promise<ActionResult>
  /** 오래 걸릴 때 먼저 하는 답. 없으면 끝까지 기다린다(너무 길면 Hub 가 안 됨으로 답한다) */
  late?: string
}

/** 예배 하나와 그 예배를 할 날 */
type Turn = { service: ServiceSettings; day: string }

export type Prepare = ReturnType<typeof createPrepare>

export function createPrepare(o: Options) {
  const { youtube, streamId, sameKey, streaming, log, now, change, replyMs = REPLY_MS } = o
  const runs = openRuns(o.db, now)
  const pictures = openPictures(o.folder)
  /** 지금 하는 단계. 저장하지 않는다 */
  let doing: { run: string; step: StepId } | undefined
  let closed = false

  const channelId = () => youtube.view().channel?.id ?? ''
  /** 다른 채널에서 만든 방송이 적힌 회차. 지금 채널에서는 그 방송이 없는 것으로 본다 */
  const foreign = (run: Run) => !!run.channelId && !!channelId() && run.channelId !== channelId()
  /** 전용 키를 새로 만들어, 방송이 앞의 키에 걸려 있는 회차 */
  const unbound = (run: Run) => run.state === 'ready' && !!streamId() && run.streamId !== streamId()

  // ── 어느 예배를 다룰지 ───────────────────────────────────
  const serviceOf = (run: Pick<Run, 'service'>) => runs.of(run.service)
  /** 예배마다 이번에 할 날 하나씩, 차례대로. 방송을 만든 오늘 것은 끝났어도 자정까지 들어 있다 */
  function turns(): Turn[] {
    const all = runs.all()
    return runs
      .list()
      .flatMap((service) => {
        // 하나 더 만드는 중이면 마지막 회차에는 아직 방송이 없으므로 그날 것을 모두 본다.
        // 답을 못 받은 만들기도 방송이 생겼을 수 있다
        const made = (d: string) =>
          all.some(
            (r) =>
              r.service === service.id &&
              r.day === d &&
              !foreign(r) &&
              !!(r.broadcastId || r.attempt),
          )
        const day = runDay(youtube.clock(), service, made, (d) => runs.off(service, d))
        return day ? { service, day } : []
      })
      .toSorted((a, b) => startOf(a) - startOf(b))
  }
  const startOf = ({ service, day }: Turn) => timeOf(day, service.start)
  /** 끝 시각이 지나 다음 예배로 넘어가도 되는지 */
  function passed({ service, day }: Turn) {
    const t = youtube.clock()
    if (t < timeOf(day, service.end)) return false
    const run = runs.get(service.id, day)
    const again = run?.state === 'planned' || run?.state === 'ready'
    return !(again && t - run.madeAt < AGAIN_MS)
  }
  /** 때에 맞는 예배. 오늘 더 할 것이 없으면 자정까지는 마지막에 한 것이다 */
  function due(all: Turn[]): Turn {
    const next = all.find((x) => !passed(x))
    const last = all.findLast(passed)
    // 매주 하는 예배가 하나는 있어 둘 다 없을 수는 없다
    return next && (next.day === dayOf(youtube.clock()) || !last) ? next : last!
  }
  /** 사람이 고른 예배. 마친 예배로 돌아간 것은 다음 예배가 가까워지면 푼다 */
  function picked(all: Turn[]): Turn | undefined {
    const want = runs.picked()
    const turn = want && all.find((x) => x.service.id === want.service && x.day === want.day)
    if (!turn || !passed(turn)) return turn
    const next = due(all)
    return passed(next) || startOf(next) - youtube.clock() > BACK_MS ? turn : undefined
  }
  /** 사람이 고른 것 때문에 때에 맞는 예배가 아닌 것을 다루는지 */
  function chosen() {
    const all = turns()
    const turn = picked(all)
    return !!turn && turn !== due(all)
  }
  type Which = Pick<Run, 'service' | 'day'>
  /** 이음길이 마친 것으로 적은 때. 스튜디오에서 먼저 끝냈으면 endedAt 은 그보다 앞이다 */
  const closedAt = new Map<string, number>()
  /** 방금 마친 회차 */
  const just = () =>
    runs
      .all()
      .findLast(
        (r) =>
          r.state === 'done' &&
          !foreign(r) &&
          Math.abs(youtube.clock() - (closedAt.get(r.key) ?? r.endedAt)) < SETTLE_MS,
      )
  function which(): Which {
    // 송출 중인 것은 날짜가 바뀌어도 마칠 때까지 그것이다
    const on = runs.all().findLast((r) => r.state === 'live' && !foreign(r)) ?? just()
    if (on) return on
    const all = turns()
    const { service, day } = picked(all) ?? due(all)
    return { service: service.id, day }
  }
  /** 지금 다루는 회차. 아직 아무것도 하지 않았으면 저장하지 않은 새 것이다 */
  function current(): Run {
    const { service, day } = which()
    return runs.get(service, day) ?? newRun(service, day)
  }
  function save(run: Run) {
    // 끄는 중이면 여기서 멈춘다. 다시 켜서 누르면 저장해 둔 데서 이어진다
    if (closed) throw new Error('이음길을 끄는 중입니다.')
    runs.put(run)
    change()
  }
  /** 예배 후 할 일을 했는지 적는다 */
  function did(run: Run, id: TodoId, on: boolean) {
    run.did = [...run.did.filter((d) => d !== id), ...(on ? [id] : [])]
    save(run)
  }
  const stale = (run: Run) => run.state === 'live' && youtube.clock() - run.startedAt > LEFT_MS
  /** 예정 시각이 오늘이거나 앞날인지. 사람이 스튜디오에서 다른 날로 미뤘을 수 있다 */
  const ahead = (run: Run, b: Broadcast) => {
    const at = Date.parse(b.scheduledStartTime)
    const day = dayOf(youtube.clock())
    // 오늘 예배의 것은 예정 시각이 지났으면 앞날이 아니다
    return !!at && (run.day === day ? at > youtube.clock() : dayOf(at) >= day)
  }
  /** 때가 지났는데 송출한 적이 없는 방송. 오늘 것은 끝 시각이 지나고 다른 예배로 넘어갔을 때부터다 */
  function past() {
    const day = dayOf(youtube.clock())
    const gone = (r: Run) =>
      r.day < day ||
      (r.day === day && youtube.clock() >= timeOf(day, serviceOf(r).end) && r.key !== current().key)
    return runs
      .all()
      .filter(
        (r) =>
          !!r.broadcastId &&
          (r.state === 'planned' || r.state === 'ready') &&
          !foreign(r) &&
          gone(r),
      )
  }

  // ── 방송 준비의 단계 ─────────────────────────────────────
  /** 예정 시각. 유튜브는 지난 시각을 받지 않으므로, 지났거나 코앞이면(late) 지금부터 2분 뒤로 한다 */
  function startAt({ run, service }: Job) {
    const t = youtube.clock()
    const planned = timeOf(run.day, service.start)
    return planned > t + MIN
      ? { at: planned, late: false }
      : { at: Math.ceil(t / 1000) * 1000 + 2 * MIN, late: true }
  }

  /** 방송을 만들어 지금 전용 키에 걸어 둔 회차인지. 재생목록이나 썸네일에서 멈췄어도 송출은 할 수 있다 */
  const startable = (run: Run) =>
    (run.state === 'ready' || run.state === 'planned') &&
    !!run.broadcastId &&
    !foreign(run) &&
    !!streamId() &&
    run.streamId === streamId()

  /** 유튜브에 있는 예정 방송과 방송 중인 것을 모두 읽고, 같은 키에 걸린 다른 방송이 있으면 그 글을 함께 준다 */
  async function others(api: YoutubeApi, stream: string, mine: string) {
    const lists = [await api.broadcasts('upcoming'), await api.broadcasts('active')]
    if (lists.some((l) => l.more))
      throw new Error(
        '예약 방송이 너무 많아 같은 키의 방송이 있는지 다 보지 못했습니다. 스튜디오의 콘텐츠 → 라이브에서 안 쓰는 것을 지워 주세요.',
      )
    // 두 목록을 읽는 사이에 켜진 방송은 양쪽에 다 있다
    const all = [...new Map(lists.flatMap((l) => l.items).map((b) => [b.id, b])).values()]
    const found = all.filter((b) => b.boundStreamId === stream && b.id !== mine)
    return { all, clash: found.length ? clashText(found) : '' }
  }

  /** 같은 키에 걸린 방송이 무엇이고 어떻게 하면 되는지. 이음길은 고치거나 지우지 않는다 */
  function clashText(found: Broadcast[]) {
    const each = found.slice(0, 3).map((b) => {
      const at = Date.parse(b.scheduledStartTime)
      const when = at ? `${short(dayOf(at))} ${kst(at).slice(11, 16)}` : '시각 모름'
      const run = runs.all().find((r) => r.broadcastId === b.id)
      const live = !BEFORE.includes(b.lifeCycleStatus)
      const what = `「${b.title}」(${when} ${live ? '시작, 지금 방송 중' : '예정'}, ${run ? '이음길이 만든 방송' : '사람이 만든 방송'})`
      if (live) return `${what}: 스튜디오에서 그 방송을 끝낸 뒤 다시 눌러 주세요.`
      // 끊긴 방송은 앞의 키에 걸려 있어, 키를 바꾸면 다시 이을 수 없다
      if (current().state === 'live') return `${what}: 스튜디오의 콘텐츠 → 라이브에서 지워 주세요.`
      if (run && past().includes(run) && !ahead(run, b))
        return `${what}: [지난 회차 정리]를 누르면 지웁니다.`
      if (run && run.key !== current().key && run.service === current().service)
        return `${what}: 이 예배의 날을 바꾸기 전에 준비한 방송입니다. 스튜디오의 콘텐츠 → 라이브에서 지운 뒤 다시 눌러 주세요.`
      if (run && run.key !== current().key)
        return `${what}: 이음길은 한 번에 한 예배만 준비합니다. 그 방송을 마친 뒤에 준비해 주세요. 하지 않을 방송이면 스튜디오의 콘텐츠 → 라이브에서 지워 주세요.`
      return `${what}: 스튜디오의 콘텐츠 → 라이브에서 지우거나, 설정에서 [새 전용 키로 바꾸기]를 눌러 주세요.`
    })
    const more = found.length > 3 ? ` 그 밖에 ${found.length - 3}개가 더 있습니다.` : ''
    return `같은 키에 다른 방송이 걸려 있습니다. ${each.join(' ')}${more}`
  }

  /** 유튜브에서 읽은 제목과 공개 범위를 회차에 적는다 */
  function look(run: Run, b: Broadcast) {
    run.title = b.title
    run.seen = { privacy: b.privacyStatus, at: now() }
  }
  /** 유튜브에서 읽은 상태를 회차에 적는다. 이음길이 보지 못한 사이에 시작하거나 끝났으면 유튜브의 시각을 쓴다 */
  function mark(run: Run, b: Broadcast) {
    run.state = stateAt(b)
    if (run.state === 'planned') Object.assign(run, { startedAt: 0, endedAt: 0 })
    else run.startedAt ||= Date.parse(b.actualStartTime) || youtube.clock()
    if (run.state === 'done') run.endedAt ||= Date.parse(b.actualEndTime) || youtube.clock()
  }
  /** 이 방송을 회차의 것으로 적는다. 여기 적힌 방송만 이음길이 만든 것이다 */
  function own(run: Run, b: Broadcast, privacy: Run['privacy']) {
    look(run, b)
    run.broadcastId = b.id
    run.madeAt = youtube.clock()
    run.attempt = undefined
    run.privacy = privacy
    save(run)
  }

  /** 만들기를 불렀는데 답을 못 받았던 방송을 2단계에서 읽은 목록에서 찾는다. 없는 것이 확실하면 undefined */
  function lost({ run, all, readAt }: Job, a: Attempt) {
    const owned = new Set(runs.all().map((r) => r.broadcastId))
    const found = all.filter(
      (b) =>
        b.title === a.title &&
        Date.parse(b.scheduledStartTime) === a.start &&
        // 사람이 미리 만들어 둔 것은 이어받지 않는다. 1분은 유튜브가 시각을 초까지만 적는 것까지 넉넉히 본 것이다
        Date.parse(b.publishedAt) >= a.at - MIN &&
        !owned.has(b.id) &&
        // 답을 못 받은 방송은 아직 키에 걸지 못했다
        !b.boundStreamId &&
        // 이음길은 늘 이렇게 만든다. 스튜디오에서 만든 것과 가려낸다
        b.autoStart &&
        !b.autoStop,
    )
    if (found.length > 1)
      throw new Error(
        '제목과 시각이 같은 방송이 유튜브에 둘 이상 있습니다. 스튜디오의 콘텐츠 → 라이브에서 하나만 남기고 다시 눌러 주세요.',
      )
    if (found.length) return found[0]
    if (readAt - a.at < SHOW_MS) throw new Error(NOT_YET)
    run.attempt = undefined
    save(run)
    return undefined
  }

  async function insert(j: Job) {
    const { api, run, service, title } = j
    const start = startAt(j).at
    const { privacy } = service
    // 부르기 전에 저장한다. 저장하지 못하면 만들지 않는다
    run.attempt = { at: youtube.clock(), title, start, privacy }
    save(run)
    let made: Broadcast
    try {
      made = await api.insertBroadcast({
        title,
        scheduledStartTime: kst(start),
        description: service.description,
        categoryId: service.category,
        privacyStatus: privacy,
      })
    } catch (e) {
      // 확실히 안 만들어졌을 때만 잊는다. 모르면 두었다가 다음에 누를 때 유튜브에서 먼저 찾는다
      if (e instanceof YoutubeError && !e.maybe) {
        run.attempt = undefined
        save(run)
      }
      throw e
    }
    own(run, made, privacy)
    return made
  }

  /** 만들어 둔 방송을 지금 값에 맞춘다. 송출을 시작하기 전에만 부른다. 한 일을 글로 돌려준다 */
  async function edit(j: Job, b: Broadcast) {
    const { api, run, service, title } = j
    const said: string[] = []
    const start = startAt(j)
    if (b.title !== title || (!start.late && Date.parse(b.scheduledStartTime) !== start.at)) {
      // 사람이 스튜디오에서 적은 설명과 분류가 지워지지 않게 방금 읽은 것을 함께 보낸다
      await api.editBroadcast(b.id, {
        title,
        scheduledStartTime: kst(start.at),
        description: b.description,
        categoryId: b.categoryId,
        scheduledEndTime: b.scheduledEndTime,
      })
      run.title = title
      said.push('제목과 시각을 고쳤습니다')
    }
    // 설정을 바꿨을 때만 고친다. 스튜디오에서 사람이 바꾼 공개 범위는 그대로 둔다
    if (service.privacy !== run.privacy) {
      if (b.privacyStatus !== service.privacy) {
        await api.setPrivacy(b.id, service.privacy)
        run.seen = { privacy: service.privacy, at: now() }
        said.push(`공개 범위를 「${PRIVACIES[service.privacy]}」로 바꿨습니다`)
      }
      run.privacy = service.privacy
    }
    return said
  }

  // 찾은 것을 외워 두지 않는다. 사람이 이름을 바꾸고 새로 만들면 옛 목록에 넣게 된다
  async function playlistOf({ api, service }: Job) {
    const { items } = await api.playlists()
    const same = items.filter((p) => p.title === service.playlist)
    // 재생목록은 만들지 않는다. 채널에 새 목록이 생기는 것은 사람이 정할 일이다
    if (!same.length)
      throw new Error(
        `재생목록 「${service.playlist}」을(를) 찾지 못했습니다. 유튜브에서 만들거나 설정 → 예배 종류에서 이름을 맞춰 주세요.`,
      )
    if (same.length > 1)
      throw new Error(
        `이름이 「${service.playlist}」인 재생목록이 둘 이상입니다. 유튜브에서 하나만 남기거나 이름을 바꿔 주세요.`,
      )
    return same[0].id
  }

  /** 넣어 둔 그림을 올린다. 이미 올린 그림이면 false */
  async function upload(api: YoutubeApi, run: Run) {
    const { data, type, sha } = pictures.read(run.thumbnail!)
    if (run.uploaded === sha) return false
    await api.setThumbnail(run.broadcastId, type, data)
    run.uploaded = sha
    // 설교 전에 올린 것은 임시 그림이다
    if (run.state === 'done' || (run.state === 'live' && run.sermonAt)) did(run, 'thumbnail', true)
    else save(run)
    return true
  }

  const todo: Record<StepId, (j: Job) => Promise<StepResult>> = {
    async key({ api, run, stream }) {
      const found = await api.stream(stream)
      if (!found) throw new YoutubeError('liveStreams.list', 404, 'liveStreamNotFound')
      if (!sameKey(found.key)) throw new Error(KEY_CHANGED)
      // PC 시계가 크게 틀렸으면 유튜브의 답을 하나 받은 지금에야 날짜를 바로 안다
      const real = which()
      if (real.day !== run.day || real.service !== run.service) {
        run.pressedAt = 0
        throw new Error('예배 날짜를 다시 확인했습니다. 화면의 날짜를 보고 한 번 더 눌러 주세요.')
      }
      return done()
    },
    async clash(j) {
      j.readAt = youtube.clock()
      const { all, clash } = await others(j.api, j.stream, j.run.broadcastId)
      j.all = all
      if (clash) throw new Error(clash)
      // 하라는 대로 스튜디오에서 지운 다른 예배의 방송을 잊는다. 두면 준비된 예배로 되살아난다
      for (const r of runs.all()) {
        if (r === j.run || !startable(r) || all.some((b) => b.id === r.broadcastId)) continue
        // 방금 만든 것은 아직 안 보일 수 있다
        if (j.readAt - r.madeAt < SHOW_MS || (await find(j.api, r.broadcastId))) continue
        log.add('prepare-gone', { run: r.key })
        Object.assign(r, noBroadcast(), { state: 'removed' })
        save(r)
      }
      return done('없습니다')
    },
    async make(j) {
      const { api, run, service } = j
      const said: string[] = []
      if (run.broadcastId) {
        // 방금 읽은 목록에 없을 때만 따로 묻는다. 둘 다에 없어야 지워진 것이다
        j.mine = j.all.find((b) => b.id === run.broadcastId) ?? (await find(api, run.broadcastId))
        if (!j.mine) {
          // 방금 만든 것은 아직 안 보일 수 있다. 지워진 줄 알고 또 만들면 방송이 둘이 된다
          if (youtube.clock() - run.madeAt < SHOW_MS) throw new Error(NOT_YET)
          log.add('prepare-gone', { run: run.key })
          Object.assign(run, noBroadcast(), { state: 'planned' })
          save(run)
          said.push('유튜브에서 지워진 방송이라 새로 만들었습니다')
        }
      } else if (run.attempt) {
        const { privacy } = run.attempt
        j.mine = lost(j, run.attempt)
        if (j.mine) {
          own(run, j.mine, privacy)
          said.push('앞서 답을 받지 못한 방송을 찾아 이어받았습니다')
        }
      }
      if (j.mine) {
        // 준비하는 사이에 사람이 OBS 에서 시작했다. 이 방송이 나가는 것이 아니면 고치지 않고, 고쳤다고 하지도 않는다
        if (streaming()) {
          if (run.state === 'live') return skipped(STARTED)
          throw new Error(
            '그사이 OBS가 송출을 시작해 제목과 시각을 고치지 않았습니다. 송출이 끝난 뒤 다시 눌러 주세요.',
          )
        }
        mark(run, j.mine)
        look(run, j.mine)
        if (run.state === 'done') throw new Error(FINISHED)
        if (run.state === 'live') return skipped(STARTED)
        said.push(...(await edit(j, j.mine)))
        if (!said.length) said.push('이미 만들어 두었습니다')
      } else {
        j.mine = await insert(j)
        if (!said.length) said.push('새로 만들었습니다')
      }
      if (service.category && j.mine.categoryId !== service.category)
        said.push('카테고리는 스튜디오에서 확인해 주세요')
      return done(said.join('. '))
    },
    async bind({ api, run, stream, mine }) {
      if (run.state === 'live') return skipped('송출을 시작한 방송이라 그대로 둡니다')
      const already = mine!.boundStreamId === stream
      if (!already) await api.bindBroadcast(run.broadcastId, stream)
      run.streamId = stream
      return done(already ? '이미 연결되어 있습니다' : '연결했습니다')
    },
    async playlist(j) {
      const { api, run, service } = j
      if (!service.playlist) return skipped('정한 재생목록이 없습니다')
      const id = await playlistOf(j)
      if (await api.inPlaylist(id, run.broadcastId)) return done('이미 들어 있습니다')
      await api.addToPlaylist(id, run.broadcastId)
      return done(`「${service.playlist}」에 넣었습니다`)
    },
    async thumbnail({ api, run }) {
      if (!run.thumbnail) return skipped('넣어 둔 그림이 없습니다')
      return done((await upload(api, run)) ? '올렸습니다' : '이미 올린 그림입니다')
    },
    address: async () => done('[주소 복사]로 복사할 수 있습니다'),
  }

  async function prepare({ sermon = '', passage = '' }: Params): Promise<ActionResult> {
    const last = current()
    const service = serviceOf(last)
    // 끝난 방송(미리 한 시험, 실수로 끝낸 것)은 다시 켤 수 없으므로 새 회차로 하나 더 만든다. 버튼이 먼저 확인을 받는다
    const run = last.state === 'done' && !foreign(last) ? runs.again(last) : last
    const title = makeTitle(sermon, run.day, service.name)
    const wrong = titleProblem(title)
    if (wrong) return no(wrong)
    const j: Job = {
      api: youtube.api(),
      run,
      service,
      stream: streamId(),
      title,
      all: [],
      readAt: 0,
    }
    if (foreign(run)) Object.assign(run, noBroadcast(), { state: 'planned' })
    // 끝까지 가야 준비됨이다. 송출 중과 마침은 유튜브에서 다시 읽을 때까지 그대로 둔다
    if (run.state === 'ready' || run.state === 'removed') run.state = 'planned'
    run.channelId = channelId()
    run.pressedAt = now()
    run.steps = {}
    run.sermon = sermon.trim()
    run.passage = passage.trim()
    run.preacher = service.preacher
    let step = ORDER[0]
    try {
      for (step of ORDER) {
        doing = { run: run.key, step }
        save(run)
        run.steps[step] = await todo[step](j)
      }
      if (run.state === 'planned') run.state = 'ready'
      save(run)
    } catch (e) {
      const why = (e as Error).message
      log.add('prepare-fail', { run: run.key, step, why: scrub(why) })
      run.steps[step] = { state: 'failed', text: why }
      save(run)
      return no(`「${STEPS[step]}」에서 멈췄습니다. ${why}`)
    } finally {
      doing = undefined
    }
    log.add('prepare', { run: run.key, state: run.state })
    if (run.state === 'live')
      return j.mine!.title === title
        ? { ok: true, already: true, text: '이미 송출을 시작한 방송입니다.' }
        : no(STARTED)
    const only = run.seen?.privacy === 'private' ? ' 비공개라 다른 사람은 볼 수 없습니다.' : ''
    return { ok: true, text: `방송을 준비했습니다: 「${title}」.${only}` }
  }

  // ── 송출 중 제목 바꾸기 ──────────────────────────────────
  /** title 은 화면에서 확인한 새 제목 전체, was 는 그때 유튜브에 있던 제목. 없으면 지금 제목에서 설교 제목만 바꾼다 */
  async function rename(p: Params): Promise<ActionResult> {
    const { sermon = '', passage = '', title = '', was = '' } = p
    const run = current()
    const api = youtube.api()
    const b = await find(api, run.broadcastId)
    if (!b) return no('유튜브에서 이 방송을 찾지 못했습니다.')
    look(run, b)
    save(run)
    // 확인한 뒤에 사람이 스튜디오에서 부제를 붙였으면 그것이 지워진다
    if (was && b.title !== was)
      return no(
        `그사이 유튜브의 제목이 「${b.title}」(으)로 바뀌어 있어 하지 않았습니다. 새 제목을 보고 다시 눌러 주세요.`,
      )
    const next = title.trim().normalize('NFC') || swapSermon(b.title, run.sermon, sermon)
    const wrong = next
      ? titleProblem(next)
      : `유튜브의 제목 「${b.title}」에서 앞의 설교 제목을 찾지 못했습니다. 제목 전체를 고쳐 주세요.`
    if (wrong) return no(wrong)
    const same = next === b.title
    if (!same)
      try {
        // 사람이 스튜디오에서 적은 설명과 분류가 지워지지 않게 방금 읽은 것을 함께 보낸다
        const { description, categoryId, scheduledStartTime, scheduledEndTime } = b
        await api.editBroadcast(b.id, {
          ...{ title: next, description, categoryId, scheduledStartTime, scheduledEndTime },
        })
      } catch (e) {
        // 송출 중에 방송으로는 못 고쳐도 영상으로는 고쳐질 수 있다(문서에 없음). 됐는지 모를 때는 또 부르지 않는다
        if (!(e instanceof YoutubeError) || e.maybe) throw e
        log.add('rename-video', { run: run.key, reason: e.reason })
        await api.renameVideo(b.id, next)
      }
    Object.assign(run, { title: next, sermon: sermon.trim(), passage: passage.trim() })
    save(run)
    return same
      ? { ok: true, already: true, text: `유튜브의 제목은 이미 「${next}」입니다.` }
      : { ok: true, text: `라이브 제목을 「${next}」(으)로 바꿨습니다. 앞의 제목: 「${b.title}」` }
  }

  // ── 썸네일, 정리 ─────────────────────────────────────────
  async function thumbnail(): Promise<ActionResult> {
    return (await upload(youtube.api(), current()))
      ? { ok: true, text: '썸네일을 올렸습니다.' }
      : { ok: true, already: true, text: '이미 올린 그림입니다.' }
  }

  async function cleanup(): Promise<ActionResult> {
    const api = youtube.api()
    const removed: string[] = []
    const kept: string[] = []
    const moved: string[] = []
    const report = () => {
      const some = (list: string[], what: string) =>
        list.length ? `${what}: ${list.join(', ')}. ` : ''
      return (
        some(removed, `지난 방송 ${removed.length}개를 지웠습니다`) +
        some(kept, `송출한 방송 ${kept.length}개는 그대로 두었습니다`) +
        some(moved, `예정 시각이 지나지 않은 방송 ${moved.length}개는 그대로 두었습니다`)
      )
    }
    try {
      for (const run of past()) {
        const b = await find(api, run.broadcastId)
        // PC 시계가 크게 틀렸으면 유튜브의 답을 하나 받은 지금에야 날짜를 바로 안다. 앞으로 할 방송은 지우지 않는다
        if (!past().includes(run)) continue
        if (b && (!BEFORE.includes(b.lifeCycleStatus) || b.actualStartTime)) {
          // 다시보기 영상이다. 송출한 회차로 적어 다음부터 묻지 않는다
          mark(run, b)
          // 켜졌던 방송이 다시 ready 로 보이는 일은 없지만, 그래도 지울 것으로 되돌리지 않는다
          if (run.state === 'planned') run.state = 'done'
          save(run)
          kept.push(`「${b.title}」`)
          continue
        }
        if (b && ahead(run, b)) {
          moved.push(`「${b.title}」`)
          continue
        }
        if (b) await api.deleteBroadcast(b.id)
        Object.assign(run, noBroadcast(), { state: 'removed' })
        save(run)
        if (b) removed.push(`「${b.title}」(${short(run.day)})`)
      }
    } catch (e) {
      return no(`${report()}${(e as Error).message}`)
    } finally {
      log.add('cleanup', { removed: removed.length, kept: kept.length })
    }
    return { ok: true, text: report().trim() || '유튜브에서 이미 지워져 있어 할 일이 없었습니다.' }
  }

  // ── 이음 규격으로 내주기 ─────────────────────────────────
  // 모두 유튜브 채널에 무언가를 만들거나 바꾸므로 사람이 눌러야 한다(auto: false)
  const actions: Record<string, Action> = {
    prepare: {
      label: '방송 준비',
      params: PARAMS,
      blocked: () =>
        youtube.trouble() ||
        (streamId() ? '' : NO_KEY) ||
        (streaming() ? '송출 중에는 방송 준비를 할 수 없습니다.' : '') ||
        (stale(current()) ? LEFT : '') ||
        youtube.busy(),
      confirm() {
        const r = current()
        // 어느 예배인지 적는다. 그사이 다음 예배로 넘어갔으면 앞의 확인으로 하지 않게
        return r.state === 'done'
          ? `${short(r.day)} ${serviceOf(r).name}의 방송은 이미 끝났습니다. 새 방송을 하나 더 만듭니다(공개 범위: ${privacyName(serviceOf(r).privacy)}). 끝난 방송은 그대로 둡니다.`
          : undefined
      },
      run: prepare,
      late: '방송을 준비하는 중입니다. 단계가 모두 끝날 때까지 기다려 주세요.',
    },
    title: {
      label: '라이브 제목 바꾸기',
      params: [
        ...PARAMS,
        {
          id: 'title',
          label: '새 제목 전체(비우면 설교 제목만 바꿈)',
          type: 'text',
          optional: true,
        },
        { id: 'was', label: '지금 제목(비우면 견주지 않음)', type: 'text', optional: true },
      ],
      blocked: () =>
        youtube.trouble() ||
        (current().state === 'live' && !foreign(current())
          ? ''
          : '송출 중일 때만 누를 수 있습니다. 송출 전에는 [다시 준비]로 바꿔 주세요.') ||
        youtube.busy(),
      // 먼저 됐다고 답하면 화면이 적던 제목을 지운다. 그 뒤에 안 됐으면 알 길이 없다
      run: rename,
    },
    thumbnail: {
      label: '썸네일 올리기',
      blocked() {
        const run = current()
        return (
          youtube.trouble() ||
          (run.broadcastId && !foreign(run) ? '' : '먼저 [방송 준비]를 눌러 주세요.') ||
          (run.thumbnail ? '' : '올릴 그림이 없습니다. 먼저 그림을 넣어 주세요.') ||
          youtube.busy()
        )
      },
      run: thumbnail,
      late: '썸네일을 올리는 중입니다. 잠시 뒤 유튜브에서 확인해 주세요.',
    },
    cleanup: {
      label: '지난 회차 정리',
      blocked: () =>
        (past().length ? '' : '지울 지난 방송이 없습니다.') ||
        youtube.trouble() ||
        (streaming() ? '송출 중에는 정리할 수 없습니다. 송출이 끝난 뒤 눌러 주세요.' : '') ||
        youtube.busy(),
      confirm: () =>
        [
          `지난 예약 방송 ${past().length}개를 유튜브에서 지웁니다. 이음길이 만들고 한 번도 송출하지 않은 것만 지웁니다. 송출한 것은 유튜브에서 다시 확인해 그대로 둡니다.`,
          ...past().map((r) => `· 「${r.title}」`),
        ].join('\n'),
      run: cleanup,
      late: '지난 방송을 지우는 중입니다. 잠시 뒤 다시 확인해 주세요.',
    },
  }

  async function run(id: string, params: Params, by: By): Promise<ActionResult> {
    if (!Object.hasOwn(actions, id)) return no('모르는 동작입니다.')
    const action = actions[id]
    // 유튜브에서 지우는 일이라 봉사자에게는 맡기지 않는다(PLAN 「휴대폰·태블릿과 권한」)
    if (id === 'cleanup' && by.role !== 'admin')
      return no('지난 회차 정리는 관리자만 할 수 있습니다.')
    const why = action.blocked()
    if (why) return no(why)
    const job = youtube.alone(action.label, () => action.run(params))
    return action.late ? early(job, replyMs, action.late) : job
  }

  /** 유튜브에서 읽은 공개 범위. 준비한 방송이 없거나 아직 읽지 못했으면 undefined.
   *  마친 방송이면 다음에 누를 것은 새로 준비하는 것이라 그 방송의 것은 보지 않는다 */
  const real = (run: Run) =>
    run.broadcastId && !foreign(run) && run.state !== 'done' ? run.seen?.privacy : undefined
  /** 설정과 유튜브의 공개 범위가 다르면 그 글과 고치는 법. 같으면 빈 글 */
  function differs(run: Run) {
    const { privacy } = serviceOf(run)
    const has = real(run)
    if (!has || has === privacy) return ''
    // [다시 준비]는 설정을 바꿨을 때만 고치고, 스튜디오에서 사람이 바꾼 것은 그대로 둔다
    const how =
      run.state !== 'live' && privacy !== run.privacy
        ? '[다시 준비]를 누르면 설정대로 바뀝니다.'
        : '맞지 않으면 스튜디오에서 바꿔 주세요.'
    return `설정은 ${privacyName(privacy)}, 유튜브는 ${privacyName(has)}입니다. ${how}`
  }

  function stateOf(run: Run): RunView['state'] {
    if (doing?.run === run.key) return 'preparing'
    if (foreign(run) || run.state === 'removed') return 'planned'
    // 누른 뒤 끝까지 가지 못했다. 도중에 이음길이 꺼진 것도 여기 들어온다
    if (run.state === 'planned') return run.pressedAt ? 'stopped' : 'planned'
    return unbound(run) ? 'stopped' : run.state
  }
  /** 준비했거나 나가고 있는 방송이 있는 예배는 지우지 못한다. 그 방송을 이음길이 놓친다 */
  function mayRemove(id: string, name: string, what = '지울') {
    const day = dayOf(youtube.clock())
    const left = runs
      .all()
      .find(
        (r) =>
          r.service === id &&
          !foreign(r) &&
          (r.state === 'live' || (!!r.broadcastId && r.state !== 'done' && r.day >= day)),
      )
    if (left)
      throw new Error(
        `「${name}」에는 준비한 방송(${short(left.day)})이 있어 ${what} 수 없습니다. 그 방송이 끝나거나 날짜가 지난 뒤에 해 주세요.`,
      )
  }
  function stepsOf(run: Run): RunView['steps'] {
    return ORDER.map((id) => {
      if (doing?.run === run.key && doing.step === id) return { id, state: 'doing', text: '' }
      if (id === 'bind' && unbound(run))
        return { id, state: 'failed', text: '전용 키가 바뀌어 다시 연결해야 합니다.' }
      return { id, ...(run.steps[id] ?? { state: 'left', text: '' }) }
    })
  }

  return {
    /** 방송 모듈의 상태에 더할 것. 1초에 10번까지 불리므로 DB 와 파일을 읽지 않는다 */
    status(): { alerts: Alert[]; actions: ActionInfo[]; metrics: Metric[] } {
      const r = current()
      const state = stateOf(r)
      const { name, start, privacy } = serviceOf(r)
      const alerts: Alert[] = []
      if (state === 'stopped') {
        const step = stepsOf(r).find((s) => s.state === 'failed' || s.state === 'left')
        alerts.push({
          id: 'prepare-failed',
          level: 'warn',
          text: `방송 준비가 ${step ? `「${STEPS[step.id]}」에서 ` : ''}멈췄습니다. [다시 준비]를 눌러 주세요.`,
          at: r.pressedAt,
        })
      }
      return {
        alerts,
        actions: Object.entries(actions).map(([id, a]) => {
          const blocked = a.blocked()
          return {
            id,
            label: a.label,
            auto: false,
            params: a.params,
            ...(blocked ? { blocked } : { confirm: a.confirm?.() }),
          }
        }),
        metrics: [
          {
            id: 'today',
            label: '오늘 방송',
            value: RUN_STATES[state],
            sub: `${short(r.day)} ${start} ${name}`,
          },
          {
            id: 'privacy',
            label: '공개 범위',
            value: privacyName(real(r) ?? privacy),
            sub: real(r) ? '유튜브' : '설정',
          },
        ],
      }
    },
    run,
    // 아래는 시작·종료(onair.ts)가 쓴다
    current,
    save,
    startable,
    /** 전용 키에 걸어 둔 회차. 고른 예배나 날이 달라도 그 키로 보내면 유튜브에서는 이것이 켜진다.
     *  새로 준비하려면 앞의 것을 지워야 하므로, 남아 있는 것은 가장 나중에 만든 것이다 */
    waiting: () =>
      runs
        .all()
        .filter((r) => r.day >= dayOf(youtube.clock()) && startable(r))
        .toSorted((a, b) => b.madeAt - a.madeAt)
        .at(0),
    /** 이 회차를 마친 것으로 지금 적었다. 지난번에 두고 간 것을 정리한 것이면 바로 이번 예배로 넘어간다 */
    closed(run: Run) {
      const t = youtube.clock()
      if (t - run.startedAt <= LEFT_MS) closedAt.set(run.key, t)
    },
    stale,
    differs,
    others,
    look,
    /** 방송 준비를 하는 중인지 */
    preparing: () => !!doing,
    stateOf,
    // 아래 둘은 예배 요약(report.ts)이 쓴다
    all: runs.all,
    did,

    /** 교회나 사람이 드러나는 말. 원격 지원에 보내지 않는다. 제목은 앞의 것도 가려지게 글에서 늘 「」 안에 적는다 */
    names: () => [
      ...runs.ever().flatMap((s) => [s.preacher, s.church]),
      ...runs
        .all()
        .flatMap((r) => [
          ...[r.title, r.attempt?.title, r.sermon, r.preacher],
          ...[r.broadcastId, r.channelId, r.streamId],
        ]),
    ],

    /** 기록에 적을 회차. 준비를 시작했거나 오늘이 그 예배 날일 때만 적어, 평일에 해 본 것이 다음 주일 요약에 섞이지 않게 한다 */
    runKey() {
      const r = current()
      return r.pressedAt || r.day === dayOf(youtube.clock()) ? r.key : ''
    },
    today(): RunView {
      const saved = current()
      const r = foreign(saved) ? { ...saved, ...noBroadcast(), steps: {} } : saved
      const { id, name, start, privacy, church, cardName, role, preacher } = serviceOf(r)
      return {
        key: r.key,
        day: r.day,
        service: name,
        start,
        serviceId: id,
        turns: turns().map((x) => ({
          ...{ id: x.service.id, name: x.service.name, day: x.day, start: x.service.start },
        })),
        picked: chosen(),
        privacy,
        state: stateOf(saved),
        sermon: r.sermon,
        passage: r.passage,
        steps: stepsOf(r),
        broadcast: r.broadcastId
          ? {
              title: r.title,
              url: `https://www.youtube.com/watch?v=${r.broadcastId}`,
              edit: `https://studio.youtube.com/video/${r.broadcastId}/edit`,
              privacy: r.seen?.privacy ?? '',
              readAt: r.seen?.at ?? 0,
            }
          : null,
        picture: r.thumbnail?.sha ?? '',
        uploaded: !!r.thumbnail && r.uploaded === r.thumbnail.sha,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        peak: r.peak,
        card: { church, name: cardName, role, preacher },
      }
    },

    /** 지금 회차의 채팅 화면. 준비한 방송이 없으면 undefined */
    chat() {
      const r = current()
      return r.broadcastId && !foreign(r) ? youtube.chat(r.broadcastId) : undefined
    },

    picture(): string | null {
      const { thumbnail: kept } = current()
      if (!kept) return null
      const { data, type } = pictures.read(kept)
      return `data:${type};base64,${data.toString('base64')}`
    },
    /** 그림을 지금 회차에 넣어 둔다. 빈 글이면 뺀다. 어느 회차에 넣었는지 돌려준다 */
    putPicture(raw: unknown) {
      const r = current()
      const was = r.thumbnail
      r.thumbnail = raw === '' ? undefined : pictures.put(r.key, raw)
      save(r)
      if (was && was.file !== r.thumbnail?.file) pictures.remove(was)
      return r.key
    },

    /** 지금 다루는 예배 */
    service: () => serviceOf(current()),
    serviceOf,
    services: runs.list,
    /** 그 예배를 이번에 할 날. 하루만 하는 예배가 지났으면 빈 글 */
    dayFor: (id: string) => turns().find((x) => x.service.id === id)?.day ?? '',
    automation: runs.automation,
    saveAutomation: runs.saveAutomation,
    saveService(raw: unknown) {
      const changed = runs.saveService(raw)
      change()
      return changed
    },
    addService(...args: Parameters<typeof runs.addService>) {
      const made = runs.addService(...args)
      change()
      return made
    },
    /** 지우고 그 이름을 돌려준다 */
    removeService(raw: unknown) {
      const { id, name } = runs.of(String(raw))
      mayRemove(id, name)
      runs.removeService(id)
      change()
      return name
    },
    /** 백업 파일의 예배 종류를 검사하고, 지금과 무엇이 달라지는지 알려 준다. 저장은 하지 않는다 */
    checkServices(raw: unknown) {
      const next = runs.checkAll(raw)
      const now = runs.list()
      const gone = now.filter((s) => next.every((n) => n.id !== s.id))
      for (const { id, name } of gone) mayRemove(id, name)
      for (const { id, name, date, weekday } of now)
        if (next.some((n) => n.id === id && (n.date !== date || n.weekday !== weekday)))
          mayRemove(id, name, '날짜나 요일을 바꿀')
      return { next, gone, now }
    },
    replaceServices(next: Kept[], also: () => void) {
      runs.replaceAll(next, also)
      change()
    },
    /** 다룰 예배를 사람이 고른다. 때에 맞는 예배를 고르면 다시 저절로 넘어간다 */
    pick(id: unknown) {
      if (streaming() || current().state === 'live')
        throw new Error('방송이 나가는 동안에는 바꿀 수 없습니다.')
      if (youtube.busy()) throw new Error(youtube.busy())
      const all = turns()
      const turn = all.find((x) => x.service.id === id)
      if (!turn) throw new Error('이 예배를 찾지 못했습니다. 목록에서 다시 골라 주세요.')
      const ended = just()
      if (ended && ended.service !== id)
        throw new Error('방금 마친 방송을 정리하고 있습니다. 1분 뒤에 다시 골라 주세요.')
      const next = due(all)
      const name = (x: Turn) => `「${x.service.name}」(${short(x.day)} ${x.service.start})`
      const was = runs.picked()
      runs.pick(turn === next ? undefined : { service: turn.service.id, day: turn.day })
      if (turn !== next && !picked(all)) {
        runs.pick(was)
        throw new Error(`${name(next)} 시작까지 1시간이 남지 않았습니다. 마친 뒤에 골라 주세요.`)
      }
      change()
      const skipped = all.slice(0, all.indexOf(turn)).filter((x) => !passed(x))
      const text = `${name(turn)}을(를) 다룹니다.`
      if (turn === next) return text
      return skipped.length
        ? `${text} 그 앞의 ${skipped.map(name).join(', ')}은(는) 시간표와 경고가 쉽니다.`
        : `${text} ${name(next)} 1시간 전에 저절로 돌아갑니다.`
    },
    /** 실제로 가장 늦게 시작한 방송. 목록의 차례는 문서에 없어 스스로 고른다 */
    async lastBroadcast(): Promise<LastBroadcast> {
      const api = youtube.api()
      const { items } = await api.broadcasts('completed')
      const at = (b: Broadcast) => Date.parse(b.actualStartTime) || 0
      const [last] = items.filter(at).toSorted((a, b) => at(b) - at(a))
      const video = last && (await api.video(last.id))
      if (!video) throw new Error('유튜브에서 지난 방송을 찾지 못했습니다.')
      return { title: video.title, category: video.categoryId, description: video.description }
    },
    close() {
      closed = true
    },
  }
}
