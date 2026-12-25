// 원격 지원: 교회에서 요청한 동안만 인터넷 쪽에 여는 문. 지원 쪽은 보기, 글, 제안만 하고 실행은 현장에서 누른 사람이 한다.
import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type RequestListener, type ServerResponse } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  PC_NAME,
  SUPPORT_NAME,
  type Me,
  type Confirmed,
  type SupportItem,
  type SupportState,
} from '../../../../packages/shared/api.ts'
import type { ActionResult, Params } from '../../../../packages/shared/module.ts'
import { asks, CHANGED, type Hub } from '../hub/hub.ts'
import { scrub, type Log } from '../log.ts'

const OPEN_MS = 45_000
const SAID_MAX = 8000
const SUPPORT_MS = 3_600_000
/** 답하지 않은 제안은 이만큼 지나면 닫는다 */
const SUGGEST_MS = 600_000
const TRIES = 3
const RETRY_MS = 1000
const BODY_MAX = 64 * 1024
/** 링크가 새어 나가도 방송실 PC 가 바빠지지 않게 막는 1분 한도. 지원 화면 하나가 130번쯤 부른다 */
const ASKS_MAX = 1200
const SCREENS_MAX = 10
const OPEN_MAX = 5
const ITEMS_MAX = 50
const TEXT_MAX = 1000
/** 끝났다는 신호가 개발자 화면에 닿은 뒤에 터널을 닫는다 */
const GOODBYE_MS = 500
export const ENDED = 4001

export type Tunnel = { url: string; close: () => void }
/** 이 PC 의 포트를 인터넷 주소로 잇는다. 이은 뒤에 끊기면 onLost */
export type OpenTunnel = (port: number, onLost: () => void) => Promise<Tunnel>

/** 설치 파일에 같이 넣은 cloudflared 로 여는 터널. 계정이 없어도 되고 닫으면 주소가 사라진다 */
export const tunnelWith =
  (exe: string): OpenTunnel =>
  (port, onLost) =>
    new Promise((done, fail) => {
      const child = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let said = ''
      let url = ''
      let open = false
      const kill = () => void child.kill()
      // 여는 도중에 이음길을 꺼도 혼자 남지 않게 한다
      process.once('exit', kill)
      child.once('close', () => process.off('exit', kill))
      const stop = (why: string) => {
        clearTimeout(timer)
        kill()
        if (open) return onLost()
        fail(
          new Error(
            `원격 지원을 열지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. (${why})`,
          ),
        )
      }
      const timer = setTimeout(() => stop(`시간 초과 ${said.slice(-200)}`), OPEN_MS)
      child.on('error', (e) => {
        // 띄우지 못했으면 close 가 오지 않는다
        if (!child.pid) process.off('exit', kill)
        stop(e.message)
      })
      child.on('exit', (code) => stop(`종료 ${code} ${said.slice(-200)}`))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (text: string) => {
        if (open) return
        said = (said + text).slice(-SAID_MAX)
        // api. 는 주소를 받아 오는 곳이다
        url ||= said.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? ''
        if (!url || !said.includes('Registered tunnel connection')) return
        open = true
        clearTimeout(timer)
        done({
          url,
          close() {
            child.removeAllListeners('exit')
            kill()
          },
        })
      })
    })
/** 가상 장비로 시험할 때 쓰는, 인터넷에 열지 않는 터널 */
export const localTunnel: OpenTunnel = async (port) => ({
  url: `http://127.0.0.1:${port}`,
  close() {},
})

const digest = (text: unknown) => createHash('sha256').update(String(text)).digest()
/** 링크에 넣는 열쇠. 짐작해서 맞힐 수 없는 길이다 */
export function supportKey() {
  const text = randomBytes(32).toString('base64url')
  return { text, ok: (given: unknown) => timingSafeEqual(digest(given), digest(text)) }
}

/** 가린 자리에 보일 글 */
const HIDDEN = '○○'
/** 프로그램이 쓰는 말이라 가리지 않는 칸 */
const CODES = new Set(['id', 'module', 'action', 'state', 'kind', 't', 'key', 'level'])
const PROGRAMS = new Set(['', PC_NAME, SUPPORT_NAME, '이음길'])
/** 지원 쪽으로 나가는 모든 것이 지난다. names 가 없으면(이름도 보내기로 함) 비밀에 가까운 것만 지운다 */
export function mask<T>(value: T, names?: string[]): T {
  // 숫자뿐이거나 한 글자인 이름을 지우면 글 속의 값까지 사라진다
  const known = [...new Set((names ?? []).map((n) => n.trim()))]
    .filter((n) => n.length > 1 && !/^\d+$/.test(n))
    .toSorted((a, b) => b.length - a.length)
  const clean = (raw: string) => {
    // 스트림 키의 끝자리와 Windows 계정 이름(파일 위치에 들어 있다)은 고른 때에도 보내지 않는다
    let text = raw
      .replace(/\(끝 [^)]*\)/g, '')
      .replace(/([\\/]Users[\\/]+)[^\\/"]+/gi, (_, head: string) => `${head}${HIDDEN}`)
    if (!names) return text
    text = known.reduce((t, n) => t.replaceAll(n, HIDDEN), text)
    // 「」 안에는 방송 제목과 채널 이름이 들어간다. 제목 속에 「」가 있을 수 있어 안쪽부터 지운다
    for (let was = ''; was !== text;) {
      was = text
      text = text.replace(/「[^「」]*」/g, HIDDEN)
    }
    return text
  }
  const walk = (v: unknown, key = '', inOptions = false): unknown => {
    if (typeof v === 'string') {
      if (names && key === 'sermon') return v && HIDDEN
      // 고를 수 있는 것의 글(빛길 씬 이름)에는 사람 이름이 있을 수 있다
      if (names && inOptions && key === 'label') return HIDDEN
      if (names && key === 'who') return PROGRAMS.has(v) ? v : '교회'
      return CODES.has(key) ? v : clean(v)
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key, key === 'options'))
    if (!v || typeof v !== 'object') return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, inOptions)]))
  }
  return walk(value) as T
}

/** 지원 링크로 붙은 화면 하나 */
export type Guest = {
  me: Me
  /** 열쇠가 맞는지 */
  ok: (key: unknown) => boolean
  /** 아직 지원 중이고 너무 많이 부르지 않았는지. 아니면 던진다 */
  check: () => void
  hide: <T>(value: T) => T
}

type Session = {
  key: ReturnType<typeof supportKey>
  names: boolean
  problem: string
  until: number
  failed: number
  items: SupportItem[]
  tunnel?: Tunnel
  /** 터널과 아직 붙어 있는 화면을 끊는다 */
  cut: () => void
  /** 이번 1분에 부른 수 */
  asks: { from: number; n: number }
  end: () => void
}

type Options = {
  openTunnel?: OpenTunnel
  hub: Hub
  log: Log
  /** 화면 파일을 내주는 일 */
  page: RequestListener
  join: (ws: WebSocket, guest: Guest) => void
  watching: () => number
  /** 교회나 사람이 드러나는 말 */
  names: () => string[]
  /** 처음 훑을 때 볼 것 */
  report: () => Record<string, unknown>
  /** 기록에 한 줄 남긴다 */
  note: (who: string, text: string) => void
  /** 바뀐 상태를 모든 화면에 보낸다 */
  tell: () => void
}

const TOOLS = [
  { tool: 'say', input: { text: '교회 화면에 보일 글' } },
  {
    tool: 'suggest',
    input: {
      module: 'broadcast',
      action: 'modules 의 actions 에 있는 id',
      params: '그 동작의 params 에 넣을 값. 없으면 뺀다',
      reason: '왜 눌러야 하는지. 현장 화면에 그대로 보인다',
    },
  },
]

export type Support = ReturnType<typeof createSupport>

export function createSupport(o: Options) {
  const { hub, log, note, tell } = o
  let now: Session | undefined
  let lastId = 0

  const hide = <T>(s: Session, value: T) => mask(value, s.names ? undefined : o.names())
  function check(s: Session) {
    if (now !== s) throw new Error('원격 지원이 끝났습니다.')
    if (Date.now() - s.asks.from > 60_000) s.asks = { from: Date.now(), n: 0 }
    if (++s.asks.n > ASKS_MAX) throw new Error('너무 자주 불렀습니다. 1분 뒤에 다시 해 주세요.')
  }

  async function start(problem: string, names: boolean, who: string) {
    if (!o.openTunnel) throw new Error('여기서는 원격 지원을 쓸 수 없습니다.')
    if (now) throw new Error('이미 원격 지원 중입니다.')
    const s: Session = {
      key: supportKey(),
      names,
      problem: problem.trim().slice(0, 300),
      until: Date.now() + SUPPORT_MS,
      failed: 0,
      items: [],
      asks: { from: 0, n: 0 },
      end() {
        clearTimeout(timer)
        for (const ws of wss.clients) ws.close(ENDED, 'support ended')
        wss.close()
        http.close()
        http.closeAllConnections()
      },
      cut() {
        for (const ws of wss.clients) ws.terminate()
        s.tunnel?.close()
      },
    }
    const http = createServer((req, res) =>
      req.url === '/support' ? void talk(s, req, res) : o.page(req, res),
    )
    const wss = new WebSocketServer({
      server: http,
      maxPayload: BODY_MAX,
      verifyClient: ({ origin }: { origin?: string }) =>
        !!origin && origin === s.tunnel?.url && wss.clients.size < SCREENS_MAX,
    })
    const timer = setTimeout(() => stop('1시간이 지남'), SUPPORT_MS)
    now = s
    wss.on('connection', (ws) =>
      o.join(ws, {
        me: { name: SUPPORT_NAME, role: 'viewer', local: false, support: { names } },
        ok: (key) => now === s && s.key.ok(key),
        check: () => check(s),
        hide: (value) => hide(s, value),
      }),
    )
    tell()
    try {
      http.listen(0, '127.0.0.1')
      await once(http, 'listening')
      const { port } = http.address() as { port: number }
      while (!s.tunnel)
        try {
          const tunnel = await o.openTunnel(port, () => {
            if (now === s) stop('인터넷 연결이 끊김')
          })
          // 여는 사이에 끝냈으면 바로 닫는다
          if (now !== s) return tunnel.close()
          s.tunnel = tunnel
        } catch (e) {
          if (now !== s) return
          log.add('support-fail', { error: scrub((e as Error).message) })
          if (++s.failed >= TRIES) throw e
          tell()
          await sleep(RETRY_MS)
          if (now !== s) return
        }
    } catch (e) {
      if (now === s) {
        stop('열지 못함')
        note('이음길', `원격 지원을 열지 못했습니다(${scrub((e as Error).message)})`)
      }
      throw e
    }
    log.add('support', { on: true, names })
    note(who, `원격 지원을 시작했습니다${names ? '(이름과 그림도 보냄)' : ''}`)
    tell()
  }

  /** soon: 이음길을 끄는 중이라 기다리지 않는다 */
  function stop(why: string, soon = false, who = '이음길') {
    if (!now) return
    const s = now
    now = undefined
    s.end()
    if (soon) s.cut()
    else setTimeout(s.cut, GOODBYE_MS)
    log.add('support', { on: false, why })
    if (soon) return
    if (s.tunnel) note(who, `원격 지원이 끝났습니다(${why})`)
    tell()
  }

  function add(s: Session, item: Omit<SupportItem, 'id' | 'at'>) {
    s.items = [...s.items, { id: ++lastId, at: Date.now(), ...item }].slice(-ITEMS_MAX)
    tell()
  }
  const line = (raw: unknown, what: string) => {
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (!text || text.length > TEXT_MAX)
      throw new Error(`${what}을(를) 1~${TEXT_MAX}자로 적어 주세요.`)
    return text
  }
  function session() {
    if (!now) throw new Error('원격 지원이 끝났습니다.')
    return now
  }
  function say(raw: unknown) {
    const text = line(raw, '글')
    add(session(), { text })
    note(SUPPORT_NAME, text)
  }
  function suggest(module: string, action: string, given: Params, raw: unknown) {
    const s = session()
    const reason = line(raw, '이유')
    const a = hub
      .views()
      .find((m) => m.info.id === module)
      ?.status.actions.find((x) => x.id === action)
    if (!a) throw new Error('없는 동작입니다.')
    if (a.blocked) throw new Error(`지금은 할 수 없는 동작입니다: ${a.blocked}`)
    const waiting = s.items.flatMap((i) => (i.suggestion?.state === 'open' ? i.suggestion : []))
    if (waiting.some((w) => w.module === module && w.action === action))
      throw new Error('같은 제안이 아직 답을 기다리고 있습니다.')
    if (waiting.length >= OPEN_MAX) throw new Error('답을 기다리는 제안이 너무 많습니다.')
    // 카드에 보이지 않는 값이 함께 실행되지 않게, 동작에 있는 칸만 받는다
    const values = (a.params ?? []).map((p) => {
      const value = given[p.id]?.trim()
      // 비워 보내면 지금 있는 값이 지워지므로 그것도 카드에 보인다
      if (!value && p.optional) return { id: p.id, label: p.label, value: '', shown: '(비움)' }
      const label = p.options?.find((c) => c.value === value)?.label
      // 고르기의 이름은 목록에서처럼 가려지게 「」 안에 적는다
      const shown = p.type === 'choice' ? label && `「${label}」` : value
      if (!value || !shown) throw new Error(`${p.label}을(를) 넣어 주세요.`)
      // 가려진 제목이 칸에 든 채로 제안해, 유튜브 제목이 「○○」로 바뀌는 일을 막는다
      if (value.includes(HIDDEN))
        throw new Error(`${p.label}이(가) 가려져 있습니다. 진짜 값을 적어 주세요.`)
      return { id: p.id, label: p.label, value, shown }
    })
    add(s, {
      text: reason,
      suggestion: {
        ...{ module, action, label: a.label },
        params: Object.fromEntries(values.map((v) => [v.id, v.value])),
        values: values.map((v) => ({ label: v.label, value: v.shown })),
        state: 'open',
        result: '',
      },
    })
    note(SUPPORT_NAME, `[${a.label}] 제안: ${reason}`)
  }

  async function answer(
    me: Me,
    id: number,
    yes: boolean,
    confirmed: Confirmed,
  ): Promise<ActionResult> {
    expire()
    const g = session().items.find((i) => i.id === id)?.suggestion
    if (g?.state !== 'open') throw new Error('이미 답했거나 시간이 지난 제안입니다.')
    if (!yes) {
      g.state = 'refused'
      note(me.name, `원격 지원의 [${g.label}] 제안을 거절했습니다`)
      tell()
      return { ok: true, text: '제안을 거절했습니다.' }
    }
    // 화면의 버튼과 똑같이, 묻는 글이 있는 동작은 한 번 더 묻는다. 제안한 뒤에 글이 달라졌을 수 있어 지금 것을 읽는다
    const found = hub
      .views()
      .find((m) => m.info.id === g.module)
      ?.status.actions.find((a) => a.id === g.action)
    const ask = found?.confirm
    if (asks(ask, confirmed)) return { ok: false, need: 'confirm', text: ask }
    if (typeof confirmed === 'string' && !ask && !found?.blocked)
      return { ok: false, need: 'no', text: CHANGED }
    g.state = 'running'
    tell()
    const by = { name: me.name, role: me.role, how: 'ask' as const }
    const r = await hub.run(g.module, g.action, g.params, by, true)
    g.state = r.ok ? 'done' : 'failed'
    g.result = r.text
    tell()
    return r
  }

  /** 오래된 제안을 닫는다. 서버가 자주 부른다 */
  function expire() {
    const old = now?.items.flatMap((i) =>
      i.suggestion?.state === 'open' && Date.now() - i.at > SUGGEST_MS ? i.suggestion : [],
    )
    if (!old?.length) return
    for (const g of old) g.state = 'closed'
    tell()
  }

  /** 브라우저 없이 읽는 문(docs/SUPPORT.md). GET 은 한 번에 훑어보기, POST 는 글이나 제안 하나 */
  async function talk(s: Session, req: IncomingMessage, res: ServerResponse) {
    const reply = (code: number, body: unknown) =>
      void res
        .writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(body, null, 1))
    if (now !== s || !s.key.ok(req.headers.authorization?.replace(/^Bearer /, '')))
      return reply(401, { error: '열쇠가 맞지 않거나 지원이 끝났습니다.' })
    try {
      check(s)
      if (req.method !== 'POST') {
        const { problem, until, items } = s
        const report = { problem, until, ...o.report(), items }
        return reply(200, { ...hide(s, report), tools: TOOLS })
      }
      const parts: Buffer[] = []
      let size = 0
      for await (const part of req) {
        parts.push(part)
        if ((size += part.length) > BODY_MAX) return reply(413, { error: '너무 깁니다.' })
      }
      // 글을 받는 사이에 끝났을 수 있다
      if (now !== s) return reply(401, { error: '지원이 끝났습니다.' })
      const { tool, input } = JSON.parse(Buffer.concat(parts).toString('utf8')) ?? {}
      if (tool === 'say') say(input?.text)
      else if (tool === 'suggest')
        suggest(
          String(input?.module),
          String(input?.action),
          cleanParams(input?.params),
          input?.reason,
        )
      else throw new Error('없는 도구입니다.')
      reply(200, { result: '교회 화면에 보냈습니다. 답은 훑어보기의 items 에서 봅니다.' })
    } catch (e) {
      reply(400, { error: hide(s, (e as Error).message) })
    }
  }

  return {
    start,
    stop,
    say,
    suggest,
    answer,
    expire,
    state: (me: Me): SupportState | null =>
      now
        ? {
            stage: now.tunnel ? 'on' : now.failed ? 'retrying' : 'starting',
            // 요청할 수 있는 사람에게만 링크를 준다. 지원 쪽도 여기로 상태를 받는다
            url:
              now.tunnel && !me.support && (me.local || me.role === 'admin')
                ? `${now.tunnel.url}/#${now.key.text}`
                : '',
            until: now.until,
            watching: o.watching(),
            problem: now.problem,
            items: now.items,
          }
        : null,
  }
}

/** 밖에서 온 값은 글자만 남긴다 */
export const cleanParams = (raw: unknown): Params =>
  Object.fromEntries(
    Object.entries(raw && typeof raw === 'object' ? raw : {})
      .slice(0, 20)
      .map(([k, v]) => [k, String(v ?? '').slice(0, 500)]),
  )
