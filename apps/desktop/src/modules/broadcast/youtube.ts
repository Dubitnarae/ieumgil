// 유튜브 로그인과 연결: 구글 로그인(데스크톱 앱 방식: 이 PC 의 임시 포트 + PKCE), 채널 확인, 로그인이 살아 있는지 보기.
// 처음에는 사람이 [이 채널이 맞음]을 눌러야 저장하고, 그 뒤로는 그 채널만 받는다.
// 열쇠와 refresh token 은 잠가서 두고 access token 은 메모리에만 둔다. 구글 라이브러리의 오류에는
// 열쇠가 들어 있으므로 상태와 이유 이름만 꺼내고 버린다(tokenError).
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library'
import type { YoutubeChannel, YoutubeView } from '../../../../../packages/shared/api.ts'
import type { Metric } from '../../../../../packages/shared/module.ts'
import { NO_LOG, type Log } from '../../log.ts'
import type { Recorder } from '../../record.ts'
import type { Settings } from '../../settings.ts'
import { EXPIRED, NO_CHANNEL, rec, text, word, youtubeApi, YoutubeError } from './youtube-api.ts'

/** 이음길이 두드리는 구글과 유튜브의 주소 */
/** web: 채팅 화면이 있는 곳 */
export type Endpoints = { auth: string; token: string; api: string; web: string }
export const GOOGLE: Endpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  api: 'https://youtube.googleapis.com',
  web: 'https://www.youtube.com',
}
/** 모두 가상 유튜브(tools/fake-youtube)로 바꾼다 */
export const fakeGoogle = (url: string): Endpoints => ({
  auth: `${url}/o/oauth2/v2/auth`,
  token: `${url}/token`,
  api: url,
  web: url,
})

/** 한 일. text 는 화면에 띄울 글, note 는 기록에 남길 글(바뀐 것이 없으면 없음) */
export type Done = { text: string; note?: string }
type Key = { id: string; secret: string }
type Login = { refresh: string; channel: YoutubeChannel }
type State = YoutubeView['state']

const KEY = 'secret.google'
/** 토큰과 채널을 한 줄에 둔다. 토큰만 바뀌고 채널은 옛것인 때가 없게 */
const LOGIN = 'secret.youtube'
const SCOPE = 'https://www.googleapis.com/auth/youtube'
const MIN = 60_000
const LOGIN_MS = 5 * MIN
const CONFIRM_MS = 10 * MIN
const CHECK_MS = 6 * 60 * MIN
const OFFLINE_MS = MIN
const TICK_MS = 1000
/** 유튜브와 구글의 답을 기다리는 시간 */
const ASK_MS = 15_000
const PICTURE_MAX = 200_000
const PAGE = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>이음길</title>
<body style="font:18px 'Malgun Gothic',sans-serif;padding:40px">
<p>이음길로 돌아가 주세요. 이 창은 닫아도 됩니다.</p>`
/** 유튜브를 쓸 수 없는 상태와 할 일 */
const TROUBLES: Partial<Record<State, string>> = {
  none: '유튜브에 로그인해 주세요. 설정 → 유튜브에서 할 수 있습니다.',
  expired: EXPIRED,
  other:
    '로그인한 계정의 채널이 처음 확인한 채널과 다릅니다. 설정에서 채널 주인 계정으로 다시 로그인해 주세요.',
}

/** 방송 숫자 칸에 보일 글과 그 아래 할 일. 할 일이 없으면 채널 이름을 적는다 */
const SHOWN: Record<State, [value: string, todo?: string]> = {
  none: ['로그인 필요', '설정 → 유튜브'],
  checking: ['확인하는 중'],
  ok: ['로그인됨'],
  expired: ['로그인 풀림', '설정에서 다시 로그인해 주세요'],
  other: ['다른 채널', '설정에서 다시 로그인해 주세요'],
  offline: ['확인 못 함', '인터넷 연결을 확인해 주세요'],
}

/** 구글에서 받은 데스크톱 앱 열쇠 파일. 파일에 적힌 주소(auth_uri, token_uri)는 쓰지 않는다 */
function readKey(raw: unknown): Key {
  let file: unknown
  try {
    file = JSON.parse(text(raw, 10_000))
  } catch {
    throw new Error('열쇠 파일을 읽지 못했습니다. 구글에서 받은 JSON 파일을 골라 주세요.')
  }
  const { web, installed } = rec(file)
  if (web)
    throw new Error(
      '웹사이트용 열쇠입니다. 구글 클라우드에서 애플리케이션 유형을 「데스크톱 앱」으로 만들어 주세요.',
    )
  const { client_id: id, client_secret: secret } = rec(installed)
  const good = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{8,200}$/.test(v)
  if (!good(id) || !good(secret))
    throw new Error('구글에서 받은 데스크톱 앱 열쇠 파일이 아닙니다. 파일을 다시 확인해 주세요.')
  return { id, secret }
}

/** 토큰을 못 받은 이유. 구글이 거절했으면(4xx) 401, 답이 없거나 바쁘면 0. 요청은 보내지도 못했으므로 maybe 는 false */
function tokenError(e: unknown) {
  const { status = 0, response } = e as { status?: number; response?: { data?: unknown } }
  const refused = status >= 400 && status < 500 && status !== 408 && status !== 429
  return new YoutubeError('token', refused ? 401 : 0, word(rec(response?.data).error), false)
}

/** 로그인을 마친 브라우저가 돌아올 문. 이 PC 의 빈 포트에 열고 우리 요청(state)이 맞는 것 하나만 받는다 */
async function openDoor(state: string) {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = `127.0.0.1:${(server.address() as { port: number }).port}`
  const answer = new Promise<URLSearchParams>((done) => {
    server.on('request', (req, res) => {
      const q = URL.parse(req.url ?? '', `http://${host}`)?.searchParams
      // 파비콘이나 다른 프로그램, 다른 웹사이트가 두드린 것에는 모른다고만 하고 계속 기다린다
      if (req.method !== 'GET' || req.headers.host !== host || q?.get('state') !== state)
        return void res.writeHead(404, { connection: 'close' }).end()
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'close',
      })
      res.end(PAGE)
      done(q)
    })
  })
  return { redirect: `http://${host}`, answer, close: () => server.close() }
}

type Options = {
  settings: Settings
  /** 브라우저로 구글 로그인 화면을 연다 */
  openUrl?: (url: string) => Promise<unknown>
  endpoints?: Endpoints
  log?: Log
  record?: Recorder
  now?: () => number
  /** 흐른 시간을 재는 시계. PC 시계를 맞춰도 튀지 않는 것 */
  steady?: () => number
  /** 보이는 것이 바뀌었을 때 */
  change?: () => void
  askMs?: number
  tickMs?: number
}
export type Youtube = ReturnType<typeof createYoutube>

export function createYoutube(o: Options) {
  const { settings, endpoints = GOOGLE, log = NO_LOG, now = Date.now, change = () => {} } = o
  const { steady = o.now ?? (() => performance.now()) } = o
  const { askMs = ASK_MS } = o
  const openUrl = o.openUrl ?? (() => Promise.reject(new Error('브라우저 없음')))
  let key = settings.getSecret<Key>(KEY)
  let saved = settings.getSecret<Login>(LOGIN)
  /** 확인한 채널로 이어진 구글 연결 */
  let client = key && saved?.refresh ? connect(key, saved.refresh) : undefined
  let state: State = client ? 'checking' : saved ? 'expired' : 'none'
  let session: { until: number; stop: AbortController } | undefined
  /** 로그인은 됐지만 사람이 아직 확인하지 않은 채널. 저장하지 않는다 */
  let pending: { until: number; login: Login; client: OAuth2Client } | undefined
  let problem = ''
  let nextCheck = Infinity
  /** 유튜브 시계 - PC 시계 */
  /** 유튜브의 시각에서 steady 를 뺀 것. PC 시계에 더하지 않는다. Windows 가 시계를 맞추면 그만큼 틀어진다 */
  let offset: number | undefined
  let doing = ''
  let closed = false

  function oauth(k: Key, redirectUri?: string) {
    return new OAuth2Client({
      clientId: k.id,
      clientSecret: k.secret,
      redirectUri,
      endpoints: { oauth2AuthBaseUrl: endpoints.auth, oauth2TokenUrl: endpoints.token },
      // 라이브러리가 답을 끝없이 기다리거나 혼자 여러 번 다시 하지 않게 한다
      transporterOptions: { timeout: askMs, retryConfig: { retry: 0 } },
      // 환경 변수 하나로 토큰이 든 답을 화면에 찍는 덧붙임을 떼어 둔다
      useAuthRequestParameters: false,
    })
  }
  function connect(k: Key, refresh_token: string) {
    const c = oauth(k)
    c.setCredentials({ refresh_token })
    return c
  }
  function set(next: State) {
    if (closed || next === state) return
    state = next
    log.add('youtube', { state })
    change()
  }

  const apiOf = (c: OAuth2Client, quiet = false) =>
    youtubeApi({
      base: endpoints.api,
      askMs,
      log: quiet ? NO_LOG : log,
      record: o.record,
      date: (at) => void (offset = at - steady()),
      lost: () => {
        if (c === client) set('expired')
      },
      async token(stale) {
        // 겹친 요청이 이미 새로 받았으면 그것을 쓴다. 새로 받는 중이면 라이브러리가 하나로 합친다
        if (stale && c.credentials.access_token === stale)
          c.setCredentials({ refresh_token: c.credentials.refresh_token })
        const got = await c.getAccessToken().catch((e) => {
          throw tokenError(e)
        })
        // 끈 뒤에는 요청을 더 보내지 않는다. 방송 준비가 도는 중이었으면 여기서 멈추고, 다시 켜서 누르면 이어진다
        if (closed) throw new Error('이음길을 끄는 중입니다.')
        return got.token ?? ''
      },
    })

  /** 채널 그림을 본체가 받아 data URL 로 만든다. 화면이 바깥 그림을 부르지 않게(CSP). 못 받으면 빈 글 */
  async function picture(address: string) {
    const url = URL.parse(address)
    const google =
      url?.protocol === 'https:' && /\.(ggpht|googleusercontent)\.com$/.test(url.hostname)
    if (!url || !(google || url.origin === new URL(endpoints.api).origin)) return ''
    try {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(askMs) })
      const type = res.headers.get('content-type') ?? ''
      const data = Buffer.from(await res.arrayBuffer())
      if (!res.ok || !/^image\/(jpeg|png|webp)$/.test(type) || data.length > PICTURE_MAX) return ''
      return `data:${type};base64,${data.toString('base64')}`
    } catch {
      return ''
    }
  }

  /** 저장하고 그 로그인으로 바꾼다. 잠그지 못하면 아무것도 바뀌지 않는다 */
  function keep(login: Login, next: OAuth2Client) {
    settings.setSecret(LOGIN, login)
    saved = login
    client = next
    pending = undefined
    nextCheck = now() + CHECK_MS
    set('ok')
    change()
  }

  /** 로그인이 살아 있고 같은 채널인지 본다. 되풀이해 보므로 실패를 하나하나 적지 않고 상태가 바뀔 때만 적는다 */
  async function check() {
    const c = client
    if (!c || !saved) return
    nextCheck = Infinity
    let next: State
    try {
      // 남은 토큰이 있어도 새로 받아야 로그인이 풀렸는지 안다
      c.setCredentials({ refresh_token: saved.refresh })
      next = (await apiOf(c, true).myChannel())?.id === saved.channel.id ? 'ok' : 'other'
    } catch (e) {
      const { status, reason } = e as YoutubeError
      if (status === 401) next = reason === 'youtubeSignupRequired' ? 'other' : 'expired'
      // 사용량을 다 쓴 것(403) 따위는 로그인과 상관없다
      else next = status === 0 || status >= 500 ? 'offline' : 'ok'
    }
    // 그사이 다시 로그인했거나 연결을 끊었다
    if (c !== client) return
    nextCheck = now() + (next === 'offline' ? OFFLINE_MS : CHECK_MS)
    set(next)
  }

  const timer = setInterval(() => {
    const t = now()
    if (session && t >= session.until)
      session.stop.abort(new Error('5분 동안 로그인하지 않아 그만두었습니다. 다시 눌러 주세요.'))
    if (pending && t >= pending.until) {
      pending = undefined
      problem = '10분 동안 채널을 확인하지 않아 로그인을 버렸습니다. 다시 로그인해 주세요.'
      change()
    }
    if (t >= nextCheck) void check()
  }, o.tickMs ?? TICK_MS)
  void check()

  /** 브라우저로 구글에 로그인해 토큰과 채널을 받아 온다. 저장은 하지 않는다 */
  async function authorize(k: Key, signal: AbortSignal) {
    const stopped = new Promise<never>((_, fail) =>
      signal.addEventListener('abort', () => fail(signal.reason), { once: true }),
    )
    // 기다리는 사람이 없을 때 그만두어도 오류로 남지 않게
    stopped.catch(() => {})
    const state = randomBytes(32).toString('base64url')
    const door = await openDoor(state)
    try {
      const c = oauth(k, door.redirect)
      const { codeVerifier, codeChallenge } = await c.generateCodeVerifierAsync()
      const url = c.generateAuthUrl({
        access_type: 'offline',
        // consent: 늘 refresh token 을 받게 / select_account: 여럿이 쓰는 PC 라 어느 계정인지 늘 고르게
        prompt: 'select_account consent',
        scope: SCOPE,
        state,
        code_challenge_method: CodeChallengeMethod.S256,
        code_challenge: codeChallenge,
      })
      signal.throwIfAborted()
      const opened = openUrl(url).catch(() => {
        throw new Error('브라우저를 열지 못했습니다. 기본 브라우저를 확인해 주세요.')
      })
      const q = await Promise.race([opened.then(() => door.answer), stopped])
      const refused = q.get('error')
      if (refused === 'access_denied') throw new Error('구글 로그인을 취소했습니다.')
      if (refused) throw new Error(`구글이 로그인을 받지 않았습니다(${word(refused)}).`)
      const got = c.getToken({ code: q.get('code') ?? '', codeVerifier }).catch((e) => {
        throw tokenError(e)
      })
      const { tokens } = await Promise.race([got, stopped])
      if (!tokens.scope?.split(' ').includes(SCOPE))
        throw new Error('다시 로그인하면서 유튜브 관리 권한에 체크해 주세요.')
      if (!tokens.refresh_token)
        throw new Error('구글이 로그인을 이어 갈 정보를 주지 않았습니다. 다시 로그인해 주세요.')
      c.setCredentials(tokens)
      const found = await Promise.race([apiOf(c).myChannel(), stopped])
      if (!found) throw new Error(NO_CHANNEL)
      const channel = { ...found, picture: await picture(found.picture) }
      signal.throwIfAborted()
      return { login: { refresh: tokens.refresh_token, channel }, client: c }
    } finally {
      door.close()
    }
  }

  function stopLogin(why: string) {
    session?.stop.abort(new Error(why))
  }
  const busy = () => doing && `「${doing}」을(를) 하는 중입니다. 끝난 뒤 다시 눌러 주세요.`

  return {
    view: (): YoutubeView => ({
      keySet: !!key,
      state,
      channel: saved?.channel ?? null,
      waiting: !!session,
      found: pending?.login.channel ?? null,
      problem,
    }),

    /** 상세 기록에 적을 것. 채널 그림은 크기만. lag: 유튜브 시계가 PC 시계보다 빠른 시간(0.1초 단위) */
    detail() {
      const small = (c?: YoutubeChannel | null) => c && { ...c, picture: c.picture.length }
      const lag = offset === undefined ? undefined : Math.round((steady() + offset - now()) / 100)
      return {
        ...{ keySet: !!key, state, waiting: !!session, problem, doing, lag },
        ...{ channel: small(saved?.channel), found: small(pending?.login.channel) },
      }
    },

    metric(): Metric {
      const [value, todo] = SHOWN[state]
      return { id: 'youtube', label: '유튜브', value, sub: todo ?? saved?.channel.name }
    },

    saveKey(raw: unknown): Done {
      const next = readKey(raw)
      if (next.id === key?.id && next.secret === key.secret)
        return { text: '이미 넣은 열쇠 파일입니다.' }
      const other = next.id !== key?.id
      settings.setSecret(KEY, next)
      key = next
      stopLogin('열쇠 파일을 바꿔 로그인을 그만두었습니다. 다시 눌러 주세요.')
      pending = undefined
      if (saved && other) {
        // 받아 둔 로그인은 앞의 열쇠로만 쓸 수 있다. 채널은 두어 다른 채널로 바뀌지 않게 한다
        saved = { ...saved, refresh: '' }
        settings.setSecret(LOGIN, saved)
        client = undefined
        set('expired')
      } else if (saved?.refresh) {
        client = connect(next, saved.refresh)
        nextCheck = 0
      }
      change()
      return {
        text: '열쇠 파일을 넣었습니다. [구글로 로그인]을 눌러 주세요.',
        note: '유튜브 열쇠 파일을 넣었습니다',
      }
    },

    /** 브라우저를 열고 로그인이 끝날 때까지(길면 5분) 기다린다. 다시 부르면 앞의 것은 그만둔다 */
    async login(): Promise<Done> {
      if (!key) throw new Error('먼저 구글에서 받은 열쇠 파일(JSON)을 넣어 주세요.')
      stopLogin('로그인을 다시 눌러 앞의 것은 그만두었습니다.')
      const mine = (session = { until: now() + LOGIN_MS, stop: new AbortController() })
      pending = undefined
      problem = ''
      change()
      try {
        const got = await authorize(key, mine.stop.signal)
        const { channel } = got.login
        if (!saved) {
          pending = { ...got, until: now() + CONFIRM_MS }
          return { text: '채널 이름과 그림이 맞는지 확인해 주세요.' }
        }
        if (saved.channel.id !== channel.id)
          throw new Error('처음 확인한 채널과 다릅니다. 바꾸려면 [연결 끊기]를 먼저 눌러 주세요.')
        keep(got.login, got.client)
        return { text: '다시 로그인했습니다.', note: '유튜브에 다시 로그인했습니다' }
      } catch (e) {
        if (session === mine) problem = (e as Error).message
        throw e
      } finally {
        if (session === mine) session = undefined
        change()
      }
    },
    /** 기다리던 login() 은 이 글로 끝난다 */
    cancel(): Done {
      const text = '로그인을 그만두었습니다.'
      stopLogin(text)
      return { text }
    },

    /** 사람이 화면에서 보고 맞다고 한 채널 */
    confirm(channelId: unknown): Done {
      if (!pending || pending.login.channel.id !== channelId)
        throw new Error('확인할 채널이 없습니다. 다시 로그인해 주세요.')
      const { login, client: next } = pending
      keep(login, next)
      return {
        text: '유튜브 채널을 연결했습니다.',
        note: `유튜브 채널 「${login.channel.name}」을 연결했습니다`,
      }
    },

    /** 토큰과 채널을 지운다. 열쇠 파일은 남긴다 */
    disconnect(): Done {
      settings.setSecret(LOGIN, null)
      stopLogin('연결을 끊어 로그인을 그만두었습니다.')
      saved = null
      client = undefined
      pending = undefined
      problem = ''
      set('none')
      change()
      return { text: '유튜브 연결을 끊었습니다.', note: '유튜브 연결을 끊었습니다' }
    },

    /** 그 방송의 채팅만 있는 화면. OBS 의 채팅 독이 여는 것과 같고, 로그인하지 않아도 보인다 */
    chat: (id: string) =>
      `${endpoints.web}/live_chat?is_popout=1&dark_theme=1&v=${encodeURIComponent(id)}`,
    /** 유튜브를 쓸 수 없는 이유. 쓸 수 있으면 빈 글 */
    trouble: () => TROUBLES[state] ?? '',
    /** 확인한 채널로 유튜브를 부르는 도우미. 쓸 수 없으면 이유를 던진다.
     *  여러 단계를 이어서 할 때는 처음에 한 번만 불러, 도중에 로그인이 바뀌어도 같은 채널에 이어서 한다.
     *  quiet: 몇 초마다 되풀이해 읽는 일. 인터넷이 끊긴 동안의 실패로 기록이 넘치지 않게 적지 않는다 */
    api(quiet = false) {
      if (!client || TROUBLES[state]) throw new Error(TROUBLES[state] ?? EXPIRED)
      return apiOf(client, quiet)
    },
    /** 유튜브 기준 지금 시각. 마지막 답의 시각으로 PC 시계가 틀린 만큼 고친다.
     *  steady 에는 소수점이 있는데 DB 의 시각 칸은 정수만 받는다 */
    clock: () => (offset === undefined ? now() : Math.round(steady() + offset)),
    /** 유튜브의 시각을 받아 clock 을 믿을 수 있는지 */
    timed: () => offset !== undefined,
    /** alone 이 하고 있는 일이 있으면 그것을 알리는 글. 없으면 빈 글 */
    busy,
    /** 유튜브나 OBS 에 무언가를 만들고 바꾸는 일은 한 번에 하나만. 두 번 눌러도 방송이나 키가 둘 생기지 않게 */
    async alone<T>(name: string, job: () => Promise<T>): Promise<T> {
      if (doing) throw new Error(busy())
      doing = name
      change()
      try {
        return await job()
      } finally {
        doing = ''
        change()
      }
    },

    close() {
      closed = true
      clearInterval(timer)
      stopLogin('이음길을 끕니다.')
    },
  }
}
