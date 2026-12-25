import { useSyncExternalStore } from 'react'
import {
  BUTTONS,
  type Api,
  type Board,
  type ButtonId,
  type Confirmed,
  type JournalItem,
  type Me,
  type ServerMessage,
  type SupportState,
} from '../../../packages/shared/api.ts'
import type { ActionResult, Params } from '../../../packages/shared/module.ts'
import { settleEdits, type Choice, type Saved } from './unsaved.ts'

const PORT = 8940
const JOURNAL = 100
/** 서버가 원격 지원이나 휴대폰의 접속을 끝냄 */
const ENDED = 4001
/** 원격 지원 링크의 열쇠. # 뒤의 글은 브라우저가 주소에 실어 보내지 않아 중간 기록에 남지 않는다 */
const link = location.hash
/** 교회 밖에서 보는 링크의 앞 글. 뒤에 열쇠가 온다(서버의 outside.ts 와 같게) */
export const OUTSIDE = '#out.'
const outsideKey = link.startsWith(OUTSIDE) ? link.slice(OUTSIDE.length) : ''
const supportKey = outsideKey ? '' : link.slice(1)
/** 휴대폰이 다음에 PIN 없이 들어올 열쇠를 두는 자리 */
const TOKEN = 'token'
/** 휴대폰에는 서버가 5초마다 보낸다. 이만큼 조용하면 Wi-Fi 가 끊긴 것이다 */
const SILENT_MS = 12_000

type Store = {
  /** 앱 내부 서버와 이어져 있는지 */
  online: boolean
  me: Me | null
  /** 휴대폰: PIN 을 넣어야 함 */
  needPin: boolean
  board: Board | null
  journal: JournalItem[]
  toast: string
  /** 사람에게 묻는 중인 확인창 */
  ask: { text: string; answer: (yes: boolean) => void } | null
  /** 저장하지 않은 것이 있어 묻는 중인 창. verb: 하려던 일(이동, 계속) */
  unsaved: { text: string; verb: string; answer: (choice: Choice) => void } | null
  support: SupportState | null
  /** 지원 쪽: 끝났거나 링크가 맞지 않음 */
  ended: boolean
  /** 지원 쪽: 누른 버튼을 제안하는 이유를 적는 중 */
  why: { label: string; answer: (reason: string) => void } | null
}
let store: Store = {
  ...{ online: false, me: null, board: null, journal: [], toast: '', ask: null },
  ...{ support: null, ended: false, why: null, needPin: false, unsaved: null },
}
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

type Call = { at: number; done: (v: never) => void; fail: (e: Error) => void }
const calls = new Map<number, Call>()
let lastId = 0
let ws: WebSocket
let heardAt = 0
const LOST = '이음길과 연결이 끊겼습니다.'

/** 버튼을 누를 수 있는 사람인지. 원격 지원 쪽은 누르면 제안이 된다 */
export const useCan = () => useStore((s) => !!s.me && (s.me.role !== 'viewer' || !!s.me.support))

/** 서버 기능 부르기: api.run('broadcast', 'start', {}, false) */
export const api = new Proxy(
  {} as { [K in keyof Api]: (...a: Parameters<Api[K]>) => Promise<ReturnType<Api[K]>> },
  {
    get:
      (_, name) =>
      (...args: unknown[]) =>
        new Promise((done, fail) => {
          if (ws.readyState !== WebSocket.OPEN) return fail(new Error(LOST))
          calls.set(++lastId, { at: Date.now(), done, fail })
          ws.send(JSON.stringify({ id: lastId, name, args }))
        }),
  },
)

/** 휴대폰: 지난번에 받은 열쇠가 있으면 PIN 없이 들어간다 */
async function resume() {
  const token = localStorage.getItem(TOKEN)
  // 답을 받기 전에 끊겼으면 그대로 두고, 다시 이어질 때 또 해 본다
  const ok = token ? await api.resume(token, outsideKey).catch(() => undefined) : false
  // 다음 사람에게 앞사람이 보던 것이 남지 않게 비운다
  if (ok === false)
    set({ ...{ online: true, needPin: true }, ...{ me: null, board: null, journal: [] } })
}
/** 들어가지 못하면 던진다 */
export async function login(name: string, pin: string) {
  localStorage.setItem(TOKEN, await api.login(name, pin, outsideKey))
  localStorage.setItem('name', name)
}

function open() {
  const page = import.meta.env.DEV ? `http://127.0.0.1:${PORT}` : location.origin
  ws = new WebSocket(page.replace('http', 'ws'))
  heardAt = Date.now()
  if (supportKey)
    ws.onopen = () =>
      void api.enter(supportKey).then(
        (ok) => ok || set({ ended: true }),
        () => {},
      )
  ws.onclose = (e) => {
    const ended = e.code === ENDED
    if (ended && !supportKey) localStorage.removeItem(TOKEN)
    set({ online: false, ...(ended && supportKey && { ended: true }) })
    for (const c of calls.values()) c.fail(new Error(LOST))
    calls.clear()
    // 끊긴 뒤의 [실행]은 갈 곳이 없다. 다시 이어지면 지금 상태를 보고 새로 누르게 한다
    store.ask?.answer(false)
    store.why?.answer('')
    store.unsaved?.answer('stay')
    if (!store.ended) setTimeout(open, 1000)
  }
  ws.onmessage = (e) => {
    heardAt = Date.now()
    const m: ServerMessage = JSON.parse(e.data)
    if (m.t === 'me') {
      set({ online: true, me: m.me, needPin: false })
      if (!m.me.outside)
        void api.journal(JOURNAL).then(
          (journal) => set({ journal }),
          () => {},
        )
    } else if (m.t === 'login') void resume()
    else if (m.t === 'board') set({ board: m.board })
    else if (m.t === 'support') set({ support: m.support })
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

/** 휴대폰은 Wi-Fi 가 끊겨도 한참 동안 이어진 줄 안다. 지난 상태를 보고 있지 않게 버리고 다시 잇는다 */
function watch() {
  const { me } = store
  const phone = me && !me.local && !me.support && !me.outside
  // PIN 화면과 교회 밖에는 서버가 먼저 보내는 것이 없으므로, 부른 것의 답이 오지 않는 것으로 안다
  const stuck =
    (!me || me.outside) && [...calls.values()].some((c) => Date.now() - c.at >= SILENT_MS)
  if (!phone && !stuck && ws.readyState !== WebSocket.CONNECTING) return
  if (Date.now() - heardAt < SILENT_MS || !ws.onclose) return
  const lost = ws.onclose
  // 버린 연결이 나중에 닫혔다고 또 알리면 두 번 잇게 된다
  ws.onclose = ws.onmessage = null
  ws.close()
  lost.call(ws, new CloseEvent('close'))
}
setInterval(watch, 1000)

let errorsLeft = 20 // 같은 오류가 되풀이돼도 기록이 넘치지 않게 한다
const logError = (e: unknown) => {
  if (errorsLeft-- > 0)
    api.logError(String((e as Error)?.stack ?? e).slice(0, 2000)).catch(() => {})
}
window.addEventListener('error', (e) => logError(e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => logError(e.reason))

let toastTimer = 0
export function toast(text: string) {
  clearTimeout(toastTimer)
  set({ toast: text })
  // 긴 글은 읽을 만큼 더 둔다
  toastTimer = window.setTimeout(() => set({ toast: '' }), Math.max(5000, text.length * 120))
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

/** 저장하지 않은 것이 있으면 묻는다. false 면 하려던 일을 하지 않는다. kind 를 주면 그 종류만 본다 */
export const leave = (verb = '이동', kind = '') =>
  settleEdits(`${!!store.board?.demo} ${kind}`, (names) => {
    store.unsaved?.answer('stay')
    return new Promise((done) =>
      set({
        unsaved: {
          text: `저장하지 않은 것이 있습니다: ${names.join(', ')}`,
          verb,
          answer: (choice) => {
            set({ unsaved: null })
            done(choice)
          },
        },
      }),
    )
  })
/** 저장하지 않은 예배 종류를 두고 방송을 준비하거나 시작하지 않게, 누르기 전에 묻는다 */
export async function ready(module: string, action: string) {
  if (module !== 'broadcast' || !['prepare', 'start'].includes(action)) return true
  const saved: Saved = await leave('계속', 'service ')
  // 방금 저장한 것이 준비해 둔 방송에는 아직 없으므로 그대로 시작하지 않는다
  return action === 'start' ? saved === true : !!saved
}

/** 지원 쪽에서 누른 버튼은 실행하지 않고 이유를 적어 제안한다 */
async function suggest(module: string, action: string, params: Params) {
  const actions = store.board?.modules.find((m) => m.info.id === module)?.status.actions
  const found = actions?.find((a) => a.id === action)
  // 이유를 다 적은 뒤에 거절당하지 않게 먼저 알린다
  if (found?.blocked) {
    toast(found.blocked)
    return false
  }
  const label = found?.label ?? action
  const reason = await new Promise<string>((done) =>
    set({
      why: {
        label,
        answer: (text) => {
          set({ why: null })
          done(text)
        },
      },
    }),
  )
  if (!reason) return false
  try {
    await api.suggest(module, action, params, reason)
    toast('제안을 보냈습니다. 현장에서 [실행]을 눌러야 실행됩니다.')
    return true
  } catch (e) {
    toast((e as Error).message)
    return false
  }
}

/** 동작 하나 실행. 예배 버튼이면 그 버튼에 묶어 둔 것까지 함께 한다. 확인이 필요하면 묻고, 결과를 아래쪽에 잠깐 보여 준다 */
export async function run(module: string, action: string, params: Params = {}) {
  if (store.me?.support) return suggest(module, action, params)
  if (!(await ready(module, action))) return false
  return settle((confirmed) =>
    module === 'broadcast' && Object.hasOwn(BUTTONS, action)
      ? api.press(action as ButtonId, params, confirmed)
      : api.run(module, action, params, confirmed),
  )
}
export async function settle(call: (confirmed: Confirmed) => Promise<ActionResult>) {
  try {
    let r = await call(false)
    // 창을 띄워 둔 사이에 상황이 바뀌었으면 새 글로 다시 묻는다
    while (!r.ok && r.need === 'confirm') {
      if (!(await ask(r.text))) return false
      r = await call(r.text)
    }
    toast(r.text)
    return r.ok
  } catch (e) {
    toast((e as Error).message)
    return false
  }
}
