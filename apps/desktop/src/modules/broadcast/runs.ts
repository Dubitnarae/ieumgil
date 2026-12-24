// 예배 종류와 회차. 예배 종류는 요일·시각·재생목록 같은 설정이고, 회차는 그 예배를 하는 날마다 하나다.
// 회차에 적힌 유튜브 방송 ID 가 곧 "이음길이 만든 방송"의 목록이다. 여기 없는 방송은 고치거나 지우지 않는다(절대 규칙 5).
// 상태판은 1초에 10번까지 만들어지므로, 켤 때 모두 읽어 두고 바뀔 때만 DB 에 쓴다.
import {
  PRIVACIES,
  type Privacy,
  type ServiceSettings,
  type StepId,
  type StepResult,
  type TodoId,
} from '../../../../../packages/shared/api.ts'
import type { Db } from '../../db/db.ts'
import { rec } from './youtube-api.ts'

const DAY = 86_400_000
// shortcut: 한국 시각(+09:00, 서머타임 없음)으로 고정한다. 다른 나라에서 쓰게 되면 시간대를 예배 종류에 둔다
const OFFSET = 9 * 3_600_000

/** 한국 시각으로 '2026-12-27T11:30:00+09:00' */
export const kst = (t: number) => `${new Date(t + OFFSET).toISOString().slice(0, 19)}+09:00`
export const dayOf = (t: number) => kst(t).slice(0, 10)

/** 처음 값. 비공개 시험을 통과한 뒤에 사람이 설정에서 공개로 바꾼다 */
// shortcut: 예배 종류는 이것 하나만 다룬다. 예배를 더하는 Phase 12 에서 여럿 가운데 지금 회차를 고르게 한다
export const SUNDAY2: ServiceSettings = {
  id: 'sunday2',
  name: '주일2부예배',
  weekday: 0,
  start: '11:30',
  end: '13:00',
  playlist: '2부주일예배',
  privacy: 'private',
  category: '',
  description: '',
  preacher: '',
  role: '',
  church: '',
  cardName: '주일예배',
}

/** t 때 다룰 회차의 날짜(한국 시각). 오늘이 그 요일이고 끝나기 전이면 오늘, 아니면 다음 그 요일이다.
 *  방송을 만든 날(made)은 자정까지 오늘이다. 늦게 끝날 수도 있고, 끝난 뒤에 썸네일을 바꾸기 때문이다 */
export function runDay(
  t: number,
  { weekday, end }: Pick<ServiceSettings, 'weekday' | 'end'>,
  made: (day: string) => boolean,
) {
  const wait = (weekday - new Date(t + OFFSET).getUTCDay() + 7) % 7
  const over = wait === 0 && kst(t).slice(11, 16) >= end && !made(dayOf(t))
  return dayOf(t + (over ? 7 : wait) * DAY)
}

/** 만들기를 부르기 직전에 적어 두는 것. 답을 못 받았으면 이것으로 유튜브 목록에서 찾는다 */
export type Attempt = {
  /** 유튜브 시계로 부른 때 */
  at: number
  title: string
  /** 예정 시각 */
  start: number
  privacy: Privacy
}
export type Run = {
  /** '2026-12-27 sunday2'. 끝난 뒤 같은 날 방송을 또 만들면 '2026-12-27 sunday2 2' */
  key: string
  service: string
  /** '2026-12-27' */
  day: string
  /** 예정 / 준비됨 / 송출 중 / 마침 / 유튜브에서 지움. 준비 중인지는 저장하지 않는다(껐다 켜면 영원히 준비 중으로 남는다) */
  state: 'planned' | 'ready' | 'live' | 'done' | 'removed'
  /** 이음길이 만든 유튜브 방송. 없으면 빈 글 */
  broadcastId: string
  /** 그 방송을 만든 채널 */
  channelId: string
  /** 방송을 만든 때(유튜브 시계) */
  madeAt: number
  attempt?: Attempt
  /** 방송이 걸린 전용 스트림의 ID */
  streamId: string
  /** 유튜브에 있는 제목 */
  title: string
  /** 이음길이 넣은 공개 범위. 설정이 이것과 달라졌을 때만 고친다(스튜디오에서 사람이 바꾼 것은 그대로 둔다) */
  privacy: Privacy | ''
  /** 유튜브에서 읽은 공개 범위와 읽은 때 */
  seen?: { privacy: string; at: number }
  /** 유튜브에 올린 썸네일의 지문 */
  uploaded: string
  /** 마지막으로 [방송 준비]를 누른 때. 누른 적이 없으면 0 */
  pressedAt: number
  /** 그때 한 단계의 결과. 아직 하지 않은 단계는 없다 */
  steps: Partial<Record<StepId, StepResult>>
  sermon: string
  passage: string
  preacher: string
  /** 넣어 둔 썸네일 그림의 파일 이름과 지문 */
  thumbnail?: { file: string; sha: string }
  /** 송출을 시작한 때와 [방송 종료]를 누른 때(유튜브 시계). 아직이면 0.
   *  송출 중인데 endedAt 이 있으면 OBS 만 멈추고 유튜브는 마감하지 못한 것이다 */
  startedAt: number
  endedAt: number
  /** 가장 많을 때 본 사람 수 */
  peak: number
  /** 본 화면이 처음 나간 때. 아직이면 0 */
  mainAt: number
  /** 마지막에 본 화면이 나가고 있었는지. 송출이 끊겼다 다시 이을 때 그 화면부터 보낸다 */
  onMain: boolean
  /** [설교 시작]과 [설교 끝]을 누른 때. 아직이면 0 */
  sermonAt: number
  sermonEnd: number
  /** 예배 후 할 일 가운데 한 것 */
  did: TodoId[]
  /** 마지막으로 저장한 때 */
  at: number
}

/** 유튜브에 만든 방송이 없을 때의 값 */
export const noBroadcast = () => ({
  broadcastId: '',
  madeAt: 0,
  attempt: undefined,
  streamId: '',
  title: '',
  privacy: '' as const,
  seen: undefined,
  uploaded: '',
  startedAt: 0,
  endedAt: 0,
  peak: 0,
  mainAt: 0,
  onMain: false,
  sermonAt: 0,
  sermonEnd: 0,
})
export const newRun = (service: string, day: string): Run => ({
  key: `${day} ${service}`,
  service,
  day,
  state: 'planned',
  channelId: '',
  ...noBroadcast(),
  pressedAt: 0,
  steps: {},
  sermon: '',
  passage: '',
  preacher: '',
  did: [],
  at: 0,
})

const NAMES: Record<Exclude<keyof ServiceSettings, 'id'>, string> = {
  name: '이름',
  weekday: '요일',
  start: '시작 시각',
  end: '끝 시각',
  playlist: '재생목록',
  privacy: '공개 범위',
  category: '카테고리',
  description: '설명',
  preacher: '설교자',
  role: '직분',
  church: '교회 이름',
  cardName: '썸네일 예배 이름',
}

/** 화면에서 온 예배 종류를 검사한다. id 는 바꿀 수 없다 */
function check(raw: unknown, id: string): ServiceSettings {
  const i = rec(raw)
  const line = (v: unknown, min: number, max: number, why: string) => {
    const text = typeof v === 'string' ? v.trim() : undefined
    if (text === undefined || text.length < min || text.length > max || /[<>\p{Cc}]/u.test(text))
      throw new Error(why)
    return text
  }
  const clock = (v: unknown) => {
    if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))
      throw new Error('시각은 11:30 처럼 적어 주세요.')
    return v
  }
  const { weekday, privacy, category, description } = i
  if (!Number.isInteger(weekday) || (weekday as number) < 0 || (weekday as number) > 6)
    throw new Error('요일을 골라 주세요.')
  if (typeof privacy !== 'string' || !Object.hasOwn(PRIVACIES, privacy))
    throw new Error('공개 범위를 골라 주세요.')
  if (typeof category !== 'string' || !/^\d{0,3}$/.test(category))
    throw new Error('카테고리는 숫자로 적거나 비워 두세요.')
  // 유튜브의 한도는 글자 수다. .length 로 재면 지난 방송에서 가져온 이모지 많은 설명을 저장하지 못한다
  if (typeof description !== 'string' || !/^[^<>]{0,5000}$/u.test(description))
    throw new Error('설명은 5,000자까지이고 < 와 > 는 쓸 수 없습니다.')
  const next: ServiceSettings = {
    id,
    name: line(i.name, 1, 50, '예배 이름은 1~50자이고 < 와 > 는 쓸 수 없습니다.'),
    weekday: weekday as number,
    start: clock(i.start),
    end: clock(i.end),
    playlist: line(i.playlist, 1, 50, '재생목록 이름은 1~50자이고 < 와 > 는 쓸 수 없습니다.'),
    privacy: privacy as Privacy,
    category,
    description,
    preacher: line(i.preacher, 0, 40, '설교자는 40자까지이고 < 와 > 는 쓸 수 없습니다.'),
    role: line(i.role, 0, 20, '직분은 20자까지이고 < 와 > 는 쓸 수 없습니다.'),
    church: line(i.church, 0, 30, '교회 이름은 30자까지이고 < 와 > 는 쓸 수 없습니다.'),
    cardName: line(i.cardName, 0, 30, '썸네일 예배 이름은 30자까지이고 < 와 > 는 쓸 수 없습니다.'),
  }
  if (next.end <= next.start) throw new Error('끝 시각은 시작 시각보다 뒤여야 합니다.')
  return next
}

export type Runs = ReturnType<typeof openRuns>

/** automation: 이 예배의 시간표와 버튼 묶음. automation.ts 가 검사하고 쓴다 */
type Kept = { settings: ServiceSettings; automation?: unknown }

export function openRuns(db: Db, now: () => number) {
  const saved = JSON.parse(db.getService(SUNDAY2.id) ?? '{}') as Partial<Kept>
  let kept: Kept = { ...saved, settings: { ...SUNDAY2, ...saved.settings } }
  function keep(patch: Partial<Kept>) {
    const next = { ...kept, ...patch }
    db.putService(SUNDAY2.id, JSON.stringify(next))
    kept = next
  }
  // shortcut: 회차를 모두 메모리에 둔다(한 해에 50개쯤). 예배가 늘어 느려지면 지난 회차는 볼 때만 읽는다
  const runs = new Map(
    db.runs().map((r): [string, Run] => [
      r.key,
      {
        ...newRun(r.service, r.day),
        ...JSON.parse(r.data),
        key: r.key,
        state: r.state,
        broadcastId: r.broadcast_id,
        at: r.at,
      },
    ]),
  )
  /** 그날의 회차 key 를 차례대로. n 은 1부터 */
  const keyOf = (day: string, n: number) => `${day} ${kept.settings.id}${n > 1 ? ` ${n}` : ''}`
  /** 그날 만든 회차의 수 */
  function count(day: string) {
    let n = 0
    while (runs.has(keyOf(day, n + 1))) n++
    return n
  }
  return {
    service: () => kept.settings,
    /** 검사해서 저장하고, 바뀐 것의 이름을 돌려준다 */
    saveService(raw: unknown): string[] {
      const was = kept.settings
      const next = check(raw, was.id)
      const keys = Object.keys(NAMES) as (keyof typeof NAMES)[]
      const changed = keys.filter((k) => next[k] !== was[k])
      if (changed.length) keep({ settings: next })
      return changed.map((k) => NAMES[k])
    },

    automation: () => kept.automation,
    saveAutomation: (automation: unknown) => keep({ automation }),

    all: () => [...runs.values()],
    /** 그날의 마지막 회차 */
    get: (day: string) => runs.get(keyOf(day, count(day))),
    /** 방송이 끝난 날에 방송을 하나 더 하는 새 회차. 저장하지 않은 것이다 */
    again: ({ service, day, thumbnail }: Run): Run => ({
      ...newRun(service, day),
      key: keyOf(day, count(day) + 1),
      thumbnail,
    }),
    put(run: Run) {
      run.at = now()
      // 저장하지 못해도 켜져 있는 동안은 기억한다. 방금 만든 방송의 ID 를 잊으면 방송이 둘 생긴다
      runs.set(run.key, run)
      const { key, service, day, state, broadcastId, at, ...data } = run
      try {
        db.putRun({
          key,
          service,
          day,
          state,
          broadcast_id: broadcastId,
          data: JSON.stringify(data),
          at,
        })
      } catch {
        throw new Error('방송 준비 내용을 저장하지 못했습니다. PC의 저장 공간을 확인해 주세요.')
      }
    },
  }
}
