// 가상 유튜브가 구글 로그인과 유튜브 API v3 처럼 답하는지(받아 줄 것, 거절할 것) 기본 fetch 로 붙어 본다.
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  startFakeYoutube,
  type Consent,
  type FakeYoutube,
  type Op,
} from '../tools/fake-youtube/youtube.ts'

const SCOPE = 'https://www.googleapis.com/auth/youtube'
const REDIRECT = 'http://127.0.0.1:1'
const CLIENT = { client_id: 'fake-client-id', client_secret: 'fake-client-secret' }
const HOUR = 3600_000
const clock = { t: 0 }
let fake: FakeYoutube
let token = ''

beforeEach(async () => {
  clock.t = Date.parse('2026-12-24T01:00:00Z')
  fake = await startFakeYoutube({ now: () => clock.t })
})
afterEach(() => fake.close())

const digest = (text: string) => createHash('sha256').update(text).digest('base64url')
/** 브라우저에서 동의한 것처럼: 돌아갈 주소에 붙어 온 값 */
async function consent(verifier: string, more: Record<string, string> = {}) {
  const q = new URLSearchParams({
    client_id: CLIENT.client_id,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope: SCOPE,
    state: 'state-1',
    code_challenge: digest(verifier),
    code_challenge_method: 'S256',
    ...more,
  })
  const res = await fetch(`${fake.url}/o/oauth2/v2/auth?${q}`, { redirect: 'manual' })
  return { status: res.status, back: URL.parse(res.headers.get('location') ?? '')?.searchParams }
}
async function tokens(params: Record<string, string>) {
  const res = await fetch(`${fake.url}/token`, {
    method: 'POST',
    body: new URLSearchParams({ ...CLIENT, ...params }),
  })
  return { status: res.status, body: await res.json() }
}
const redeem = (code: string, code_verifier: string) =>
  tokens({ grant_type: 'authorization_code', code, code_verifier, redirect_uri: REDIRECT })
async function login(how: Consent = 'ok') {
  fake.consent = how
  const verifier = randomBytes(32).toString('base64url')
  const { back } = await consent(verifier)
  const { body } = await redeem(back?.get('code') ?? '', verifier)
  token = body.access_token
  return body
}
type Params = Record<string, string>
/** path 는 'GET liveBroadcasts' 꼴. 답의 본문이 없으면 body 는 undefined */
async function ask(path: string, params: Params = {}, body?: unknown) {
  const [method, name] = path.split(' ')
  const res = await fetch(`${fake.url}/youtube/v3/${name}?${new URLSearchParams(params)}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) : undefined
  return { status: res.status, body: json, reason: json?.error?.errors?.[0]?.reason, res }
}
const STREAM = {
  snippet: { title: '이음길 전용' },
  cdn: { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' },
  contentDetails: { isReusable: true },
}
const stream = async () =>
  (await ask('POST liveStreams', { part: 'id,snippet,cdn,contentDetails,status' }, STREAM)).body
const plan = (snippet: object = {}, status: object = {}) => ({
  snippet: { title: '가상 설교', scheduledStartTime: '2026-12-27T11:30:00+09:00', ...snippet },
  status: { privacyStatus: 'private', selfDeclaredMadeForKids: false, ...status },
  contentDetails: { enableAutoStart: true, monitorStream: { enableMonitorStream: false } },
})
const PART = { part: 'id,snippet,contentDetails,status' }
const insert = (snippet?: object, status?: object) =>
  ask('POST liveBroadcasts', PART, plan(snippet, status))
const find = async (id: string) =>
  (await ask('GET liveBroadcasts', { ...PART, id })).body.items[0] as Record<string, any>
const people = () => JSON.stringify([...fake.broadcasts.values()].filter((b) => b.by === 'person'))

test('로그인: PKCE 가 맞아야 토큰을 주고, 코드는 한 번만 쓰며, 새로 받기에는 refresh_token 이 없다', async () => {
  const verifier = randomBytes(32).toString('base64url')
  const { status, back } = await consent(verifier)
  expect(status).toBe(302)
  expect(back?.get('state')).toBe('state-1')
  const code = back!.get('code')!
  expect((await redeem((await consent(verifier)).back!.get('code')!, 'wrong')).body).toMatchObject({
    error: 'invalid_grant',
  })
  const { body } = await redeem(code, verifier)
  expect(body).toMatchObject({ token_type: 'Bearer', scope: SCOPE, expires_in: 3599 })
  expect(await redeem(code, verifier)).toMatchObject({
    status: 400,
    body: { error: 'invalid_grant' },
  })
  const again = await tokens({ grant_type: 'refresh_token', refresh_token: body.refresh_token })
  expect(again.body.access_token).toMatch(/^fake-access-/)
  expect(again.body.access_token).not.toBe(body.access_token)
  expect(again.body).not.toHaveProperty('refresh_token')
  expect(await tokens({ grant_type: 'refresh_token', refresh_token: '없음' })).toMatchObject({
    status: 400,
    body: { error: 'invalid_grant' },
  })
  // 진짜 열쇠가 잘못 들어오면 받지 않는다
  expect(await tokens({ client_secret: '다른 열쇠' })).toMatchObject({
    status: 401,
    body: { error: 'invalid_client' },
  })
})

test('로그인: 취소하면 access_denied, 이 PC 가 아닌 곳으로 돌려보내거나 PKCE 가 없으면 거절한다', async () => {
  fake.consent = 'denied'
  const { back } = await consent('v')
  expect([back?.get('error'), back?.get('state'), back?.get('code')]).toEqual([
    'access_denied',
    'state-1',
    null,
  ])
  fake.consent = 'ok'
  const bad: Params[] = [
    { redirect_uri: 'http://evil.example' },
    { code_challenge_method: 'plain' },
    { scope: 'https://www.googleapis.com/auth/youtube.readonly' },
  ]
  for (const more of bad) expect(await consent('v', more)).toEqual({ status: 400, back: undefined })
})

test('로그인: 다른 계정, 채널 없는 계정, 일부 범위, refresh 없음을 흉내 낸다', async () => {
  const channel = async () =>
    (await ask('GET channels', { part: 'snippet', mine: 'true' })).body.items?.[0]
  await login()
  const main = await channel()
  expect(main.snippet.title).toBe('가상 교회 채널')
  const picture = await fetch(main.snippet.thumbnails.default.url)
  expect(picture.headers.get('content-type')).toBe('image/png')
  expect((await picture.bytes()).length).toBeGreaterThan(100)
  await login('other')
  expect((await channel()).id).not.toBe(main.id)
  // 다른 계정에서는 교회 채널의 방송이 보이지 않는다
  expect((await ask('GET liveBroadcasts', { ...PART, mine: 'true' })).body.items).toEqual([])
  await login('no-channel')
  expect(await channel()).toBeUndefined()
  expect(await insert()).toMatchObject({ status: 401, reason: 'youtubeSignupRequired' })
  expect(await login('no-refresh')).not.toHaveProperty('refresh_token')
  // 이름이 겹치는 좁은 범위라, 글자가 들어 있는지만 보면 속는다
  expect((await login('partial')).scope).toBe(`${SCOPE}.readonly`)
  expect(await insert()).toMatchObject({ status: 403, reason: 'insufficientPermissions' })
})

test('토큰이 없거나 틀리거나 한 시간이 지나면 401 이고, 답의 시각은 넣어 준 시계를 따른다', async () => {
  expect(await ask('GET channels', { part: 'id', mine: 'true' })).toMatchObject({
    status: 401,
    reason: 'authError',
  })
  await login()
  const { status, res } = await ask('GET channels', { part: 'id', mine: 'true' })
  expect(status).toBe(200)
  expect(res.headers.get('date')).toBe('Thu, 24 Dec 2026 01:00:00 GMT')
  clock.t += HOUR
  expect((await ask('GET channels', { part: 'id', mine: 'true' })).status).toBe(401)
  await login()
  fake.expireTokens()
  expect((await ask('GET channels', { part: 'id', mine: 'true' })).status).toBe(401)
})

test('part 에 적은 것만 답하고, 없거나 모르는 part, part 에 없는 본문은 400', async () => {
  await login()
  const id = (await insert()).body.id
  expect(Object.keys((await ask('GET liveBroadcasts', { part: 'id', id })).body.items[0])).toEqual([
    'kind',
    'etag',
    'id',
  ])
  expect(await find(id)).toMatchObject({ status: { privacyStatus: 'private' } })
  expect((await ask('GET liveBroadcasts', { id })).reason).toBe('missingRequiredParameter')
  expect((await ask('GET liveBroadcasts', { part: 'id,모름', id })).reason).toBe('unknownPart')
  expect((await ask('POST liveBroadcasts', { part: 'id,snippet' }, plan())).reason).toBe(
    'unexpectedPart',
  )
})

test('목록: 거르개는 하나만, 한 쪽은 5개(최대 50개)이고 다음 쪽 표를 준다', async () => {
  await login()
  const list = (p: Params) => ask('GET liveBroadcasts', { part: 'id,snippet,status', ...p })
  expect((await list({})).reason).toBe('missingRequiredParameter')
  expect((await list({ broadcastStatus: 'completed', mine: 'true' })).reason).toBe(
    'incompatibleParameters',
  )
  expect((await list({ broadcastStatus: 'completed', maxResults: '51' })).status).toBe(400)
  expect((await list({ broadcastStatus: 'completed', pageToken: 'x' })).reason).toBe(
    'invalidPageToken',
  )
  const first = (await list({ broadcastStatus: 'completed' })).body
  expect(first.items).toHaveLength(5)
  const rest = (await list({ broadcastStatus: 'completed', pageToken: first.nextPageToken })).body
  expect(rest.items).toHaveLength(2)
  expect(rest).not.toHaveProperty('nextPageToken')
  const all = (await list({ broadcastStatus: 'completed', maxResults: '50' })).body.items
  const when = (b: any) => Date.parse(b.snippet.actualStartTime)
  // 정렬 차례는 문서에 없으므로, 가장 최근 것이 맨 앞이라고 믿으면 틀리게 해 둔다
  expect(when(all[0])).not.toBe(Math.max(...all.map(when)))
  expect(all.every((b: any) => /Z$/.test(b.snippet.scheduledStartTime))).toBe(true)
  // 재생목록 '2부주일예배'도 첫 쪽(5개)에는 없다
  const lists = async (p: Params = {}) =>
    (await ask('GET playlists', { part: 'id,snippet', mine: 'true', ...p })).body
  const titles = (b: any) => b.items.map((x: any) => x.snippet.title)
  const page = await lists()
  expect(titles(page)).not.toContain('2부주일예배')
  expect(titles(await lists({ pageToken: page.nextPageToken }))).toContain('2부주일예배')
})

test('방송: 만들면 created, 걸면 ready, streamId 없이 걸면 풀리고, 고치고, 지운다(204)', async () => {
  await login()
  const s = await stream()
  expect(s.cdn.ingestionInfo.streamName).toMatch(/^fake(-\w{4}){4}$/)
  const made = await insert({ description: '설명', categoryId: '29' })
  const id = made.body.id
  expect(made.body).toMatchObject({
    snippet: { title: '가상 설교', scheduledStartTime: '2026-12-27T02:30:00Z', categoryId: '29' },
    status: { lifeCycleStatus: 'created', privacyStatus: 'private' },
    contentDetails: { enableAutoStart: true, enableAutoStop: false },
  })
  const bind = (params: Params) => ask('POST liveBroadcasts/bind', { ...PART, ...params })
  expect((await bind({ id, streamId: s.id })).body).toMatchObject({
    status: { lifeCycleStatus: 'ready' },
    contentDetails: { boundStreamId: s.id },
  })
  // 빈 streamId 를 보내면 실제로도 연결이 풀린다. 이음길이 실수로 보내지 않는지 보려고 그대로 흉내 낸다
  expect((await bind({ id, streamId: '' })).body.contentDetails).not.toHaveProperty('boundStreamId')
  expect((await bind({ id, streamId: '없음' })).reason).toBe('liveStreamNotFound')
  expect((await bind({ id: '없음', streamId: s.id })).reason).toBe('liveBroadcastNotFound')
  // 적지 않은 칸은 그대로 남는다. updateClears 면 지워진다(예전 문서의 동작)
  const update = (snippet: object) =>
    ask('PUT liveBroadcasts', { part: 'id,snippet' }, { id, snippet })
  const at = { scheduledStartTime: '2026-12-27T02:30:00Z' }
  expect((await update({ title: '고친 제목', ...at })).body.snippet).toMatchObject({
    title: '고친 제목',
    description: '설명',
  })
  fake.updateClears = true
  expect((await update({ title: '고친 제목', ...at })).body.snippet.description).toBe('')
  expect((await update({ title: '시각 없음' })).reason).toBe('scheduledStartTimeRequired')
  const kids = { id, status: { privacyStatus: 'public', selfDeclaredMadeForKids: false } }
  expect(await ask('PUT liveBroadcasts', { part: 'id,status' }, kids)).toMatchObject({
    status: 403,
    reason: 'selfDeclaredMadeForKidsModificationNotAllowed',
  })
  expect((await find(id)).status.privacyStatus).toBe('private')
  expect(await ask('DELETE liveBroadcasts', { id })).toMatchObject({ status: 204, body: undefined })
  expect(await ask('DELETE liveBroadcasts', { id })).toMatchObject({
    status: 404,
    reason: 'liveBroadcastNotFound',
  })
  expect(fake.writes).toEqual([
    { op: 'liveStreams.insert', id: s.id, by: 'api' },
    { op: 'liveBroadcasts.insert', id, by: 'api' },
    { op: 'liveBroadcasts.bind', id, by: 'api' },
    { op: 'liveBroadcasts.bind', id, by: 'api' },
    { op: 'liveBroadcasts.update', id, by: 'api' },
    { op: 'liveBroadcasts.update', id, by: 'api' },
    { op: 'liveBroadcasts.delete', id, by: 'api' },
  ])
})

test('잘못된 값은 문서에 적힌 이유로 거절하고 아무것도 만들지 않는다', async () => {
  await login()
  const bad: [object, object, string][] = [
    [{ title: undefined }, {}, 'titleRequired'],
    [{ title: '가'.repeat(101) }, {}, 'invalidTitle'],
    [{ title: '<제목>' }, {}, 'invalidTitle'],
    [{ description: '가'.repeat(5001) }, {}, 'invalidDescription'],
    [{ description: '1 < 2' }, {}, 'invalidDescription'],
    [{ categoryId: '찬양' }, {}, 'invalidCategoryId'],
    [{ scheduledStartTime: undefined }, {}, 'scheduledStartTimeRequired'],
    [{ scheduledStartTime: '2026-12-24T00:59:00Z' }, {}, 'invalidScheduledStartTime'],
    [{ scheduledStartTime: '2026-12-27T11:30:00' }, {}, 'invalidScheduledStartTime'],
    [{ scheduledStartTime: '2030-12-27T11:30:00Z' }, {}, 'invalidScheduledStartTime'],
    [{}, { privacyStatus: undefined }, 'privacyStatusRequired'],
    [{}, { privacyStatus: '비공개' }, 'invalidPrivacyStatus'],
  ]
  for (const [snippet, status, reason] of bad)
    expect(await insert(snippet, status), reason).toMatchObject({ status: 400, reason })
  const cdn = { ...STREAM.cdn, frameRate: '30fps' }
  expect(
    (await ask('POST liveStreams', { part: 'snippet,cdn,contentDetails' }, { ...STREAM, cdn }))
      .reason,
  ).toBe('invalidFrameRate')
  expect(fake.writes).toEqual([])
})

test('송출 중인 방송은 지우거나 걸 수 없지만, 끝난 방송은 사람이 만든 것이라도 지워진다', async () => {
  await login()
  const s = await stream()
  const id = (await insert()).body.id
  fake.studio.turn(id, 'live')
  expect(
    (await ask('GET liveBroadcasts', { ...PART, broadcastStatus: 'active' })).body.items,
  ).toEqual([expect.objectContaining({ id })])
  expect((await ask('DELETE liveBroadcasts', { id })).reason).toBe(
    'liveBroadcastDeletionNotAllowed',
  )
  expect((await ask('POST liveBroadcasts/bind', { ...PART, id, streamId: s.id })).reason).toBe(
    'liveBroadcastBindingNotAllowed',
  )
  // 유튜브는 막아 주지 않는다. 사람이 만든 방송을 지키는 것은 이음길의 몫이다
  const old = [...fake.broadcasts.values()].find((b) => b.status.lifeCycleStatus === 'complete')!
  expect((await ask('DELETE liveBroadcasts', { id: old.id })).status).toBe(204)
  expect(fake.writes.at(-1)).toEqual({ op: 'liveBroadcasts.delete', id: old.id, by: 'person' })
})

test('재생목록: 넣은 영상을 찾을 수 있고, 두 번 넣으면 두 개가 된다', async () => {
  await login()
  const id = (await insert()).body.id
  const list = [...fake.playlists.values()].find((p) => p.snippet.title === '2부주일예배')!.id
  const items = async () =>
    (await ask('GET playlistItems', { part: 'id,snippet', playlistId: list, videoId: id })).body
      .items
  const put = (playlistId: string, videoId: string) =>
    ask(
      'POST playlistItems',
      { part: 'snippet' },
      { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } },
    )
  expect(await items()).toEqual([])
  expect((await put(list, id)).status).toBe(200)
  expect(await items()).toMatchObject([{ snippet: { resourceId: { videoId: id } } }])
  await put(list, id)
  expect(await items()).toHaveLength(2)
  expect((await put('없음', id)).reason).toBe('playlistNotFound')
  expect((await put(list, '없음')).reason).toBe('videoNotFound')
  const category = await ask('GET videos', { part: 'snippet', id: `${id},없음` })
  // categoryId 를 적지 않고 만들면 유튜브가 엔터테인먼트(24)로 정한다. 없는 영상은 빼고 답한다
  expect(category.body.items).toMatchObject([{ id, snippet: { categoryId: '24' } }])
})

test('썸네일: jpg·png 만, 2 MB 까지만 받는다', async () => {
  await login()
  const id = (await insert()).body.id
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100)])
  const put = async (body: Buffer, type = 'image/jpeg', videoId = id) => {
    const q = new URLSearchParams({ videoId, uploadType: 'media' })
    const res = await fetch(`${fake.url}/upload/youtube/v3/thumbnails/set?${q}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': type },
      body: new Uint8Array(body),
    })
    const json = await res.json()
    return json.error?.errors[0].reason ?? json.kind
  }
  expect(await put(jpg)).toBe('youtube#thumbnailSetResponse')
  expect(fake.thumbnails.get(id)).toBe(jpg.length)
  expect(await put(Buffer.alloc(0))).toBe('mediaBodyRequired')
  expect(await put(Buffer.from('그림이 아님'))).toBe('invalidImage')
  expect(await put(Buffer.concat([jpg, Buffer.alloc(2 << 20)]))).toBe('uploadTooLarge')
  expect(await put(jpg, 'image/jpeg', '없음')).toBe('videoNotFound')
})

test('상황: 로그인 풀림·권한 없음·라이브 안 켬·사용량 다 씀', async () => {
  const { refresh_token } = await login()
  const read = () => ask('GET playlists', { part: 'id', mine: 'true' })
  fake.scenario = 'logged-out'
  expect((await read()).status).toBe(401)
  expect((await tokens({ grant_type: 'refresh_token', refresh_token })).body.error).toBe(
    'invalid_grant',
  )
  fake.scenario = 'forbidden'
  expect((await read()).status).toBe(200)
  expect((await insert()).reason).toBe('insufficientLivePermissions')
  fake.scenario = 'no-live'
  expect((await insert()).reason).toBe('liveStreamingNotEnabled')
  expect((await stream()).error.errors[0].reason).toBe('liveStreamingNotEnabled')
  fake.scenario = 'quota'
  expect(await read()).toMatchObject({ status: 403, reason: 'quotaExceeded' })
  fake.scenario = 'normal'
  expect((await insert()).status).toBe(200)
  expect(fake.writes).toHaveLength(1)
})

test('상황 conflict: 이음길이 만든 스트림에 사람이 만든 예정 방송이 걸리고, 새 스트림에는 걸리지 않는다', async () => {
  await login()
  const bound = (id: string) =>
    [...fake.broadcasts.values()].filter((b) => b.contentDetails.boundStreamId === id)
  fake.scenario = 'conflict'
  const first = (await stream()).id
  expect(bound(first)).toMatchObject([{ by: 'person', status: { lifeCycleStatus: 'ready' } }])
  expect(bound((await stream()).id)).toEqual([])
  fake.scenario = 'normal'
  expect(bound(first)).toEqual([])
})

test('다음 요청 하나를 실패시킨다: 안 하고 오류, 하고 나서 끊김, 정한 이유로 거절', async () => {
  await login()
  const count = () => fake.writes.length
  fake.failNext('liveBroadcasts.insert', 'error')
  expect(await insert()).toMatchObject({ status: 503, reason: 'backendError' })
  expect(count()).toBe(0)
  fake.failNext('liveBroadcasts.insert', { status: 403, reason: 'userBroadcastsExceedLimit' })
  expect((await insert()).reason).toBe('userBroadcastsExceedLimit')
  expect(count()).toBe(0)
  fake.failNext('liveBroadcasts.insert', 'drop')
  await expect(insert()).rejects.toThrow('fetch failed')
  expect(count()).toBe(1)
  expect((await insert()).status).toBe(200)
  fake.failNext('token', 'error')
  expect((await tokens({ grant_type: 'refresh_token' })).status).toBe(503)
})

test('느린 상황에서는 일은 바로 되고 답만 늦는다', async () => {
  await login()
  fake.scenario = 'slow'
  fake.slowMs = 60
  const start = performance.now()
  const waiting = insert()
  await expect.poll(() => fake.writes.length).toBe(1)
  await waiting
  expect(performance.now() - start).toBeGreaterThan(50)
})

test('스튜디오에서 사람이 한 것은 쓰기 기록에 남지 않는다', async () => {
  await login()
  const before = people()
  const id = fake.studio.add({ title: '사람이 만든 방송' })
  expect((await find(id)).status.lifeCycleStatus).toBe('created')
  fake.studio.describe(id, '사람이 적은 설명')
  expect((await find(id)).snippet.description).toBe('사람이 적은 설명')
  fake.studio.remove(id)
  expect(people()).toBe(before)
  expect(fake.writes).toEqual([])
  const names: Op[] = ['token', 'liveBroadcasts.list', 'liveBroadcasts.list']
  expect(fake.requests).toEqual(names)
})
