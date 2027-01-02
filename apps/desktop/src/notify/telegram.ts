// 텔레그램으로 알림 보내기. 보내기만 하고 봇에게 명령을 받지 않는다.
// 토큰이 주소에 들어가므로 주소와 오류 글을 그대로 화면·기록·로그에 내지 않는다.
import type { TelegramView } from '../../../../packages/shared/api.ts'
import { noLinks } from '../detail.ts'
import type { Log } from '../log.ts'
import { NO_RECORD, type Recorder } from '../record.ts'
import type { SecretName, Settings } from '../settings.ts'

const SECRET: SecretName = 'secret.telegram'
const URL_BASE = 'https://api.telegram.org'
const REPLY_MS = 10_000
const RETRY_MS = 10_000
/** 이보다 오래된 알림은 뒤늦게 보내지 않는다 */
const KEEP_MS = 5 * 60_000
const QUEUE_MAX = 20
/** 텔레그램이 받는 가장 긴 글. 예배 요약은 「남은 일」이 맨 끝이라 자르면 그것부터 빠진다 */
const TEXT_MAX = 4096
const OFFLINE = '텔레그램에 닿지 않습니다. 인터넷을 확인해 주세요.'
/** 다시 보내도 되지 않는 답과 고치는 법 */
const REFUSED: Record<number, string> = {
  400: '채팅 ID가 맞지 않습니다. 봇과의 대화에서 [시작]을 눌렀는지, 채팅 ID를 바르게 넣었는지 확인해 주세요.',
  401: '봇 토큰이 맞지 않습니다. 다시 복사해 넣어 주세요.',
  403: '봇이 그 채팅방에 보낼 수 없습니다. 봇과의 대화에서 [시작]을 누르거나, 단체방이면 봇을 넣어 주세요.',
  404: '봇 토큰이 맞지 않습니다. 다시 복사해 넣어 주세요.',
}

type Account = { token: string; chat: string }
type Options = {
  settings: Settings
  log: Log
  record?: Recorder
  now: () => number
  /** 가상 텔레그램의 주소 */
  url?: string
  /** 보내지 못하기 시작했을 때 한 번 */
  failed: (problem: string) => void
}

export function createTelegram(o: Options) {
  const { settings, log, now, url = URL_BASE, failed, record = NO_RECORD } = o
  let queue: { text: string; until: number; lost?: () => void }[] = []
  let nextAt = 0
  let sending = false
  let problem = ''
  /** 남길 것만 두고, 보내지 못한 채 버리는 것은 보낸 쪽에 알린다 */
  function keep(next: typeof queue) {
    const gone = queue.filter((m) => !next.includes(m))
    queue = next
    for (const m of gone) m.lost?.()
  }
  const account = () => settings.getSecret<Account>(SECRET)

  function trouble(text: string) {
    if (text && !problem) failed(text)
    problem = text
  }
  /** wait 가 있으면 잠시 뒤에 다시 보내면 될 수 있다 */
  async function post(to: Account, text: string) {
    const r = await deliver(to, text)
    record.add('telegram', { text: noLinks(text), ...r })
    return r
  }
  async function deliver(to: Account, text: string): Promise<{ problem: string; wait?: number }> {
    try {
      const res = await fetch(`${url}/bot${to.token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: to.chat, text: text.slice(0, TEXT_MAX) }),
        signal: AbortSignal.timeout(REPLY_MS),
        redirect: 'error',
      })
      if (res.ok) return { problem: '' }
      log.add('telegram-fail', { status: res.status })
      if (REFUSED[res.status]) return { problem: REFUSED[res.status] }
      const body = (await res.json().catch(() => ({}))) as {
        parameters?: { retry_after?: unknown }
      }
      const after = Number(body?.parameters?.retry_after) || 0
      return { problem: OFFLINE, wait: Math.max(RETRY_MS, after * 1000) }
    } catch (e) {
      // 오류 글에는 토큰이 든 주소가 섞일 수 있어 종류만 적는다
      log.add('telegram-fail', { error: (e as Error).name })
      return { problem: OFFLINE, wait: RETRY_MS }
    }
  }

  /** 1초마다 부른다. 차례대로 보내고, 안 되면 10초 뒤에 다시 한다 */
  async function pump() {
    const t = now()
    keep(queue.filter((m) => t < m.until))
    const to = account()
    if (!to || sending || t < nextAt || !queue.length) return
    sending = true
    try {
      while (queue.length) {
        const first = queue[0]
        const r = await post(to, first.text)
        trouble(r.problem)
        if (r.wait) {
          nextAt = now() + r.wait
          break
        }
        // 기다리는 사이에 앞의 것이 밀려났을 수 있다
        queue = queue.filter((m) => m !== first)
        if (r.problem) first.lost?.()
      }
    } finally {
      sending = false
    }
  }

  return {
    pump,
    /** 넣어 둔 봇이 없으면 보내지 않고 false 를 준다 */
    send(text: string, lost?: () => void) {
      if (!account()) return false
      queue.push({ text, until: now() + KEEP_MS, lost })
      keep(queue.slice(-QUEUE_MAX))
      void pump()
      return true
    },
    view: (): Omit<TelegramView, 'summary'> => ({ set: !!account(), problem }),
    /** 둘 다 빈 글이면 지운다 */
    save(token: unknown, chat: unknown) {
      const to = { token: String(token ?? '').trim(), chat: String(chat ?? '').trim() }
      if (to.token || to.chat) {
        if (!/^\d{5,16}:[\w-]{30,60}$/.test(to.token))
          throw new Error(
            '봇 토큰은 BotFather가 준 글을 통째로 넣어 주세요. 숫자, 쌍점(:), 영문 차례입니다.',
          )
        if (!/^-?\d{3,20}$/.test(to.chat))
          throw new Error('채팅 ID는 숫자로 넣어 주세요. 단체방이면 앞에 -가 붙습니다.')
      }
      settings.setSecret(SECRET, to.token ? to : null)
      keep([])
      nextAt = 0
      problem = ''
    },
    /** 바로 한 번 보내 보고, 안 되면 이유를 오류로 낸다 */
    async test(text: string) {
      const to = account()
      if (!to) throw new Error('봇 토큰과 채팅 ID를 먼저 넣어 주세요.')
      const r = await post(to, text)
      problem = r.problem
      if (r.problem) throw new Error(r.problem)
      nextAt = 0
    },
  }
}
