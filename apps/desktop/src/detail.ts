// 상세 기록(record.ts)에 넘기기 전에 하는 일: 비밀값 빼기, 상태판을 작은 값으로 나누기.
// 무엇을 적는지는 docs/RECORD.md 의 표에 있다. 값을 더하면 표도 고친다.
import { createHash } from 'node:crypto'
import type { Api, Board } from '../../../packages/shared/api.ts'
import type { Log } from './log.ts'
import type { Recorder } from './record.ts'

/** 이름에 이런 말이 든 글은 비밀일 수 있다. ingestionInfo 는 유튜브 답에서 스트림 키가 든 칸 */
const SECRET =
  /key|password|passwd|pass$|pwd|token|secret|auth(?!or)|bearer|cookie|credential|^pin|pin$|ingestionInfo/i
/** 주소에는 계정과 열쇠가 들어 있을 수 있어 서버 이름까지만 남긴다 */
const cutLinks = (text: string) =>
  text.replace(/\b([a-z][a-z\d+.-]*:\/\/)([^\s"'<>]+)/gi, (_, scheme: string, rest: string) => {
    const [all] = /^[^/?#]*/.exec(rest)!
    const host = all.slice(all.lastIndexOf('@') + 1)
    return `${scheme}${host}${rest.length > all.length + 1 ? '/…' : ''}`
  })

/** 밖(OBS, 플러그인, 유튜브)에서 온 값에서 비밀일 수 있는 것을 지운다. links: 글 속의 주소도 줄일지 */
export function bare(value: unknown, links = true): unknown {
  if (typeof value === 'string') return links ? cutLinks(value) : value
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => bare(v, links))
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      const hidden = SECRET.test(k) && (typeof v === 'string' || k === 'ingestionInfo')
      return [k, hidden ? '…' : bare(v, links)]
    }),
  )
}
/** 교회 밖에서 보기와 원격 지원의 링크는 # 뒤에 열쇠가 있다 */
export const noLinks = (text: string) => text.replace(/https?:\/\/\S*#\S*/g, '(링크)')
/** 그림은 커서 지문과 크기만 적는다 */
export const sign = (image: string) => ({
  sha: createHash('sha1').update(image).digest('hex').slice(0, 12),
  bytes: image.length,
})

/** 기본 로그에 적는 줄을 상세 기록에도 적는다 */
export const logTo = (log: Log, record: Recorder): Log => ({
  ...log,
  add(kind, data) {
    log.add(kind, data)
    record.add('log', { kind, ...data })
  },
})

/** 이름 앞에 prefix 를 붙인다. clear 는 여기로 적은 상태를 모두 없어진 것으로 적는다 */
export function scoped(record: Recorder, prefix: string) {
  const names = new Set<string>()
  return {
    ...record,
    set(values: Record<string, unknown>) {
      const all = Object.entries(values).map(([k, v]) => [prefix + k, v] as const)
      for (const [k] of all) names.add(k)
      record.set(Object.fromEntries(all))
    },
    add: (kind: string, data?: unknown) => record.add(prefix + kind, data),
    clear: () => record.set(Object.fromEntries([...names].map((k) => [k, undefined]))),
  }
}

/** 한 묶음을 통째로 바꾼다. 앞에는 있었는데 이번에 없는 이름은 없어진 것으로 적는다 */
export function keeper(record: Recorder) {
  const had = new Map<string, string[]>()
  return (group: string, values: Record<string, unknown>) => {
    const next: Record<string, unknown> = {}
    for (const k of had.get(group) ?? []) next[k] = undefined
    had.set(
      group,
      Object.keys(values).map((k) => `${group}/${k}`),
    )
    for (const k in values) next[`${group}/${k}`] = values[k]
    record.set(next)
  }
}

/** 상태판을 바뀐 칸만 적히게 나눈다. 송출 중에는 1초에 10번 새로 만들어진다 */
export function boardValues({ overall, alerts, prompts, modules }: Board) {
  const values: Record<string, unknown> = { overall, alerts, prompts }
  modules.forEach(({ info, status }, n) => {
    const { metrics, alerts, actions, ...head } = status
    const at = `module/${info.id}`
    values[at] = { n, info, ...head, order: metrics.map((m) => m.id) }
    values[`${at}/alerts`] = alerts
    values[`${at}/actions`] = actions
    for (const m of metrics) values[`${at}/metrics/${m.id}`] = m
  })
  return values
}

type Call = {
  /** 남길 인자. 없으면 적지 않는다 */
  args?: (args: unknown[]) => unknown
  /** 답도 남길지 */
  answer?: boolean
}
const all: Call = { args: (a) => a, answer: true }
/** 답이 그림이나 긴 글이거나, 링크가 들어 있다 */
const noAnswer: Call = { args: (a) => a }
/** 인자가 비밀이다 */
const noArgs: Call = { answer: true }
/** 화면이 되풀이해 읽기만 하는 것. 그 값은 상태로 적는다 */
const READ = null
const size = (v: unknown) => ({ bytes: String(v ?? '').length })
const given = (v: unknown) => (v ? '(넣음)' : '(비움)')

/** 화면이 부르는 기능마다 기록에 남길 것. 새 기능을 더하면 여기서 정해야 타입 검사를 지난다 */
const CALLS: Record<keyof Api, Call | null> = {
  ...{ run: all, press: all, automation: READ, saveAutomation: all, answerPrompt: all },
  ...{ hushAlert: all, telegram: READ, testTelegram: all, setSummary: all },
  saveTelegram: { args: ([token]) => [given(token)], answer: true },
  ...{ autoStart: READ, setAutoStart: all, journal: READ, runs: READ, report: READ, setTodo: all },
  ...{ exportJournal: noAnswer, backup: noAnswer, setRecord: all },
  restoreBackup: { args: ([file, yes]) => [size(file), yes], answer: true },
  // 기본 로그의 ui-error 로 적힌다
  logError: READ,
  settings: READ,
  // password 는 bare 가 가린다
  ...{ saveObs: all, saveSubtitle: all, showProgram: all, phoneScreen: all, obsChoices: READ },
  ...{ preview: READ, youtube: READ, streamKey: READ, saveGoogleKey: noArgs, youtubeLogin: all },
  ...{ youtubeCancel: all, youtubeConfirm: all, youtubeDisconnect: all, makeStreamKey: all },
  ...{ putStreamKey: all, restoreStreamKey: all, services: READ, saveService: all },
  ...{ addService: all, serviceTodos: READ, removeService: all, pickService: all },
  ...{ lastBroadcast: all, today: READ, checks: READ, recheck: all, shots: READ, shotImage: READ },
  ...{ thumbnail: READ, setDemo: all, update: READ, checkUpdate: all, downloadUpdate: all },
  setThumbnail: { args: ([image, shot]) => [image && sign(String(image)), shot], answer: true },
  ...{ cutState: READ, loadCutter: all, cutOut: noAnswer, lastPerson: READ, access: READ },
  savePin: { args: ([role, pin]) => [role, given(pin)] },
  ...{ setDoor: noAnswer, setOutside: noAnswer, setLock: noAnswer, unlock: noArgs, lockNow: all },
  kick: all,
  login: { args: ([name]) => [String(name).slice(0, 40)] },
  ...{ resume: noArgs, logout: all, outside: READ, startSupport: all, stopSupport: all },
  ...{ answerSupport: all, enter: noArgs, say: all, suggest: all },
}
/** 인자가 이보다 길면 길이만 적는다. 휴대폰이 큰 글을 되풀이해 보내 기록을 채우지 못하게 */
const ARGS_MAX = 20_000

/** 부른 기능 하나에서 남길 것. 남기지 않는 기능이면 undefined */
export function callOf(name: string, args: unknown[], value?: unknown) {
  const call = Object.hasOwn(CALLS, name) ? CALLS[name as keyof Api] : null
  if (!call) return
  const kept = bare(call.args?.(args))
  const long = JSON.stringify(kept)?.length ?? 0
  return {
    name,
    ...(kept !== undefined && { args: long > ARGS_MAX ? { bytes: long } : kept }),
    ...(call.answer && value !== undefined && { answer: bare(value) }),
  }
}
