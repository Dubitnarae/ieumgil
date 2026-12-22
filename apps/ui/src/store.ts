import { useSyncExternalStore } from 'react'
import type { Api, Board, JournalItem, Me, ServerMessage } from '../../../packages/shared/api.ts'
import type { Params } from '../../../packages/shared/module.ts'

const PORT = 8940
const JOURNAL = 100

type Store = {
  /** 앱 내부 서버와 이어져 있는지 */
  online: boolean
  me: Me | null
  board: Board | null
  journal: JournalItem[]
  toast: string
  /** 사람에게 묻는 중인 확인창 */
  ask: { text: string; answer: (yes: boolean) => void } | null
}
let store: Store = { online: false, me: null, board: null, journal: [], toast: '', ask: null }
const listeners = new Set<() => void>()
function set(patch: Partial<Store>) {
  store = { ...store, ...patch }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const useStore = <T>(pick: (s: Store) => T) =>
  useSyncExternalStore(subscribe, () => pick(store))

const calls = new Map<number, { done: (v: never) => void; fail: (e: Error) => void }>()
let lastId = 0
let ws: WebSocket
const LOST = '이음길과 연결이 끊겼습니다.'

/** 서버 기능 부르기: api.run('broadcast', 'start', {}, false) */
export const api = new Proxy(
  {} as { [K in keyof Api]: (...a: Parameters<Api[K]>) => Promise<ReturnType<Api[K]>> },
  {
    get:
      (_, name) =>
      (...args: unknown[]) =>
        new Promise((done, fail) => {
          if (ws.readyState !== WebSocket.OPEN) return fail(new Error(LOST))
          calls.set(++lastId, { done, fail })
          ws.send(JSON.stringify({ id: lastId, name, args }))
        }),
  },
)

function open() {
  const page = import.meta.env.DEV ? `http://127.0.0.1:${PORT}` : location.origin
  ws = new WebSocket(page.replace('http', 'ws'))
  ws.onclose = () => {
    set({ online: false })
    for (const c of calls.values()) c.fail(new Error(LOST))
    calls.clear()
    setTimeout(open, 1000)
  }
  ws.onmessage = (e) => {
    const m: ServerMessage = JSON.parse(e.data)
    if (m.t === 'me') {
      set({ online: true, me: m.me })
      void api.journal(JOURNAL).then(
        (journal) => set({ journal }),
        () => {},
      )
    } else if (m.t === 'board') set({ board: m.board })
    else if (m.t === 'journal') set({ journal: [m.item, ...store.journal].slice(0, JOURNAL) })
    else {
      const c = calls.get(m.id)
      calls.delete(m.id)
      if (m.error) c?.fail(new Error(m.error))
      else c?.done(m.value as never)
    }
  }
}
open()

let errorsLeft = 20 // 같은 오류가 되풀이돼도 기록이 넘치지 않게 한다
const logError = (e: unknown) => {
  if (errorsLeft-- > 0) api.logError(String((e as Error)?.stack ?? e)).catch(() => {})
}
window.addEventListener('error', (e) => logError(e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => logError(e.reason))

let toastTimer = 0
export function toast(text: string) {
  clearTimeout(toastTimer)
  set({ toast: text })
  toastTimer = window.setTimeout(() => set({ toast: '' }), 5000)
}
export function ask(text: string): Promise<boolean> {
  store.ask?.answer(false)
  return new Promise((done) =>
    set({
      ask: {
        text,
        answer: (yes) => {
          set({ ask: null })
          done(yes)
        },
      },
    }),
  )
}

/** 동작 하나 실행. 확인이 필요하면 묻고, 결과를 아래쪽에 잠깐 보여 준다 */
export async function run(module: string, action: string, params: Params = {}) {
  try {
    let r = await api.run(module, action, params, false)
    if (!r.ok && r.need === 'confirm') {
      if (!(await ask(r.text))) return false
      r = await api.run(module, action, params, true)
    }
    toast(r.text)
    return r.ok
  } catch (e) {
    toast((e as Error).message)
    return false
  }
}
