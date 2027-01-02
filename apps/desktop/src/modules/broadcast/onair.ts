// 방송 시작부터 종료까지: 시작 전 점검, 송출 시작, 장면 바꾸기, 유튜브 지켜보기, 송출 종료와 마감.
// 회차가 「송출 중」이 되는 길은 match() 하나다: OBS 가 이음길 전용 키로 보내고 있으면 그렇게 적는다. 그래서 [방송 시작]
// 도중에 이음길이 꺼졌다 켜져도, 사람이 OBS 에서 직접 시작해도 똑같이 이어진다.
// StopStream 을 보내는 곳은 end() 하나뿐이다(절대 규칙 4). 끄기, 오류, 시작 실패에서는 보내지 않는다.
import { setTimeout as sleep } from 'node:timers/promises'
import {
  CHECKS,
  findRef,
  privacyName,
  type Check,
  type ChecksView,
  type ObsRef,
  type ObsSettings,
} from '../../../../../packages/shared/api.ts'
import type {
  ActionInfo,
  ActionResult,
  Alert,
  Metric,
} from '../../../../../packages/shared/module.ts'
import { scrub, type Log } from '../../log.ts'
import { holder } from './alerts.ts'
import { showing, type linkObs, type Loudness, type ObsState } from './obs.ts'
import { early, find, LEFT, short, stateAt, type Prepare } from './prepare.ts'
import { dayOf, timeOf, type Run } from './runs.ts'
import type { StreamKey } from './streamkey.ts'
import type { Broadcast, StreamState, YoutubeError } from './youtube-api.ts'
import type { Youtube } from './youtube.ts'

const MIN = 60_000
const DAY = 1440 * MIN
/** OBS 가 시작하거나 멈출 때까지, 그리고 Hub(20초)보다 먼저 답할 때까지 */
const WAIT_MS = 15_000
/** 점검에서 유튜브의 답을 기다리는 시간 */
const READ_MS = 8000
/** 장면이 바뀌었는지 기다려 보는 시간 */
const SCENE_MS = 3000
/** OBS 가 연결하는 중(STARTING)이면 이만큼은 또 시작하지 않는다. 실패하고도 알리지 않는 때가 있어 끝을 둔다 */
const STARTING_MS = 30_000
/** 유튜브 마감을 다시 해 보기 전에 기다리는 시간 */
const RETRY_MS = [0, 3000, 8000]
const CHECK_MS = 5 * MIN
/** 유튜브를 읽는 간격: 켜지는 동안 / 켜진 뒤 / OBS 가 보내지 않는 동안(하루 사용량을 아끼려고) */
const STARTING_LOOK_MS = 5000
const LIVE_LOOK_MS = 15_000
const STOPPED_LOOK_MS = 30_000
/** 마지막으로 읽은 지 이만큼 지나면 유튜브 상태를 모르는 것으로 본다 */
const STALE_MS = 45_000
const NOT_LIVE_MS = 90_000
const HEALTH_MS = 30_000
const SOON_MS = 10 * MIN
const LONG_MS = 30 * MIN
/** 예배보다 이만큼 넘게 일찍 나가는 공개 방송은 다른 예배를 보내는 것일 수 있다 */
const EARLY_MS = 60 * MIN
/** 예배보다 이만큼 넘게 일찍 시작한 것은 끝난 때와 상관없이 그 예배의 방송으로 보지 않는다 */
const OTHER_MS = 120 * MIN
/** [방송 시작]이 실패했다는 경고를 두는 시간. 시험하다 만 것이 며칠 뒤까지 위험으로 남지 않게 */
const FAILED_MS = 30 * MIN
/** OBS 가 거절할 때의 번호 */
const RUNNING = 500
const NOT_RUNNING = 501

/** 문제가 아니라 알림이라 예배 요약에서는 뺀다 */
export const PRIVATE = '시험 방송(비공개)입니다. 다른 사람은 볼 수 없습니다.'
/** [방송 시작]을 눌렀지만 이미 나가고 있었다. 예배 요약에서 시작한 사람으로 보지 않는다 */
export const ON_AIR = '이미 송출 중입니다.'
const TEXT = {
  notLive:
    '유튜브에서 방송이 켜지지 않았습니다. 스튜디오 「콘텐츠 → 라이브」에서 이 방송을 열어 확인해 주세요.',
  health: '유튜브가 영상을 받지 못하고 있습니다. OBS 송출 상태와 인터넷을 확인해 주세요.',
  ended: '유튜브에서 방송이 끝났습니다. OBS는 아직 보내고 있습니다. [방송 종료]를 눌러 주세요.',
  stopped:
    '송출이 멈췄습니다. 이어서 하려면 [방송 다시 잇기], 끝낸 것이면 [방송 종료]를 눌러 주세요.',
  notFinished:
    '유튜브 방송을 마감하지 못했습니다. 인터넷을 확인하고 [방송 종료]를 한 번 더 눌러 주세요. 계속 안 되면 스튜디오에서 끝내 주세요.',
  notReady: '방송 준비가 되지 않았습니다. [방송 준비]를 눌러 주세요.',
  stoppedOff:
    '송출이 멈췄습니다. 이어서 하려면 OBS를 켜고 [방송 다시 잇기], 끝낸 것이면 [방송 종료]를 눌러 주세요.',
  nobody:
    '송출은 나가지만 준비한 유튜브 방송이 없어 아무도 볼 수 없습니다. [방송 종료]를 누르고 [방송 준비]부터 해 주세요.',
  otherKey:
    'OBS가 이음길 키가 아닌 다른 키로 보내고 있어, 오늘 준비한 방송은 켜지지 않습니다. OBS에서 그 방송을 끝낸 뒤 [방송 시작]을 눌러 주세요.',
  tooLong: '방송이 아직 나가고 있습니다. 끝났으면 [방송 종료]를 눌러 주세요.',
  private: PRIVATE,
}
const OBS_OFF = 'OBS와 연결되어 있지 않습니다. OBS를 켠 뒤 다시 눌러 주세요.'
const NOT_ON_AIR = '송출 중이 아닙니다.'
/** 이음길이 유튜브를 쓰지 못해도 준비한 방송은 OBS 만으로 켜진다 */
const BY_HAND =
  '급하면 OBS를 먼저 대기 화면으로 바꾸고 OBS에서 [방송 시작]을 눌러도 됩니다. 준비한 방송이 그대로 켜지고, 이음길이 이어서 봅니다.'
const NO_YOUTUBE = `유튜브를 확인하지 못했습니다. 인터넷을 확인해 주세요. ${BY_HAND}`
const NOT_STARTED =
  'OBS가 송출을 시작하지 못했습니다. OBS 창에 뜬 안내를 확인해 주세요. 방송을 고르라는 창이면 OBS의 유튜브 계정 연결을 끊어야 합니다.'
const STOP_BY_HAND = 'OBS에서 [방송 중단]을 눌러 주세요.'
const CLOSING = '이음길을 끄는 중입니다.'

const no = (text: string): ActionResult => ({ ok: false, need: 'no', text })
const code = (e: unknown) => (e as { code?: unknown }).code

type Options = {
  conf: () => ObsSettings
  /** OBS 설정을 바꾸면 연결이 새것이 되므로 부를 때마다 지금 것을 준다 */
  obs: () => ObsState
  ask: ReturnType<typeof linkObs>['ask']
  /** 음량 플러그인의 방송 평균을 새로 시작시킨다 */
  resetLoudness: () => Promise<void>
  youtube: Youtube
  streamKey: StreamKey
  prepare: Prepare
  /** 방송실 PC 의 경고 */
  pc: () => Alert[]
  /** 배경을 지우는 파일을 받아 두었는지 */
  cutter: () => boolean
  log: Log
  now: () => number
  change: () => void
  /** 회차의 송출이 시작되거나 방송을 마쳤을 때 */
  moment: (what: 'on' | 'off', run: Run) => void
  /** 아래는 시험용 */
  waitMs?: number
  replyMs?: number
  readMs?: number
  retryMs?: number[]
}
type Action = Pick<ActionInfo, 'label' | 'auto'> & {
  blocked: () => string
  confirm?: () => string | undefined
  /** 송출 중에 이미 된 일인지. 예배를 마친 회차에서는 부르지 않는다 */
  done: () => boolean
  run: (auto: boolean) => Promise<ActionResult>
}

export function createOnAir(o: Options) {
  const { conf, obs, youtube, streamKey, prepare, log, now, change } = o
  const { waitMs = WAIT_MS, replyMs = WAIT_MS, readMs = READ_MS, retryMs = RETRY_MS } = o
  const { current, save, startable } = prepare
  const hold = holder()
  let closed = false
  /** 지금 나가는 송출이 이음길 전용 키인지. 아직 읽지 못했거나 송출하지 않으면 undefined */
  let ours: boolean | undefined
  /** 지금 송출이 시작된 때(PC 시계) */
  let sentAt = 0
  /** 돌고 있는 [방송 시작]. 종료가 기다린다 */
  let starting: Promise<unknown> | undefined
  let ending = false
  /** OBS 에 시작시킨 뒤에 실패했거나, 먼저 답한 뒤에 실패한 것 */
  let failed: { text: string; at: number; run: string } | undefined
  /** 유튜브에서 마지막으로 읽은 것 */
  let seen:
    { id: string; at: number; gone: number; b?: Broadcast; stream?: StreamState } | undefined
  let lookedAt = -Infinity
  const checks = { at: 0, busy: false, list: [] as Check[] }

  const isDay = (run: Run) => run.day === dayOf(youtube.clock())
  const clockOf = (run: Run, which: 'start' | 'end') =>
    timeOf(run.day, prepare.serviceOf(run)[which])
  /** 이 회차의 방송을 이음길 전용 키로 보내고 있는지 */
  const sending = () => obs().streaming && ours !== false
  /** OBS 가 송출을 시작하려고 연결하는 중인지 */
  const connecting = () => now() - obs().startingAt < STARTING_MS
  /** 이 회차의 예배를 하려고 켠 것으로 보는 가장 이른 때 */
  const around = (run: Run) => clockOf(run, 'start') - OTHER_MS
  /** 예배까지 마친 회차인지. 예배 시각 전에 끝난 것은 시험이었으므로 다시 준비해야 한다 */
  const over = (run: Run) =>
    run.state === 'done' &&
    run.endedAt >= clockOf(run, 'start') &&
    // 일찍 켜졌어도 예배 무렵에 본 화면이 나간 것은 그 예배를 한 것이다
    Math.max(run.startedAt, run.mainAt) >= around(run)
  /** 방송이 끝날 때. 다른 날이나 예배 뒤에 켠 시험은 그 예배의 끝 시각이 맞지 않아 시작한 때부터 잰다 */
  const overAt = (run: Run) => {
    const end = clockOf(run, 'end')
    // 자정에 시작하는 예배는 전날 밤에 켠다
    const its = dayOf(run.startedAt) === run.day || run.startedAt >= around(run)
    return its && run.startedAt < end ? end : run.startedAt + end - clockOf(run, 'start')
  }
  /** 이음길의 방송이 아닌 것이 나가다가 OBS 와 끊겨, 끝났는지 알 수 없는지 */
  const lost = () =>
    !starting && current().state !== 'live' && obs().link !== 'on' && obs().streaming
  const sameRun = (run: Run) => (seen?.id === run.broadcastId ? seen : undefined)
  /** 방금 읽은 유튜브 상태. 오래됐으면 모르는 것이다 */
  function fresh(run: Run) {
    const s = sameRun(run)
    // PC 시계가 뒤로 맞춰지면 차이가 음수가 된다
    return s && Math.abs(now() - s.at) <= STALE_MS ? s : undefined
  }
  /** 유튜브에서 이미 끝났는지. 한 번 안 보인 것은 답이 어긋난 것일 수 있어 두 번 이어서 없을 때만 지워진 것으로 본다 */
  const gone = (run: Run) => {
    const s = fresh(run)
    return !!s && (s.gone > 1 || (!!s.b && stateAt(s.b) === 'done'))
  }

  async function until<T>(look: () => T | undefined, ms: number): Promise<T | undefined> {
    const end = performance.now() + ms
    for (;;) {
      const found = look()
      if (found !== undefined || performance.now() >= end || closed) return found
      await sleep(Math.min(50, ms))
    }
  }

  // ── 실제 상태에 맞추기 ───────────────────────────────────
  let matching = false
  async function match() {
    if (closed) return
    const s = obs()
    if (s.link !== 'on' || !s.streaming) {
      // 끊긴 동안에는 무엇이 나가는지 모른다. 다시 붙으면 새로 읽는다
      ours = undefined
      sentAt = 0
      return settle()
    }
    if (matching || !streamKey.streamId()) return
    sentAt ||= s.durationAt - s.duration
    if (ours === undefined) {
      matching = true
      try {
        const { obs: inObs } = await streamKey.view()
        // 읽는 사이에 끊기거나 멈췄으면 다음에 다시 본다
        if (closed || inObs === 'off' || obs() !== s || s.link !== 'on' || !s.streaming) return
        ours = inObs === 'ours'
      } finally {
        matching = false
      }
    }
    let run = current()
    // 다른 예배를 골라 두었어도, 유튜브에서 켜지는 것은 전용 키에 걸어 둔 방송이다
    if (ours && run.state !== 'live' && !startable(run)) run = prepare.waiting() ?? run
    // 잘 나가고 있으면 앞서 실패한 것은 지난 일이다
    if (ours) failed = undefined
    if (ours && startable(run)) {
      Object.assign(run, { state: 'live', endedAt: 0, peak: 0, mainAt: 0, onMain: false })
      Object.assign(run, { sermonAt: 0, sermonEnd: 0, loud: undefined, loudFrom: 0 })
      run.startedAt = youtube.clock() - (now() - sentAt)
      lookedAt = -Infinity
      log.add('on-air', { run: run.key })
      o.moment('on', run)
      save(run)
    } else if (ours && run.state === 'live' && run.endedAt && !ending) {
      // 끝내려다 마감하지 못한 회차를 사람이 OBS 에서 다시 시작했다
      if (youtube.clock() - (now() - sentAt) > run.endedAt) {
        run.endedAt = 0
        save(run)
      }
    }
    // 아침에 다른 예배로 나간 본 화면은 다시 이은 예배의 것이 아니다. 송출이 새로 시작됐으면 다시 적는다
    if (ours && run.state === 'live') {
      const began = youtube.clock() - (now() - sentAt)
      if (run.mainAt && run.mainAt < around(run) && began > run.mainAt) run.mainAt = 0
      // 예배 시작 전에 누른 설교도 같다. 누른 뒤에 끊겨 예배 무렵에 새로 시작한 송출일 때만 지운다.
      // 아침이나 전날의 시험 도중에 끊겼다 이은 것은 하던 설교를 이어 간다
      const start = clockOf(run, 'start')
      const old = run.sermonAt > 0 && run.sermonAt < start && began > run.sermonAt
      if (old && began >= start - EARLY_MS) Object.assign(run, { sermonAt: 0, sermonEnd: 0 })
    }
    watchScene(run)
    settle()
  }
  /** 본 화면이 나가고 있는지 적는다. 바뀔 때만 저장한다 */
  function watchScene(run: Run) {
    if (run.state !== 'live' || !ours || !obs().scene) return
    const main = onMain()
    if (main === run.onMain && (!main || run.mainAt)) return
    run.onMain = main
    if (main && run.mainAt < around(run)) run.mainAt = youtube.clock()
    save(run)
  }
  let resetting = false
  /** 음량 플러그인에서 읽을 때마다. 대기 화면의 음악이 섞이지 않게, 본 화면이 처음 나갈 때 평균을
   *  새로 시작시키고 본 화면이 나가는 동안의 것만 회차에 적는다 */
  async function hear({ average, ms }: Loudness) {
    const run = current()
    const { mainAt } = run
    if (run.state !== 'live' || run.endedAt || ending || !ours || !onMain() || !mainAt) return
    if (run.loudFrom === mainAt) {
      if (average === undefined) return
      run.loud = { average, ms }
      // 1초마다 오므로 1분에 한 번만 저장한다. 이음길이 꺼져도 다시 켜면 이어서 읽는다
      if (Math.abs(now() - run.at) >= MIN) keep(run)
      return
    }
    if (resetting) return
    resetting = true
    try {
      await o.resetLoudness()
      Object.assign(run, { loudFrom: mainAt, loud: undefined })
      keep(run)
    } catch {
      // 다음에 읽을 때 다시 해 본다
    } finally {
      resetting = false
    }
  }
  /** 사람이 스튜디오에서 끝낸 방송이고 OBS 도 멈췄으면 마친 것으로 적는다 */
  function settle() {
    const run = current()
    if (run.state !== 'live' || ending || starting) return
    // OBS 와 끊겼으면 마지막에 알던 것이 남아 있다. [방송 종료]까지 누른 회차면 그것을 기다리지 않는다
    if (sending() && (obs().link === 'on' || !run.endedAt)) return
    if (gone(run)) finish(run)
  }
  /** 방송을 끝내는 길에서는 저장하지 못해도 멈추지 않는다. 켜져 있는 동안은 기억하고 있다 */
  function keep(run: Run) {
    try {
      save(run)
    } catch (e) {
      log.add('save-fail', { run: run.key, error: scrub((e as Error).message) })
    }
  }
  /** 끊긴 OBS 가 보내고 있었다는 기억을 지운다. 아직 보내고 있으면 다시 붙을 때 읽는다 */
  function forget() {
    if (obs().link !== 'on') obs().streaming = false
  }
  function finish(run: Run) {
    run.state = 'done'
    run.endedAt = Date.parse(sameRun(run)?.b?.actualEndTime ?? '') || youtube.clock()
    prepare.closed(run)
    log.add('off-air', { run: run.key })
    forget()
    keep(run)
    o.moment('off', run)
  }
  const matchQuietly = () =>
    match().catch((e) => log.add('match-fail', { error: scrub((e as Error).message) }))

  /** 그 장면을 고른 곳. 예배에서 따로 고른 것이면 거기서 고쳐야 한다 */
  function placeOf(r: ObsRef | null) {
    const { name, waitingScene, mainScene } = prepare.service()
    return r && (r === waitingScene || r === mainScene)
      ? `설정 → 예배 종류의 「${name}」`
      : '설정 → OBS'
  }
  /** 본 화면을 정하지 않았으면 대기 화면이 아닌 장면을 본 화면으로 본다 */
  function onMain() {
    const s = obs()
    const { mainScene, waitingScene } = conf()
    return mainScene ? showing(s, mainScene) : !!s.scene && !showing(s, waitingScene)
  }

  // ── 유튜브 지켜보기 ──────────────────────────────────────
  let looking = false
  async function look() {
    const run = current()
    if (looking || closed || run.state !== 'live' || youtube.trouble()) return
    const t = now()
    const live = fresh(run)?.b?.lifeCycleStatus === 'live' || t - sentAt > NOT_LIVE_MS
    const wait = !sending() ? STOPPED_LOOK_MS : live ? LIVE_LOOK_MS : STARTING_LOOK_MS
    if (t >= lookedAt && t - lookedAt < wait) return
    lookedAt = t
    looking = true
    const { broadcastId: id, title } = run
    try {
      const api = youtube.api(true)
      const [b, stream] = await Promise.all([api.onAir(id), api.streamState(run.streamId)])
      if (closed || current() !== run) return
      // 읽는 사이에 제목을 바꿨으면 이 답의 제목은 옛것이다
      if (b && run.title !== title) b.title = run.title
      seen = { id, at: now(), b, stream, gone: b ? 0 : (sameRun(run)?.gone ?? 0) + 1 }
      if (b) {
        const mark = () => `${run.title} ${run.seen?.privacy} ${run.peak} ${run.startedAt}`
        const was = mark()
        prepare.look(run, b)
        run.peak = Math.max(run.peak, b.viewers ?? 0)
        // PC 시계가 늦은 채 적은 시작 시각은 유튜브의 것으로 바로잡는다. 앞으로 당기지는 않는다(전날 켜 둔 방송으로 예배하는 때)
        const began = Date.parse(b.actualStartTime)
        if (began - run.startedAt > OTHER_MS) run.startedAt = began
        if (was !== mark()) save(run)
      }
      settle()
    } catch {
      // 읽지 못한 것은 「확인하지 못함」으로 보인다. 경고를 만들지 않는다
    } finally {
      looking = false
      change()
    }
  }

  // ── 시작 전 점검 ─────────────────────────────────────────
  const priv = (run: Run) => run.seen?.privacy === 'private'
  /** 오늘 회차가 아니면 비공개 시험만 할 수 있다. 할 수 있으면 빈 글 */
  const wrongDay = (run: Run) =>
    isDay(run) || priv(run)
      ? ''
      : `${short(run.day)} 방송이라 오늘은 시작할 수 없습니다. 미리 시험하려면 공개 범위를 비공개로 바꿔 다시 준비해 주세요.`
  const notReady = (run: Run) =>
    run.state === 'done'
      ? '이 회차의 방송은 끝났습니다. 새로 하려면 [방송 준비]를 눌러 주세요.'
      : '오늘 방송이 준비되지 않았습니다. 먼저 [방송 준비]를 눌러 주세요.'
  const usable = (run: Run) => startable(run) || run.state === 'live'

  /** 유튜브에 있는 이 방송과 같은 키의 다른 방송을 읽어 점검한다. quiet: 되풀이해 하는 점검 */
  async function inspectYoutube(run: Run, quiet: boolean): Promise<Check[]> {
    const api = youtube.api(quiet)
    const late = sleep(readMs, undefined, { ref: false }).then(() => {
      throw new Error(NO_YOUTUBE)
    })
    const read = Promise.all([
      find(api, run.broadcastId),
      prepare.others(api, run.streamId, run.broadcastId),
    ])
    let b: Broadcast | undefined
    let clash
    try {
      ;[b, { clash }] = await Promise.race([read, late])
    } catch (e) {
      const { status, message } = e as YoutubeError
      // 읽기라서 됐는지 모르는 것과 안 된 것을 나눌 필요가 없다
      const text = status === 0 || status >= 500 ? NO_YOUTUBE : `${message} ${BY_HAND}`
      return [{ id: 'youtube', state: 'bad', text }]
    } finally {
      // 뒤늦게 실패해도 오류로 남지 않게
      late.catch(() => {})
      read.catch(() => {})
    }
    const bad = (text: string): Check => ({ id: 'youtube', state: 'bad', text })
    const list: Check[] = []
    if (!b) list.push(bad('유튜브에서 이 방송을 찾지 못했습니다. [다시 준비]를 눌러 주세요.'))
    else {
      prepare.look(run, b)
      if (stateAt(b) === 'done')
        list.push(bad('유튜브에서 이미 끝난 방송입니다. [방송 준비]를 눌러 새로 만들어 주세요.'))
      else if (b.boundStreamId !== run.streamId)
        list.push(bad('방송이 전용 키와 이어져 있지 않습니다. [다시 준비]를 눌러 주세요.'))
      else if (!b.autoStart)
        list.push(
          bad('방송의 「자동 시작」이 꺼져 있습니다. 스튜디오에서 이 방송을 열어 켜 주세요.'),
        )
      else if (run.state !== 'live' && stateAt(b) === 'live')
        list.push({
          id: 'youtube',
          state: 'warn',
          text: '유튜브에서 이미 켜져 있는 방송입니다. [방송 시작]을 누르면 이 방송으로 나갑니다. 쓰지 않으려면 스튜디오에서 끝내 주세요.',
        })
      else if (b.autoStop)
        list.push({
          id: 'youtube',
          state: 'warn',
          text: '「자동 종료」가 켜져 있어 인터넷이 잠깐 끊기면 방송이 끝날 수 있습니다. 스튜디오에서 꺼 주세요.',
        })
      else list.push({ id: 'youtube', state: 'ok', text: `「${b.title}」` })
    }
    list.push({ id: 'clash', state: clash ? 'bad' : 'ok', text: clash || '없습니다' })
    return list
  }

  async function inspect(quiet: boolean): Promise<Check[]> {
    const s = obs()
    const run = current()
    const { waitingScene, mainScene } = conf()
    const list: Check[] = []
    const add = (id: Check['id'], state: Check['state'], text: string) =>
      void list.push({ id, state, text })
    const on = s.link === 'on'
    const trouble = youtube.trouble()
    const [key, remote] = await Promise.all([
      on && streamKey.streamId() ? streamKey.view() : undefined,
      usable(run) && !trouble ? inspectYoutube(run, quiet) : [],
    ])
    add(
      'obs',
      on ? 'ok' : 'bad',
      on ? '이어져 있습니다' : 'OBS와 이어져 있지 않습니다. OBS를 켜 주세요.',
    )
    if (on) {
      if (!findRef(s.scenes, waitingScene))
        add('scene', 'bad', `대기 화면으로 쓸 장면을 ${placeOf(waitingScene)}에서 골라 주세요.`)
      else if (!findRef(s.scenes, mainScene))
        add('scene', 'warn', `본 화면으로 쓸 장면을 ${placeOf(mainScene)}에서 골라 주세요.`)
      else add('scene', 'ok', `${waitingScene!.name}, ${mainScene!.name}`)
    }
    if (!streamKey.streamId())
      add('key', 'bad', '이음길 전용 스트림 키가 없습니다. 설정 → 유튜브에서 만들어 주세요.')
    else if (key?.obs === 'ours') add('key', 'ok', `전용 키(끝 ${key.tail})`)
    else if (key?.obs === 'other')
      add(
        'key',
        'bad',
        'OBS에 다른 키가 들어 있습니다. 설정 → 유튜브에서 [OBS에 넣기]를 눌러 주세요.',
      )
    else if (on) add('key', 'bad', 'OBS의 스트림 키를 읽지 못했습니다. 다시 점검해 주세요.')
    if (!usable(run)) add('today', 'bad', notReady(run))
    else {
      const wrong = run.state === 'live' ? '' : wrongDay(run)
      add(
        'today',
        wrong ? 'bad' : 'ok',
        wrong || `${short(run.day)} ${prepare.serviceOf(run).name}`,
      )
    }
    add('login', trouble ? 'bad' : 'ok', trouble || `「${youtube.view().channel?.name ?? ''}」`)
    list.push(...remote)
    if (usable(run) && run.seen) {
      const wrong = [prepare.differs(run), priv(run) ? TEXT.private : ''].filter(Boolean).join(' ')
      add('privacy', wrong ? 'warn' : 'ok', wrong || privacyName(run.seen.privacy))
    }
    return list
  }

  function keepChecks(list: Check[]) {
    Object.assign(checks, { at: now(), list })
    change()
  }
  /** 마지막으로 점검한 때의 모습. 달라지면 다시 점검한다 */
  let mark = ''
  let worked = false
  async function precheck(force = false) {
    // 방송 준비나 전용 키를 다룬 뒤에는 유튜브나 OBS 에 있는 것이 달라졌다
    if (youtube.busy()) return void (worked = true)
    if (checks.busy || closed || obs().streaming || youtube.view().state === 'checking') return
    const run = current()
    const { waitingScene, mainScene } = conf()
    const next = JSON.stringify([
      ...[obs().link, youtube.view().state, streamKey.streamId(), waitingScene, mainScene],
      ...[run.key, run.state, run.broadcastId, isDay(run)],
      ...[prepare.serviceOf(run).privacy, run.seen?.privacy],
    ])
    // 공개 범위가 다르다고 알린 날에는 사람이 고친 것을 곧 알아본다
    const every = isDay(run) && prepare.differs(run) ? MIN : CHECK_MS
    if (!force && next === mark && !worked && Math.abs(now() - checks.at) < every) return
    mark = next
    worked = false
    checks.busy = true
    try {
      keepChecks(await inspect(true))
    } catch (e) {
      log.add('check-fail', { error: scrub((e as Error).message) })
    } finally {
      checks.busy = false
      change()
    }
  }
  function view(): ChecksView {
    if (!checks.at) return checks
    const pc = o.pc().map((a) => a.text)
    const state = pc.length ? 'warn' : 'ok'
    return {
      ...checks,
      list: [
        ...checks.list,
        o.cutter()
          ? { id: 'cutter', state: 'ok', text: '받아 두었습니다' }
          : {
              id: 'cutter',
              state: 'warn',
              text: '방송 중에 썸네일에 넣을 사람을 오려 내려면 시작하기 전에 [썸네일 만들기]에서 받아 주세요. 방송 중에는 받을 수 없습니다. 쓰지 않으면 그대로 두어도 됩니다.',
            },
        { id: 'pc', state, text: pc.join(' ') || '여유 있습니다' },
      ],
    }
  }

  // ── OBS 에 시키기 ────────────────────────────────────────
  /** OBS 는 거절한 이유를 영어로 적으므로 쉬운 말로 바꾼다. 번호는 남긴다 */
  const ask: Options['ask'] = async (type, data) => {
    try {
      return await o.ask(type, data)
    } catch (e) {
      if (typeof code(e) !== 'number') throw e
      const why = new Error(`OBS가 요청을 받지 않았습니다(${code(e)}).`)
      throw Object.assign(why, { code: code(e) })
    }
  }
  /** 장면을 바꾸고 OBS 에 다시 물어 정말 바뀌었는지 본다 */
  async function show(want: ObsRef | null): Promise<boolean> {
    const r = findRef(obs().scenes, want)
    if (!r) throw new Error(`고른 장면이 OBS에 없습니다. ${placeOf(want)}에서 다시 골라 주세요.`)
    await ask('SetCurrentProgramScene', r.uuid ? { sceneUuid: r.uuid } : { sceneName: r.name })
    const end = performance.now() + Math.min(SCENE_MS, waitMs)
    for (;;) {
      const s = await ask('GetSceneList')
      if (r.uuid ? s.currentProgramSceneUuid === r.uuid : s.currentProgramSceneName === r.name)
        return true
      if (performance.now() >= end) return false
      await sleep(100)
    }
  }

  const ALREADY: ActionResult = { ok: true, already: true, text: ON_AIR }
  function halt() {
    if (closed) throw new Error(CLOSING)
    if (ending) throw new Error('[방송 종료]를 눌러 시작하지 않았습니다.')
  }
  /** 답은 몇 초 뒤에 사라지므로 경고로도 남긴다 */
  function fail(text: string) {
    failed = { text, at: now(), run: current().key }
    return no(text)
  }
  async function start(auto: boolean): Promise<ActionResult> {
    failed = undefined
    if (obs().streaming) {
      await match()
      return ours === false ? no('다른 스트림 키로 이미 송출 중입니다.') : ALREADY
    }
    const asked = current().seen?.privacy
    // 미리 점검한 결과는 믿지 않고 새로 본다
    const list = await inspect(false)
    keepChecks(list)
    const bad = list.filter((c) => c.state === 'bad')
    if (bad.length)
      return no(`시작하지 않았습니다. ${bad.map((c) => `${CHECKS[c.id]}: ${c.text}`).join(' ')}`)
    halt()
    const run = current()
    // 확인창은 앞서 읽은 공개 범위로 물었다
    const found = run.seen?.privacy
    if (asked && asked !== found)
      return no(
        `공개 범위가 ${privacyName(asked)}에서 ${privacyName(found)}(으)로 바뀌어 있어 시작하지 않았습니다. 확인하고 다시 눌러 주세요.`,
      )
    // 앞 단계를 하는 사이에 달라졌을 수 있다. 시간표는 다른 채로 시작하지 않는다
    if (auto && prepare.differs(run)) return no(prepare.differs(run))
    const { waitingScene, mainScene } = conf()
    const first = run.state === 'live' && run.onMain && mainScene ? mainScene : waitingScene
    // 마이크가 켜진 채 예배 전 대화가 나가지 않게, 바뀐 것을 보기 전에는 시작하지 않는다
    if (!(await show(first)))
      return no(
        `OBS 화면이 「${first!.name}」(으)로 바뀌지 않아 시작하지 않았습니다. OBS를 확인해 주세요.`,
      )
    halt()
    // 점검하는 사이에 사람이 OBS 에서 시작했을 수 있다
    if (obs().streaming) return ALREADY
    const { stops } = obs()
    try {
      await ask('StartStream')
    } catch (e) {
      // 답이 없거나 끊긴 것은 OBS 가 받았을 수도 있으므로 기다려 본다
      if (typeof code(e) === 'number' && code(e) !== RUNNING) return fail(NOT_STARTED)
    }
    // OBS 는 됐는지 보지 않고 바로 성공이라고 답한다. 실제로 나가기 시작하는 것을 본다
    let went = await until(() => {
      const s = obs()
      if (s.link !== 'on') return 'lost' as const
      if (s.streaming) return 'on' as const
      return s.stops !== stops ? ('stopped' as const) : undefined
    }, waitMs)
    if (!went && !closed)
      went = (await ask('GetStreamStatus').catch(() => undefined))?.outputActive ? 'on' : undefined
    log.add('start', { run: run.key, went: went ?? 'late' })
    if (went === 'lost')
      return fail(
        'OBS와 연결이 끊겨 송출이 시작됐는지 알 수 없습니다. 다시 이어지면 이음길이 이어서 봅니다.',
      )
    if (went !== 'on') return fail(NOT_STARTED)
    await match()
    // OBS 신호를 받고 이미 맞추는 중이었으면 그것이 끝나기를 기다린다
    await until(() => current().state === 'live' || undefined, SCENE_MS)
    if (run.endedAt) {
      // 끝내려다 다시 이은 것이다
      run.endedAt = 0
      save(run)
    }
    return {
      ok: true,
      text: `송출을 시작했습니다. 유튜브에서 켜지는지 보고 있습니다.${priv(run) ? ' 비공개라 다른 사람은 볼 수 없습니다.' : ''}`,
    }
  }

  async function turnTo(which: 'mainScene' | 'waitingScene', name: string): Promise<ActionResult> {
    const want = conf()[which]
    if (showing(obs(), want)) return { ok: true, already: true, text: `이미 ${name}입니다.` }
    return (await show(want))
      ? { ok: true, text: `${name}으로 바꿨습니다.` }
      : no(`${name}으로 바뀌지 않았습니다. OBS에서 직접 바꿔 주세요.`)
  }

  /** 유튜브 방송을 한 번 마감해 본다. 안 되면 오류를 던진다. last: 이번이 마지막이면 없는 방송을 지워진 것으로 본다 */
  async function closeYoutube(run: Run, last: boolean): Promise<'done' | 'never'> {
    const api = youtube.api()
    const b = await find(api, run.broadcastId)
    if (!b && !last) throw new Error('유튜브에서 이 방송을 찾지 못했습니다.')
    if (!b || stateAt(b) === 'done') return 'done'
    if (stateAt(b) === 'planned') {
      // 송출을 막 멈췄으면 유튜브가 뒤늦게 켤 수 있어 조금 뒤에 한 번 더 본다
      if (!last) throw new Error('유튜브에서 켜지는지 조금 더 봅니다.')
      return 'never'
    }
    await api.endBroadcast(b.id)
    return 'done'
  }
  /** OBS 가 시작하려고 연결하는 중이면 나가거나 그만둘 때까지 기다린다. 끝까지 모르면 false */
  async function settled() {
    const { link, streaming, startingAt } = obs()
    const left = STARTING_MS - (now() - startingAt)
    if (link !== 'on' || streaming || left <= 0) return true
    const look = () => {
      const s = obs()
      return s.link !== 'on' || s.streaming || !s.startingAt || undefined
    }
    return !!(await until(look, left))
  }
  /** mine: 이음길이 시작시킨 송출이라 어느 키인지 몰라도 멈춘다 */
  async function stopObs(mine: boolean): Promise<string> {
    // 멈추라고 하지 않으면, 끝냈다고 답한 뒤에 방송이 나간다
    if (!(await settled())) return ` OBS가 아직 송출을 시작하는 중입니다. ${STOP_BY_HAND}`
    // 다른 키인지 읽는 중이면 끝나기를 기다린다. 사람이 다른 키로 하는 방송을 멈추지 않게
    await until(() => !matching || undefined, waitMs)
    if (ours === undefined) await match()
    if (obs().link !== 'on') {
      forget()
      return ` OBS와 이어지지 않아 OBS 송출은 멈추지 못했습니다. ${STOP_BY_HAND}`
    }
    if (!sending())
      return obs().streaming ? ' OBS가 다른 키로 보내는 송출은 그대로 두었습니다.' : ''
    if (ours === undefined && !mine && current().state !== 'live')
      return ` OBS가 어느 키로 보내는지 확인하지 못해 그대로 두었습니다. ${STOP_BY_HAND}`
    try {
      await ask('StopStream')
    } catch (e) {
      // 이미 멈춘 것이면 된 것이다. 답이 없는 것은 아래에서 기다려 본다
      if (typeof code(e) === 'number' && code(e) !== NOT_RUNNING)
        return ` OBS가 송출을 멈추지 않았습니다. ${STOP_BY_HAND}`
    }
    const stopped = await until(() => !obs().streaming || undefined, waitMs)
    return stopped ? '' : ` OBS가 아직 송출을 멈추지 않았습니다. ${STOP_BY_HAND}`
  }
  async function end(): Promise<ActionResult> {
    if (lost()) {
      forget()
      change()
      return { ok: true, text: `송출이 끝난 것으로 보았습니다. ${STOP_BY_HAND}` }
    }
    const mine = !!starting
    ending = true
    change()
    try {
      // 시작하는 중이면 그만두게 하고(halt) 기다린다. 끝낸 뒤에 송출이 시작되지 않게
      await starting?.catch(() => {})
      // 스스로 그만둔 것이다
      failed = undefined
      const { stops } = obs()
      const note = await stopObs(mine)
      const was = obs().stops !== stops
      const run = current()
      if (closed) throw new Error(CLOSING)
      // 유튜브에서는 이미 마친 방송에 OBS 만 보내고 있던 것
      if (run.state !== 'live')
        return note
          ? no(note.trim())
          : {
              ok: true,
              text: was ? 'OBS 송출을 멈췄습니다.' : '송출을 시작하지 않고 그만두었습니다.',
            }
      // 마감하다가 이음길이 꺼져도 무엇을 하던 중인지 남게 먼저 적는다
      run.endedAt = youtube.clock()
      keep(run)
      let why = ''
      for (const [n, wait] of retryMs.entries()) {
        await sleep(wait)
        if (closed) throw new Error(CLOSING)
        try {
          const how = await closeYoutube(run, n === retryMs.length - 1)
          if (how === 'done') {
            finish(run)
            return { ok: true, text: `방송을 끝냈습니다.${note}` }
          }
          Object.assign(run, { state: 'ready', startedAt: 0, endedAt: 0, mainAt: 0, onMain: false })
          keep(run)
          o.moment('off', run)
          return {
            ok: true,
            text: `송출을 멈췄습니다. 유튜브에서 켜진 적이 없는 방송이라 준비된 상태로 되돌렸습니다.${note}`,
          }
        } catch (e) {
          why = (e as Error).message
          log.add('end-fail', { run: run.key, n, why: scrub(why) })
        }
        // 로그인이 풀린 것은 기다려도 되지 않는다
        if (youtube.trouble()) break
      }
      return no(`${note ? note.trim() : 'OBS 송출은 멈췄습니다.'} ${TEXT.notFinished} (${why})`)
    } finally {
      ending = false
      change()
      void matchQuietly()
    }
  }

  // ── 이음 규격으로 내주기 ─────────────────────────────────
  const inSermon = (run: Run) => run.sermonAt > 0 && !run.sermonEnd
  /** 송출이 멈춘 회차를 다시 잇는 것인지 */
  const resuming = () => current().state === 'live' && !sending()
  /** 유튜브를 쓸 수 없는 이유. OBS 만으로 켤 수 있으면 그 말도 한다 */
  function trouble(run: Run) {
    const why = youtube.trouble()
    const otherKey = checks.list.some((c) => c.id === 'key' && c.state === 'bad')
    return why && usable(run) && !otherKey ? `${why} ${BY_HAND}` : why
  }
  const actions: Record<string, Action> = {
    start: {
      get label() {
        return resuming() ? '방송 다시 잇기' : '방송 시작'
      },
      auto: true,
      blocked() {
        const s = obs()
        const run = current()
        if (s.link !== 'on') return OBS_OFF
        if (s.streaming)
          return ours === false
            ? '다른 스트림 키로 이미 송출 중입니다. OBS에서 그 방송을 끝낸 뒤 눌러 주세요.'
            : ''
        if (ending) return '방송을 끝내는 중입니다.'
        if (starting || connecting()) return 'OBS가 송출을 시작하는 중입니다. 잠시 기다려 주세요.'
        return (
          (usable(run) ? '' : notReady(run)) ||
          (run.state === 'live' ? '' : wrongDay(run)) ||
          (prepare.stale(run) ? LEFT : '') ||
          trouble(run) ||
          (conf().waitingScene ? '' : '설정 → OBS에서 대기 화면을 골라 주세요.') ||
          youtube.busy()
        )
      },
      confirm() {
        if (obs().streaming) return undefined
        const run = current()
        const { name, start } = prepare.serviceOf(run)
        const lines = [
          `「${run.title}」`,
          `${short(run.day)} ${start} ${name}`,
          `공개 범위: ${privacyName(run.seen?.privacy)}`,
        ]
        if (resuming()) {
          const first = run.onMain && conf().mainScene ? '본 화면' : '대기 화면'
          lines.push(`끊긴 방송을 같은 유튜브 방송으로 다시 보냅니다. ${first}부터 나갑니다.`)
        } else {
          if (prepare.differs(run)) lines.push(prepare.differs(run))
          if (!isDay(run)) lines.push('오늘 예배가 아닙니다. 시험으로만 해 주세요.')
          lines.push('OBS를 대기 화면으로 바꾸고 송출을 시작합니다.')
        }
        if (priv(run)) lines.push('시험 방송: 다른 사람은 볼 수 없습니다.')
        return lines.join('\n')
      },
      done: () => onStream(),
      run(auto) {
        // 제목을 고치는 중에 시작되지 않게 유튜브에 쓰는 다른 일과 한 줄로 선다
        const job = youtube.alone('방송 시작', () => start(auto))
        const mine = job.finally(() => {
          if (starting === mine) starting = undefined
          void matchQuietly()
        })
        starting = mine
        mine.catch(() => {})
        return early(mine, replyMs, '송출을 시작하는 중입니다. 시작되면 화면에 보입니다.', (r) => {
          if (!r.ok) fail(r.text)
          change()
        })
      },
    },
    worship: {
      label: '예배 시작',
      auto: true,
      blocked: () => sceneBlocked('mainScene', '본 화면'),
      // 본 화면이 한 번 나간 뒤에 다른 장면을 띄워 둔 것은 사람이 고른 것이다
      done: () =>
        onStream() && (onMain() || (current().mainAt > 0 && !showing(obs(), conf().waitingScene))),
      run: () => turnTo('mainScene', '본 화면'),
    },
    sermon: {
      label: '설교 시작',
      auto: true,
      blocked: airBlocked,
      // 예배 전에 눌러 본 것은 이 예배의 설교가 아니다
      done: () => current().state === 'live' && current().sermonAt >= clockOf(current(), 'start'),
      async run() {
        const run = current()
        const start = clockOf(run, 'start')
        const t = youtube.clock()
        // 아침에 누른 채 끊기지 않고 예배까지 온 것은 이 예배의 설교로 새로 적는다
        if (inSermon(run) && (run.sermonAt >= start || t < start))
          return { ok: true, already: true, text: '이미 설교 중입니다.' }
        run.sermonAt = t
        run.sermonEnd = 0
        save(run)
        return {
          ok: true,
          text: onMain()
            ? '설교를 시작했습니다. 썸네일에 쓸 사진을 30초마다 저장합니다.'
            : '설교를 시작했습니다. 지금은 본 화면이 아니라 사진을 저장하지 않습니다. 본 화면이 나가면 30초마다 저장합니다.',
        }
      },
    },
    sermonEnd: {
      label: '설교 끝',
      auto: true,
      blocked() {
        const run = current()
        if (run.state !== 'live') return NOT_ON_AIR
        return run.sermonAt ? '' : '[설교 시작]을 누른 뒤에 누를 수 있습니다.'
      },
      done: () => current().state === 'live' && current().sermonEnd >= clockOf(current(), 'start'),
      async run() {
        const run = current()
        if (run.sermonEnd) return { ok: true, already: true, text: '이미 설교를 마쳤습니다.' }
        run.sermonEnd = youtube.clock()
        save(run)
        return { ok: true, text: '설교를 마쳤습니다. 사진 저장을 멈췄습니다.' }
      },
    },
    waiting: {
      label: '대기 화면으로',
      // 예배 한가운데에 화면이 가려지면 안 되므로 사람만 누른다
      auto: false,
      blocked: () => sceneBlocked('waitingScene', '대기 화면'),
      done: () => onStream() && showing(obs(), conf().waitingScene),
      confirm: () =>
        showing(obs(), conf().waitingScene)
          ? undefined
          : '대기 화면으로 바꿉니다. 보는 사람에게 예배 화면이 보이지 않게 됩니다.',
      run: () => turnTo('waitingScene', '대기 화면'),
    },
    end: {
      label: '방송 종료',
      auto: true,
      blocked() {
        if (ending) return '방송을 끝내는 중입니다.'
        // 시작하는 중에도 누를 수 있다. 잘못 눌렀을 때 나가기 전에 그만두게
        if (starting || current().state === 'live' || (obs().streaming && ours) || lost()) return ''
        if (!obs().streaming && obs().link === 'on' && connecting()) return ''
        return obs().streaming
          ? '이음길로 시작한 송출이 아닙니다. OBS에서 끝내 주세요.'
          : NOT_ON_AIR
      },
      // 끝낼 것이 없다
      done: () => actions.end.blocked() === NOT_ON_AIR,
      confirm() {
        // 어느 예배인지 적는다. 앞 예배 때 띄워 둔 확인 창으로 다음 예배를 끝내지 않게
        const run = current()
        const what = `${short(run.day)} ${prepare.serviceOf(run).name}`
        return lost()
          ? `${what}: OBS와 끊겨 송출이 끝났는지 알 수 없습니다. 끝난 것으로 봅니다.`
          : `${what} 방송을 끝냅니다. 유튜브 방송도 끝나서 다시 이어서 할 수 없습니다.`
      },
      run: () =>
        early(end(), replyMs, '방송을 끝내는 중입니다. 유튜브 마감까지 이어서 합니다.', (r) => {
          // 마감하지 못한 회차는 스스로 경고가 뜬다
          if (!r.ok && current().state !== 'live') fail(r.text)
          change()
        }),
    },
  }
  /** 이 회차의 방송이 나가고 있는지 */
  function onStream() {
    return current().state === 'live' && obs().link === 'on' && sending()
  }
  function airBlocked() {
    if (obs().link !== 'on') return OBS_OFF
    return onStream() ? '' : NOT_ON_AIR
  }
  function sceneBlocked(which: 'mainScene' | 'waitingScene', name: string) {
    const why = airBlocked()
    if (why) return why
    return conf()[which] ? '' : `설정 → OBS에서 ${name}을 골라 주세요.`
  }

  /** 지금 누를 차례인 동작. 설교를 마친 뒤처럼 누를 것이 없으면 빈 글 */
  function next(): string {
    const run = current()
    const t = youtube.clock()
    if (ending || starting || prepare.preparing()) return ''
    if (run.state === 'live') {
      const nearEnd = t >= overAt(run) - LONG_MS
      if (run.endedAt || gone(run) || nearEnd) return 'end'
      if (!sending() && prepare.stale(run)) return 'end'
      if (obs().link !== 'on') return ''
      if (!sending()) return 'start'
      if (!run.mainAt) return showing(obs(), conf().waitingScene) ? 'worship' : ''
      if (!onMain()) return ''
      return inSermon(run) ? 'sermonEnd' : run.sermonAt ? '' : 'sermon'
    }
    if (obs().streaming) return ours && !startable(run) ? 'end' : ''
    if (startable(run)) return isDay(run) ? 'start' : ''
    const near = isDay(run) || run.day === dayOf(t + DAY)
    return near && !over(run) ? 'prepare' : ''
  }

  function alerts(): Alert[] {
    const t = now()
    const s = obs()
    const run = current()
    const clock = youtube.clock()
    const list: Alert[] = []
    /** 조건이 ms 동안 이어지면 알린다 */
    const after = (id: string, on: boolean, ms: number, level: Alert['level'], text: string) => {
      const at = hold(id, on, t)
      if (at !== undefined && t - at >= ms) list.push({ id, level, text, at })
    }
    const live = run.state === 'live' && !ending
    const air = s.link === 'on' && sending()
    const y = live ? fresh(run) : undefined
    const life = y?.b?.lifeCycleStatus
    const dead = live && gone(run)
    const finishing = live && run.endedAt > 0

    const late = live && air && !dead && !!life && life !== 'live' && t - sentAt >= NOT_LIVE_MS
    after('not-live', late, 0, 'bad', TEXT.notLive)
    const { status = '', health = '' } = y?.stream ?? {}
    const sick = !!status && (status !== 'active' || health === 'noData' || health === 'bad')
    after(
      'yt-health',
      live && air && !s.reconnecting && !dead && sick,
      HEALTH_MS,
      'bad',
      TEXT.health,
    )
    // 마친 회차인데 OBS 가 이 키로 계속 보내는 것도 같은 일이다
    const wasted = s.link === 'on' && s.streaming && !!ours && !ending
    after('yt-ended', wasted && (dead || run.state === 'done'), 0, 'bad', TEXT.ended)
    // OBS 가 꺼져 있어도 알린다. 유튜브 방송은 켜진 채다
    const stopped = live && !sending() && !finishing && !starting
    const how = s.link === 'on' ? TEXT.stopped : TEXT.stoppedOff
    after('stopped', stopped, 0, 'bad', prepare.stale(run) ? LEFT : how)
    after('not-finished', finishing, 0, 'bad', TEXT.notFinished)

    const unready = !startable(run) && !live && !ending && !over(run) && !prepare.preparing()
    // 준비된 회차 없이 전용 키로 보내는 것은 유튜브 어디에도 나오지 않는다. 예배 시각이 아니어도 알린다
    after('nobody', unready && wasted && run.state !== 'done', 0, 'bad', TEXT.nobody)
    const inTime = clock >= clockOf(run, 'start') - SOON_MS && clock < clockOf(run, 'end')
    // 전용 키도 만들지 않은 이음길은 아직 방송에 쓰지 않는 것이다
    const used = !!streamKey.streamId()
    after('not-ready', used && unready && !s.streaming && inTime, 0, 'bad', TEXT.notReady)
    // 예배 시각에만 알린다. 아침에 다른 예배를 원래 키로 보내는 것은 잘못이 아니다
    const other = s.link === 'on' && s.streaming && ours === false
    after('other-key', startable(run) && other && inTime, 0, 'bad', TEXT.otherKey)
    const { start } = prepare.serviceOf(run)
    after(
      'too-early',
      live && air && !priv(run) && clock < clockOf(run, 'start') - EARLY_MS,
      0,
      'bad',
      `${short(run.day)} ${start} 예배로 준비한 방송이 벌써 나가고 있습니다. 다른 예배를 보내려던 것이면 [방송 종료]를 누르고, 설정 → 유튜브에서 [원래 키로 되돌리기]를 누른 뒤 보내 주세요.`,
    )
    after('too-long', live && air && clock >= overAt(run) + LONG_MS, 0, 'warn', TEXT.tooLong)
    const login = youtube.view().state
    after('yt-login', login === 'expired' || login === 'other', 0, 'bad', youtube.trouble())
    after('private', priv(run) && (live || (startable(run) && isDay(run))), 0, 'warn', TEXT.private)
    const differs = startable(run) && isDay(run) ? prepare.differs(run) : ''
    after('privacy', !!differs, 0, 'warn', `공개 범위: ${differs}`)
    if (failed && failed.run === run.key && t - failed.at < FAILED_MS)
      list.push({ id: 'start-failed', level: 'bad', text: failed.text, at: failed.at, once: true })
    // 점검에서 걸린 것은 오늘 회차가 준비된 날에만 알린다. 예배가 없는 날 OBS 가 꺼진 것은 문제가 아니다
    const care = startable(run) && isDay(run) && !s.streaming && !starting
    for (const id of Object.keys(CHECKS) as Check['id'][]) {
      const bad = checks.list.find((c) => c.id === id && c.state === 'bad')
      // 로그인이 풀린 것은 위에서 이미 위험으로 알렸다
      after(
        `check-${id}`,
        care && !!bad && id !== 'login',
        0,
        'warn',
        bad ? `${CHECKS[id]}: ${bad.text}` : '',
      )
    }
    return list
  }

  function metrics(): Metric[] {
    const run = current()
    if (run.state !== 'live') return []
    const y = fresh(run)
    const b = y?.b
    const states: Record<string, string> = { live: '켜짐', liveStarting: '켜지는 중' }
    const shown = gone(run) ? '끝남' : b ? (states[b.lifeCycleStatus] ?? '켜지기 전') : '모름'
    const unknown = '유튜브 상태를 확인하지 못함'
    return [
      {
        id: 'viewers',
        label: '시청자',
        value: b?.viewers === undefined ? '–' : `${b.viewers}명`,
        sub: b ? `가장 많을 때 ${run.peak}명` : unknown,
        main: true,
      },
      { id: 'air', label: '유튜브 방송', value: shown, sub: b ? '' : unknown },
    ]
  }

  return {
    /** 방송 모듈의 상태에 더할 것. DB 와 유튜브를 읽지 않는다 */
    status() {
      const turn = next()
      const finished = over(current())
      return {
        alerts: alerts(),
        metrics: metrics(),
        next: turn,
        /** [방송 준비]가 끝까지 됐는지 */
        prepared: finished || ['ready', 'live'].includes(prepare.stateOf(current())),
        /** 송출 중이던 회차인데 OBS 가 보내지 않음 */
        stopped: resuming() && obs().link === 'on',
        actions: Object.entries(actions).map(([id, a]): ActionInfo => {
          const blocked = a.blocked()
          return {
            id,
            label: a.label,
            auto: a.auto,
            ...(blocked ? { blocked } : { confirm: a.confirm?.() }),
            ...(turn === id ? { next: true } : {}),
            ...(finished || a.done() ? { done: true } : {}),
          }
        }),
      }
    },
    has: (id: string) => Object.hasOwn(actions, id),
    async run(id: string, auto: boolean): Promise<ActionResult> {
      const why = actions[id].blocked()
      return why ? no(why) : actions[id].run(auto)
    },
    onMain,
    /** 설교 중이고 본 화면이 나가고 있는지. 이때만 사진을 저장한다 */
    shooting: () => !airBlocked() && inSermon(current()) && onMain(),
    /** 송출을 시작하는 중이거나, 송출 중이거나, 아직 끝내지 않은 방송이 있는지. 절전을 막고, 창을 닫을 때 물어본다 */
    onAir: () =>
      !!starting || ending || obs().streaming || connecting() || current().state === 'live',
    /** 시작하거나 끝내는 중인지. 먼저 답하고 이어서 하는 동안에도 참이다 */
    working: () => !!starting || ending,
    /** 상세 기록에 적을 안쪽 값 */
    detail: () => ({ ours, sentAt, starting: !!starting, ending, failed, seen }),
    /** OBS 상태가 바뀔 때 */
    match: () => void matchQuietly(),
    /** 음량을 읽었을 때 */
    hear: (v: Loudness) => void hear(v),
    /** 1초마다: 맞추고, 유튜브를 읽고, 점검한다. 저마다 할 때가 된 것만 한다 */
    tick: () => Promise.all([matchQuietly(), look(), precheck()]).then(() => {}),
    checks: view,
    async recheck() {
      await precheck(true)
      return view()
    },
    close() {
      closed = true
    },
  }
}
