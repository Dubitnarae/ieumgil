// 경고 모으기: 모든 모듈의 경고를 1초마다 견주어 새로 생긴 것과 풀린 것을 기록하고, 위험은 텔레그램으로 보낸다.
// 화면의 띠와 팝업은 [괜찮음]을 누르지 않은 것만 보인다.
import type { BoardAlert, JournalItem } from '../../../../packages/shared/api.ts'
import type { Hub } from '../hub/hub.ts'

/** [괜찮음]을 누른 경고를 띄우지 않는 시간 */
const HUSH_MS = 30 * 60_000
/** 붙었다 끊겼다 하는 문제가 기록과 텔레그램을 채우지 않게, 이만큼 없어야 풀린 것으로 본다 */
const GONE_MS = 10_000
/** 같은 경고를 텔레그램으로 다시 보내는 간격 */
const AGAIN_MS = 10 * 60_000

type Options = {
  hub: Hub
  journal: (item: Omit<JournalItem, 'id'>) => void
  service: () => string
  /** 보내기로 했으면 true. 봇을 넣지 않았으면 false */
  send: (text: string) => boolean
  now: () => number
}
type Seen = {
  alert: BoardAlert
  on: boolean
  /** 사라진 때 */
  goneAt: number
  /** 텔레그램으로 보낸 때 */
  sentAt: number
  /** 보냈고 아직 풀렸다고 알리지 않음 */
  open: boolean
}

const keyOf = (a: { module: string; id: string }) => `${a.module}/${a.id}`

export function createNotify({ hub, journal, service, send, now }: Options) {
  const seen = new Map<string, Seen>()
  /** 심해지면 다시 띄우게 등급까지 넣는다 */
  const hushed = new Map<string, number>()
  const hushKey = (a: BoardAlert) => `${keyOf(a)}/${a.level}`
  const quiet = (a: BoardAlert) => (hushed.get(hushKey(a)) ?? 0) > now()

  /** 꺼진 모듈의 경고는 맨 위 판정과 마찬가지로 보지 않는다 */
  const all = (): BoardAlert[] =>
    hub
      .views()
      .filter((m) => m.status.level !== 'off')
      .flatMap((m) => m.status.alerts.map((a) => ({ ...a, module: m.info.id, name: m.info.name })))
  const write = (a: BoardAlert, text: string, ok: boolean) =>
    journal({
      at: Date.now(),
      service: service(),
      kind: 'alert',
      module: a.module,
      who: '',
      how: '',
      text,
      ok,
    })

  return {
    alerts: () =>
      all()
        .filter((a) => !quiet(a))
        .toSorted((a, b) => Number(b.level === 'bad') - Number(a.level === 'bad') || a.at - b.at),

    /** 누른 경고의 글. 그사이 풀렸으면 undefined */
    hush(module: string, id: string) {
      const a = all().find((x) => x.module === module && x.id === id)
      if (a) hushed.set(hushKey(a), now() + HUSH_MS)
      return a?.text
    },

    /** 1초마다 부른다 */
    tick() {
      const t = now()
      const list = all()
      for (const a of list) {
        const s = seen.get(keyOf(a)) ?? {
          alert: a,
          on: false,
          goneAt: 0,
          sentAt: -Infinity,
          open: false,
        }
        if (!s.on || s.alert.level !== a.level) write(a, a.text, false)
        Object.assign(s, { alert: a, on: true, goneAt: 0 })
        seen.set(keyOf(a), s)
        const due = a.level === 'bad' && !s.open && !quiet(a) && t - s.sentAt >= AGAIN_MS
        // 보내지 않은 경고가 풀렸다고만 알리지 않게, 보낸 것만 적어 둔다
        if (due && send(`🔴 ${a.name}: ${a.text}`)) Object.assign(s, { open: true, sentAt: t })
      }
      const live = new Set(list.map(keyOf))
      for (const [key, s] of seen) {
        if (live.has(key)) continue
        s.goneAt ||= t
        if (s.on && t - s.goneAt >= GONE_MS) {
          s.on = false
          write(s.alert, `풀림: ${s.alert.text}`, true)
          if (s.open) send(`🟢 풀림 · ${s.alert.name}: ${s.alert.text}`)
          s.open = false
        }
        // 다시 보내는 간격이 지나면 기억할 것이 없다
        if (!s.on && t - s.sentAt >= AGAIN_MS) seen.delete(key)
      }
      for (const [key, until] of hushed) if (until <= t) hushed.delete(key)
    },
  }
}
