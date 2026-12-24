// 가짜 프로그램: 이음 규격의 카드와 창구를 그대로 흉내 낸다. 끊김, 느린 답, 규격 어김을 만들 수 있다.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import type { ActionInfo, ActionResult, By, ModuleStatus } from '../../packages/shared/module.ts'

type Options = { folder: string; id?: string; name?: string; exe?: string; ui?: string }
export type FakeProgram = Awaited<ReturnType<typeof startFakeProgram>>

export async function startFakeProgram(o: Options) {
  const { folder, id = 'sorijigi', name = '소리지기', exe = '', ui } = o
  let http: Server | undefined
  let token = ''
  const fake = {
    /** 예배 모드 */
    on: false,
    /** 이만큼 늦게 답한다 */
    slowMs: 0,
    /** 있으면 상태 대신 이 글을 그대로 준다 */
    broken: undefined as string | undefined,
    /** 상태에 덮어쓸 것 */
    more: {} as Partial<ModuleStatus>,
    facts: [] as { at: number; text: string; ok: boolean }[],
    /** 받은 동작과 기록을 물은 구간 */
    calls: [] as { action: string; params: unknown; by: By }[],
    asked: [] as { from: number; to: number }[],
    card,
    start,
    /** 정상으로 끈다 */
    async close() {
      await stop()
      card({ url: '', token: '', pid: 0 })
    },
    /** 갑자기 꺼진다. 카드는 옛 주소로 남는다 */
    kill: stop,
  }
  const status = (): ModuleStatus => ({
    level: 'ok',
    headline: fake.on ? '예배 모드' : '예배 모드 꺼짐',
    detail: '믹서 연결됨',
    metrics: [{ id: 'main', label: '메인 소리', value: '-20 dB', bar: 0.7 }],
    alerts: [],
    actions: [
      { id: 'service.on', label: '예배 모드 켜기', auto: true, done: fake.on },
      { id: 'service.off', label: '예배 모드 끄기', auto: true, done: !fake.on },
      { id: 'precheck', label: '예배 전 점검', auto: true },
    ] satisfies ActionInfo[],
    ...fake.more,
  })
  function run(action: string, by: By): ActionResult {
    const found = status().actions.find((a) => a.id === action)
    if (!found || (by.how === 'auto' && !found.auto))
      return { ok: false, need: 'no', text: '할 수 없는 동작입니다.' }
    if (action === 'precheck') return { ok: true, text: '걸린 것이 없습니다.' }
    fake.on = action === 'service.on'
    return { ok: true, text: `예배 모드를 ${fake.on ? '켰습니다' : '껐습니다'}.` }
  }
  function card(more: Record<string, unknown> = {}) {
    const port = (http?.address() as { port: number } | null)?.port
    const live = { url: `http://127.0.0.1:${port}`, token, ui, exe, pid: process.pid }
    const body = { ieum: 1, id, name, version: '9.9.9', ...live, at: Date.now(), ...more }
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, `${id}.tmp`), JSON.stringify(body))
    renameSync(join(folder, `${id}.tmp`), join(folder, `${id}.json`))
  }
  async function start() {
    token = randomBytes(32).toString('base64url')
    const server = createServer(async (req, res) => {
      const reply = (code: number, body: unknown) => {
        const text = typeof body === 'string' ? body : JSON.stringify(body)
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }).end(text)
      }
      const host = `127.0.0.1:${(server.address() as { port: number } | null)?.port}`
      if (req.headers.origin !== undefined || req.headers.host !== host) return reply(403, {})
      if (req.headers.authorization !== `Bearer ${token}`) return reply(401, {})
      if (fake.slowMs) await new Promise((r) => setTimeout(r, fake.slowMs))
      const { pathname, searchParams: q } = new URL(req.url!, 'http://x')
      if (pathname === '/ieum/v1/status') return reply(200, fake.broken ?? status())
      if (pathname === '/ieum/v1/journal') {
        fake.asked.push({ from: Number(q.get('from')), to: Number(q.get('to')) })
        return reply(200, fake.facts)
      }
      if (pathname !== '/ieum/v1/run') return reply(404, {})
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      if (Buffer.concat(parts).length > 64 * 1024) return reply(413, {})
      const { action, params, by } = JSON.parse(Buffer.concat(parts).toString('utf8'))
      fake.calls.push({ action, params, by })
      reply(200, run(action, by))
    })
    http = server
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    card()
  }
  async function stop() {
    const server = http
    if (!server?.listening) return
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  await start()
  return fake
}
