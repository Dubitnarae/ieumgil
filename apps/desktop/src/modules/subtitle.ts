// 자막 모듈: ProPresenter 의 네트워크 API 를 읽기만 한다. 지금 자막이 떠 있는지를 상태판에 보이고, 설교 캡처에 표시한다.
import type { Module, ModuleStatus } from '../../../../packages/shared/module.ts'
import { NO_LOG, type Log } from '../log.ts'
import { NO_RECORD, type Recorder } from '../record.ts'
import type { Settings } from '../settings.ts'

const EVERY_MS = 2000
/** 꺼져 있을 때 다시 붙어 보는 간격 */
const RETRY_MS = 10_000
const ASK_MS = 3000
const TEXT_MAX = 100
const LAYERS: Record<string, string> = {
  slide: '슬라이드',
  messages: '메시지',
  props: '소품',
  announcements: '공지',
  media: '배경 영상',
  video_input: '영상 입력',
}

type Options = {
  settings: Settings
  log?: Log
  record?: Recorder
  /** 아래는 시험용 */
  everyMs?: number
  retryMs?: number
  askMs?: number
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'

export function createSubtitle(o: Options) {
  const { settings, log = NO_LOG, everyMs = EVERY_MS, retryMs = RETRY_MS, askMs = ASK_MS } = o
  const { record = NO_RECORD } = o
  /** 마지막으로 읽은 것. 이어져 있지 않으면 없다 */
  let seen: { version: string; layers: string[]; text: string } | undefined
  let tell = () => {}
  let timer: NodeJS.Timeout | undefined
  /** 주소가 바뀌면 늘어난다. 앞 주소에서 늦게 온 답을 버리게 */
  let turn = 0
  let said = ''
  let closed = false

  async function get(path: string) {
    const { host, port } = settings.subtitle()
    const res = await fetch(`http://${host}:${port}${path}`, {
      signal: AbortSignal.timeout(askMs),
      redirect: 'error',
    })
    const body: unknown = res.ok ? await res.json() : undefined
    if (!isRecord(body)) throw new Error(`ProPresenter의 답이 규격과 다릅니다(${res.status}).`)
    record.set({ [`subtitle${path}`]: body })
    return body
  }
  async function layers() {
    const body = await get('/v1/status/layers')
    if (typeof body.slide !== 'boolean') throw new Error('ProPresenter의 답이 규격과 다릅니다.')
    return Object.keys(LAYERS).filter((id) => body[id] === true)
  }
  async function read() {
    const version = seen?.version ?? String((await get('/version')).host_description ?? '')
    const on = await layers()
    const current = on.includes('slide') && (await get('/v1/status/slide')).current
    const text = isRecord(current) && typeof current.text === 'string' ? current.text : ''
    return {
      version: version.slice(0, 40),
      layers: on,
      // 「」는 원격 지원에서 가릴 곳을 알리는 표시라, 자막 속의 것은 다른 따옴표로 바꾼다
      text: text
        .replace(/[「」]/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, TEXT_MAX),
    }
  }
  async function poll() {
    const mine = turn
    if (!settings.subtitle().host) return
    let next: typeof seen
    let why = ''
    try {
      next = await read()
    } catch (e) {
      // 주소가 오류 글에 들어 있을 수 있어 종류만 남긴다
      why = (e as Error).name
    }
    if (mine !== turn) return
    const state = next ? 'on' : 'off'
    if (state !== said)
      log.add('subtitle', { state, ...(next ? { version: next.version } : { why }) })
    said = state
    seen = next
    tell()
    timer = setTimeout(poll, next ? everyMs : retryMs)
  }
  function restart() {
    // 연습 모드를 오가면 닫힌 모듈도 설정이 바뀐 것을 듣는다
    if (closed) return
    turn++
    clearTimeout(timer)
    seen = undefined
    said = ''
    tell()
    void poll()
  }
  settings.onSubtitle(restart)
  void poll()

  function status(): ModuleStatus {
    const none = { metrics: [], alerts: [], actions: [] }
    if (!settings.subtitle().host)
      return {
        ...none,
        level: 'off',
        headline: '연결 전',
        detail: '설정 → 자막에 ProPresenter의 주소를 넣으면 이어집니다',
      }
    if (!seen)
      return {
        ...none,
        level: 'off',
        headline: 'ProPresenter와 끊김',
        detail: '켜지면 저절로 이어집니다',
      }
    const on = seen.layers.includes('slide')
    // 원격 지원에서 가려지게 「」 안에 적는다
    const text = seen.text ? `「${seen.text}」` : on ? '글이 없는 슬라이드' : '–'
    return {
      ...none,
      level: 'ok',
      headline: on ? '자막 나가는 중' : '자막 없음',
      detail: on ? text : seen.version,
      metrics: [
        { id: 'text', label: '지금 자막', value: text, sub: seen.version },
        {
          id: 'layers',
          label: '켜진 레이어',
          value: seen.layers.map((id) => LAYERS[id]).join(', ') || '–',
          sub: '슬라이드가 켜져 있으면 자막이 있는 것으로 봅니다',
        },
      ],
    }
  }

  const module: Module = {
    info: { id: 'subtitle', name: '자막' },
    status,
    onChange: (f) => void (tell = f),
    run: async () => ({ ok: false, need: 'no', text: '할 수 있는 동작이 없습니다.' }),
    close() {
      closed = true
      turn++
      clearTimeout(timer)
    },
  }
  return {
    ...module,
    /** 지금 자막이 떠 있는지 새로 읽는다. 알 수 없으면 undefined */
    async showing(): Promise<boolean | undefined> {
      // 끊긴 것을 알 때는 기다리지 않는다
      if (!seen) return undefined
      return layers().then(
        (on) => on.includes('slide'),
        () => undefined,
      )
    },
  }
}
