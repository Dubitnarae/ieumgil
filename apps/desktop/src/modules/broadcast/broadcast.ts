// 방송 모듈: OBS 와 유튜브를 이음 규격의 상태로 내준다. 하는 일은 저마다 파일이 있고, 여기서는 모으기만 한다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { findRef, type ObsChoices, type ObsSettings } from '../../../../../packages/shared/api.ts'
import type {
  ActionInfo,
  ActionResult,
  Alert,
  Level,
  Metric,
  Module,
  ModuleStatus,
} from '../../../../../packages/shared/module.ts'
import type { Db } from '../../db/db.ts'
import { isFile, isRunning, launchExe } from '../../launch.ts'
import { NO_LOG, scrub, type Log } from '../../log.ts'
import type { Recorder } from '../../record.ts'
import type { Settings } from '../../settings.ts'
import { holder, toBar, toDb, Watch, type Channel } from './alerts.ts'
import { createCutout, type Images, type Segment } from './cutout.ts'
import { linkObs, showing, type Loudness } from './obs.ts'
import { createOnAir } from './onair.ts'
import { createPrepare } from './prepare.ts'
import { lufs, type Run } from './runs.ts'
import { createShots } from './shots.ts'
import { createStreamKey } from './streamkey.ts'
import { createYoutube } from './youtube.ts'

/** 소리 값이 이만큼 오지 않으면 소리가 없는 것으로 본다 */
const SOUND_STALE_MS = 1000
/** 음량은 1초마다 읽는다. 이만큼 오지 않으면 모르는 것으로 본다 */
const LOUDNESS_STALE_MS = 5000
/** 끊김 5초처럼 시간이 지나야 뜨는 경고를 놓치지 않게, 바뀐 것이 없어도 1초마다 상태판을 새로 보낸다 */
const TICK_MS = 1000
// 켜기만 하고 송출은 하지 않으므로 시간표가 자동으로 눌러도 된다
const LAUNCH: ActionInfo = { id: 'obs.launch', label: 'OBS 켜기', auto: true }
/** 켠 뒤 OBS 가 다 떠서 연결을 받을 때까지 기다려 주는 시간 */
const LAUNCH_WAIT_MS = 30_000
/** 켰는데 이어지지 않는다는 경고를 두는 시간. 켰다가 이음길 몰래 닫은 것이 하루 종일 남지 않게 */
const LAUNCH_ALERT_MS = 1_800_000
/** PC 시계가 유튜브의 시각과 이만큼 넘게 다르면 알린다 */
const CLOCK_MS = 30_000

type Options = {
  db: Db
  settings: Settings
  /** 넣어 둔 썸네일 그림을 두는 폴더 */
  folder: string
  /** 설교 사진을 두는 폴더 */
  shotFolder: string
  images: Images
  segment: Segment
  /** 배경을 지우는 모델을 두는 폴더. 없으면 모델 없이 한다(연습 모드) */
  modelFolder?: string
  /** 지금 자막이 떠 있는지. 모르면 undefined */
  subtitle?: () => Promise<boolean | undefined>
  log?: Log
  record?: Recorder
  now?: () => number
  /** 시험용: 흐른 시간을 재는 시계 */
  steady?: () => number
  /** 브라우저를 여는 법, 가상 유튜브의 주소 */
  youtube?: Pick<Parameters<typeof createYoutube>[0], 'openUrl' | 'endpoints' | 'askMs'>
  /** 방송실 PC 의 경고. 시작 전 점검에 함께 보인다 */
  pc?: () => Alert[]
  /** 아래는 시험용 */
  free?: () => number
  retry?: (n: number) => number
  askMs?: number
  replyMs?: number
  waitMs?: number
  readMs?: number
  retryMs?: number[]
  tickMs?: number
  exists?: (file: string) => boolean
  running?: (image: string) => Promise<boolean>
  launch?: (exe: string, cwd: string) => Promise<void>
}

const no = (text: string): ActionResult => ({ ok: false, need: 'no', text })
const two = (n: number) => String(n).padStart(2, '0')
const hms = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
}

export type BroadcastModule = ReturnType<typeof createBroadcast>

export function createBroadcast(o: Options) {
  const { db, settings, folder, log = NO_LOG, now = Date.now, record } = o
  const { exists = isFile, running = isRunning, launch = launchExe } = o
  let launchedAt = -Infinity
  const hold = holder()
  let moment: (what: 'on' | 'off', run: Run) => void = () => {}
  const watch = new Watch()
  let common = settings.obs()
  /** OBS 설정에, 지금 다루는 예배가 따로 고른 장면과 소리 입력을 얹은 것 */
  function conf(): ObsSettings {
    const { waitingScene, mainScene, audioInput } = prepare.service()
    return {
      ...common,
      waitingScene: waitingScene ?? common.waitingScene,
      mainScene: mainScene ?? common.mainScene,
      audioInput: audioInput ?? common.audioInput,
    }
  }
  let target = { url: common.url, password: settings.obsPassword() }
  let sound: { at: number; channels: Channel[] } | undefined
  /** 음량 플러그인에서 읽은 것. 플러그인이 없으면 undefined */
  let loudness: (Loudness & { at: number }) | undefined
  let shot: string | undefined
  /** 그 그림을 송출 중에 찍었는지. OBS 는 그림을 5초마다 주므로 시작한 뒤에도 시작 전의 것이 남아 있다 */
  let aired = false
  let tell = () => {}
  let closed = false

  // 맨 처음 이어질 때는 아직 없다
  let onAir: ReturnType<typeof createOnAir> | undefined
  const connect = () =>
    linkObs(
      target,
      {
        change() {
          if (link.seen.link === 'on') launchedAt = -Infinity
          onAir?.match()
          tell()
        },
        meters(inputs) {
          const input = findRef(inputs, conf().audioInput)
          if (!input) return
          const t = now()
          const channels = input.levels
            .slice(0, 2)
            .map(([mag, peak]) => ({ mag: toDb(mag), peak: toDb(peak) }))
          sound = { at: t, channels }
          watch.meter(t, channels)
          tell()
        },
        loudness(v) {
          loudness = v && { ...v, at: now() }
          if (v) onAir?.hear(v)
          tell()
        },
        frames: (kind, skipped, total) => watch.frames(now(), kind, skipped, total),
        shot(image, streaming) {
          // OBS 는 'jpg' 를 달라고 하면 image/jpg 라고 적는데, 바른 이름은 image/jpeg 다
          aired = streaming
          shot = image.replace(/^data:image\/jpg;/, 'data:image/jpeg;')
          watch.shot(now(), shot)
        },
      },
      { log, record, now, retry: o.retry, askMs: o.askMs },
    )
  let link = connect()
  settings.onObs(() => {
    if (closed) return
    common = settings.obs()
    const next = { url: common.url, password: settings.obsPassword() }
    // 비밀번호가 틀려 멈춘 것은 값이 같아도 한 번 더 붙어 본다(OBS 쪽을 고쳤을 수 있다)
    const stuck = link.seen.link === 'password'
    if (next.url !== target.url || next.password !== target.password || stuck) {
      // 송출 중이던 것을 잊으면 새 값으로 붙지 못해도 끊김 경고가 뜨지 않는다
      const was = link.seen.streaming
      link.close()
      target = next
      link = connect()
      link.seen.streaming = was
    }
    tell()
  })
  const youtube = createYoutube({
    settings,
    log,
    record,
    now: o.now,
    steady: o.steady,
    change: () => tell(),
    ...o.youtube,
  })
  // link 는 OBS 설정이 바뀌면 새것이 되므로 부를 때마다 지금 것을 쓴다
  const streamKey = createStreamKey({
    settings,
    youtube,
    ask: (type, data) => link.ask(type, data),
    onAir: () => !!onAir?.onAir(),
  })
  const prepare = createPrepare({
    db,
    folder,
    youtube,
    streamId: streamKey.streamId,
    sameKey: streamKey.same,
    streaming: () => link.seen.streaming,
    log,
    now,
    change: () => tell(),
    replyMs: o.replyMs,
  })
  const air = createOnAir({
    conf,
    obs: () => link.seen,
    ask: (type, data) => link.ask(type, data),
    resetLoudness: () => link.resetLoudness(),
    youtube,
    streamKey,
    prepare,
    pc: o.pc ?? (() => []),
    cutter: () => cutout.view().ready.length > 0,
    log,
    now,
    change: () => tell(),
    moment: (what, run) => moment(what, run),
    replyMs: o.replyMs,
    waitMs: o.waitMs,
    readMs: o.readMs,
    retryMs: o.retryMs,
  })
  onAir = air
  const cutout = createCutout({
    folder: o.modelFolder ?? '',
    files: o.modelFolder ? undefined : null,
    images: o.images,
    segment: o.segment,
    onAir: air.onAir,
    free: o.free,
    async skipped() {
      const s = await link.ask('GetStats')
      return s.renderSkippedFrames + s.outputSkippedFrames
    },
    log,
  })
  const shots = createShots({
    db,
    folder: o.shotFolder,
    small: o.images.small,
    current: prepare.current,
    shooting: air.shooting,
    onAir: air.onAir,
    scene: () => link.seen.scene,
    ask: (type, data) => link.ask(type, data),
    subtitle: o.subtitle ?? (async () => undefined),
    log,
    now,
    change: () => tell(),
  })
  /** 마지막으로 오려 낸 사람과 그 사진 */
  let person: { shot: number; png: Buffer } | undefined
  const personFile = join(folder, 'person.png')
  const pngUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`
  // 끝내지 않은 회차가 있으면 OBS 에 붙기 전까지는 송출 중이었다고 본다. 못 붙으면 끊김 경고가 뜨게.
  // 며칠 전에 끝내지 않은 것은 그렇지 않다
  const left = prepare.current()
  if (left.state === 'live' && !left.endedAt && !prepare.stale(left)) link.seen.streaming = true
  const tick = setInterval(() => {
    void air.tick()
    void shots.tick()
    void cutout.tick()
    tell()
  }, o.tickMs ?? TICK_MS)

  function soundMetrics(t: number, main: boolean): Metric[] {
    const input = conf().audioInput
    if (!input)
      return [{ id: 'sound', label: '소리', value: '–', sub: '설정에서 소리 입력을 고르세요' }]
    const channels = sound && t - sound.at <= SOUND_STALE_MS ? sound.channels : []
    if (!channels.length)
      return [
        {
          id: 'sound',
          label: '소리',
          value: '–',
          sub: `${input.name}: 소리가 오지 않음`,
          bar: 0,
          main,
        },
      ]
    const show = (id: string, label: string, peak: number, big: boolean): Metric => ({
      id,
      label,
      value: `${Math.round(peak)} dB`,
      sub: input.name,
      bar: toBar(peak),
      main: big,
    })
    // 첫 화면의 큰 칸은 넷뿐이라 더 큰 쪽 하나만 올린다
    const all = show('sound', '소리', Math.max(...channels.map((c) => c.peak)), main)
    const names = channels.length > 1 ? ['소리 왼쪽', '소리 오른쪽'] : []
    return [all, ...names.map((n, i) => show(`sound${i}`, n, channels[i].peak, false))]
  }

  /** stopped: 이음길의 방송은 멈췄고, OBS 는 다른 키로 보내고 있을 수 있다 */
  function loudnessMetrics(t: number, stopped: boolean): Metric[] {
    if (!loudness) return []
    const { short, paused } = t - loudness.at <= LOUDNESS_STALE_MS ? loudness : {}
    const { state, loud } = prepare.current()
    const recent: Metric = {
      id: 'lufs-short',
      label: '최근 3초 음량',
      value: short === undefined ? '–' : lufs(short),
    }
    // 원래 키로 따로 내보내는 방송은 평균을 재지 않는다. 앞 예배의 것이 지금 것처럼 보이지 않게 한다
    if (stopped || state !== 'live') return [recent]
    return [
      recent,
      {
        id: 'lufs',
        label: '방송 평균 음량',
        value: loud ? lufs(loud.average) : '–',
        sub: paused
          ? 'OBS의 Loudness Dock이 멈춰 있음'
          : !loud
            ? '본 화면이 나가면 잽니다'
            : loud.ms
              ? `${hms(loud.ms)} 동안`
              : '본 화면부터',
      },
    ]
  }

  /** OBS 나 유튜브가 아니라 이 PC 쪽의 문제 */
  function pcAlerts(t: number): Alert[] {
    const list: Alert[] = []
    const since = t - launchedAt
    if (link.seen.link !== 'on' && since >= LAUNCH_WAIT_MS && since < LAUNCH_ALERT_MS)
      list.push({
        id: 'obs-launch',
        level: 'warn',
        text: 'OBS를 켰는데 아직 이어지지 않습니다. 안전 모드를 묻는 창이 떠 있으면 [일반 모드로 실행]을 눌러 주세요.',
        at: launchedAt,
      })
    const at = hold('clock', Math.abs(youtube.clock() - t) > CLOCK_MS, t)
    if (at !== undefined)
      list.push({
        id: 'clock',
        level: 'warn',
        text: 'PC 시계가 30초 넘게 틀립니다. Windows 설정 → 시간 및 언어 → 날짜 및 시간에서 [지금 동기화]를 눌러 주세요. 시간표는 맞는 시각으로 돕니다.',
        at,
      })
    return list
  }

  function status(): ModuleStatus {
    const t = now()
    const s = link.seen
    const connected = s.link === 'on'
    const waiting = showing(s, conf().waitingScene)
    const main = air.onMain()
    const today = prepare.status()
    const flow = air.status()
    const seen = watch.check(t, {
      connected,
      badPassword: s.link === 'password',
      streaming: s.streaming,
      reconnecting: s.reconnecting,
      onMain: main,
      hasAudio: !!conf().audioInput,
    })
    const alerts = [...seen, ...flow.alerts, ...today.alerts, ...shots.alerts(), ...pcAlerts(t)]
    const more = [...shots.metrics(), ...today.metrics, youtube.metric()]
    const worst: Level = alerts.some((a) => a.level === 'bad')
      ? 'bad'
      : alerts.length
        ? 'warn'
        : 'ok'
    const rest = {
      alerts,
      actions: [
        { ...LAUNCH, ...(connected && { done: true }) },
        ...today.actions.map((a) => ({
          ...a,
          ...(a.id === flow.next && { next: true }),
          ...(a.id === 'prepare' && flow.prepared && { done: true }),
        })),
        ...flow.actions,
      ],
      metrics: [...flow.metrics, ...more],
    }
    if (s.link === 'password')
      return {
        ...rest,
        // 송출 중에 끊긴 것(위험)이 함께 있으면 위험으로 보인다
        level: worst === 'bad' ? 'bad' : 'warn',
        headline: 'OBS 비밀번호 틀림',
        detail: '설정에서 확인해 주세요',
      }
    if (!connected && !s.streaming)
      return {
        ...rest,
        // 꺼진 모듈의 경고는 첫 화면에 오르지 않는다. 방송 준비가 멈춘 것은 OBS 가 꺼져 있어도 알린다
        level: alerts.length ? worst : 'off',
        headline: 'OBS 꺼짐',
        detail: 'OBS를 켜면 저절로 이어집니다',
      }
    if (!connected)
      return {
        ...rest,
        level: worst === 'ok' ? 'warn' : worst,
        headline: 'OBS 연결 끊김',
        detail: '다시 연결하는 중입니다',
      }
    const live = s.streaming
    const scene = s.scene?.name || '–'
    const time = live ? hms(s.duration + t - s.durationAt) : '–'
    return {
      ...rest,
      level: worst,
      headline: flow.stopped
        ? '송출이 멈춤'
        : !live
          ? '송출 안 함'
          : s.reconnecting
            ? '다시 연결 중'
            : '송출 중',
      detail: live ? `${scene} · ${time}` : `지금 장면: ${scene}`,
      // 방송 중에는 방송 숫자를 첫 화면 큰 칸에 올리고, 평소에는 PC 숫자가 보이게 한다
      metrics: [
        {
          id: 'scene',
          label: '지금 장면',
          value: scene,
          sub: waiting ? '대기 화면' : main ? '본 화면' : '',
        },
        { id: 'time', label: '송출 시간', value: time, sub: live ? '' : '송출 안 함', main: live },
        ...flow.metrics,
        {
          id: 'frames',
          label: '빠진 프레임',
          value: `${(watch.dropped().ratio * 100).toFixed(1)}%`,
          sub: '최근 1분',
          main: live,
        },
        ...soundMetrics(t, live),
        ...(live ? loudnessMetrics(t, flow.stopped) : []),
        ...more,
      ],
    }
  }

  async function launchObs(): Promise<ActionResult> {
    if (link.seen.link === 'on')
      return { ok: true, already: true, text: 'OBS가 이미 켜져 있습니다.' }
    // OBS 는 다 뜬 뒤에야 연결을 받는다. 기다리다 또 누른 사람에게 엉뚱한 곳을 보라고 하지 않는다
    if (now() - launchedAt < LAUNCH_WAIT_MS)
      return { ok: true, already: true, text: 'OBS를 켜는 중입니다. 잠시 기다려 주세요.' }
    const { exe } = common
    if (!exists(exe)) return no('OBS를 찾지 못했습니다. 설정에서 OBS 위치를 확인해 주세요.')
    // OBS 는 비정상으로 꺼진 다음 켤 때 안전 모드로 켤지 묻는 창에서 멈춘다. 안전 모드는 WebSocket 을 끈다
    if (await running(win32.basename(exe)))
      return no(
        'OBS는 켜져 있는데 이어지지 않습니다. 안전 모드를 묻는 창이 떠 있으면 [일반 모드로 실행]을 눌러 주세요(안전 모드에서는 이어지지 않습니다). 그런 창이 없으면 OBS의 WebSocket 설정을 확인해 주세요.',
      )
    try {
      await launch(exe, win32.dirname(exe))
    } catch (e) {
      log.add('obs-launch-fail', { error: scrub((e as Error)?.message ?? e) })
      return no('OBS를 켜지 못했습니다. 설정에서 OBS 위치를 확인해 주세요.')
    }
    launchedAt = now()
    return {
      ok: true,
      text: 'OBS를 켰습니다. 안전 모드를 묻는 창이 뜨면 [일반 모드로 실행]을 눌러 주세요.',
    }
  }

  const module: Module = {
    info: {
      id: 'broadcast',
      name: '방송',
      // 이음길 창 안에 얹는 것은 채팅이다
      get ui() {
        return prepare.chat()
      },
    },
    status,
    onChange: (f) => void (tell = f),
    run(action, params, by) {
      if (action === LAUNCH.id) return launchObs()
      return air.has(action) ? air.run(action, by.how === 'auto') : prepare.run(action, params, by)
    },
    preview: () => (link.seen.link === 'on' ? shot : undefined),
    close() {
      closed = true
      clearInterval(tick)
      link.close()
      cutout.close()
      air.close()
      prepare.close()
      youtube.close()
    },
  }
  return {
    ...module,
    youtube,
    streamKey,
    prepare,
    air,
    shots,
    cutout,
    /** 상세 기록에 적을 안쪽 값. 1초에 10번까지 불린다 */
    detail() {
      // 장면과 입력 목록은 OBS 가 준 그대로 따로 적는다
      const { scenes: _, inputs: __, ...state } = link.seen
      const { seen, ...flow } = air.detail()
      return {
        'obs/state': state,
        air: { ...flow, dropped: watch.dropped(), launchedAt },
        'air/seen': seen,
        run: prepare.current(),
      }
    },
    /** 송출이 시작되거나 방송을 마쳤을 때 부른다 */
    onMoment: (f: typeof moment) => void (moment = f),
    async cutPerson(shot: number, box: unknown, model: unknown) {
      const png = await cutout.cut(shots.read(shot), box, model)
      person = { shot, png }
      return pngUrl(png)
    },
    /** 이 사진으로 썸네일을 만들었다. 오려 낸 사람은 다음 주 임시 썸네일에 쓰게 남긴다 */
    useShot(shot: number) {
      shots.use(shot)
      if (person?.shot !== shot) return
      mkdirSync(folder, { recursive: true })
      writeFileSync(personFile, person.png)
    },
    lastPerson: () => (existsSync(personFile) ? pngUrl(readFileSync(personFile)) : null),
    /** 지금 나가고 있는 화면의 작은 그림. 송출하지 않을 때 찍은 예배당은 내주지 않는다 */
    onScreen: () => (link.seen.streaming && aired && module.preview?.()) || null,
    /** 원격 지원에서 고르지 않으면 보내지 않는 이름과 ID */
    names() {
      const { channel, found } = youtube.view()
      const all = [channel?.name, channel?.id, found?.name, found?.id, ...prepare.names()]
      return all.filter((n) => n !== undefined)
    },
    /** 설정 화면에서 고를 장면과 입력. 연결 전이면 null(오류가 아니라 상태라서 기록에 남기지 않는다) */
    choices(): ObsChoices | null {
      const s = link.seen
      return s.link === 'on' ? { scenes: s.scenes, inputs: s.inputs, loudness: !!loudness } : null
    },
  }
}
