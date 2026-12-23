// 가상 ProPresenter: 이음길이 쓰는 읽기 요청 세 가지에만 답한다(공식 규격 openapi.propresenter.com, 2026-12-23 확인).
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'

export type FakeProPresenter = {
  port: number
  /** 받은 요청. 읽기만 했는지 시험에서 본다 */
  requests: string[]
  /** 슬라이드 레이어가 켜져 있는지와 그 글 */
  slide: boolean
  text: string
  /** true 면 요청을 받고도 답하지 않는다 */
  hang: boolean
  /** true 면 자막이 저절로 켜졌다 꺼진다(연습 모드) */
  wander: boolean
  kill: () => Promise<void>
  restart: () => Promise<void>
  close: () => Promise<void>
}

const WANDER_MS = 20_000

/** port 0 이면 빈 포트를 쓴다 */
export async function startFakeProPresenter({ port = 0 } = {}): Promise<FakeProPresenter> {
  let http: Server | undefined
  const shown = () => (fake.wander ? Math.floor(Date.now() / WANDER_MS) % 2 === 0 : fake.slide)
  const answers: Record<string, () => object> = {
    '/version': () => ({
      name: '가상 자막 PC',
      platform: 'mac',
      os_version: '26.0',
      host_description: 'ProPresenter 21.2',
      api_version: 'v1',
    }),
    '/v1/status/layers': () => ({
      video_input: false,
      media: false,
      slide: shown(),
      announcements: false,
      props: false,
      messages: false,
      audio: false,
    }),
    '/v1/status/slide': () => ({
      current: { text: shown() ? fake.text : '', notes: '', uuid: '' },
      next: { text: '', notes: '', uuid: '' },
    }),
  }
  async function listen(at: number) {
    http = createServer((req, res) => {
      fake.requests.push(`${req.method} ${req.url}`)
      if (fake.hang) return
      const answer = req.method === 'GET' ? answers[req.url!] : undefined
      if (!answer) return void res.writeHead(404).end()
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer()))
    })
    http.listen(at, '127.0.0.1')
    await once(http, 'listening')
    return (http.address() as { port: number }).port
  }
  async function kill() {
    const server = http
    http = undefined
    if (!server) return
    server.close()
    server.closeAllConnections()
    await once(server, 'close')
  }
  const fake: FakeProPresenter = {
    port: 0,
    requests: [],
    slide: false,
    text: '태초에 하나님이 천지를 창조하시니라\n창세기 1:1',
    hang: false,
    wander: false,
    kill,
    async restart() {
      if (!http) await listen(fake.port)
    },
    close: kill,
  }
  fake.port = await listen(port)
  return fake
}
