// 들어오는 사람 확인: 역할별 PIN, 12시간 접속, 여러 번 틀리면 잠금, 방송실 PC 의 설정 잠금.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { promisify } from 'node:util'
import { PC_NAME, SUPPORT_NAME } from '../../../../packages/shared/api.ts'
import { ROLES, type Role } from '../../../../packages/shared/module.ts'
import type { Db } from '../db/db.ts'

const SAVED = 'access'
const SESSION_MS = 12 * 3_600_000
const TRIES = 5
const LOCK_MS = 60_000
/** 관리자 일을 마지막으로 한 뒤 설정이 다시 잠기는 시간 */
const OPEN_MS = 10 * 60_000
const NAME_MAX = 20
const MIN_DIGITS: Record<Role, number> = { admin: 6, volunteer: 4, viewer: 4 }
/** 교회 밖의 문을 쓸 때 「보기」 PIN. 4자리면 1분에 5번씩 하루 남짓이면 모두 넣어 볼 수 있다 */
const OUTSIDE_DIGITS = 6
/** 방송실 PC 에서 틀린 횟수를 세는 자리 */
const PC = PC_NAME

/** 교회 밖의 문으로 들어온 기기의 자리. 터널을 지나와 주소를 알 수 없다 */
export const OUTSIDE = '교회 밖'

export type Session = { id: number; name: string; role: Role; ip: string; at: number }
/** door: 휴대폰용 문을 켜 두었는지, lock: 설정 잠금을 쓰는지, outside: 교회 밖의 문을 켜 두었는지,
 *  long: 「보기」 PIN 이 교회 밖의 문에 쓸 만큼 긴지(뒤의 둘은 0.8.0 까지 없음) */
type Saved = {
  salt: string
  hash: Partial<Record<Role, string>>
  door: boolean
  lock: boolean
  outside?: boolean
  long?: boolean
}

const hashPin = async (pin: string, salt: string) =>
  (await promisify(scrypt)(pin, salt, 32)) as Buffer

/** 공유기 안쪽 주소인지(사설 IPv4) */
export const isLan = (ip = '') =>
  isIPv4(ip) && /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)

export type Access = ReturnType<typeof createAccess>

/** steady: 흐른 시간만 재는 시계. PC 시계를 맞춰도 잠금과 접속 시간이 튀지 않게 한다 */
export function createAccess(db: Db, steady: () => number = () => performance.now()) {
  const fresh = (): Saved => ({
    ...{ salt: randomBytes(16).toString('hex'), hash: {} },
    ...{ door: false, lock: false, outside: false, long: false },
  })
  let saved: Saved = JSON.parse(db.getSetting(SAVED) ?? 'null') ?? fresh()
  const save = (patch: Partial<Saved>) => {
    const next = { ...saved, ...patch }
    db.setSetting(SAVED, JSON.stringify(next))
    saved = next
  }
  // shortcut: 접속은 메모리에만 있어 이음길을 다시 켜면 PIN 을 다시 넣는다. 불편하면 DB 에 저장한다
  const sessions = new Map<string, Session & { from: number }>()
  // shortcut: 주소마다 따로 센다. 주소를 바꿔 가며 맞히는 사람이 걱정되면 모두 합친 한도를 둔다
  const tries = new Map<string, { count: number; at: number; told: boolean }>()
  let lastId = 0
  let openUntil = -Infinity

  const roleOf = async (pin: string): Promise<Role | undefined> => {
    const given = await hashPin(pin, saved.salt)
    // 기다리는 사이에 바꾼 PIN 으로 견준다. 먼저 읽어 두면 방금 지운 PIN 으로 들어온다
    const { hash } = saved
    return (Object.keys(hash) as Role[]).find((r) =>
      timingSafeEqual(given, Buffer.from(hash[r]!, 'hex')),
    )
  }
  const alive = (s: { from: number }) => steady() - s.from < SESSION_MS
  const drop = (test: (s: Session & { from: number }) => boolean) => {
    for (const [token, s] of sessions) if (test(s)) sessions.delete(token)
  }

  /** PIN 의 역할. want 가 있으면 그 역할이어야 한다 */
  async function check(from: string, pin: unknown, onLock: () => void, want?: Role) {
    for (const [ip, t] of tries) if (steady() - t.at >= LOCK_MS) tries.delete(ip)
    const t = tries.get(from) ?? { count: 0, at: 0, told: false }
    if (t.count >= TRIES) throw new Error('PIN을 여러 번 틀렸습니다. 1분 뒤에 다시 해 주세요.')
    // 여러 개를 한꺼번에 보내도 세도록 확인하기 전에 먼저 센다
    t.count++
    t.at = steady()
    tries.set(from, t)
    const role = await roleOf(String(pin ?? '').slice(0, 12))
    if (!role || (want && role !== want)) {
      if (t.count >= TRIES && !t.told) {
        t.told = true
        onLock()
      }
      throw new Error('PIN이 맞지 않습니다.')
    }
    // 이번 것만 뺀다. 0 으로 되돌리면 낮은 역할의 PIN 을 사이사이에 넣어 끝없이 맞혀 볼 수 있다
    t.count--
    return role
  }

  return {
    pins: () => Object.keys(saved.hash) as Role[],
    door: () => saved.door,
    setDoor: (door: boolean) => save({ door }),
    outside: () => !!saved.outside,
    setOutside(outside: boolean) {
      if (outside && !saved.hash.viewer)
        throw new Error(`먼저 위에서 「보기」 PIN을 ${OUTSIDE_DIGITS}자리 이상으로 정해 주세요.`)
      // 0.8.0 까지 정한 것은 길이를 적어 두지 않았고, 저장한 값으로는 알 수 없다
      if (outside && !saved.long)
        throw new Error(
          `위에서 「보기」 PIN을 ${OUTSIDE_DIGITS}자리 이상으로 다시 저장해 주세요. 쓰던 것이 ${OUTSIDE_DIGITS}자리 이상이면 같은 것을 넣어도 됩니다.`,
        )
      save({ outside })
    },
    sessions: (): Session[] => [...sessions.values()].filter(alive),
    valid: (s: Session) => [...sessions.values()].some((x) => x === s && alive(x)),

    /** 빈 글이면 그 역할의 접속을 막는다. 바꾸면 그 역할로 들어온 기기는 다시 PIN 을 넣어야 한다 */
    async savePin(role: Role, pin: unknown) {
      if (!Object.hasOwn(ROLES, role)) throw new Error('모르는 역할입니다.')
      let made: string | undefined
      if (pin === '') {
        if (role === 'admin' && saved.lock) throw new Error('먼저 설정 잠금을 꺼 주세요.')
        if (role === 'viewer' && saved.outside)
          throw new Error('먼저 「교회 밖에서 보기」를 꺼 주세요.')
      } else {
        const away = role === 'viewer' && saved.outside
        const least = away ? OUTSIDE_DIGITS : MIN_DIGITS[role]
        if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin) || pin.length < least)
          throw new Error(`${ROLES[role]} PIN은 숫자 ${least}–12자리로 정해 주세요.`)
        made = (await hashPin(pin, saved.salt)).toString('hex')
        const used = (Object.keys(saved.hash) as Role[]).find((r) => saved.hash[r] === made)
        if (used && used !== role) throw new Error(`${ROLES[used]}와 다른 PIN을 써 주세요.`)
      }
      // 기다린 뒤의 값에 더한다. 두 역할을 거의 함께 저장해도 하나가 사라지지 않게
      const hash = { ...saved.hash, [role]: made }
      if (!made) delete hash[role]
      save(role === 'viewer' ? { hash, long: String(pin).length >= OUTSIDE_DIGITS } : { hash })
      drop((s) => s.role === role)
    },

    async login(ip: string, rawName: unknown, pin: unknown, onLock: () => void) {
      // 모양이 다른 빈칸이나 보이지 않는 글자로 「방송실 PC」처럼 보이는 이름을 만들지 못하게
      const name = String(rawName ?? '')
        .normalize('NFKC')
        .replace(/[\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, NAME_MAX)
      if (!name) throw new Error('누구인지 알 수 있게 이름을 적어 주세요.')
      const role = await check(ip, pin, onLock, ip === OUTSIDE ? 'viewer' : undefined)
      drop((s) => !alive(s))
      // 기록에서 누가 했는지 헷갈리지 않게 같은 이름에는 번호를 붙인다
      const used = [PC_NAME, SUPPORT_NAME, '이음길', ...[...sessions.values()].map((s) => s.name)]
      let unique = name
      for (let n = 2; used.includes(unique); n++) unique = `${name} ${n}`
      const token = randomBytes(32).toString('base64url')
      const session = { id: ++lastId, name: unique, role, ip, at: Date.now(), from: steady() }
      sessions.set(token, session)
      return { token, session: session as Session }
    },
    /** 교회 안에서 받은 열쇠는 밖에서 쓸 수 없다. 관리자의 것일 수 있다 */
    resume(token: unknown, ip: string): Session | undefined {
      const s = sessions.get(String(token))
      return s && alive(s) && (s.ip === OUTSIDE) === (ip === OUTSIDE) ? s : undefined
    },
    kick: (id: number) => drop((s) => s.id === id),

    lock: () => saved.lock,
    /** 방송실 PC 창의 역할. 설정을 잠가 두면 관리자 PIN 을 넣을 때까지 봉사자다 */
    pcRole: (): Role => (saved.lock && steady() >= openUntil ? 'volunteer' : 'admin'),
    setLock(lock: boolean) {
      if (lock && !saved.hash.admin) throw new Error('먼저 관리자 PIN을 정해 주세요.')
      save({ lock })
      // 켜 놓고 자리를 뜨는 일이 많아 바로 잠근다
      openUntil = -Infinity
    },
    async unlock(pin: unknown, onLock: () => void) {
      await check(PC, pin, onLock, 'admin')
      openUntil = steady() + OPEN_MS
    },
    lockNow: () => void (openUntil = -Infinity),
    /** 방송실 PC 에서 관리자 일을 했으니 잠기는 때를 미룬다 */
    touch() {
      if (steady() < openUntil) openUntil = steady() + OPEN_MS
    },
    /** 관리자 PIN 을 잊었을 때: PIN, 문(교회 밖의 것도), 잠금을 처음으로 되돌린다 */
    reset() {
      sessions.clear()
      save(fresh())
    },
  }
}
