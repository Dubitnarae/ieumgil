// 가상 텔레그램: 봇의 sendMessage 하나만 흉내 낸다. 받은 글을 적어 두고, 끊김·거절·한도 넘음을 만든다.
import { once } from 'node:events'
import { createServer } from 'node:http'

/** 지어낸 값. 진짜 토큰과 모양만 같다 */
export const FAKE_TOKEN = '1234567890:FAKE_fake-FAKE_fake-FAKE_fake-FAKE_1'
export const FAKE_CHAT = '100200300'
/** ok: 받음 / drop: 답 없이 끊음 / limit: 너무 자주 보냄(429) / down: 고장(500) / blocked: 봇을 막음(403) */
export const MODES = ['ok', 'drop', 'limit', 'down', 'blocked'] as const
export type Mode = (typeof MODES)[number]

const FAILS = {
  limit: [429, { ok: false, error_code: 429, parameters: { retry_after: 15 } }],
  down: [500, { ok: false, error_code: 500 }],
  blocked: [403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked' }],
} as const

export type FakeTelegram = Awaited<ReturnType<typeof startFakeTelegram>>

export async function startFakeTelegram({ port = 0 } = {}) {
  const fake = {
    url: '',
    mode: 'ok' as Mode,
    /** 받은 글, 차례대로 */
    messages: [] as string[],
    /** 받지 않은 것까지 센 요청 수 */
    asked: 0,
    onMessage: (_text: string) => {},
    close: () => {
      http.closeAllConnections()
      return new Promise<void>((done) => http.close(() => done()))
    },
  }
  const http = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    fake.asked++
    const answer = (status: number, body: object) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (fake.mode === 'drop') return void req.socket.destroy()
    if (req.method !== 'POST' || req.url !== `/bot${FAKE_TOKEN}/sendMessage`)
      return answer(401, { ok: false, error_code: 401, description: 'Unauthorized' })
    if (fake.mode !== 'ok') {
      const [status, body] = FAILS[fake.mode]
      return answer(status, body)
    }
    const { chat_id, text } = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (String(chat_id) !== FAKE_CHAT)
      return answer(400, { ok: false, error_code: 400, description: 'Bad Request: chat not found' })
    fake.messages.push(text)
    fake.onMessage(text)
    answer(200, { ok: true, result: { message_id: fake.messages.length } })
  })
  http.listen(port, '127.0.0.1')
  await once(http, 'listening')
  fake.url = `http://127.0.0.1:${(http.address() as { port: number }).port}`
  return fake
}
