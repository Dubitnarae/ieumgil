// 바깥 프로그램(소리지기 …)을 이음 규격으로 잇는다(docs/MODULES.md 2–3절).
// 프로그램이 남긴 카드를 읽어 1초마다 상태를 묻고, 동작을 전한다. 꺼지거나 규격을 어겨도 그 타일 하나만 바뀐다.
import { readFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import {
  IEUM,
  type ActionInfo,
  type ActionResult,
  type By,
  type Module,
  type ModuleInfo,
  type ModuleStatus,
  type Params,
  type PhoneScreen,
} from '../../../../packages/shared/module.ts'
import { isFile, isRunning, launchExe } from '../launch.ts'
import { NO_LOG, scrub, type Log } from '../log.ts'
import { NO_RECORD, type Recorder } from '../record.ts'

const EVERY_MS = 1000
const ASK_MS = 2000
/** Hub(20초)보다 먼저 답한다 */
const RUN_MS = 19_000
/** 이만큼 이어서 답이 없으면 꺼진 것으로 본다 */
const MISSES = 3
const LAUNCH_WAIT_MS = 20_000
const BODY = 512 * 1024
const LAUNCH = 'ieum.launch'

export type Program = {
  id: string
  /** 타일의 이름 */
  name: string
  /** 프로그램 이름 */
  program: string
  /** 켜도 되는 실행 파일의 이름. 카드에 다른 것이 적혀 있으면 켜지 않는다 */
  exe: string
  /** 이음 창구가 들어간 첫 버전 */
  since: string
  /** 다른 기기에서 여는 화면(그 프로그램에서 켜 두어야 열린다), 그때 넣을 것, 켜는 곳 */
  phone: { url: string; need: string; how: string }
}
export const SORIJIGI: Program = {
  ...{ id: 'sorijigi', name: '음향 · 소리지기', program: '소리지기' },
  ...{ exe: '소리지기.exe', since: '0.11.0' },
  phone: {
    url: ':8933/',
    need: '처음 열 때 소리지기의 PIN을 넣습니다.',
    how: '방송실 PC의 소리지기 설정에서 [원격 모드 켜기]를 누르면 여기서 열 수 있습니다.',
  },
}
export const BITGIL: Program = {
  ...{ id: 'bitgil', name: '조명 · 빛길', program: '빛길' },
  ...{ exe: '빛길.exe', since: '0.1.71' },
  phone: {
    url: ':8130/app/',
    need: '처음 열 때 빛길의 접속 코드 6자리를 넣습니다. 코드는 방송실 PC의 빛길 설정에 있습니다.',
    how: '방송실 PC의 빛길 설정에서 「폰 원격」을 켜면 여기서 열 수 있습니다.',
  },
}

export type Card = { version: string; url: string; token: string; ui: string; exe: string }

/** 답이 규격과 다름. 켜져는 있다 */
class Odd extends Error {}
type Bag = Record<string, unknown>
const bag = (v: unknown, what: string): Bag => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Odd(what)
  return v as Bag
}
const text = (v: unknown, max: number, what: string) => {
  if (typeof v !== 'string') throw new Odd(what)
  return v.slice(0, max)
}
const name = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !/^[\w.-]{1,60}$/.test(v)) throw new Odd(what)
  return v
}
const list = (v: unknown, max: number, what: string) => {
  if (!Array.isArray(v)) throw new Odd(what)
  return v.slice(0, max).map((x) => bag(x, what))
}
const time = (v: unknown, what: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Odd(what)
  return v
}
const oneOf = <T extends string>(v: unknown, all: readonly T[], what: string) => {
  if (!all.includes(v as T)) throw new Odd(what)
  return v as T
}

function readAction(a: Bag): ActionInfo {
  if (typeof a.auto !== 'boolean') throw new Odd('actions.auto')
  return {
    id: name(a.id, 'actions.id'),
    label: text(a.label, 60, 'actions.label'),
    auto: a.auto,
    ...(a.confirm ? { confirm: text(a.confirm, 500, 'actions.confirm') } : {}),
    ...(a.blocked ? { blocked: text(a.blocked, 300, 'actions.blocked') } : {}),
    ...(a.next === true && { next: true }),
    ...(typeof a.done === 'boolean' && { done: a.done }),
    ...(a.params !== undefined && {
      params: list(a.params, 10, 'actions.params').map((p) => ({
        id: name(p.id, 'params.id'),
        label: text(p.label, 60, 'params.label'),
        type: oneOf(p.type, ['text', 'choice'], 'params.type'),
        ...(p.optional === true && { optional: true }),
        ...(p.options !== undefined && {
          options: list(p.options, 200, 'params.options').map((x) => ({
            value: text(x.value, 200, 'options.value'),
            label: text(x.label, 100, 'options.label'),
          })),
        }),
      })),
    }),
  }
}

/** 밖에서 온 상태를 규격대로 읽는다. 모르는 칸은 버리고, 글은 길이를 자르고, 어긋나면 던진다 */
export function readStatus(raw: unknown): ModuleStatus {
  const s = bag(raw, 'status')
  return {
    level: oneOf(s.level, ['ok', 'warn', 'bad', 'off'], 'level'),
    headline: text(s.headline, 60, 'headline'),
    detail: text(s.detail, 200, 'detail'),
    metrics: list(s.metrics, 20, 'metrics').map((m) => ({
      id: name(m.id, 'metrics.id'),
      label: text(m.label, 60, 'metrics.label'),
      value: text(m.value, 60, 'metrics.value'),
      ...(m.sub !== undefined && { sub: text(m.sub, 100, 'metrics.sub') }),
      ...(m.level !== undefined && {
        level: oneOf(m.level, ['ok', 'warn', 'bad'], 'metrics.level'),
      }),
      ...(m.main === true && { main: true }),
      ...(m.bar !== undefined && {
        bar: Math.min(1, Math.max(0, time(m.bar, 'metrics.bar'))),
      }),
    })),
    alerts: list(s.alerts, 20, 'alerts').map((a) => ({
      id: name(a.id, 'alerts.id'),
      level: oneOf(a.level, ['warn', 'bad'], 'alerts.level'),
      text: text(a.text, 300, 'alerts.text'),
      at: time(a.at, 'alerts.at'),
      ...(a.once === true && { once: true }),
    })),
    actions: list(s.actions, 30, 'actions').map(readAction),
  }
}

export function readResult(raw: unknown): ActionResult {
  const r = bag(raw, 'run')
  const said = text(r.text, 1000, 'run.text')
  if (r.ok === true) return { ok: true, text: said, ...(r.already === true && { already: true }) }
  if (r.ok !== false) throw new Odd('run.ok')
  return { ok: false, need: 'no', text: said }
}

export type Fact = { at: number; text: string; ok: boolean }
export const readJournal = (raw: unknown): Fact[] =>
  list(raw, 50, 'journal').map((j) => ({
    at: time(j.at, 'journal.at'),
    text: text(j.text, 4000, 'journal.text'),
    ok: j.ok === true,
  }))

/** 카드가 없으면 undefined, 읽을 수 없는 카드면 던진다 */
export async function readCard(folder: string, id: string): Promise<Card | undefined> {
  let raw: string
  try {
    raw = await readFile(join(folder, `${id}.json`), 'utf8')
  } catch {
    return
  }
  const c = bag(JSON.parse(raw), 'card')
  if (c.ieum !== IEUM || c.id !== id) throw new Odd('card.ieum')
  const url = text(c.url, 100, 'card.url')
  // 이 PC 안의 프로그램에만 묻는다
  if (url && !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Odd('card.url')
  const ui = c.ui === undefined ? '' : text(c.ui, 300, 'card.ui')
  if (ui && !/^http:\/\/127\.0\.0\.1:\d+\//.test(ui)) throw new Odd('card.ui')
  return {
    ...{ url, ui },
    version: text(c.version, 30, 'card.version'),
    token: text(c.token, 200, 'card.token'),
    exe: c.exe === undefined ? '' : text(c.exe, 500, 'card.exe'),
  }
}

/** 창구에 묻는다. 글이 너무 길면 규격 어김으로 본다 */
export async function askProgram(
  card: Card,
  path: string,
  ms: number,
  body?: unknown,
): Promise<unknown> {
  const res = await fetch(`${card.url}/ieum/v1/${path}`, {
    signal: AbortSignal.timeout(ms),
    redirect: 'error',
    headers: { authorization: `Bearer ${card.token}`, 'content-type': 'application/json' },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  })
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of res.body ?? []) {
    parts.push(part)
    if ((size += part.length) > BODY) throw new Odd('너무 긴 답')
  }
  // 껐다 켜는 사이에 옛 열쇠로 물은 것일 수 있어 답이 없는 것과 같이 본다
  if (res.status === 401) throw new Error('열쇠가 맞지 않음')
  if (!res.ok) throw new Odd(`답 ${res.status}`)
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {
    throw new Odd('JSON 이 아님')
  }
}

type Options = {
  program: Program
  /** 연결 카드가 있는 폴더 */
  folder: string
  log?: Log
  record?: Recorder
  /** 아래는 시험용 */
  everyMs?: number
  askMs?: number
  exists?: (file: string) => boolean
  running?: (image: string) => Promise<boolean>
  launch?: (exe: string, cwd: string) => Promise<void>
}

export function createLinked(o: Options): Module {
  const { program: p, folder, log = NO_LOG, everyMs = EVERY_MS, askMs = ASK_MS } = o
  const { record = NO_RECORD } = o
  const { exists = isFile, running = isRunning, launch = launchExe } = o
  /** 이름에 조사를 붙인다: 소리지기를, 빛길을 */
  const nameWith = (pair: '이가' | '을를' | '은는' | '과와') =>
    p.program + pair[(p.program.charCodeAt(p.program.length - 1) - 0xac00) % 28 ? 0 : 1]
  let card: Card | undefined
  /** 마지막으로 받은 상태. 이어져 있을 때만 있다 */
  let seen: ModuleStatus | undefined
  let odd = false
  let misses = 0
  let launchedAt = -Infinity
  let said = ''
  let shown = ''
  let closed = false
  let timer: NodeJS.Timeout | undefined
  let tell = () => {}

  const note = (state: string, why = '') => {
    if (state === said) return
    said = state
    log.add('linked', { program: p.id, state, version: card?.version, ...(why && { why }) })
  }
  async function look() {
    try {
      card = await readCard(folder, p.id)
      if (!card?.url) {
        seen = undefined
        odd = false
        misses = 0
        return note(card ? 'closed' : 'none')
      }
      const next = readStatus(await askProgram(card, 'status', askMs))
      seen = next
      odd = false
      misses = 0
      launchedAt = -Infinity
      note('on')
    } catch (e) {
      if (e instanceof Odd || e instanceof SyntaxError) {
        seen = undefined
        odd = true
        misses = 0
        return note('odd', scrub(e.message))
      }
      // 한두 번 늦은 것으로 타일이 깜빡이지 않게 한다
      if (++misses < MISSES) return
      seen = undefined
      odd = false
      note('lost', scrub((e as Error).name))
    }
  }
  async function poll() {
    const from = performance.now()
    await look()
    if (closed) return
    // 카드의 열쇠와 화면 주소(접속 코드가 들어 있다)는 적지 않는다
    const { version, url, exe } = card ?? {}
    const ms = Math.round(performance.now() - from)
    record.set({ [`linked/${p.id}`]: { state: said, misses, ms, version, url, exe } })
    const now = JSON.stringify([status(), info.ui])
    if (now !== shown) {
      shown = now
      tell()
    }
    timer = setTimeout(poll, everyMs)
  }

  /** [켜기]로 실행할 파일. 카드에 적힌 것이 그 프로그램일 때만 */
  const exe = () => (card && win32.basename(card.exe) === p.exe ? card.exe : '')
  const turnOn = (): ActionInfo[] =>
    exe() ? [{ id: LAUNCH, label: `${p.program} 켜기`, auto: true, done: !!seen }] : []

  function status(): ModuleStatus {
    if (seen) return { ...seen, actions: [...turnOn(), ...seen.actions] }
    const none = { metrics: [], alerts: [], actions: turnOn() }
    if (odd)
      return {
        ...none,
        level: 'warn',
        headline: '규격이 맞지 않음',
        detail: `${nameWith('과와')} 이음길을 새 버전으로 맞춰 주세요`,
      }
    return card
      ? {
          ...none,
          level: 'off',
          headline: '꺼짐',
          detail: `${nameWith('을를')} 켜면 저절로 이어집니다`,
        }
      : {
          ...none,
          level: 'off',
          headline: '연결 전',
          detail: `${p.program} ${p.since}부터, 한 번 켜면 이어집니다`,
        }
  }

  const no = (said: string): ActionResult => ({ ok: false, need: 'no', text: said })
  async function start(): Promise<ActionResult> {
    if (seen) return { ok: true, already: true, text: `${nameWith('이가')} 이미 켜져 있습니다.` }
    if (performance.now() - launchedAt < LAUNCH_WAIT_MS)
      return {
        ok: true,
        already: true,
        text: `${nameWith('을를')} 켜는 중입니다. 잠시 기다려 주세요.`,
      }
    const file = exe()
    if (!file || !exists(file)) return no(`${nameWith('을를')} 찾지 못했습니다. 직접 켜 주세요.`)
    if (await running(p.exe))
      return no(
        `${nameWith('은는')} 켜져 있는데 이어지지 않습니다. ${nameWith('을를')} 껐다 켜 주세요.`,
      )
    try {
      await launch(file, win32.dirname(file))
    } catch (e) {
      log.add('linked-launch-fail', { program: p.id, error: scrub((e as Error).message) })
      return no(`${nameWith('을를')} 켜지 못했습니다. 직접 켜 주세요.`)
    }
    launchedAt = performance.now()
    return { ok: true, text: `${nameWith('을를')} 켰습니다. 곧 이어집니다.` }
  }
  async function run(action: string, params: Params, by: By): Promise<ActionResult> {
    if (action === LAUNCH) return start()
    if (!card?.url) return no(`${nameWith('이가')} 꺼져 있습니다.`)
    try {
      return readResult(await askProgram(card, 'run', RUN_MS, { action, params, by }))
    } catch (e) {
      log.add('linked-run-fail', { program: p.id, action, error: scrub((e as Error).message) })
      return no(`${p.program}의 답을 받지 못했습니다. 실제로 됐는지 ${p.program}에서 봐 주세요.`)
    }
  }

  const info: ModuleInfo = {
    id: p.id,
    name: p.name,
    get version() {
      return seen && card?.version
    },
    get ui() {
      return (seen && card?.ui) || undefined
    },
  }
  /** 그 프로그램에서 원격을 켜 두었는지는 화면이 열리는지로 안다. 카드의 화면 주소에는 접속 코드가 있어 쓰지 않는다 */
  async function phone(): Promise<PhoneScreen> {
    const { url, need, how } = p.phone
    try {
      const res = await fetch(`http://127.0.0.1${url}`, { signal: AbortSignal.timeout(askMs) })
      await res.body?.cancel()
      if (res.ok) return { url, note: need }
    } catch {
      // 꺼져 있다
    }
    return { url: '', note: how }
  }
  void poll()
  return {
    info,
    phone,
    status,
    onChange: (f) => void (tell = f),
    run,
    async journal(from, to) {
      if (!seen || !card) return []
      const facts = readJournal(await askProgram(card, `journal?from=${from}&to=${to}`, askMs))
      record.add('linked.journal', { id: p.id, from, to, facts })
      return facts
    },
    close() {
      closed = true
      clearTimeout(timer)
    },
  }
}
