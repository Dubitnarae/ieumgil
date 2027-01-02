// 유튜브 API 부르기: 토큰을 붙이고, 시간을 정해 기다리고, 오류를 쉬운 말로 바꾸고, 답은 모양을 확인한 것만 내준다.
// 기록에는 요청 이름과 상태, 이유 이름만 남긴다. 주소·머리글·본문에는 토큰과 스트림 키가 들어 있다.
// 고치고 지우는 도우미는 받은 ID 를 그대로 믿는다. 이음길이 만든 것(DB 에 ID 가 있는 것)인지는 부르는 쪽이 먼저 확인한다.
import type { Privacy } from '../../../../../packages/shared/api.ts'
import { bare } from '../../detail.ts'
import type { Log } from '../../log.ts'
import { NO_RECORD, type Recorder } from '../../record.ts'

export const EXPIRED = '유튜브 로그인이 풀렸습니다. 설정에서 다시 로그인해 주세요.'
export const NO_CHANNEL = '이 구글 계정에는 유튜브 채널이 없습니다. 채널이 있는 계정을 골라 주세요.'
const SLOW = '유튜브가 잠깐 답하지 않습니다. 잠시 뒤 다시 눌러 주세요.'
const BUSY = '유튜브에 요청이 너무 잦습니다. 잠시 뒤 다시 눌러 주세요.'
const BAD_KEY =
  '구글이 이음길에 넣은 열쇠 파일을 받지 않습니다. 구글 클라우드에서 열쇠를 새로 받아 넣어 주세요.'
const NO_RIGHT =
  '유튜브를 관리할 권한이 없습니다. 설정에서 채널 주인 계정으로 다시 로그인해 주세요.'
const TITLE = '제목은 1~100자이고 < 와 > 는 쓸 수 없습니다.'
const WHEN = '예배 날짜와 시각을 확인해 주세요. 지난 시각이나 3년 뒤로는 예약할 수 없습니다.'
const IMAGE = '유튜브가 썸네일 그림을 읽지 못했습니다. JPG나 PNG 파일을 골라 주세요.'
const MISSING =
  '유튜브에서 그 방송을 찾지 못했습니다. 스튜디오에서 지웠으면 [다시 준비]를 눌러 주세요.'
/** 유튜브 문서의 이유 이름 → 화면에 보일 글. '요청/이유' 로 적은 것이 먼저다 */
const EASY: Record<string, string> = {
  // 토큰을 받을 때 구글이 적는 이유
  invalid_client: BAD_KEY,
  deleted_client: BAD_KEY,
  unauthorized_client: BAD_KEY,
  youtubeSignupRequired: NO_CHANNEL,
  accessNotConfigured:
    '구글 클라우드에서 YouTube Data API v3가 꺼져 있습니다. API 및 서비스 → 라이브러리에서 [사용]을 누르고 몇 분 뒤 다시 해 주세요.',
  quotaExceeded: '오늘 유튜브 사용량을 다 썼습니다. 한국 시각으로 오후 4~5시에 다시 채워집니다.',
  rateLimitExceeded: BUSY,
  userRequestsExceedRateLimit: BUSY,
  forbidden: NO_RIGHT,
  insufficientPermissions: NO_RIGHT,
  insufficientLivePermissions: NO_RIGHT,
  liveStreamingNotEnabled:
    '이 채널은 아직 라이브를 켜지 않았습니다. 유튜브 스튜디오에서 라이브를 신청하면 하루쯤 뒤에 됩니다.',
  livePermissionBlocked:
    '유튜브가 이 채널의 라이브를 막아 두었습니다. 유튜브 스튜디오에서 채널 상태를 확인해 주세요.',
  userBroadcastsExceedLimit:
    '예약 방송이 너무 많습니다. [지난 회차 정리]를 누르거나 스튜디오에서 지워 주세요.',
  ALREADY_EXISTS:
    '유튜브에 같은 방송이 이미 있다고 합니다. 스튜디오의 콘텐츠 → 라이브를 확인해 주세요.',
  titleRequired: TITLE,
  invalidTitle: TITLE,
  invalidDescription: '설명은 5,000자까지이고 < 와 > 는 쓸 수 없습니다.',
  invalidCategoryId:
    '유튜브가 이 카테고리를 받지 않습니다. 설정 → 예배 종류에서 카테고리를 비우고 다시 해 주세요.',
  scheduledStartTimeRequired: WHEN,
  invalidScheduledStartTime: WHEN,
  invalidScheduledEndTime:
    '이 방송에 적힌 끝 예정 시각이 새 시작 시각보다 빠릅니다. 스튜디오에서 끝 시각을 고치거나 지운 뒤 다시 눌러 주세요.',
  MODIFICATION_NOT_ALLOWED: '지금은 이 방송을 고칠 수 없습니다. 이미 시작했거나 끝난 방송입니다.',
  liveBroadcastNotFound: MISSING,
  videoNotFound: MISSING,
  liveStreamNotFound:
    '유튜브에 이음길 전용 스트림 키가 없습니다. 설정에서 [새 전용 키로 바꾸기]를 눌러 주세요.',
  liveBroadcastBindingNotAllowed: '이미 시작했거나 끝난 방송에는 스트림 키를 연결할 수 없습니다.',
  liveBroadcastDeletionNotAllowed: '송출 중인 방송은 지울 수 없습니다.',
  invalidTransition: '유튜브가 아직 이 방송을 끝낼 수 없다고 합니다. 잠시 뒤 다시 눌러 주세요.',
  playlistNotFound:
    '유튜브에서 재생목록을 찾지 못했습니다. 설정 → 예배 종류에서 재생목록 이름을 확인해 주세요.',
  playlistItemsNotAccessible:
    '이 재생목록에는 넣을 수 없습니다. 채널 주인의 재생목록인지 확인해 주세요.',
  playlistContainsMaximumNumberOfVideos: '재생목록이 가득 차 더 넣을 수 없습니다.',
  'thumbnails.set/forbidden':
    '이 채널은 썸네일을 올릴 수 없습니다. 유튜브에서 전화번호 인증을 해야 합니다.',
  invalidImage: IMAGE,
  mediaBodyRequired: IMAGE,
  uploadTooLarge: '썸네일 파일이 너무 큽니다. 2 MB보다 작은 파일을 골라 주세요.',
  uploadRateLimitExceeded: '썸네일을 너무 자주 올렸습니다. 잠시 뒤 다시 눌러 주세요.',
}

/** 유튜브 요청이 안 된 이유. message 는 화면에 그대로 보여도 되는 쉬운 말이다 */
export class YoutubeError extends Error {
  /** 답을 못 받았으면 0 */
  status: number
  /** 유튜브가 적은 이유 이름. 없으면 빈 글 */
  reason: string
  /** true 면 됐는지 안 됐는지 모름(답이 없거나 5xx). false 면 확실히 안 됨 */
  maybe: boolean
  constructor(
    ask: string,
    status: number,
    reason: string,
    maybe = status === 0 || status >= 500 || reason === 'ALREADY_EXISTS',
  ) {
    const easy = EASY[`${ask}/${reason}`] ?? EASY[reason]
    const plain = `유튜브가 요청을 받지 않았습니다(${`${status} ${reason}`.trim()}).`
    super(status === 0 || status >= 500 ? SLOW : (easy ?? (status === 401 ? EXPIRED : plain)))
    this.status = status
    this.reason = reason
    this.maybe = maybe
  }
}

// 밖에서 온 값은 모양을 확인하고 길이를 자른 뒤에만 쓴다
type Json = Record<string, unknown>
export const rec = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Json
export const text = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '')
const list = (v: unknown) => (Array.isArray(v) ? v : []).map(rec)
/** 이유 이름. 글자로만 된 이름이 아니면 버린다(열쇠나 토큰이 섞여 기록에 남지 않게) */
export const word = (v: unknown) => (typeof v === 'string' && /^[A-Za-z_]{1,60}$/.test(v) ? v : '')

/** 끝까지 못 읽었으면 more 가 true 다. 이때는 목록에 없다고 해서 정말 없는 것이 아니다 */
export type Page<T> = { items: T[]; more: boolean }
export type Stream = { id: string; title: string; key: string }
export type Playlist = { id: string; title: string }
export type Video = { id: string; title: string; description: string; categoryId: string }
/** 모르는 칸은 빈 글. 시각은 유튜브가 준 UTC 글 그대로다 */
export type Broadcast = Video & {
  publishedAt: string
  scheduledStartTime: string
  scheduledEndTime: string
  actualStartTime: string
  actualEndTime: string
  privacyStatus: string
  /** created · ready · testing · live · complete … */
  lifeCycleStatus: string
  /** 걸려 있는 스트림 */
  boundStreamId: string
  /** 영상이 들어오면 저절로 켜지는지, 끊기면 저절로 끝나는지 */
  autoStart: boolean
  autoStop: boolean
  /** 보고 있는 사람. statistics 를 달라고 했을 때만 있다 */
  viewers?: number
}
/** 유튜브가 영상을 받고 있는지. streamStatus: active·inactive·ready, health: good·ok·bad·noData */
export type StreamState = { status: string; health: string }
/** 방송의 글. 빈 칸은 보내지 않는다 */
export type BroadcastText = { title: string; scheduledStartTime: string } & Partial<
  Pick<Broadcast, 'description' | 'categoryId' | 'scheduledEndTime'>
>

const readStream = (x: Json): Stream => ({
  id: text(x.id),
  title: text(rec(x.snippet).title),
  key: text(rec(rec(x.cdn).ingestionInfo).streamName),
})
const readPlaylist = (x: Json): Playlist => ({ id: text(x.id), title: text(rec(x.snippet).title) })
function readVideo(x: Json): Video {
  const s = rec(x.snippet)
  return {
    id: text(x.id),
    title: text(s.title),
    // 유튜브의 한도(5,000자)보다 넉넉히 둔다. 이모지는 코드로 두 글자가 넘기도 하고, 여기서 잘리면 고쳐 보낼 때
    // 사람이 쓴 설명이 잘려 나간다
    description: text(s.description, 50_000),
    categoryId: text(s.categoryId, 10),
  }
}
function readBroadcast(x: Json): Broadcast {
  const s = rec(x.snippet)
  const status = rec(x.status)
  const details = rec(x.contentDetails)
  const viewers = text(rec(x.statistics).concurrentViewers, 20)
  return {
    ...readVideo(x),
    publishedAt: text(s.publishedAt, 40),
    scheduledStartTime: text(s.scheduledStartTime, 40),
    scheduledEndTime: text(s.scheduledEndTime, 40),
    actualStartTime: text(s.actualStartTime, 40),
    actualEndTime: text(s.actualEndTime, 40),
    privacyStatus: text(status.privacyStatus, 40),
    lifeCycleStatus: text(status.lifeCycleStatus, 40),
    boundStreamId: text(details.boundStreamId),
    autoStart: details.enableAutoStart === true,
    autoStop: details.enableAutoStop === true,
    ...(/^\d+$/.test(viewers) ? { viewers: Number(viewers) } : {}),
  }
}
const writeText = ({ title, scheduledStartTime, ...more }: BroadcastText) => ({
  title,
  scheduledStartTime,
  ...(more.description ? { description: more.description } : {}),
  ...(more.categoryId ? { categoryId: more.categoryId } : {}),
  ...(more.scheduledEndTime ? { scheduledEndTime: more.scheduledEndTime } : {}),
})

type Query = Record<string, string>
type Body = { type: string; data: string | Uint8Array<ArrayBuffer> }
const json = (data: object): Body => ({ type: 'application/json', data: JSON.stringify(data) })
const METHODS: Record<string, string> = { list: 'GET', update: 'PUT', delete: 'DELETE' }
/** 목록은 한 쪽 50개씩 이만큼까지만 읽는다 */
const PAGES = 10
const BROADCAST = 'id,snippet,contentDetails,status'

type Options = {
  /** https://youtube.googleapis.com 또는 가상 유튜브 */
  base: string
  /** 쓸 토큰. stale 을 주면 유튜브가 받지 않은 토큰이라는 뜻이라 새로 받아 준다 */
  token: (stale?: string) => Promise<string>
  askMs: number
  log: Log
  record?: Recorder
  /** 답에 적힌 유튜브의 시각 */
  date: (at: number) => void
  /** 로그인이 풀린 것을 알게 됨 */
  lost: () => void
}
export type YoutubeApi = ReturnType<typeof youtubeApi>

/** 기록에 적을 보낸 내용. 그림은 크기만 */
const sentOf = ({ type, data }: Body) =>
  typeof data === 'string' ? bare(JSON.parse(data), false) : { type, bytes: data.length }

export function youtubeApi({ base, token, askMs, log, date, lost, record = NO_RECORD }: Options) {
  async function send(ask: string, query: Query, bearer: string, body?: Body) {
    const [what, verb] = ask.split('.')
    const path =
      verb === 'set'
        ? `/upload/youtube/v3/${what}/set`
        : `/youtube/v3/${what}${verb === 'bind' || verb === 'transition' ? `/${verb}` : ''}`
    let status = 0
    let raw = ''
    try {
      const res = await fetch(`${base}${path}?${new URLSearchParams(query)}`, {
        method: METHODS[verb] ?? 'POST',
        headers: {
          authorization: `Bearer ${bearer}`,
          ...(body ? { 'content-type': body.type } : {}),
        },
        body: body?.data,
        // 토큰을 들고 다른 곳으로 따라가지 않는다
        redirect: 'error',
        signal: AbortSignal.timeout(askMs),
      })
      raw = await res.text()
      status = res.status
      const at = Date.parse(res.headers.get('date') ?? '')
      if (at) date(at)
    } catch {
      throw new YoutubeError(ask, 0, '')
    }
    let answer: Json = {}
    try {
      answer = rec(raw && JSON.parse(raw))
    } catch {
      // 됐다는데 답을 읽을 수 없으면 됐는지 모르는 것이다
      if (status < 300) throw new YoutubeError(ask, 0, '')
    }
    const error = rec(answer.error)
    return { status, answer, reason: word(list(error.errors)[0]?.reason) }
  }

  /** 모든 요청이 여기를 지난다. 토큰을 받지 않으면(401) 새로 받아 한 번만 다시 한다 */
  async function ask(name: string, query: Query, body?: Body): Promise<Json> {
    const from = performance.now()
    const note = (more: object) =>
      record.add('youtube.ask', {
        ...{ ask: name, query, ...(body && { sent: sentOf(body) }) },
        ...{ ms: Math.round(performance.now() - from), ...more },
      })
    try {
      const bearer = await token()
      let r = await send(name, query, bearer, body)
      if (r.status === 401 && r.reason !== 'youtubeSignupRequired')
        r = await send(name, query, await token(bearer), body)
      if (r.status >= 300) throw new YoutubeError(name, r.status, r.reason)
      // 되풀이해 읽는 답은 거의 같으므로 달라진 때만 적히게 상태로 둔다
      const answer = bare(r.answer, false)
      if (METHODS[name.split('.')[1]] === 'GET') {
        const { part: _, maxResults: __, ...which } = query
        record.set({ [`youtube/${name}/${Object.values(which).join('/')}`]: answer })
        note({ status: r.status })
      } else note({ status: r.status, answer })
      return r.answer
    } catch (e) {
      const { status, reason } = e as YoutubeError
      note({ status, reason })
      log.add('youtube-fail', { ask: name, status, reason })
      if (status === 401 && reason !== 'youtubeSignupRequired') lost()
      throw e
    }
  }
  /** ID 로 하나 찾기. 없으면 undefined. 다른 것이 섞여 오면 버린다: 받은 ID 로 고치고 지우므로 사람의 것이 바뀔 수 있다 */
  async function one<T>(name: string, part: string, id: string, read: (x: Json) => T) {
    const found = list((await ask(name, { part, id })).items).find((x) => x.id === id)
    return found && read(found)
  }
  async function pages<T>(name: string, query: Query, read: (x: Json) => T): Promise<Page<T>> {
    const items: T[] = []
    let pageToken = ''
    for (let n = 0; n < PAGES; n++) {
      const more: Query = pageToken ? { pageToken } : {}
      const r = await ask(name, { ...query, maxResults: '50', ...more })
      items.push(...list(r.items).map(read))
      pageToken = text(r.nextPageToken, 500)
      if (!pageToken) return { items, more: false }
    }
    return { items, more: true }
  }
  /** 만들거나 고친 것. ID 가 없는 답이면 됐는지 모르는 것으로 본다 */
  function made<T extends { id: string }>(name: string, x: T): T {
    if (!x.id) throw new YoutubeError(name, 0, '')
    return x
  }

  return {
    /** 로그인한 채널. 그림은 주소다. 채널이 없는 계정이면 undefined */
    async myChannel() {
      const r = await ask('channels.list', { part: 'id,snippet', mine: 'true' })
      const [x] = list(r.items)
      const id = text(x?.id)
      if (!id) return undefined
      const s = rec(x.snippet)
      const { medium, default: small } = rec(s.thumbnails)
      return { id, name: text(s.title), picture: text(rec(medium ?? small).url, 1000) }
    },

    stream: (id: string) => one('liveStreams.list', 'id,snippet,cdn', id, readStream),
    /** 다시 쓸 수 있는 스트림 키를 만든다 */
    async insertStream(title: string) {
      const name = 'liveStreams.insert'
      const body = {
        snippet: { title },
        cdn: { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' },
        contentDetails: { isReusable: true },
      }
      const part = 'id,snippet,cdn,contentDetails,status'
      const x = made(name, readStream(await ask(name, { part }, json(body))))
      if (!x.key) throw new YoutubeError(name, 0, '')
      return x
    },

    /** 유튜브가 정한 차례이고, 최근 것부터라는 보장은 없다 */
    broadcasts: (broadcastStatus: 'upcoming' | 'active' | 'completed') =>
      pages('liveBroadcasts.list', { part: BROADCAST, broadcastStatus }, readBroadcast),
    broadcast: (id: string) => one('liveBroadcasts.list', BROADCAST, id, readBroadcast),
    /** 방송 중에 되풀이해 읽는 것: 켜졌는지, 몇 명이 보는지 */
    onAir: (id: string) => one('liveBroadcasts.list', `${BROADCAST},statistics`, id, readBroadcast),
    streamState: (id: string) =>
      one('liveStreams.list', 'id,status', id, (x): StreamState => {
        const s = rec(x.status)
        return { status: text(s.streamStatus, 40), health: text(rec(s.healthStatus).status, 40) }
      }),
    /** 방송을 마감한다. 이미 끝났으면 된 것이다 */
    async endBroadcast(id: string) {
      try {
        await ask('liveBroadcasts.transition', {
          part: 'id,status',
          id,
          broadcastStatus: 'complete',
        })
      } catch (e) {
        if ((e as YoutubeError).reason !== 'redundantTransition') throw e
      }
    },
    async insertBroadcast({
      privacyStatus,
      ...snippet
    }: BroadcastText & { privacyStatus: Privacy }) {
      const name = 'liveBroadcasts.insert'
      const body = {
        snippet: writeText(snippet),
        status: { privacyStatus, selfDeclaredMadeForKids: false },
        // 자동 끝을 켜면 인터넷이 1분 반쯤 끊겼을 때 방송이 끝나 버린다(PLAN 「방송 준비」)
        contentDetails: {
          enableAutoStart: true,
          enableAutoStop: false,
          monitorStream: { enableMonitorStream: false },
        },
      }
      return made(name, readBroadcast(await ask(name, { part: BROADCAST }, json(body))))
    },
    /** 제목·설명·시각 고치기. 빠진 칸이 지워지지 않게 지금 값을 읽어 모두 넣어 부른다 */
    async editBroadcast(id: string, snippet: BroadcastText) {
      const name = 'liveBroadcasts.update'
      const body = json({ id, snippet: writeText(snippet) })
      return made(name, readBroadcast(await ask(name, { part: 'id,snippet' }, body)))
    },
    async setPrivacy(id: string, privacyStatus: Privacy) {
      const name = 'liveBroadcasts.update'
      const body = json({ id, status: { privacyStatus } })
      return made(name, readBroadcast(await ask(name, { part: 'id,status' }, body)))
    },
    async bindBroadcast(id: string, streamId: string) {
      const name = 'liveBroadcasts.bind'
      // 유튜브는 streamId 가 비면 걸린 키를 풀어 버린다
      if (!streamId)
        throw new Error('이음길 전용 스트림 키가 없습니다. 설정에서 먼저 만들어 주세요.')
      return made(name, readBroadcast(await ask(name, { part: BROADCAST, id, streamId })))
    },
    deleteBroadcast: async (id: string) => void (await ask('liveBroadcasts.delete', { id })),

    /** 방송이 끝난 뒤의 영상까지. 설명과 카테고리를 읽을 때 */
    video: (id: string) => one('videos.list', 'id,snippet', id, readVideo),
    /** 영상의 제목만 고친다. 이 요청은 빠진 칸을 지우므로 고칠 수 있는 칸을 모두 읽어 함께 보낸다 */
    async renameVideo(id: string, title: string) {
      const old = await one('videos.list', 'id,snippet', id, (x) => rec(x.snippet))
      if (!old) throw new YoutubeError('videos.list', 404, 'videoNotFound')
      // 음성 언어를 빠뜨리면 유튜브가 en-US 로 바꾼다(videos.update 문서)
      const { description, tags, categoryId, defaultLanguage, defaultAudioLanguage = 'ko' } = old
      const snippet = {
        ...{ title, description, tags, categoryId, defaultLanguage, defaultAudioLanguage },
      }
      const name = 'videos.update'
      return made(name, readVideo(await ask(name, { part: 'id,snippet' }, json({ id, snippet }))))
    },
    playlists: () => pages('playlists.list', { part: 'id,snippet', mine: 'true' }, readPlaylist),
    async inPlaylist(playlistId: string, videoId: string) {
      const r = await ask('playlistItems.list', { part: 'id', playlistId, videoId })
      return list(r.items).length > 0
    },
    async addToPlaylist(playlistId: string, videoId: string) {
      const snippet = { playlistId, resourceId: { kind: 'youtube#video', videoId } }
      try {
        await ask('playlistItems.insert', { part: 'snippet' }, json({ snippet }))
      } catch (e) {
        // 이미 들어 있다는 답은 된 것이다
        if ((e as YoutubeError).reason !== 'videoAlreadyInPlaylist') throw e
      }
    },
    /** data 는 jpg·png, 2 MB 까지 */
    async setThumbnail(videoId: string, type: string, data: Uint8Array<ArrayBuffer>) {
      await ask('thumbnails.set', { videoId, uploadType: 'media' }, { type, data })
    },
  }
}
