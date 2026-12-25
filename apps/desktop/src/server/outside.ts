// 교회 밖에서 보는 문. 원격 지원과 같은 임시 주소로 열고, 켜 둔 동안 끊기면 새 주소로 다시 연다.
// 링크에 든 열쇠를 아는 사람만 PIN 을 넣어 볼 수 있다. 무엇을 보이는지는 server.ts 가 정한다.
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { scrub, type Log } from '../log.ts'
import { supportKey, type OpenTunnel } from './support.ts'

/** 링크에서 열쇠 앞에 붙는 글. 원격 지원의 링크와 가른다(화면의 store.ts 와 같게) */
const MARK = 'out.'
const SCREENS_MAX = 40
/** 들어와서 부르는 것은 이름과 PIN 뿐이라 짧다 */
const BODY_MAX = 8192
/** 안 열리거나 끊긴 뒤 다시 열기까지. 되풀이되면 텔레그램에 새 주소가 쏟아지지 않게 늘린다 */
const WAITS = [10_000, 60_000, 300_000]
/** 이만큼 잘 열려 있었으면 다음에 끊겨도 처음 간격부터 */
const GOOD_MS = 600_000
/** 터널 프로그램은 살아 있는데 주소만 죽는 일이 있어 가끔 밖에서 열어 본다 */
const LOOK_MS = 300_000
const LOOK_WAIT_MS = 10_000

type Options = {
  openTunnel: OpenTunnel
  log: Log
  /** 화면 파일을 내준다. socket 은 화면이 붙을 WebSocket 주소 */
  page: (req: IncomingMessage, res: ServerResponse, socket: string) => void
  /** ok: 링크의 열쇠가 맞는지 */
  join: (ws: WebSocket, ok: (key: unknown) => boolean) => void
  /** 새 주소로 열렸다 */
  opened: (link: string) => void
  /** 시험용 */
  waits?: number[]
}

export function createOutside({ openTunnel, log, page, join, opened, waits = WAITS }: Options) {
  let on = false
  let link = ''
  let problem = ''
  /** 지금 여는 중이거나 열린 문을 닫는다 */
  let shut = () => {}
  let timer: NodeJS.Timeout | undefined
  let fails = 0

  function again(why: string) {
    shut()
    log.add('outside-fail', { error: scrub(why) })
    problem = '교회 밖 주소가 끊겨 다시 여는 중입니다. 인터넷 연결을 확인해 주세요.'
    timer = setTimeout(() => void open(), waits[Math.min(fails++, waits.length - 1)])
  }

  async function open() {
    const key = supportKey()
    let url = ''
    let gone = false
    let close = () => {}
    let looking: NodeJS.Timeout | undefined
    const http = createServer((req, res) => page(req, res, url.replace('http', 'ws')))
    const wss = new WebSocketServer({
      server: http,
      maxPayload: BODY_MAX,
      verifyClient: ({ origin }: { origin?: string }) =>
        !!url && origin === url && wss.clients.size < SCREENS_MAX,
    })
    wss.on('connection', (ws) => join(ws, key.ok))
    // 듣는 곳이 없으면 이 문 하나의 문제로 이음길 전체에 오류 창이 뜬다. 아래의 once 가 받아 다시 연다
    wss.on('error', () => {})
    shut = () => {
      gone = true
      link = ''
      shut = () => {}
      clearInterval(looking)
      close()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      http.close()
      http.closeAllConnections()
    }
    const lost = (why: string) => {
      if (!gone) again(why)
    }
    try {
      http.listen(0, '127.0.0.1')
      await once(http, 'listening')
      const { port } = http.address() as { port: number }
      const tunnel = await openTunnel(port, () => lost('인터넷 연결이 끊김'))
      // 여는 사이에 껐으면 바로 닫는다
      if (gone) return tunnel.close()
      close = tunnel.close
      url = tunnel.url
    } catch (e) {
      return lost((e as Error).message)
    }
    problem = ''
    link = `${url}/#${MARK}${key.text}`
    const from = performance.now()
    let seen = false
    let missed = 0
    looking = setInterval(async () => {
      if (performance.now() - from > GOOD_MS) fails = 0
      const ok = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(LOOK_WAIT_MS) })
        .then((r) => r.ok)
        .catch(() => false)
      missed = ok ? 0 : missed + 1
      seen ||= ok
      // 교회 인터넷이 이 주소를 막아 처음부터 안 보이는 것이면 밖에서는 열릴 수 있어 그대로 둔다
      if (seen && missed > 1) lost('밖에서 열리지 않음')
    }, LOOK_MS)
    log.add('outside', { on: true })
    opened(link)
  }

  function close() {
    on = false
    clearTimeout(timer)
    shut()
    problem = ''
  }
  return {
    /** 열리기를 기다리지 않는다. 안 되면 까닭이 state 에 보이고 저절로 다시 한다 */
    turn(next: boolean) {
      if (next === on) return
      if (!next) return close()
      on = true
      fails = 0
      void open()
    },
    state: () => ({ on, url: link, problem }),
    close,
  }
}
