// 시험용 화면: 앱 내부 서버에 WebSocket 으로 붙어 받은 것을 모으고, 화면처럼 서버 기능을 부른다.
import { once } from 'node:events'
import { WebSocket } from 'ws'
import type { Board, JournalItem, Me, ServerMessage, SupportState } from '../packages/shared/api.ts'

export async function joinServer(url: string) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin: url })
  const seen = {
    me: null as Me | null,
    board: null as Board | null,
    journal: [] as JournalItem[],
    support: null as SupportState | null,
    raw: [] as string[],
  }
  const waiting = new Map<number, (m: { value?: any; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    seen.raw.push(String(raw))
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'me') seen.me = m.me
    if (m.t === 'board') seen.board = m.board
    if (m.t === 'journal') seen.journal.push(m.item)
    if (m.t === 'support') seen.support = m.support
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  return { ws, seen, call }
}
