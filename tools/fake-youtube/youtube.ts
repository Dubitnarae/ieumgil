// 가상 유튜브: 구글 로그인(OAuth)과 유튜브 API v3 가운데 이음길이 쓰는 요청에 실제처럼 답한다.
// 이음길 시험과 연습에 쓴다. 이 PC 안(127.0.0.1)에서만 접속되고, 구글로는 아무것도 보내지 않는다.
// 거절하는 조건과 이유(reason)는 developers.google.com/youtube/v3 문서를 따랐다. 문서에 없는 것은 그렇게 적었다.
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

export type Scenario =
  | 'normal'
  /** 로그인이 풀림: 토큰 새로 받기는 invalid_grant, API 는 401 */
  | 'logged-out'
  /** 권한 없음: 읽기만 되고 쓰기는 403 */
  | 'forbidden'
  /** 라이브를 아직 켜지 않은 채널 */
  | 'no-live'
  /** 하루 사용량을 다 씀 */
  | 'quota'
  /** 이음길이 만든 스트림에 사람이 만든 예정 방송이 걸려 있음 */
  | 'conflict'
  /** 답이 slowMs 만큼 늦음. 일은 바로 되므로 기다리다 포기한 쪽은 됐는지 모른다 */
  | 'slow'
  /** OBS 가 보내도 방송이 켜지지 않음: 스트림은 active 인데 방송은 ready 그대로 */
  | 'not-live'
  /** 영상을 받기는 하는데 심각한 문제가 있음(healthStatus bad) */
  | 'bad-health'
export const SCENARIOS: Scenario[] = [
  'normal',
  'logged-out',
  'forbidden',
  'no-live',
  'quota',
  'conflict',
  'slow',
  'not-live',
  'bad-health',
]

/** 다음 로그인 때 브라우저에서 사람이 고르는 것 */
export type Consent =
  | 'ok'
  /** 다른 채널의 계정을 고름 */
  | 'other'
  /** 유튜브 채널이 없는 계정을 고름 */
  | 'no-channel'
  /** 달라고 한 범위 대신 좁은 범위(읽기)만 허락함 */
  | 'partial'
  /** [취소]를 누름 */
  | 'denied'
  /** refresh_token 이 오지 않음 */
  | 'no-refresh'
export const CONSENTS: Consent[] = ['ok', 'other', 'no-channel', 'partial', 'denied', 'no-refresh']

/** error: 하지 않고 503 / drop: 하고 나서 답 없이 끊음 / 그 밖: 하지 않고 그 이유로 거절 */
export type Fail = 'error' | 'drop' | { status: number; reason: string }

export type By = 'person' | 'api'
type Thing = {
  id: string
  by: By
  snippet: { title: string; channelId: string; [more: string]: unknown }
}
export type Broadcast = Thing & {
  snippet: {
    description: string
    categoryId: string
    publishedAt: string
    scheduledStartTime: string
    scheduledEndTime?: string
    actualStartTime?: string
    actualEndTime?: string
  }
  status: {
    lifeCycleStatus: 'created' | 'ready' | 'liveStarting' | 'live' | 'complete'
    privacyStatus: string
    selfDeclaredMadeForKids: boolean
  }
  contentDetails: Json & { boundStreamId?: string }
  /** 방송 중이 아니면 0. 유튜브는 수를 글로 준다 */
  statistics: { concurrentViewers: string }
}
export type Stream = Thing & {
  snippet: { publishedAt: string }
  cdn: Json & { ingestionInfo: Json & { streamName: string } }
  contentDetails: { isReusable: boolean }
  status: { streamStatus: string; healthStatus: { status: string } }
}
export type PlaylistItem = Thing & {
  snippet: { playlistId: string; resourceId: { kind: string; videoId: string } }
}

const ROUTES = {
  'POST /token': 'token',
  'GET /youtube/v3/channels': 'channels.list',
  'GET /youtube/v3/liveStreams': 'liveStreams.list',
  'POST /youtube/v3/liveStreams': 'liveStreams.insert',
  'GET /youtube/v3/liveBroadcasts': 'liveBroadcasts.list',
  'POST /youtube/v3/liveBroadcasts': 'liveBroadcasts.insert',
  'PUT /youtube/v3/liveBroadcasts': 'liveBroadcasts.update',
  'DELETE /youtube/v3/liveBroadcasts': 'liveBroadcasts.delete',
  'POST /youtube/v3/liveBroadcasts/bind': 'liveBroadcasts.bind',
  'POST /youtube/v3/liveBroadcasts/transition': 'liveBroadcasts.transition',
  'GET /youtube/v3/videos': 'videos.list',
  'PUT /youtube/v3/videos': 'videos.update',
  'GET /youtube/v3/playlists': 'playlists.list',
  'GET /youtube/v3/playlistItems': 'playlistItems.list',
  'POST /youtube/v3/playlistItems': 'playlistItems.insert',
  'POST /upload/youtube/v3/thumbnails/set': 'thumbnails.set',
} as const
export type Op = (typeof ROUTES)[keyof typeof ROUTES]
type ApiOp = Exclude<Op, 'token'>
export const OP_NAMES: Op[] = Object.values(ROUTES)

/** 자료마다 있는 부분. 여기 없는 part 는 400 이다(이음길이 쓰지 않아 흉내 내지 않은 것도) */
const PARTS: Record<string, string[]> = {
  channels: ['id', 'snippet'],
  liveStreams: ['id', 'snippet', 'cdn', 'contentDetails', 'status'],
  liveBroadcasts: ['id', 'snippet', 'contentDetails', 'status', 'statistics'],
  videos: ['id', 'snippet', 'status'],
  playlists: ['id', 'snippet'],
  playlistItems: ['id', 'snippet'],
}
/** part 를 받지 않는 요청 */
const NO_PART: ApiOp[] = ['liveBroadcasts.delete', 'thumbnails.set']
const STATES: Record<string, string[]> = {
  upcoming: ['created', 'ready'],
  active: ['liveStarting', 'live'],
  completed: ['complete'],
  all: ['created', 'ready', 'liveStarting', 'live', 'complete'],
}

type Json = Record<string, unknown>
type Channel = { id: string; title: string }
/** channel 이 없으면 유튜브 채널이 없는 구글 계정 */
type Grant = { channel?: Channel; scope: string; client: string }
type Query = {
  params: URLSearchParams
  parts: string[]
  body: { id?: unknown } & Record<string, Json | undefined>
  raw: Buffer
  type: string
  /** 로그인한 채널의 ID */
  me: string
}

class Refuse extends Error {
  status: number
  reason: string
  constructor(status: number, reason: string, message: string = reason) {
    super(message)
    this.status = status
    this.reason = reason
  }
}

const SCOPE = 'https://www.googleapis.com/auth/youtube'
const DAY = 86_400_000
const TOKEN_S = 3599
const THUMBNAIL_MAX = 2 << 20
const MAIN: Channel = { id: 'UCfake-church-channel-00', title: '가상 교회 채널' }
const OTHER: Channel = { id: 'UCfake-other-channel-000', title: '가상 다른 채널' }
/** 지어낸 채널 그림: 파란 바탕에 집 모양(88×88 PNG) */
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAFgAAABYAgMAAAAM+9inAAAADFBMVEUvYqD////1uD0AAABkN/2pAAAAqklEQVR42u2SvQ0CMQxGP3/k+hSIeTwCEmJLhmAUeoaAgov/lJ5DnJtznuwnJz5gj2+FekpPpU9xa1PcZYo1yB0L0Ce4AS4/WHYB5PSo1QIEC4MjWAx3a0lY0/0Z1S5nVLucSGVSsOYvc9XoYnaOhHmC0ca6Lw148Vc/Bhy2KAFr3T/TeNbJNJ4dWNRrK6v6c1q1V4PPe/lPYmwe+3MsZ7xuPzP3X+M9NhFvtU0KDkqP+n4AAAAASUVORK5CYII=',
  'base64',
)

/** 채팅만 있는 화면. 글은 지어낸 것이고, 실제처럼 아래에 로그인 단추가 있다 */
const CHAT = `<!doctype html><html lang="ko"><meta charset="utf-8"><title>가상 채팅</title>
<body style="font:14px 'Malgun Gothic',sans-serif;background:#0f0f0f;color:#fff;padding:12px">
<p>가상 채팅입니다. 실제 유튜브가 아닙니다.</p>
<p><b>가상 성도 1</b> 안녕하세요</p><p><b>가상 성도 2</b> 소리 잘 들립니다</p>
<p><a style="color:#6cb0f5" href="/picture">채팅하려면 로그인</a></p>`

const random = () => randomBytes(12).toString('hex')
/** 유튜브처럼 UTC 'Z', 초까지 */
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/

function need(value: unknown, reason: string) {
  if (value === undefined || value === null || value === '') throw new Refuse(400, reason)
}
/** 목록 요청의 거르개는 정확히 하나여야 한다 */
function only(params: URLSearchParams, names: string[]) {
  const used = names.filter((n) => params.has(n))
  if (!used.length) throw new Refuse(400, 'missingRequiredParameter', `거르개 없음: ${names}`)
  if (used.length > 1) throw new Refuse(400, 'incompatibleParameters', `함께 못 씀: ${used}`)
  return used[0]
}
/** 자료에서 part 에 적은 부분만. id 는 적지 않아도 온다 */
const show = (kind: string, x: Thing, parts: string[]) => ({
  kind: `youtube#${kind}`,
  etag: 'fake-etag',
  id: x.id,
  ...Object.fromEntries(
    Object.entries(x).filter(([k]) => k !== 'id' && k !== 'by' && parts.includes(k)),
  ),
})

export type FakeYoutube = Awaited<ReturnType<typeof startFakeYoutube>>

/** port 0 이면 빈 포트를 쓴다(시험용). 만든 때, 예정 시각 검사, 토큰 만료, Date 머리글이 모두 now 를 따른다 */
export async function startFakeYoutube({ port = 0, now = Date.now } = {}) {
  let scenario: Scenario = 'normal'
  /** 'conflict' 때문에 만든 사람의 방송 */
  let clash: string | undefined
  let count = 0
  const next = () => String(++count).padStart(4, '0')
  const fails = new Map<Op, { how: Fail; skip: number }>()
  const codes = new Map<string, Grant & { challenge: string; redirect: string; keep: boolean }>()
  const refresh = new Map<string, Grant>()
  const access = new Map<string, Grant & { until: number }>()
  const broadcasts = new Map<string, Broadcast>()
  const streams = new Map<string, Stream>()
  const playlists = new Map<string, Thing>()
  const items = new Map<string, PlaylistItem>()
  /** 올린 썸네일의 크기(바이트), 영상 ID 별 */
  const thumbnails = new Map<string, number>()
  /** 받은 요청 이름, 차례대로 */
  const requests: Op[] = []
  /** API 로 바꾼 것 전부. id 는 바뀐 것, by 는 그것을 처음 만든 쪽 */
  const writes: { op: Op; id: string; by: By }[] = []
  /** 나눠 준 토큰과 스트림 키 전부. 새어 나가지 않았는지 시험에서 본다 */
  const secrets = new Set<string>()
  const secret = (text: string) => {
    secrets.add(text)
    return text
  }

  function keep<T extends Thing>(all: Map<string, T>, x: T): T {
    all.set(x.id, x)
    return x
  }
  function wrote(op: Op, { id, by }: Thing) {
    writes.push({ op, id, by })
  }
  function mine<T extends Thing>(all: Map<string, T>, id: unknown, me: string, reason: string): T {
    const x = all.get(String(id ?? ''))
    if (x?.snippet.channelId !== me) throw new Refuse(404, reason)
    return x
  }

  // ── 자료 ───────────────────────────────────────────────
  function newStream(by: By, channelId: string, title: string, cdn: Json, isReusable: boolean) {
    const parts = random().match(/.{4}/g)!.slice(0, 4)
    const streamName = secret(['fake', ...parts].join('-'))
    return keep(streams, {
      id: `fake-stream-${next()}`,
      by,
      snippet: { title, channelId, publishedAt: utc(now()) },
      cdn: {
        ...cdn,
        ingestionInfo: {
          streamName,
          ingestionAddress: 'rtmp://a.rtmp.youtube.com/live2',
          backupIngestionAddress: 'rtmp://b.rtmp.youtube.com/live2?backup=1',
          rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com/live2',
          rtmpsBackupIngestionAddress: 'rtmps://b.rtmps.youtube.com/live2?backup=1',
        },
      },
      contentDetails: { isReusable },
      status: { streamStatus: 'ready', healthStatus: { status: 'noData' } },
    } satisfies Stream)
  }
  function newBroadcast(
    by: By,
    channelId: string,
    { title, at, ...snippet }: { title: string; at: number } & Partial<Broadcast['snippet']>,
    status: { privacyStatus: string; selfDeclaredMadeForKids?: boolean },
    contentDetails: Json = {},
  ) {
    return keep(broadcasts, {
      // 끝 글자 x 는 진짜 영상 ID 에 나올 수 없는 글자라 실제 영상과 겹치지 않는다
      id: `fake-${next()}-x`,
      by,
      snippet: {
        title,
        channelId,
        publishedAt: utc(now()),
        scheduledStartTime: utc(at),
        description: '',
        // 적지 않으면 유튜브가 엔터테인먼트로 정한다
        categoryId: '24',
        ...snippet,
      },
      status: { selfDeclaredMadeForKids: false, ...status, lifeCycleStatus: 'created' },
      contentDetails: {
        enableAutoStart: false,
        enableAutoStop: false,
        enableDvr: true,
        enableEmbed: true,
        recordFromStart: true,
        ...contentDetails,
        monitorStream: { enableMonitorStream: true, ...(contentDetails.monitorStream as Json) },
        boundStreamId: undefined,
      },
      statistics: { concurrentViewers: '0' },
    } satisfies Broadcast)
  }
  function bind(b: Broadcast, streamId: string | undefined) {
    b.contentDetails.boundStreamId = streamId
    b.status.lifeCycleStatus = streamId ? 'ready' : 'created'
  }
  function newItem(by: By, channelId: string, playlistId: string, videoId: string) {
    return keep(items, {
      id: `fake-item-${next()}`,
      by,
      snippet: {
        title: broadcasts.get(videoId)?.snippet.title ?? '',
        channelId,
        playlistId,
        resourceId: { kind: 'youtube#video', videoId },
      },
    } satisfies PlaylistItem)
  }

  /** 유튜브 스튜디오에서 사람이 한 것. 쓰기 기록(writes)에는 남지 않는다 */
  const studio = {
    /** 방송을 만들고 ID 를 돌려준다. stream 을 적으면 그 스트림에 건다 */
    add(o: { title: string; stream?: string; at?: number }) {
      const { title, stream, at = now() + 3 * DAY } = o
      const b = newBroadcast('person', MAIN.id, { title, at }, { privacyStatus: 'public' })
      if (stream) bind(b, stream)
      return b.id
    },
    describe(id: string, description: string) {
      const b = broadcasts.get(id)
      if (b) b.snippet.description = description
    },
    /** 공개 범위를 바꾼다 */
    share(id: string, privacy: string) {
      const b = broadcasts.get(id)
      if (b) b.status.privacyStatus = privacy
    },
    remove: (id: string) => broadcasts.delete(id),
    /** 방송이 켜지거나 끝난 것처럼 */
    turn(id: string, state: 'live' | 'complete') {
      const b = broadcasts.get(id)
      if (!b) return
      b.status.lifeCycleStatus = state
      b.snippet.actualStartTime ??= utc(now())
      if (state === 'complete') b.snippet.actualEndTime = utc(now())
    },
    /** 방송 설정(enableAutoStart 따위)을 바꾼다 */
    details(id: string, more: Json) {
      Object.assign(broadcasts.get(id)?.contentDetails ?? {}, more)
    },
  }

  /** 켜지거나 끝나기를 기다리는 방송. 스트림 ID 별 */
  const turning = new Map<string, NodeJS.Timeout>()
  /** OBS 가 이 키로 보내기 시작하거나 그만둠 */
  function receive(key: string, on: boolean) {
    const s = [...streams.values()].find((x) => x.cdn.ingestionInfo.streamName === key)
    if (!s) return
    const bound = (states: string[], auto: string) =>
      [...broadcasts.values()].filter(
        (b) =>
          b.contentDetails.boundStreamId === s.id &&
          states.includes(b.status.lifeCycleStatus) &&
          b.contentDetails[auto] === true,
      )
    const later = (ms: number, list: Broadcast[], state: 'live' | 'complete') => {
      clearTimeout(turning.get(s.id))
      const timer = setTimeout(() => {
        for (const b of list) studio.turn(b.id, state)
      }, ms)
      turning.set(s.id, timer.unref())
    }
    const health = scenario === 'bad-health' ? 'bad' : 'good'
    s.status = on
      ? { streamStatus: 'active', healthStatus: { status: health } }
      : { streamStatus: 'inactive', healthStatus: { status: 'noData' } }
    // 자동 끝을 켜 둔 방송만 1분 반쯤 뒤에 끝난다. 나머지는 켜진 채로 기다린다
    if (!on) return later(fake.stopMs, bound(['live'], 'enableAutoStop'), 'complete')
    const starts = scenario === 'not-live' ? [] : bound(['ready'], 'enableAutoStart')
    for (const b of starts) b.status.lifeCycleStatus = 'liveStarting'
    // 켜지는 중에 끊겼다 이어진 것도 마저 켜진다
    later(fake.liveMs, bound(['liveStarting'], 'enableAutoStart'), 'live')
  }
  function setScenario(to: Scenario) {
    scenario = to
    if (clash && to !== 'conflict') {
      studio.remove(clash)
      clash = undefined
    }
    const stream = [...streams.values()].findLast((s) => s.by === 'api')
    // 스트림이 아직 없으면 만들 때 건다. 새 스트림으로 바꾸면 걸린 것이 없어 풀리도록 한 번만 건다
    if (to === 'conflict' && !clash && stream)
      clash = studio.add({ title: '사람이 만든 다른 방송', stream: stream.id })
  }

  // 처음부터 있는 자료. 이음길이 건드리면 안 되는, 사람이 만든 것들이다
  const cdn = { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' }
  const own = newStream('person', MAIN.id, '기본 스트림 키', cdn, true).id
  const lists = [
    ...['1부주일예배', '수요예배', '금요기도회', '가상 절기예배', '가상 찬양', '가상 교육부'],
    // 한 쪽(5개)만 읽으면 못 찾게 맨 뒤에 둔다
    '2부주일예배',
  ].map((title) =>
    keep(playlists, {
      id: `fake-list-${next()}`,
      by: 'person',
      snippet: { title, channelId: MAIN.id },
    }),
  )
  // 정렬 차례는 문서에 없다. 맨 앞이 가장 최근이라고 믿으면 틀리게 오래된 것부터 둔다
  for (let week = 7; week >= 1; week--) {
    const at = now() - week * 7 * DAY
    const day = utc(at).slice(0, 10).replaceAll('-', '.')
    const { id, snippet } = newBroadcast(
      'person',
      MAIN.id,
      {
        title: `가상 지난 설교 ${week}｜${day} 주일2부예배`,
        description: `가상 설명 ${week}주 전`,
        // 가장 최근 것만 비영리 단체(29)
        categoryId: week === 1 ? '29' : '22',
        publishedAt: utc(at - DAY),
        actualStartTime: utc(at),
        at,
      },
      { privacyStatus: 'public' },
    )
    studio.turn(id, 'complete')
    snippet.actualEndTime = utc(at + 5_400_000)
    newItem('person', MAIN.id, lists[6].id, id)
  }
  studio.add({ title: '가상 특별집회', stream: own, at: now() + 10 * DAY })

  // ── 로그인 ─────────────────────────────────────────────
  /** 동의 화면. 사람이 바로 골랐다고 보고 돌아갈 주소를 준다 */
  function consent(p: URLSearchParams) {
    const redirect = p.get('redirect_uri') ?? ''
    const back = URL.parse(redirect)
    const challenge = p.get('code_challenge') ?? ''
    // 이음길은 늘 PKCE(S256)를 쓰고 이 PC 로만 돌려받으므로, 아니면 잘못된 요청으로 본다
    if (
      p.get('response_type') !== 'code' ||
      p.get('scope') !== SCOPE ||
      p.get('code_challenge_method') !== 'S256' ||
      !/^[\w-]{43}$/.test(challenge) ||
      back?.protocol !== 'http:' ||
      back.hostname !== '127.0.0.1'
    )
      throw new Refuse(400, 'invalid_request')
    back.searchParams.set('state', p.get('state') ?? '')
    if (fake.consent === 'denied') back.searchParams.set('error', 'access_denied')
    else {
      const code = secret(`fake-code-${random()}`)
      const scope = fake.consent === 'partial' ? `${SCOPE}.readonly` : SCOPE
      const channel = fake.consent === 'other' ? OTHER : MAIN
      codes.set(code, {
        channel: fake.consent === 'no-channel' ? undefined : channel,
        scope,
        client: p.get('client_id') ?? '',
        challenge,
        redirect,
        keep: fake.consent !== 'no-refresh',
      })
      back.searchParams.set('code', code)
      back.searchParams.set('scope', scope)
    }
    return back.href
  }
  function token(p: URLSearchParams): Json {
    const field = (name: string) => p.get(name) ?? ''
    // 진짜 열쇠가 잘못 들어오면 받지 않는다
    if (!field('client_secret').startsWith('fake-')) throw new Refuse(401, 'invalid_client')
    const give = ({ channel, scope, client }: Grant) => {
      const token = secret(`fake-access-${random()}`)
      access.set(token, { channel, scope, client, until: now() + TOKEN_S * 1000 })
      return { access_token: token, expires_in: TOKEN_S, scope, token_type: 'Bearer' }
    }
    if (field('grant_type') === 'refresh_token') {
      const grant = refresh.get(field('refresh_token'))
      if (scenario === 'logged-out' || grant?.client !== field('client_id'))
        throw new Refuse(400, 'invalid_grant', 'Token has been expired or revoked.')
      return give(grant)
    }
    const code = codes.get(field('code'))
    const proof = createHash('sha256').update(field('code_verifier')).digest('base64url')
    if (code?.challenge !== proof || code.client !== field('client_id'))
      throw new Refuse(400, 'invalid_grant', 'Bad Request')
    if (code.redirect !== field('redirect_uri')) throw new Refuse(400, 'redirect_uri_mismatch')
    codes.delete(field('code'))
    if (!code.keep) return give(code)
    const long = secret(`fake-refresh-${random()}`)
    refresh.set(long, code)
    return { ...give(code), refresh_token: long }
  }

  // ── API ────────────────────────────────────────────────
  /** 자료 목록. ID 로 찾을 때는 쪽을 나누지 않는다 */
  function list(q: Query, kind: string, all: Thing[], paged: boolean) {
    const size = Number(q.params.get('maxResults') ?? 5)
    if (!Number.isInteger(size) || size < 0 || size > 50) throw new Refuse(400, 'invalidParameter')
    const at = q.params.get('pageToken') ?? 'fake-page-0'
    if (!/^fake-page-\d+$/.test(at)) throw new Refuse(400, 'invalidPageToken')
    const from = Number(at.slice(10))
    const part = paged ? all.slice(from, from + size) : all
    return {
      kind: `youtube#${kind}ListResponse`,
      etag: 'fake-etag',
      ...(paged && from + size < all.length ? { nextPageToken: `fake-page-${from + size}` } : {}),
      pageInfo: { totalResults: all.length, resultsPerPage: paged ? size : all.length },
      items: part.map((x) => show(kind, x, q.parts)),
    }
  }
  const byId = <T extends Thing>(all: T[], ids: string | null) => {
    const want = (ids ?? '').split(',')
    return all.filter((x) => want.includes(x.id))
  }
  const ofChannel = <T extends Thing>(all: Map<string, T>, me: string) =>
    [...all.values()].filter((x) => x.snippet.channelId === me)

  /** 방송의 제목·설명·분류·시각 검사. 예정 시각은 만들 때만 앞으로여야 한다(고치기 문서에는 지난 시각 이야기가 없다) */
  function checkBroadcast(s: Json, status: Json, making: boolean) {
    const check = (value: unknown, pattern: RegExp, reason: string) => {
      if (value !== undefined && !(typeof value === 'string' && pattern.test(value)))
        throw new Refuse(400, reason)
    }
    // 문서의 한도는 바이트가 아니라 글자 수다. u 를 붙여야 이모지를 둘로 세지 않는다
    check(s.title, /^[^<>]{1,100}$/u, 'invalidTitle')
    check(s.description, /^[^<>]{0,5000}$/u, 'invalidDescription')
    check(s.categoryId, /^\d{1,3}$/, 'invalidCategoryId')
    check(s.scheduledStartTime, ISO, 'invalidScheduledStartTime')
    check(status.privacyStatus, /^(public|private|unlisted)$/, 'invalidPrivacyStatus')
    const at = Date.parse(String(s.scheduledStartTime))
    if (at > now() + 3 * 365 * DAY || (making && at <= now()))
      throw new Refuse(400, 'invalidScheduledStartTime')
  }

  const OPS: Record<ApiOp, (q: Query) => unknown> = {
    'channels.list'(q) {
      only(q.params, ['mine', 'id'])
      const c = [MAIN, OTHER].find((x) => x.id === q.me)
      const image = { url: `${fake.url}/picture` }
      const all: Thing[] = c
        ? [
            {
              id: c.id,
              by: 'person',
              snippet: {
                title: c.title,
                channelId: c.id,
                thumbnails: { default: image, medium: image, high: image },
              },
            },
          ]
        : []
      const { items: found, ...rest } = list(q, 'channel', all, true)
      // 채널이 없는 계정의 답은 문서에 없다. items 가 아예 없는 쪽(다루기 더 까다로운 쪽)으로 답한다
      return c ? { ...rest, items: found } : rest
    },
    'liveStreams.list'(q) {
      const by = only(q.params, ['id', 'mine'])
      const all = ofChannel(streams, q.me)
      return list(q, 'liveStream', by === 'id' ? byId(all, q.params.get('id')) : all, by !== 'id')
    },
    'liveStreams.insert'({ body, parts, me }) {
      const { snippet = {}, cdn: want = {}, contentDetails = {} } = body
      need(snippet.title, 'titleRequired')
      if (!/^.{1,128}$/.test(String(snippet.title))) throw new Refuse(400, 'invalidTitle')
      need(body.cdn, 'cdnRequired')
      need(want.ingestionType, 'ingestionTypeRequired')
      need(want.resolution, 'resolutionRequired')
      need(want.frameRate, 'frameRateRequired')
      if (want.ingestionType !== 'rtmp') throw new Refuse(400, 'invalidIngestionType')
      // variable 은 둘 다 variable 일 때만 된다. 이음길은 이것만 쓴다
      if (want.resolution !== 'variable') throw new Refuse(400, 'invalidResolution')
      if (want.frameRate !== 'variable') throw new Refuse(400, 'invalidFrameRate')
      const s = newStream(
        'api',
        me,
        String(snippet.title),
        { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' },
        contentDetails.isReusable !== false,
      )
      wrote('liveStreams.insert', s)
      setScenario(scenario)
      return show('liveStream', s, parts)
    },
    'liveBroadcasts.list'(q) {
      const by = only(q.params, ['broadcastStatus', 'id', 'mine'])
      const late = (b: Broadcast) =>
        b.by === 'api' && now() < Date.parse(b.snippet.publishedAt) + fake.lagMs
      const all = ofChannel(broadcasts, q.me).filter((b) => !late(b))
      for (const b of all) {
        // 보는 사람은 들고 난다. wander 는 연습 때 숫자가 움직이게 하는 것이고 시험에서는 끈다
        const some = fake.wander ? Math.round(8 * Math.sin(now() / 20_000)) : 0
        const live = b.status.lifeCycleStatus === 'live'
        b.statistics.concurrentViewers = String(live ? Math.max(0, fake.viewers + some) : 0)
      }
      if (by === 'id') return list(q, 'liveBroadcast', byId(all, q.params.get('id')), false)
      const want = STATES[by === 'mine' ? 'all' : (q.params.get('broadcastStatus') ?? '')]
      if (!want) throw new Refuse(400, 'invalidParameter')
      const found = all.filter((b) => want.includes(b.status.lifeCycleStatus))
      return list(q, 'liveBroadcast', found, true)
    },
    'liveBroadcasts.insert'({ body, parts, me }) {
      const { snippet = {}, status = {}, contentDetails } = body
      need(snippet.title, 'titleRequired')
      need(snippet.scheduledStartTime, 'scheduledStartTimeRequired')
      need(status.privacyStatus, 'privacyStatusRequired')
      checkBroadcast(snippet, status, true)
      const { title, scheduledStartTime, description, categoryId } = snippet as Record<
        string,
        string | undefined
      >
      const b = newBroadcast(
        'api',
        me,
        {
          title: title!,
          at: Date.parse(scheduledStartTime!),
          ...(description ? { description } : {}),
          ...(categoryId ? { categoryId } : {}),
        },
        {
          privacyStatus: String(status.privacyStatus),
          selfDeclaredMadeForKids: status.selfDeclaredMadeForKids === true,
        },
        contentDetails,
      )
      wrote('liveBroadcasts.insert', b)
      return show('liveBroadcast', b, parts)
    },
    'liveBroadcasts.update'({ body, parts, me }) {
      need(body.id, 'idRequired')
      const b = mine(broadcasts, body.id, me, 'liveBroadcastNotFound')
      const { snippet = {}, status = {} } = body
      if (parts.includes('contentDetails'))
        throw new Refuse(400, 'unknownPart', '가상 유튜브는 contentDetails 고치기를 흉내 내지 않음')
      if (parts.includes('snippet')) need(snippet.scheduledStartTime, 'scheduledStartTimeRequired')
      if (status.selfDeclaredMadeForKids !== undefined)
        throw new Refuse(403, 'selfDeclaredMadeForKidsModificationNotAllowed')
      checkBroadcast(snippet, status, false)
      // 지금 문서는 빠진 칸이 그대로 남는다고 한다. 예전 문서처럼 지우는 쪽도 켜 볼 수 있다
      const cleared = fake.updateClears
        ? { description: '', categoryId: '24', scheduledEndTime: undefined }
        : {}
      if (parts.includes('snippet')) {
        Object.assign(b.snippet, cleared, snippet)
        b.snippet.scheduledStartTime = utc(Date.parse(b.snippet.scheduledStartTime))
      }
      if (parts.includes('status'))
        b.status.privacyStatus = String(
          status.privacyStatus ?? (fake.updateClears ? 'public' : b.status.privacyStatus),
        )
      wrote('liveBroadcasts.update', b)
      return show('liveBroadcast', b, parts)
    },
    'liveBroadcasts.bind'({ params, parts, me }) {
      need(params.get('id'), 'idRequired')
      const b = mine(broadcasts, params.get('id'), me, 'liveBroadcastNotFound')
      if (['liveStarting', 'live', 'complete'].includes(b.status.lifeCycleStatus))
        throw new Refuse(403, 'liveBroadcastBindingNotAllowed')
      const streamId = params.get('streamId')
      // streamId 가 없으면 걸린 것을 푼다
      bind(b, streamId ? mine(streams, streamId, me, 'liveStreamNotFound').id : undefined)
      wrote('liveBroadcasts.bind', b)
      return show('liveBroadcast', b, parts)
    },
    'liveBroadcasts.transition'({ params, parts, me, raw }) {
      need(params.get('id'), 'idRequired')
      need(params.get('broadcastStatus'), 'statusRequired')
      if (raw.length) throw new Refuse(400, 'unexpectedPart', '본문을 비워야 함')
      const b = mine(broadcasts, params.get('id'), me, 'liveBroadcastNotFound')
      const to = params.get('broadcastStatus')
      const was = b.status.lifeCycleStatus
      if (was === to) throw new Refuse(403, 'redundantTransition')
      if (to === 'live' && was === 'ready') {
        const bound = streams.get(b.contentDetails.boundStreamId ?? '')
        if (bound?.status.streamStatus !== 'active') throw new Refuse(403, 'errorStreamInactive')
      } else if (to !== 'complete' || was !== 'live')
        // 한 번도 켜지지 않은 방송을 끝내려 한 때의 답은 문서에 없어 이것으로 짐작했다
        throw new Refuse(403, 'invalidTransition')
      studio.turn(b.id, to)
      wrote('liveBroadcasts.transition', b)
      return show('liveBroadcast', b, parts)
    },
    'liveBroadcasts.delete'({ params, me }) {
      need(params.get('id'), 'idRequired')
      const b = mine(broadcasts, params.get('id'), me, 'liveBroadcastNotFound')
      if (b.status.lifeCycleStatus === 'live')
        throw new Refuse(403, 'liveBroadcastDeletionNotAllowed')
      broadcasts.delete(b.id)
      wrote('liveBroadcasts.delete', b)
    },
    'videos.list'(q) {
      only(q.params, ['id'])
      const all = byId([...broadcasts.values()], q.params.get('id'))
      return list(q, 'video', all, false)
    },
    'videos.update'({ body, parts, me }) {
      need(body.id, 'idRequired')
      const b = mine(broadcasts, body.id, me, 'videoNotFound')
      const { snippet = {} } = body
      if (parts.some((p) => p !== 'id' && p !== 'snippet'))
        throw new Refuse(400, 'unknownPart', '가상 유튜브는 snippet 고치기만 흉내 냄')
      need(snippet.title, 'invalidTitle')
      need(snippet.categoryId, 'invalidCategoryId')
      checkBroadcast(snippet, {}, false)
      // 방송과 달리 빠진 칸은 지워지고, 음성 언어는 영어가 된다
      const gone = { description: '', tags: undefined, defaultAudioLanguage: 'en-US' }
      Object.assign(b.snippet, gone, snippet)
      wrote('videos.update', b)
      return show('video', b, parts)
    },
    'playlists.list'(q) {
      const by = only(q.params, ['id', 'mine'])
      const all = ofChannel(playlists, q.me)
      return list(q, 'playlist', by === 'id' ? byId(all, q.params.get('id')) : all, by !== 'id')
    },
    'playlistItems.list'(q) {
      only(q.params, ['playlistId'])
      const { id } = mine(playlists, q.params.get('playlistId'), q.me, 'playlistNotFound')
      const video = q.params.get('videoId')
      const all = [...items.values()].filter(
        ({ snippet: s }) => s.playlistId === id && (!video || s.resourceId.videoId === video),
      )
      return list(q, 'playlistItem', all, true)
    },
    'playlistItems.insert'({ body, parts, me }) {
      const { playlistId, resourceId } = body.snippet ?? {}
      need(playlistId, 'playlistIdRequired')
      need(resourceId, 'resourceIdRequired')
      const to = mine(playlists, playlistId, me, 'playlistNotFound')
      const video = mine(broadcasts, (resourceId as Json).videoId, me, 'videoNotFound')
      // 이미 있어도 하나 더 들어간다(409 videoAlreadyInPlaylist 는 어떤 재생목록에서만 온다)
      const item = newItem('api', me, to.id, video.id)
      wrote('playlistItems.insert', item)
      return show('playlistItem', item, parts)
    },
    'thumbnails.set'({ params, raw, type, me }) {
      need(params.get('videoId'), 'videoIdRequired')
      const video = mine(broadcasts, params.get('videoId'), me, 'videoNotFound')
      if (params.get('uploadType') !== 'media')
        throw new Refuse(400, 'badRequest', '가상 유튜브는 uploadType=media 만 받음')
      if (!raw.length) throw new Refuse(400, 'mediaBodyRequired')
      if (raw.length > THUMBNAIL_MAX) throw new Refuse(413, 'uploadTooLarge')
      const kind = { ffd8ff: 'image/jpeg', '89504e': 'image/png' }[raw.toString('hex', 0, 3)]
      if (kind !== type) throw new Refuse(400, 'invalidImage')
      thumbnails.set(video.id, raw.length)
      wrote('thumbnails.set', video)
      const url = `${fake.url}/picture`
      return {
        kind: 'youtube#thumbnailSetResponse',
        etag: 'fake-etag',
        items: [{ default: { url, width: 120, height: 90 } }],
      }
    },
  }

  /** 모든 API 요청이 함께 지나는 검사: 토큰 → 채널 → 상황 → part → 본문 */
  function call(op: ApiOp, req: IncomingMessage, params: URLSearchParams, raw: Buffer) {
    const grant = access.get((req.headers.authorization ?? '').replace(/^Bearer /, ''))
    if (scenario === 'logged-out' || !grant || grant.until <= now())
      throw new Refuse(401, 'authError', 'Invalid Credentials')
    const write = !op.endsWith('.list')
    if (write && grant.scope !== SCOPE) throw new Refuse(403, 'insufficientPermissions')
    if (!grant.channel && op !== 'channels.list') throw new Refuse(401, 'youtubeSignupRequired')
    if (scenario === 'quota') throw new Refuse(403, 'quotaExceeded')
    if (scenario === 'forbidden' && write)
      throw new Refuse(403, op.startsWith('live') ? 'insufficientLivePermissions' : 'forbidden')
    if (scenario === 'no-live' && (op === 'liveStreams.insert' || op === 'liveBroadcasts.insert'))
      throw new Refuse(403, 'liveStreamingNotEnabled')
    const parts = (params.get('part') ?? '').split(',').filter(Boolean)
    if (!NO_PART.includes(op)) {
      if (!parts.length) throw new Refuse(400, 'missingRequiredParameter', 'part')
      const known = PARTS[op.split('.')[0]]
      const odd = parts.find((p) => !known.includes(p))
      if (odd) throw new Refuse(400, 'unknownPart', odd)
    }
    const type = req.headers['content-type'] ?? ''
    let body: Query['body'] = {}
    if (raw.length && type.startsWith('application/json'))
      try {
        body = JSON.parse(String(raw))
      } catch {
        throw new Refuse(400, 'parseError')
      }
    const extra = Object.keys(body).find((k) => k !== 'id' && !parts.includes(k))
    if (extra) throw new Refuse(400, 'unexpectedPart', extra)
    return OPS[op]({ params, parts, body, raw, type, me: grant.channel?.id ?? '' })
  }

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', fake.url)
    res.setHeader('date', new Date(now()).toUTCString())
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks)
    if (url.pathname === '/picture')
      return void res.writeHead(200, { 'content-type': 'image/png' }).end(PICTURE)
    if (url.pathname === '/live_chat')
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(CHAT)
    if (url.pathname === '/o/oauth2/v2/auth')
      try {
        return void res.writeHead(302, { location: consent(url.searchParams) }).end()
      } catch {
        return void res.writeHead(400).end()
      }
    const op = ROUTES[`${req.method} ${url.pathname}` as keyof typeof ROUTES] as Op | undefined
    if (!op) return void res.writeHead(404).end()
    requests.push(op)
    const planned = fails.get(op)
    const fail = planned && planned.skip-- <= 0 ? planned.how : undefined
    if (fail) fails.delete(op)
    let status = 200
    let answer: unknown
    try {
      if (fail === 'error') throw new Refuse(503, 'backendError')
      if (typeof fail === 'object') throw new Refuse(fail.status, fail.reason)
      answer =
        op === 'token'
          ? token(new URLSearchParams(String(raw)))
          : call(op, req, url.searchParams, raw)
      if (answer === undefined) status = 204
    } catch (e) {
      if (!(e instanceof Refuse)) throw e
      const { message, reason } = e
      status = e.status
      const domain = status === 401 ? 'global' : `youtube.${op.split('.')[0]}`
      answer =
        op === 'token'
          ? { error: reason, error_description: message }
          : { error: { code: status, message, errors: [{ message, domain, reason }] } }
    }
    if (fail === 'drop') return void req.socket.destroy()
    if (scenario === 'slow') await sleep(fake.slowMs, undefined, { ref: false })
    res.writeHead(status, answer ? { 'content-type': 'application/json; charset=UTF-8' } : {})
    res.end(answer && JSON.stringify(answer))
  }

  const http = createServer((req, res) => {
    serve(req, res).catch((e) => {
      console.error('가상 유튜브', e)
      req.socket.destroy()
    })
  })
  http.listen(port, '127.0.0.1')
  await once(http, 'listening')
  const { port: at } = http.address() as { port: number }

  const fake = {
    port: at,
    url: `http://127.0.0.1:${at}`,
    requests,
    writes,
    secrets,
    broadcasts,
    streams,
    playlists,
    items,
    thumbnails,
    studio,
    consent: 'ok' as Consent,
    slowMs: 3000,
    /** OBS 가 보내기 시작하고 방송이 켜질 때까지, 그만두고 자동으로 끝날 때까지(자동 끝을 켜 둔 방송만) */
    liveMs: 4000,
    stopMs: 90_000,
    /** 보고 있는 사람 수. wander 를 켜면 조금씩 움직인다 */
    viewers: 58,
    wander: false,
    receive,
    /** liveBroadcasts.update 에서 빠진 칸을 지운다(예전 문서의 동작). 처음 값은 그대로 두기 */
    updateClears: false,
    /** API 로 만든 방송이 이만큼 지나야 목록에 나온다. 문서에는 바로 나온다는 말이 없어, 늦는 쪽도 켜 볼 수 있게 둔다 */
    lagMs: 0,
    get scenario() {
      return scenario
    },
    set scenario(to: Scenario) {
      setScenario(to)
    },
    /** 다음에 오는 그 요청 하나만 실패시킨다. skip 을 적으면 그만큼은 그냥 지나간 다음 것 */
    failNext: (op: Op, how: Fail, skip = 0) => void fails.set(op, { how, skip }),
    /** 나눠 준 access token 을 지금 모두 만료시킨다. 다시 받기는 된다 */
    expireTokens: () => access.clear(),
    async close() {
      for (const t of turning.values()) clearTimeout(t)
      const closed = once(http, 'close')
      http.close()
      http.closeAllConnections()
      await closed
    },
  }
  return fake
}
