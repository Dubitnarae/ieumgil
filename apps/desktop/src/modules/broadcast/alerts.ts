// 방송 경고: OBS 에서 본 것이 정한 시간만큼 이어지면 알리고, 풀리면 뺀다.
// 시각은 밖에서 받아 시험에서 시계를 돌린다. 기준은 docs/PLAN.md 「경고 기준」.
import type { Alert } from '../../../../../packages/shared/module.ts'

const LOST_MS = 5000
const RECONNECTING_MS = 5000
const FRAMES_MS = 60_000
// 이만큼(30fps 로 10초) 모이기 전에는 비율을 내지 않는다. 새 송출 첫 몇 초는 몇 개만 빠져도 비율이 커 보인다
const FRAMES_MIN = 300
const FRAMES_WARN = 0.01
const FRAMES_BAD = 0.05
const SILENT_DB = -50
const SILENT_MS = 60_000
const LOUD_DB = -1
const LOUD_TIMES = 5
const LOUD_IN_MS = 10_000
const LOUD_AGAIN_MS = 1000
const LOUD_CLEAR_MS = 60_000
const FROZEN_MS = 120_000

const TEXT = {
  password: 'OBS 비밀번호가 맞지 않습니다. 설정에서 확인해 주세요.',
  lost: 'OBS와 연결이 끊겼습니다. OBS 창이 떠 있는지 확인해 주세요.',
  reconnecting: '유튜브로 보내는 연결이 끊겼습니다. 인터넷 선과 공유기를 확인해 주세요.',
  framesPc: 'PC가 버거워 화면이 끊깁니다. 안 쓰는 프로그램을 닫아 주세요.',
  framesNet: '인터넷이 느려 방송 화면이 끊깁니다. 인터넷 선과 공유기를 확인해 주세요.',
  silent: '방송 소리가 들어오지 않습니다. 스위처와 믹서의 송출 버스를 확인해 주세요.',
  loud: '방송 소리가 너무 큽니다. 송출 음량을 줄여 주세요.',
  frozen: '화면이 멈춘 것 같습니다. 캡처 장치와 스위처를 확인해 주세요.',
}

/** OBS 소리 값(곱, 0–1)을 dB 로. 0 은 -100 */
export const toDb = (v: unknown) =>
  typeof v === 'number' && v > 0 ? Math.max(-100, 20 * Math.log10(v)) : -100
/** 막대 길이: -60 dB 이 0, 0 dB 이 1 */
export const toBar = (db: number) => Math.min(1, Math.max(0, (db + 60) / 60))

/** stream: 인터넷으로 못 보낸 것, render·encode: PC 가 버거워 빠진 것 */
export type FrameKind = 'stream' | 'render' | 'encode'
export type Channel = { mag: number; peak: number }
export type Seen = {
  connected: boolean
  badPassword: boolean
  /** 마지막으로 알던 송출 상태(끊긴 뒤에도 기억) */
  streaming: boolean
  reconnecting: boolean
  /** 본 화면이 떠 있는지. 대기 화면이면 false */
  onMain: boolean
  /** 소리 입력을 골랐는지 */
  hasAudio: boolean
}

/** 조건이 이어서 참이면 처음 참이 된 때, 아니면 undefined 를 주는 함수를 만든다 */
export function holder() {
  const since = new Map<string, number>()
  return (id: string, on: boolean, now: number) => {
    if (!on) since.delete(id)
    else if (!since.has(id)) since.set(id, now)
    return since.get(id)
  }
}

export class Watch {
  #hold = holder()
  #lastSound = -Infinity
  #over = false
  #edges: number[] = []
  #lastEdge = -Infinity
  #loudAt: number | undefined
  #shot = { image: '', since: 0, at: 0 }
  #frames = new Map<FrameKind, [at: number, skipped: number, total: number][]>()

  /** 50 ms 마다 오는 소리 값(dB). 소리 없음과 너무 큼은 여기서 센다 */
  meter(now: number, channels: Channel[]) {
    if (channels.some((c) => c.mag >= SILENT_DB)) this.#lastSound = now
    const over = channels.some((c) => c.peak >= LOUD_DB)
    // 50 ms 마다 오는 값을 하나씩 세지 않게 올라가는 순간을 센다. 넘은 채로 붙어 있는 것이 가장 심하므로
    // 그때는 1초마다 한 번 더 센다
    if (over && (!this.#over || now - this.#lastEdge >= LOUD_AGAIN_MS)) {
      this.#edges = [...this.#edges.filter((t) => t >= now - LOUD_IN_MS), now]
      this.#lastEdge = now
      if (this.#loudAt === undefined && this.#edges.length >= LOUD_TIMES)
        this.#loudAt = this.#edges[0]
    }
    this.#over = over
  }

  /** 5초마다 받는 작은 화면 그림 */
  shot(now: number, image: string) {
    if (image === this.#shot.image) this.#shot.at = now
    else this.#shot = { image, since: now, at: now }
  }

  /** OBS 가 쌓아 세는 수. 최근 1분의 차이로 비율을 낸다 */
  frames(now: number, kind: FrameKind, skipped: number, total: number) {
    let list = this.#frames.get(kind) ?? []
    const last = list.at(-1)
    // OBS 를 다시 켜거나 송출을 새로 시작하면 0 부터 다시 센다
    if (last && (skipped < last[1] || total < last[2])) list = []
    list.push([now, skipped, total])
    // 1분보다 오래된 것은 하나만 남겨 그때부터의 차이를 센다
    while (list.length > 2 && list[1][0] <= now - FRAMES_MS) list.shift()
    this.#frames.set(kind, list)
  }

  /** 최근 1분 동안 빠진 비율이 가장 큰 것 */
  dropped() {
    let worst = { ratio: 0, kind: 'render' as FrameKind }
    for (const [kind, list] of this.#frames) {
      const [, s0, t0] = list[0]
      const [, s1, t1] = list.at(-1)!
      const ratio = t1 - t0 >= FRAMES_MIN ? (s1 - s0) / (t1 - t0) : 0
      if (ratio > worst.ratio) worst = { ratio, kind }
    }
    return worst
  }

  check(now: number, s: Seen): Alert[] {
    const out: Alert[] = []
    const after = (id: string, on: boolean, ms: number, level: Alert['level'], text: string) => {
      const at = this.#hold(id, on, now)
      if (at !== undefined && now - at >= ms) out.push({ id, level, text, at })
    }
    const live = s.connected && s.streaming
    after('obs-password', s.badPassword, 0, 'warn', TEXT.password)
    after('obs-lost', !s.connected && s.streaming, LOST_MS, 'bad', TEXT.lost)
    after('stream-reconnecting', live && s.reconnecting, RECONNECTING_MS, 'bad', TEXT.reconnecting)
    const { ratio, kind } = this.dropped()
    const text = kind === 'stream' ? TEXT.framesNet : TEXT.framesPc
    after('frames', live && ratio >= FRAMES_WARN, 0, ratio >= FRAMES_BAD ? 'bad' : 'warn', text)

    // 아래 셋은 송출 중일 때만 본다. 준비하는 동안 잔소리하지 않으려고
    const main = this.#hold('main', live && s.onMain, now)
    if (main !== undefined && s.hasAudio) {
      const from = Math.max(main, this.#lastSound)
      if (now - from >= SILENT_MS)
        out.push({ id: 'silence', level: 'bad', text: TEXT.silent, at: from })
    }
    if (!live) {
      this.#edges = []
      this.#loudAt = undefined
    } else if (this.#loudAt !== undefined && now - this.#lastEdge >= LOUD_CLEAR_MS)
      this.#loudAt = undefined
    if (this.#loudAt !== undefined)
      out.push({ id: 'loud', level: 'warn', text: TEXT.loud, at: this.#loudAt })
    if (main !== undefined) {
      // 그림을 못 받는 동안은 멈췄다고 하지 않는다. 마지막으로 받은 그림까지만 센다
      const from = Math.max(main, this.#shot.since)
      if (this.#shot.at - from >= FROZEN_MS)
        out.push({ id: 'frozen', level: 'warn', text: TEXT.frozen, at: from })
    }
    return out
  }
}
