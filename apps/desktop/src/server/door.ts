// 휴대폰·태블릿용 문. 켰을 때만 열리고, 교회 안쪽(사설 IPv4) 주소에서 온 것만 받는다.
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocketServer, type WebSocket } from 'ws'
import { isLan } from './access.ts'

/** 느린 Wi-Fi 로 큰 그림을 받는 동안에는 답이 늦게 온다. 화면이 스스로 끊긴 것을 아는 시간(12초)보다 길게 둔다 */
const PING_MS = 15_000
const SCREENS_MAX = 40
/** 연습 모드를 바꾸면 방금 닫은 포트를 바로 다시 연다 */
const LISTEN_TRIES = 20
const LISTEN_WAIT_MS = 100

/** 이 PC 의 주소들. 가상 어댑터는 휴대폰에서 닿지 않는 일이 많아 뒤로 보낸다 */
function lanAddresses(): string[] {
  const virtual = (name: string) => /vethernet|virtual|vmware|wsl|hyper-v|tailscale|vpn/i.test(name)
  return (
    Object.entries(networkInterfaces())
      .toSorted(([a], [b]) => Number(virtual(a)) - Number(virtual(b)))
      .flatMap(([, list]) => list ?? [])
      // 169.254 는 공유기에서 주소를 받지 못한 랜카드가 스스로 붙인 것이라 휴대폰에서 열리지 않는다
      .filter((a) => !a.internal && isLan(a.address) && !a.address.startsWith('169.254.'))
      .map((a) => a.address)
  )
}

/** 이름으로 된 주소는 다른 웹사이트가 꾸밀 수 있고, 바깥 주소는 공유기가 인터넷에 열어 준 것이라 받지 않는다 */
const inside = (req: IncomingMessage) =>
  isLan(req.socket.remoteAddress) && isLan((req.headers.host ?? '').split(':')[0])

type Options = {
  /** 0.0.0.0 이면 교회 안쪽에 열고, 시험할 때는 127.0.0.1 */
  host: string
  port: number
  /** 화면 파일을 내준다. socket 은 화면이 붙을 WebSocket 주소 */
  page: (req: IncomingMessage, res: ServerResponse, socket: string) => void
  join: (ws: WebSocket, ip: string) => void
}

export function createDoor(o: Options) {
  let now: { port: number; close: () => void } | undefined
  let problem = ''
  let closed = false
  let turning: Promise<void> = Promise.resolve()

  async function listen() {
    for (let n = 1; ; n++) {
      const http = createServer((req, res) =>
        inside(req) ? o.page(req, res, `ws://${req.headers.host}`) : req.socket.destroy(),
      )
      try {
        http.listen(o.port, o.host)
        await once(http, 'listening')
        return http
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE')
          throw new Error(`휴대폰용 문을 열지 못했습니다. ${(e as Error).message}`)
        if (n >= LISTEN_TRIES || closed)
          throw new Error(`다른 프로그램이 ${o.port}번 포트를 쓰고 있어 열지 못했습니다.`)
        await sleep(LISTEN_WAIT_MS)
      }
    }
  }
  async function open() {
    const http = await listen()
    const wss = new WebSocketServer({
      server: http,
      maxPayload: 1 << 20,
      verifyClient: ({ origin, req }: { origin?: string; req: IncomingMessage }) =>
        inside(req) && origin === `http://${req.headers.host}` && wss.clients.size < SCREENS_MAX,
    })
    // Wi-Fi 가 끊긴 기기는 닫힘 신호를 못 보내므로 직접 확인한다
    const silent = new Set<WebSocket>()
    const ping = setInterval(() => {
      for (const ws of wss.clients) {
        if (silent.has(ws)) ws.terminate()
        else {
          silent.add(ws)
          ws.ping()
        }
      }
    }, PING_MS)
    wss.on('connection', (ws, req) => {
      // 큰 그림을 올리는 동안에는 핑의 답이 그 뒤로 밀리므로, 무엇이든 오면 이어진 것으로 본다
      req.socket.on('data', () => silent.delete(ws))
      ws.on('close', () => silent.delete(ws))
      o.join(ws, req.socket.remoteAddress!)
    })
    // 듣는 곳이 없으면 휴대폰용 문 하나의 문제로 이음길 전체에 오류 창이 뜬다
    wss.on('error', (e) => {
      shut()
      problem = `휴대폰용 문이 닫혔습니다. 다시 켜 주세요. ${e.message}`
    })
    now = {
      port: (http.address() as { port: number }).port,
      close() {
        clearInterval(ping)
        for (const ws of wss.clients) ws.terminate()
        wss.close()
        http.close()
        http.closeAllConnections()
      },
    }
  }
  function shut() {
    now?.close()
    now = undefined
  }

  return {
    /** 켜기와 끄기가 겹쳐도 차례대로 한다 */
    turn(on: boolean): Promise<void> {
      turning = turning
        .catch(() => {})
        .then(async () => {
          problem = ''
          if (closed || on === !!now) return
          if (!on) return shut()
          try {
            await open()
          } catch (e) {
            problem = (e as Error).message
            throw e
          }
          if (closed) shut()
        })
      return turning
    },
    state: () => ({
      on: !!now,
      urls: now
        ? (o.host === '0.0.0.0' ? lanAddresses() : [o.host]).map(
            (ip) => `http://${ip}:${now!.port}`,
          )
        : [],
      problem,
    }),
    close() {
      closed = true
      shut()
    },
  }
}
