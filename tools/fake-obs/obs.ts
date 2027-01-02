// 가상 OBS: obs-websocket 5 처럼 인증하고, 요청에 답하고, 이벤트를 보낸다. 영상과 소리는 없다.
// 이음길 시험과 연습에 쓴다. 이 PC 안(127.0.0.1)에서만 접속된다.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { WebSocketServer, type WebSocket } from 'ws'

export type Scenario =
  | 'normal'
  /** 송출 소리가 -100 dB */
  | 'silent'
  /** 송출 소리가 0 dB 를 자꾸 넘음 */
  | 'loud'
  /** PC 가 버거워 프레임이 빠짐(dropRate 만큼) */
  | 'drops'
  /** 송출 중이면 유튜브로 다시 연결하는 중(인터넷 끊김). 다시 넣으면 OBS 가 다시 시도할 때처럼 한 번 더 알린다 */
  | 'reconnecting'
  /** 화면 미리보기가 늘 같은 그림 */
  | 'frozen'
  /** StartStream 에 성공으로 답하고 STARTING 뒤에 STOPPED(서버에 못 붙음: 키 틀림, 인터넷) */
  | 'refuse-start'
  /** StartStream 에 성공으로 답하고 아무 일도 없음(계정 연결 방식이라 방송을 고르라는 창이 뜬 때) */
  | 'no-start'
  /** 얼어붙음: 연결과 이벤트는 그대로인데 요청에 답하지 않음 */
  | 'hang'
export const SCENARIOS: Scenario[] = [
  'normal',
  'silent',
  'loud',
  'drops',
  'reconnecting',
  'frozen',
  'refuse-start',
  'no-start',
  'hang',
]

export type Service = { type: string; settings: Record<string, unknown> }

export type FakeDock = {
  /** 'loudness-dock' 또는 옛 버전의 'obs-loudness-dock'. 빈 글이면 깔지 않은 것 */
  name: string
  /** 받은 요청 */
  asked: string[]
  /** 새로 시작한 때와 그때부터의 평균(LUFS). 아직 못 쟀으면 null */
  since: number
  average: number | null
  paused: boolean
}
export type FakeObs = {
  port: number
  url: string
  /** 받은 요청 종류(읽기만 했는지 시험에서 본다) */
  requests: string[]
  /** 접속해 온 수(비밀번호가 틀리면 다시 두드리지 않는지 시험에서 본다) */
  joins: number
  scenario: Scenario
  /** 'drops' 일 때 빠지는 비율(0–1) */
  dropRate: number
  /** StartStream 을 받고 STARTED 까지, StopStream 을 받고 STOPPED 까지 */
  startMs: number
  stopMs: number
  /** 시작하는 중(STARTING)에 또 받은 StartStream 의 수. 이음길은 두 번 보내면 안 된다 */
  doubleStarts: number
  /** 유튜브로 영상이 나가기 시작하거나 그칠 때. 가상 유튜브와 이을 때 쓴다(tools/fake-join.ts) */
  onSend: (key: string, on: boolean) => void
  /** 음량 플러그인(Loudness Dock) */
  dock: FakeDock
  readonly streaming: boolean
  readonly scene: string
  /** 설정 → 방송에 들어 있는 것. 스트림 키는 settings.key */
  readonly service: Service
  /** 송출에 실제로 쓰일 방식(RTMPS, HLS …). settings 에 적힌 것과 다를 수 있다 */
  readonly protocol: string
  /** 아래 넷은 OBS 화면에서 사람이 누른 것처럼 */
  setScene: (name: string) => void
  startStream: () => void
  stopStream: () => void
  setService: (type: string, settings: Record<string, unknown>) => void
  setMute: (input: string, on: boolean) => void
  setVolume: (input: string, db: number) => void
  /** 장면에 든 소스를 보이거나 숨긴다 */
  showItem: (scene: string, id: number, on: boolean) => void
  /** 아무 이벤트나 그대로 내보낸다(다른 프로그램이나 플러그인이 보낸 것처럼) */
  event: (type: string, data: object) => void
  /** 갑자기 꺼짐: 연결을 끊고 듣기를 멈춘다 */
  kill: () => Promise<void>
  /** 꺼진 뒤 같은 포트로 다시 켠다 */
  restart: () => Promise<void>
  close: () => Promise<void>
}

const RPC = 1
const METER_MS = 50
const FPS = 30
const AUTH_FAILED = 4009
const NOT_IDENTIFIED = 4007
/** 이벤트가 속한 구독 비트(obs-websocket 5 의 EventSubscription) */
const BITS: Record<string, number> = {
  ExitStarted: 1 << 0,
  CustomEvent: 1 << 0,
  CurrentProgramSceneChanged: 1 << 2,
  SceneListChanged: 1 << 2,
  SceneNameChanged: 1 << 2,
  InputCreated: 1 << 3,
  InputRemoved: 1 << 3,
  InputNameChanged: 1 << 3,
  InputMuteStateChanged: 1 << 3,
  InputVolumeChanged: 1 << 3,
  InputSettingsChanged: 1 << 3,
  StreamStateChanged: 1 << 6,
  SceneItemEnableStateChanged: 1 << 7,
  InputVolumeMeters: 1 << 16,
}
/** Identify 에 구독을 적지 않으면 받는 것: 자주 오는 이벤트(소리 등)를 뺀 전부 */
const ALL = 0x7ff
const OUT = 'OBS_WEBSOCKET_OUTPUT_'
/** 실제 OBS 의 서비스 목록 가운데 시험에 쓰는 것과 그 방식. 없는 이름은 RTMP 로 본다 */
const PROTOCOLS: Record<string, string> = { 'YouTube - RTMPS': 'RTMPS', 'YouTube - HLS': 'HLS' }
const SERVICE_TYPES = ['rtmp_common', 'rtmp_custom', 'whip_custom']
const sha = (text: string) => createHash('sha256').update(text).digest('base64')
const db = (v: number) => 10 ** (v / 20)

/** 장면마다 다른 160×90 그림 */
const PICTURES: Record<string, string> = {
  '대기 화면':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCABaAKADASIAAhEBAxEB/8QAGQABAQEBAQEAAAAAAAAAAAAAAAUGAwQC/8QAKhABAAAFBAIBAgcBAAAAAAAAAAEDBBXRAlJTkRGiBTGxEiEiNDVxc4H/xAAXAQEBAQEAAAAAAAAAAAAAAAAAAQID/8QAFREBAQAAAAAAAAAAAAAAAAAAABH/2gAMAwEAAhEDEQA/AM2A7uIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+5UrXOmQly4edUfpDy+Hr+L/kJX/ftEC2VfD7QyWyr4faGWhGolZ62VfD7QyWyr4faGWhCFZ62VfD7QyWyr4faGWhCFZ62VfD7QyWyr4faGWhCFZ62VfD7QyWyr4faGWhCFZ62VfD7QyWyr4faGWhCFZifImU+uGibp/DqjDz48wj+Tko/Nfu9H+cPvFOZUAAAAd6Kdpp6rRN1wjHTp8+fH1+jgAuXin2TeoZLxT7JvUMoYtSLl4p9k3qGS8U+yb1DKGFIuXin2TeoZLxT7JvUMoYUi5eKfZN6hkvFPsm9QyhhSLl4p9k3qGS8U+yb1DKGFIuXin2TeoZLxT7JvUMoYUj1/I1Oiqn6dcuGqEIafH6v7i8gIoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD//Z',
  '본 화면':
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCABaAKADASIAAhEBAxEB/8QAGgABAAMBAQEAAAAAAAAAAAAAAAMEBgUCAf/EAC8QAQACAQIBCgYCAwAAAAAAAAABAgMEEQUSITE0NWFzgrGyIiNBUZHBBhQygfD/xAAXAQEBAQEAAAAAAAAAAAAAAAAAAQIE/8QAFREBAQAAAAAAAAAAAAAAAAAAABH/2gAMAwEAAhEDEQA/AM8AjlAAAAAAAAAAAAAAAAAAAAAAAAAABZ0Ojya3NyMfNWP8rT0Vh3MPBNJjr8yLZZ2jnmdvxsUZoafJwXRXrtWlsc79NbT+93E4hw7JobxvPLx26LxG3P8AaSimAAAAAAAAAAAAAA94sc5ctMddom9orG/e8L3Bu1MPm9sg0mm0+PS4YxYq7Vj8zP3lKDKDxlx0zY7Y8lYtS0bTEvYDH63T/wBXV5MO+8Vnmnu6YQOr/IevU8KPWXKaUAAAAAAAAAAAAS6fNOn1GPLXfelonaJ237kQDaYslM2OuTHaLUtG8TD2yvDeIX0WTad7YbT8Vf3He7+HiejzV3jPWs7RvF55O35/TMRbfLWitZtaYiIjeZn6K+TiOjx15VtRjmN9vhnlejh8T4pbWfLxRamGOmJ6bT3kFfiOpjVa3JkrMzTfavP9I/7f/aqDSgAAAAAAAAAAANTwbsvD5vdK8o8G7Lw+b3SvMoAAAAINd1HUeFb0ToNd1HUeFb0BjwGlAAAAAAAAAAang3ZeHze6V5R4N2Xh83uleZQAAAAQa7qOo8K3onQa7qOo8K3oDHgNKAAAA//Z',
}
/** 같은 장면도 매번 글자가 달라지게 JPG 주석(COM) 칸에 번호를 넣는다. 실제 카메라 화면처럼 */
function picture(scene: string, n: number) {
  const jpg = Buffer.from(PICTURES[scene] ?? PICTURES['대기 화면'], 'base64')
  const note = Buffer.from(`fake-obs ${n}`)
  const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0, note.length + 2]), note])
  return Buffer.concat([jpg.subarray(0, 2), com, jpg.subarray(2)]).toString('base64')
}

const timecode = (ms: number) => new Date(ms).toISOString().slice(11, 23)

type Client = { ws: WebSocket; identified: boolean; subs: number }
type Reply = { ok: true; data?: object } | { ok: false; code: number; comment: string }
const ok = (data?: object): Reply => ({ ok: true, data })
const no = (code: number, comment: string): Reply => ({ ok: false, code, comment })

/** port 0 이면 빈 포트를 쓴다(테스트용). password 가 빈 글이면 인증 없이 받는다 */
export async function startFakeObs({ port = 0, password = '' } = {}): Promise<FakeObs> {
  const scenes = ['대기 화면', '본 화면', '수요 대기', '수요 예배'].map((name) => ({
    name,
    uuid: randomUUID(),
    items: [
      { sceneItemId: 1, sourceName: '캡처 카드', sceneItemEnabled: true, sceneItemLocked: false },
      { sceneItemId: 2, sourceName: '자막', sceneItemEnabled: false, sceneItemLocked: true },
    ],
  }))
  const sounds = new Map([
    ['송출 소리', { inputMuted: false, inputVolumeDb: 0, inputVolumeMul: 1 }],
    ['데스크톱 소리', { inputMuted: true, inputVolumeDb: -6, inputVolumeMul: db(-6) }],
  ])
  const inputs = [
    { name: '송출 소리', uuid: randomUUID(), kind: 'wasapi_input_capture', audio: true },
    { name: '데스크톱 소리', uuid: randomUUID(), kind: 'wasapi_output_capture', audio: true },
    { name: '캡처 카드', uuid: randomUUID(), kind: 'dshow_input', audio: false },
  ]
  const clients = new Set<Client>()
  const bootAt = Date.now()
  let scene = scenes[0]
  let scenario: Scenario = 'normal'
  let streaming = false
  /** STARTING 이나 STOPPING 이 끝나기를 기다리는 중 */
  let turning: NodeJS.Timeout | undefined
  let startedAt = 0
  let shots = 0
  let render = { seen: 0, skipped: 0 }
  let service: Service = { type: '', settings: {} }
  let protocol = ''
  let wss: WebSocketServer | undefined

  /** 실제 OBS(rtmp-common.c)는 settings 의 protocol 이 비었을 때만 서비스에서 방식을 정하고, 그런 다음
   *  settings 의 protocol 을 서비스 것으로 고쳐 적는다. 앞 서비스의 protocol 이 남아 있으면 엉뚱한 방식으로 나간다 */
  function setService(type: string, settings: Record<string, unknown>) {
    const common = type === 'rtmp_common'
    const own = common
      ? (PROTOCOLS[String(settings.service)] ?? 'RTMP')
      : String(settings.server ?? '').startsWith('rtmps:')
        ? 'RTMPS'
        : 'RTMP'
    protocol = String((common && settings.protocol) || own)
    service = { type, settings: { ...settings, ...(common ? { protocol: own } : {}) } }
  }
  // 사람이 쓰던 키(지어낸 값)
  setService('rtmp_common', {
    service: 'YouTube - RTMPS',
    server: 'rtmps://a.rtmps.youtube.com:443/live2',
    key: 'fake-old-key-0000',
    bwtest: false,
  })

  const send = (ws: WebSocket, op: number, d: object) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ op, d }))
  }
  function emit(eventType: string, eventData?: object) {
    for (const c of clients)
      if (c.identified && c.subs & BITS[eventType])
        send(c.ws, 5, { eventType, eventIntent: BITS[eventType], eventData })
  }
  // 실제 OBS 처럼 STARTED·RECONNECTED 만 outputActive 가 true 다. 다시 연결하는 중(RECONNECTING)과
  // STOPPING 은 false 다. GetStreamStatus 의 outputActive 는 다시 연결하는 동안에도 true 다
  const state = (s: string) =>
    emit('StreamStateChanged', {
      outputActive: s === 'STARTED' || s === 'RECONNECTED',
      outputState: OUT + s,
    })

  function levels(input: string): number[][] {
    if (input === '송출 소리' && scenario === 'silent') return [0, 0].map(() => [0, 0, 0])
    if (input === '송출 소리' && scenario === 'loud') {
      const peak = Math.floor(Date.now() / 400) % 2 ? db(-12) : 1
      return [0, 0].map(() => [db(-8), peak, peak])
    }
    return [0, 0].map(() => {
      const mag = -20 + (Math.random() - 0.5) * 6
      return [db(mag), db(mag + 8), db(mag + 8)]
    })
  }
  const meters = setInterval(() => {
    const audio = inputs.filter((i) => i.audio)
    emit('InputVolumeMeters', {
      inputs: audio.map((i) => ({
        inputName: i.name,
        inputUuid: i.uuid,
        inputLevelsMul: levels(i.name),
      })),
    })
  }, METER_MS)

  function setScene(name: string) {
    const next = scenes.find((s) => s.name === name)
    if (!next || next === scene) return
    scene = next
    emit('CurrentProgramSceneChanged', { sceneName: scene.name, sceneUuid: scene.uuid })
  }
  const sends = (on: boolean) => fake.onSend(String(service.settings.key ?? ''), on)
  function turn(ms: number, done: () => void) {
    clearTimeout(turning)
    turning = setTimeout(() => {
      turning = undefined
      done()
    }, ms)
  }
  function started() {
    streaming = true
    startedAt = Date.now()
    state('STARTED')
    if (scenario === 'reconnecting') state('RECONNECTING')
    else sends(true)
  }
  function stopped() {
    streaming = false
    state('STOPPED')
    sends(false)
  }
  function startStream() {
    if (streaming) return
    state('STARTING')
    started()
  }
  function stopStream() {
    if (!streaming) return
    state('STOPPING')
    stopped()
  }
  function setMute(inputName: string, inputMuted: boolean) {
    sounds.get(inputName)!.inputMuted = inputMuted
    emit('InputMuteStateChanged', { inputName, inputMuted })
  }
  function setVolume(inputName: string, inputVolumeDb: number) {
    const volume = { inputVolumeDb, inputVolumeMul: db(inputVolumeDb) }
    Object.assign(sounds.get(inputName)!, volume)
    emit('InputVolumeChanged', { inputName, ...volume })
  }
  function showItem(sceneName: string, sceneItemId: number, sceneItemEnabled: boolean) {
    const { items } = scenes.find((s) => s.name === sceneName)!
    items.find((i) => i.sceneItemId === sceneItemId)!.sceneItemEnabled = sceneItemEnabled
    emit('SceneItemEnableStateChanged', { sceneName, sceneItemId, sceneItemEnabled })
  }
  const frames = (from: number) => Math.floor(((Date.now() - from) / 1000) * FPS)

  function answer(type: string, d: Record<string, unknown>): Reply {
    fake.requests.push(type)
    const source = scenes.find(
      (s) => s.uuid === (d.sourceUuid ?? d.sceneUuid) || s.name === (d.sourceName ?? d.sceneName),
    )
    switch (type) {
      case 'GetVersion':
        return ok({
          obsVersion: '31.1.0',
          obsWebSocketVersion: '5.6.0',
          rpcVersion: RPC,
          availableRequests: [],
          supportedImageFormats: ['jpg', 'jpeg', 'png'],
          platform: 'windows',
          platformDescription: '가상 OBS',
        })
      case 'GetSceneList':
        // 실제 OBS 처럼 맨 아래 장면부터 준다
        return ok({
          currentProgramSceneName: scene.name,
          currentProgramSceneUuid: scene.uuid,
          currentPreviewSceneName: null,
          currentPreviewSceneUuid: null,
          scenes: scenes
            .map((s, i) => ({
              sceneIndex: scenes.length - 1 - i,
              sceneName: s.name,
              sceneUuid: s.uuid,
            }))
            .reverse(),
        })
      case 'GetCurrentProgramScene':
        return ok({
          sceneName: scene.name,
          sceneUuid: scene.uuid,
          currentProgramSceneName: scene.name,
          currentProgramSceneUuid: scene.uuid,
        })
      case 'GetInputList':
        return ok({
          inputs: inputs.map((i) => ({
            inputName: i.name,
            inputUuid: i.uuid,
            inputKind: i.kind,
            unversionedInputKind: i.kind,
          })),
        })
      case 'GetSceneItemList':
        if (!source) return no(600, 'No source was found by the name or UUID provided.')
        return ok({ sceneItems: source.items })
      case 'GetInputMute':
      case 'GetInputVolume': {
        const sound = sounds.get(String(d.inputName))
        if (!sound) return no(604, 'The specified input does not support audio.')
        const { inputMuted, ...volume } = sound
        return ok(type === 'GetInputMute' ? { inputMuted } : volume)
      }
      case 'GetVideoSettings':
        return ok({ fpsNumerator: FPS, fpsDenominator: 1, baseWidth: 1920, baseHeight: 1080 })
      case 'GetRecordStatus':
        return ok({ outputActive: false, outputPaused: false, outputBytes: 0 })
      case 'GetStreamStatus': {
        const ms = streaming ? Date.now() - startedAt : 0
        const total = streaming ? frames(startedAt) : 0
        return ok({
          outputActive: streaming,
          outputReconnecting: streaming && scenario === 'reconnecting',
          outputTimecode: timecode(ms),
          outputDuration: ms,
          outputCongestion: 0,
          outputBytes: total * 2000,
          outputSkippedFrames: 0,
          outputTotalFrames: total,
        })
      }
      case 'GetStats': {
        const total = frames(bootAt)
        // 빠진 수는 쌓이기만 한다. 'drops' 인 동안 늘어난 프레임에서만 뺀다
        if (scenario === 'drops')
          render.skipped += Math.round((total - render.seen) * fake.dropRate)
        render = { ...render, seen: total }
        return ok({
          cpuUsage: 12,
          memoryUsage: 300,
          availableDiskSpace: 100_000,
          activeFps: FPS,
          averageFrameRenderTime: 2,
          renderSkippedFrames: render.skipped,
          renderTotalFrames: total,
          outputSkippedFrames: 0,
          outputTotalFrames: total,
          webSocketSessionIncomingMessages: 0,
          webSocketSessionOutgoingMessages: 0,
        })
      }
      case 'GetSourceScreenshot':
        if (!source) return no(600, 'No source was found by the name or UUID provided.')
        if (!['jpg', 'jpeg'].includes(String(d.imageFormat)))
          return no(400, '가상 OBS 는 jpg 만 만듭니다.')
        if (scenario !== 'frozen') shots++
        // 실제 OBS 도 'jpg' 를 달라고 하면 image/jpg 라고 적어 준다
        return ok({
          imageData: `data:image/${d.imageFormat};base64,${picture(source.name, shots)}`,
        })
      case 'CallVendorRequest': {
        const { dock } = fake
        if (!dock.name || d.vendorName !== dock.name)
          return no(600, 'No vendor was found by that name.')
        dock.asked.push(String(d.requestType))
        const { vendorName, requestType } = d
        const reply = (responseData: object) => ok({ vendorName, requestType, responseData })
        if (requestType === 'reset') {
          Object.assign(dock, { since: Date.now(), average: null })
          return reply({})
        }
        if (requestType !== 'get_loudness') return no(600, 'No request was found by that name.')
        const seconds = (Date.now() - dock.since) / 1000
        if (seconds > 1) dock.average ??= -17.4
        const short = scenario === 'silent' ? null : -17 + (Math.random() - 0.5) * 3
        return reply({
          ...{ momentary: short, short, integrated: dock.average, range: 5, peak: -3 },
          // 옛 버전은 아래 둘을 주지 않는다
          ...(dock.name === 'loudness-dock' && { paused: dock.paused, duration: seconds }),
        })
      }
      case 'GetStreamServiceSettings':
        return ok({ streamServiceType: service.type, streamServiceSettings: service.settings })
      // 아래는 쓰기. 이음길은 obs.ts 의 WRITES 에 적은 것만 보내야 한다(requests 로 확인)
      case 'SetCurrentProgramScene':
        if (!source) return no(600, 'No source was found by the name or UUID provided.')
        setScene(source.name)
        return ok()
      case 'StartStream':
        if (streaming) return no(500, 'The stream output is already running.')
        // 실제 OBS 는 됐는지 보지 않고 바로 성공으로 답한다. 결과는 StreamStateChanged 로만 온다
        if (scenario === 'no-start') return ok()
        if (turning) fake.doubleStarts++
        state('STARTING')
        turn(fake.startMs, scenario === 'refuse-start' ? () => state('STOPPED') : started)
        return ok()
      case 'StopStream':
        if (!streaming) return no(501, 'The stream output is not running.')
        state('STOPPING')
        turn(fake.stopMs, stopped)
        return ok()
      case 'SetStreamServiceSettings': {
        if (streaming) return no(500, 'You cannot change stream service settings while streaming.')
        const { streamServiceType: type, streamServiceSettings: next } = d
        if (typeof type !== 'string' || !next || typeof next !== 'object')
          return no(300, 'Your request is missing a required field.')
        if (!SERVICE_TYPES.includes(type))
          return no(700, 'Failed to create the stream service with the requested type.')
        // 같은 종류면 지금 설정 위에 덮어 합치고(적지 않은 칸은 남는다), 다른 종류면 새로 만든다
        setService(type, { ...(type === service.type ? service.settings : {}), ...next })
        return ok()
      }
      default:
        return no(204, 'Your request type is not valid.')
    }
  }

  function join(ws: WebSocket) {
    const c: Client = { ws, identified: false, subs: 0 }
    fake.joins++
    clients.add(c)
    ws.on('close', () => clients.delete(c))
    ws.on('error', () => {})
    const salt = randomBytes(32).toString('base64')
    const challenge = randomBytes(32).toString('base64')
    send(ws, 0, {
      obsWebSocketVersion: '5.6.0',
      rpcVersion: RPC,
      ...(password ? { authentication: { challenge, salt } } : {}),
    })
    ws.on('message', (raw) => {
      let msg: { op?: unknown; d?: Record<string, unknown> }
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return ws.close(4002, 'Unable to decode the message.')
      }
      const d = msg.d ?? {}
      if (msg.op === 1) {
        if (c.identified) return ws.close(4008, 'You are already identified.')
        if (password && d.authentication !== sha(sha(password + salt) + challenge))
          return ws.close(AUTH_FAILED, 'Authentication failed.')
        c.subs = typeof d.eventSubscriptions === 'number' ? d.eventSubscriptions : ALL
        c.identified = true
        return send(ws, 2, { negotiatedRpcVersion: RPC })
      }
      if (!c.identified) return ws.close(NOT_IDENTIFIED, 'You must identify first.')
      if (msg.op !== 6 || scenario === 'hang') return
      const r = answer(String(d.requestType), (d.requestData ?? {}) as Record<string, unknown>)
      send(ws, 7, {
        requestType: d.requestType,
        requestId: d.requestId,
        requestStatus: r.ok
          ? { result: true, code: 100 }
          : { result: false, code: r.code, comment: r.comment },
        ...(r.ok && r.data ? { responseData: r.data } : {}),
      })
    })
  }

  async function listen(at: number) {
    // 끊긴 바로 뒤에는 Windows 가 포트를 잠깐 붙잡고 있을 수 있어 몇 번 다시 해 본다
    for (let i = 0; ; i++) {
      const server = new WebSocketServer({
        host: '127.0.0.1',
        port: at,
        handleProtocols: (p) => (p.has('obswebsocket.json') ? 'obswebsocket.json' : false),
      })
      try {
        await once(server, 'listening')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || i >= 20) throw e
        await new Promise((r) => setTimeout(r, 100))
        continue
      }
      server.on('connection', join)
      wss = server
      return (server.address() as { port: number }).port
    }
  }

  async function kill() {
    // 실제 OBS 도 죽으면 송출이 끝나고, 다시 켜면 송출하지 않는 상태로 시작한다
    clearTimeout(turning)
    turning = undefined
    if (streaming) sends(false)
    streaming = false
    for (const c of clients) c.ws.terminate()
    clients.clear()
    const server = wss
    wss = undefined
    if (server) await new Promise((done) => server.close(done))
  }

  const fake: FakeObs = {
    port: 0,
    url: '',
    requests: [],
    joins: 0,
    dropRate: 0.03,
    startMs: 1500,
    stopMs: 800,
    doubleStarts: 0,
    onSend: () => {},
    dock: { name: 'loudness-dock', asked: [], since: Date.now(), average: null, paused: false },
    get scenario() {
      return scenario
    },
    set scenario(next) {
      const was = scenario
      scenario = next
      if (!streaming) return
      if (next === 'reconnecting') {
        state('RECONNECTING')
        sends(false)
      } else if (was === 'reconnecting') {
        state('RECONNECTED')
        sends(true)
      }
    },
    get streaming() {
      return streaming
    },
    get scene() {
      return scene.name
    },
    get service() {
      return service
    },
    get protocol() {
      return protocol
    },
    setScene,
    startStream,
    stopStream,
    setService,
    setMute,
    setVolume,
    showItem,
    event: emit,
    kill,
    async restart() {
      if (!wss) await listen(fake.port)
    },
    async close() {
      clearInterval(meters)
      await kill()
    },
  }
  fake.port = await listen(port)
  fake.url = `ws://127.0.0.1:${fake.port}`
  return fake
}
