// OBS 와 이어 두기: 인증하고, 끊기면 다시 붙고, 상태를 읽고, 이벤트를 받는다.
// 모든 요청이 ask() 하나를 지나고, READS 와 WRITES 에 적은 것만 보낸다. 음량 플러그인에 묻는 것만 askDock() 이다.
import OBSWebSocket, {
  EventSubscription,
  type OBSRequestTypes,
  type OBSResponseTypes,
} from 'obs-websocket-js/json'
import { findRef, type ObsRef } from '../../../../../packages/shared/api.ts'
import { bare, keeper, sign } from '../../detail.ts'
import { NO_LOG, scrub, type Log } from '../../log.ts'
import { NO_RECORD, type Recorder } from '../../record.ts'
import { toDb, type FrameKind } from './alerts.ts'

/** 보내도 되는 읽기 */
export const READS = new Set<keyof OBSRequestTypes>([
  'GetVersion',
  'GetSceneList',
  'GetInputList',
  'GetStreamStatus',
  'GetStats',
  'GetSourceScreenshot',
  // 아래 다섯은 상세 기록에만 쓴다
  'GetSceneItemList',
  'GetInputMute',
  'GetInputVolume',
  'GetVideoSettings',
  'GetRecordStatus',
  // 답에 스트림 키가 들어 있다. 기록과 오류 글에 옮기지 않는다
  'GetStreamServiceSettings',
])
/** 보내도 되는 쓰기. StopStream 은 [방송 종료](onair.ts) 하나만 보낸다(절대 규칙 4).
 *  장면과 소스의 구성을 바꾸는 요청은 넣지 않는다 */
export const WRITES = new Set<keyof OBSRequestTypes>([
  'SetStreamServiceSettings',
  'SetCurrentProgramScene',
  'StartStream',
  'StopStream',
])
/** 음량 플러그인(Loudness Dock)의 이름. 뒤의 것은 옛 버전의 이름이다 */
const DOCKS = ['loudness-dock', 'obs-loudness-dock']
/** 그 이름의 플러그인이 없음 */
const NOT_FOUND = 600
/** 소리가 없는 입력 */
const NO_AUDIO = 604
const LOUDNESS_MS = 1000
// 소리 값(InputVolumeMeters)은 자주 와서 따로 구독해야 온다
const SUBSCRIBE =
  EventSubscription.All |
  EventSubscription.InputVolumeMeters |
  EventSubscription.InputActiveStateChanged |
  EventSubscription.InputShowStateChanged
/** 라이브러리가 스스로 알리는 것과, 따로 적는 소리 값 */
const NOT_EVENTS = new Set([
  ...['ConnectionOpened', 'ConnectionClosed', 'ConnectionError', 'Hello', 'Identified'],
  'InputVolumeMeters',
])
const AUTH_FAILED = 4009
// 라이브러리는 답을 끝없이 기다린다. 그대로 두면 다시 붙기와 읽기가 멈추므로 시간을 정해 둔다
const CONNECT_MS = 10_000
const ASK_MS = 5000
const STREAM_MS = 2000
const STATS_MS = 5000
const SHOT_MS = 5000
/** 소스를 여럿 고치는 동안 장면을 자꾸 읽지 않게 이만큼 모은다 */
const ITEMS_MS = 200
const SHOT = { imageFormat: 'jpg', imageWidth: 320, imageCompressionQuality: 50 }

/** 끊긴 뒤 n 번째(0부터) 다시 붙기 전에 기다릴 시간: 2, 4, 8, 10, 10 … 초. 붙으면 처음으로 */
export const retryMs = (n: number) => Math.min(2000 * 2 ** n, 10_000)

export type Meter = ObsRef & { levels: number[][] }
export type ObsState = {
  /** on: 연결됨 / off: 끊겨서 다시 붙는 중 / password: 비밀번호가 틀려 설정이 바뀔 때까지 멈춤 */
  link: 'on' | 'off' | 'password'
  scene?: ObsRef
  scenes: ObsRef[]
  inputs: (ObsRef & { kind: string })[]
  /** 끊긴 뒤에도 마지막으로 알던 값을 둔다 */
  streaming: boolean
  /** OBS 가 유튜브로 다시 연결하는 중 */
  reconnecting: boolean
  /** 송출 시간(ms)과 그것을 읽은 때 */
  duration: number
  durationAt: number
  /** OBS 가 송출을 시작하려고 연결하는 중이면 그때, 아니면 0 */
  startingAt: number
  /** 송출이 멈췄다는(STOPPED) 말을 들은 횟수. 시작에 실패해도 온다 */
  stops: number
}
/** 음량(LUFS). 잴 소리가 없으면 undefined */
export type Loudness = {
  /** 최근 3초 */
  short?: number
  /** 새로 시작한 때부터의 평균 */
  average?: number
  /** 평균을 잰 시간. 옛 버전은 알려 주지 않아 0 */
  ms: number
  paused: boolean
}
export type Hooks = {
  change: () => void
  /** 50 ms 마다 온다 */
  meters: (inputs: Meter[]) => void
  /** 음량 플러그인이 없으면 undefined */
  loudness: (v: Loudness | undefined) => void
  /** OBS 가 쌓아 세는 수 */
  frames: (kind: FrameKind, skipped: number, total: number) => void
  /** 지금 본 화면 장면의 작은 그림(data URL) */
  /** streaming: 그림을 달라고 한 때 송출 중이었는지 */
  shot: (image: string, streaming: boolean) => void
}

// OBS 에서 온 값은 모양을 확인하고 길이를 자른 뒤에만 쓴다
const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
// 플러그인은 소리가 없으면 null 을 준다. -70 아래는 음량을 재는 규격(BS.1770)에서도 무음이다
const lufs = (v: unknown) => (typeof v === 'number' && v > -70 && v < 20 ? v : undefined)
const list = (v: unknown, max = 500) =>
  (Array.isArray(v) ? v.slice(0, max) : []) as Record<string, unknown>[]
const ref = (name: unknown, uuid: unknown): ObsRef => ({ name: text(name), uuid: text(uuid, 64) })
/** 지금 OBS 에 떠 있는 장면이 설정에서 고른 장면인지 */
export function showing(s: ObsState, want: ObsRef | null) {
  const r = findRef(s.scenes, want)
  return !!r && !!s.scene && (r.uuid ? r.uuid === s.scene.uuid : r.name === s.scene.name)
}
const why = (e: unknown) => scrub((e as Error)?.message ?? e)

async function limit<T>(job: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('OBS가 답하지 않습니다.')), ms)
  })
  try {
    return await Promise.race([job, late])
  } finally {
    clearTimeout(timer)
  }
}

/** ms 마다 job 을 한다. 앞의 것이 끝나지 않았으면 건너뛴다 */
function every(ms: number, job: () => Promise<void>, fail: (e: unknown) => void, first = true) {
  let busy = false
  const run = () => {
    if (busy) return
    busy = true
    job()
      .catch(fail)
      .finally(() => (busy = false))
  }
  if (first) run()
  return setInterval(run, ms)
}

export function linkObs(
  target: { url: string; password: string },
  hooks: Hooks,
  o: {
    log?: Log
    record?: Recorder
    now?: () => number
    retry?: (n: number) => number
    askMs?: number
  } = {},
) {
  const { log = NO_LOG, now = Date.now, retry = retryMs, askMs = ASK_MS, record = NO_RECORD } = o
  const keep = keeper(record)
  const seen: ObsState = {
    link: 'off',
    scenes: [],
    inputs: [],
    streaming: false,
    reconnecting: false,
    duration: 0,
    durationAt: 0,
    startingAt: 0,
    stops: 0,
  }
  let obs: OBSWebSocket | undefined
  let tries = 0
  let wait: NodeJS.Timeout | undefined
  let polls: NodeJS.Timeout[] = []
  let closed = false
  let said = ''
  /** 찾은 음량 플러그인의 이름. 없으면 빈 글, 아직 안 찾아봤으면 undefined */
  let dock: string | undefined
  // 같은 상태는 되풀이해 적지 않는다. 꺼진 OBS 에 10초마다 붙어 보는 것까지 적으면 기록이 넘친다
  const note = (state: string, data: Record<string, unknown> = {}) => {
    if (state === said) return
    said = state
    log.add('obs', { state, ...data })
  }

  /** OBS 로 가는 모든 요청이 여기를 지난다 */
  async function ask<T extends keyof OBSRequestTypes>(
    type: T,
    data?: OBSRequestTypes[T],
  ): Promise<OBSResponseTypes[T]> {
    if (!READS.has(type) && !WRITES.has(type))
      throw new Error(`OBS에 보내지 않는 요청입니다: ${type}`)
    if (!obs) throw new Error('OBS와 연결되어 있지 않습니다.')
    const write = WRITES.has(type)
    // 방송 설정에는 스트림 키가 있어 무엇을 했는지만 적는다
    const secret = type.endsWith('StreamServiceSettings')
    const note = (more: object) =>
      record.add('obs.ask', { type, ...(!secret && data && { data: bare(data) }), ...more })
    try {
      const answer = await limit(obs.call(type, data), askMs)
      if (write) note({ ok: true })
      else if (!secret && !data) record.set({ [`obs/${type}`]: bare(answer) })
      return answer
    } catch (e) {
      const { code } = e as { code?: unknown }
      if (code !== NO_AUDIO) note({ ok: false, code, error: why(e) })
      throw e
    }
  }

  /** 플러그인에 묻는다. 다른 플러그인에도 말할 수 있는 요청이라 ask() 로는 못 보내고, 여기 적은 둘만 보낸다 */
  async function askDock(vendorName: string, requestType: 'get_loudness' | 'reset') {
    if (!obs) throw new Error('OBS와 연결되어 있지 않습니다.')
    const data = { vendorName, requestType, requestData: { verbose: true } }
    const { responseData } = await limit(obs.call('CallVendorRequest', data), askMs)
    if (requestType === 'reset') record.add('obs.ask', { type: 'loudness.reset', ok: true })
    else record.set({ 'obs/loudness': bare(responseData) })
    return (responseData ?? {}) as Record<string, unknown>
  }
  /** 찾은 뒤에는 송출 중에만 묻는다. 플러그인은 OBS 의 화면 스레드를 기다려 답하므로,
   *  사람이 OBS 를 끄는 때와 겹치면 OBS 가 닫히지 않을 수 있다 */
  async function loudness() {
    if (dock === '' || (dock && !seen.streaming)) return
    for (const name of dock ? [dock] : DOCKS)
      try {
        const v = await askDock(name, 'get_loudness')
        dock = name
        return hooks.loudness({
          short: lufs(v.short),
          average: lufs(v.integrated),
          ms: num(v.duration) * 1000,
          paused: v.paused === true,
        })
      } catch (e) {
        if ((e as { code?: unknown }).code !== NOT_FOUND) throw e
      }
    dock = ''
    hooks.loudness(undefined)
  }

  async function lists() {
    const [s, i] = await Promise.all([ask('GetSceneList'), ask('GetInputList')])
    // OBS 는 맨 아래 장면부터 준다. OBS 화면처럼 위에서부터 보이게 뒤집는다
    seen.scenes = list(s.scenes)
      .map((x) => ref(x.sceneName, x.sceneUuid))
      .filter((x) => x.name)
      .reverse()
    seen.scene = ref(s.currentProgramSceneName, s.currentProgramSceneUuid)
    seen.inputs = list(i.inputs)
      .map((x) => ({ ...ref(x.inputName, x.inputUuid), kind: text(x.inputKind, 100) }))
      .filter((x) => x.name)
    hooks.change()
  }
  const itemsOf = async (sceneName: string) => bare(await ask('GetSceneItemList', { sceneName }))
  /** 상세 기록에만 쓰는 읽기: 장면에 든 소스, 소리마다 음소거와 음량. 안 되어도 방송에는 지장이 없다 */
  async function details() {
    const me = obs
    const kept: Record<string, unknown> = {}
    await ask('GetVideoSettings')
    await ask('GetRecordStatus')
    for (const { name } of seen.scenes) kept[`GetSceneItemList/${name}`] = await itemsOf(name)
    for (const { name: inputName } of seen.inputs)
      try {
        kept[`GetInputMute/${inputName}`] = await ask('GetInputMute', { inputName })
        kept[`GetInputVolume/${inputName}`] = await ask('GetInputVolume', { inputName })
      } catch (e) {
        if ((e as { code?: unknown }).code !== NO_AUDIO) throw e
      }
    if (obs === me) keep('obs', kept)
  }
  const detailsQuietly = () => void details().catch((e) => note('detail-fail', { error: why(e) }))
  const reading = new Set<string>()
  /** OBS 가 알린 일을 모두 적고, 그 일로 달라진 값도 맞춘다 */
  function heard(type: string, data: unknown) {
    if (NOT_EVENTS.has(type)) return
    record.add('obs.event', { type, data: bare(data) })
    const d = (data ?? {}) as Record<string, unknown>
    const input = text(d.inputName)
    if (type === 'InputMuteStateChanged')
      record.set({ [`obs/GetInputMute/${input}`]: { inputMuted: d.inputMuted } })
    if (type === 'InputVolumeChanged') {
      const { inputVolumeDb, inputVolumeMul } = d
      record.set({ [`obs/GetInputVolume/${input}`]: { inputVolumeDb, inputVolumeMul } })
    }
    if (type === 'RecordStateChanged') void ask('GetRecordStatus').catch(() => {})
    const scene = text(d.sceneName)
    if (!type.startsWith('SceneItem') || reading.has(scene)) return
    reading.add(scene)
    setTimeout(async () => {
      reading.delete(scene)
      const items = await itemsOf(scene).catch(() => undefined)
      if (items) record.set({ [`obs/GetSceneItemList/${scene}`]: items })
    }, ITEMS_MS)
  }

  async function stream() {
    const s = await ask('GetStreamStatus')
    seen.streaming = s.outputActive === true
    seen.reconnecting = s.outputReconnecting === true
    seen.duration = num(s.outputDuration)
    seen.durationAt = now()
    hooks.frames('stream', num(s.outputSkippedFrames), num(s.outputTotalFrames))
    hooks.change()
  }
  async function stats() {
    const s = await ask('GetStats')
    hooks.frames('render', num(s.renderSkippedFrames), num(s.renderTotalFrames))
    hooks.frames('encode', num(s.outputSkippedFrames), num(s.outputTotalFrames))
  }
  async function shot() {
    const { streaming } = seen
    const scene = seen.scene
    if (!scene?.name) return
    const source = scene.uuid ? { sourceUuid: scene.uuid } : { sourceName: scene.name }
    const image = text((await ask('GetSourceScreenshot', { ...source, ...SHOT })).imageData, 2e6)
    if (!image.startsWith('data:image/')) return
    record.set({ 'obs/shot': { ...sign(image), scene: scene.name, streaming } })
    hooks.shot(image, streaming)
  }

  function listen(me: OBSWebSocket) {
    // 라이브러리에는 모든 이벤트를 한꺼번에 듣는 길이 없어 내보내는 함수를 감싼다
    const emit = me.emit.bind(me) as (type: string, data?: unknown) => boolean
    me.emit = ((type: string, data?: unknown) => {
      if (obs === me) heard(type, data)
      return emit(type, data)
    }) as typeof me.emit
    me.on('CurrentProgramSceneChanged', (d) => {
      seen.scene = ref(d.sceneName, d.sceneUuid)
      hooks.change()
    })
    me.on('StreamStateChanged', (d) => {
      // 유튜브로 다시 연결하는 동안 OBS 는 outputActive 를 false 로, 다시 시도할 때마다 또 보낸다.
      // 송출은 이어지는 중이므로(GetStreamStatus 는 true) 송출 중으로 본다. 아니면 5초 세기가 처음으로 돌아간다
      const is = (state: string) => d.outputState === `OBS_WEBSOCKET_OUTPUT_${state}`
      const reconnecting = is('RECONNECTING')
      // 멈추는 중(STOPPING)에도 false 로 온다. 스트림 지연을 켜 두었으면 STOPPED 까지 한참 더 나간다
      const stopping = is('STOPPING') && seen.streaming
      seen.streaming = d.outputActive === true || reconnecting || stopping
      seen.startingAt = is('STARTING') ? now() : 0
      if (is('STOPPED')) seen.stops++
      // 앞 송출의 시간이 잠깐 이어서 보이지 않게
      if (is('STARTED')) Object.assign(seen, { duration: 0, durationAt: now() })
      // RECONNECTED·STARTED·STOPPED 가 오면 풀린다
      seen.reconnecting = reconnecting
      hooks.change()
    })
    me.on('InputVolumeMeters', (d) => {
      const inputs = list(d.inputs, 100).map((i) => ({
        ...ref(i.inputName, i.inputUuid),
        levels: list(i.inputLevelsMul, 8).map((ch) => list(ch, 3).map(num)),
      }))
      const tenth = (v: number) => Math.round(toDb(v) * 10) / 10
      record.set({
        'obs/meterNames': inputs.map((i) => i.name),
        'obs/meters': inputs.map((i) => i.levels.map((ch) => ch.map(tenth))),
      })
      hooks.meters(inputs)
    })
    const reload = () =>
      void lists().then(detailsQuietly, (e) => note('lists-fail', { error: why(e) }))
    for (const e of [
      'SceneListChanged',
      'SceneNameChanged',
      'InputCreated',
      'InputRemoved',
      'InputNameChanged',
    ] as const)
      me.on(e, reload)
    me.on('ExitStarted', () => note('exit'))
  }

  function drop(link: 'off' | 'password') {
    for (const t of polls) clearInterval(t)
    polls = []
    const old = obs
    obs = undefined
    dock = undefined
    // 끊은 연결에서 늦게 오는 이벤트는 받지 않는다
    old?.removeAllListeners()
    void old?.disconnect().catch(() => {})
    Object.assign(seen, { link, scene: undefined, scenes: [], inputs: [] })
    // startingAt 은 둔다. 연결만 끊긴 OBS 는 아직 시작하는 중이라, 다시 붙자마자 또 시작시키면 안 된다
    seen.reconnecting = false
    // 끊긴 동안의 값은 모른다. 장면과 소스는 마지막으로 알던 것을 둔다
    const gone = ['meters', 'meterNames', 'loudness', 'GetStats', 'GetStreamStatus']
    record.set(Object.fromEntries(gone.map((k) => [`obs/${k}`, undefined])))
    hooks.change()
    if (!closed && link === 'off') wait = setTimeout(attempt, retry(tries++))
  }

  async function attempt() {
    const me = new OBSWebSocket()
    obs = me
    let open = false
    const lost = (data: Record<string, unknown>) => {
      if (!open || obs !== me) return
      note('lost', data)
      drop('off')
    }
    me.on('ConnectionClosed', (e) => lost({ code: e.code }))
    try {
      await limit(
        me.connect(target.url, target.password || undefined, { eventSubscriptions: SUBSCRIBE }),
        CONNECT_MS,
      )
      open = true
      listen(me)
      const v = await ask('GetVersion')
      await lists()
      await stream()
      if (obs !== me) return
      tries = 0
      seen.link = 'on'
      note('connected', { obs: text(v.obsVersion, 40), websocket: text(v.obsWebSocketVersion, 40) })
      hooks.change()
      polls = [
        // 송출 상태를 못 읽으면 OBS 가 멈춘 것으로 보고 다시 붙는다
        every(STREAM_MS, stream, (e) => lost({ error: why(e) }), false),
        every(STATS_MS, stats, (e) => note('stats-fail', { error: why(e) })),
        every(SHOT_MS, shot, (e) => note('shot-fail', { error: why(e) })),
        every(LOUDNESS_MS, loudness, (e) => note('loudness-fail', { error: why(e) })),
      ]
      detailsQuietly()
    } catch (e) {
      if (obs !== me) return
      const code = (e as { code?: unknown }).code
      if (code === AUTH_FAILED) note('password')
      else note('fail', { code, error: why(e) })
      drop(code === AUTH_FAILED ? 'password' : 'off')
    }
  }
  void attempt()

  return {
    seen,
    /** 다 붙은 뒤에만 보낸다. OBS 가 거절하면 code 가 든 오류를 던지는데, 그 글은 영어다 */
    async ask<T extends keyof OBSRequestTypes>(type: T, data?: OBSRequestTypes[T]) {
      if (seen.link !== 'on')
        throw new Error('OBS와 연결되어 있지 않습니다. OBS를 켠 뒤 다시 눌러 주세요.')
      return ask(type, data)
    },
    /** 플러그인의 방송 평균을 새로 시작시킨다. OBS 의 독에 보이는 숫자도 함께 지워진다 */
    async resetLoudness() {
      if (!dock) throw new Error('음량 플러그인과 이어져 있지 않습니다.')
      await askDock(dock, 'reset')
    },
    close() {
      closed = true
      clearTimeout(wait)
      drop('off')
    },
  }
}
