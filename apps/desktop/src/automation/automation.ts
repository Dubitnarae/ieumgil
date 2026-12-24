// 시간표: 정한 시각이 되면 모든 화면에 묻거나(물어보기), 미리 알리고 저절로 실행한다(자동).
// 어느 쪽이든 버튼 묶음을 거쳐 Hub.run 으로만 실행한다. 이음길이 켜져 있어야 돈다.
// 같은 줄은 예배 날마다 한 번만 한다. 그날의 결과를 DB 에 적어 껐다 켜도 다시 하지 않는다.
import {
  BUTTONS,
  MODES,
  type Automation,
  type AutomationView,
  type ButtonId,
  type Confirmed,
  type JournalItem,
  type Me,
  type Prompt,
  type Rule,
  type RuleResult,
  type Step,
} from '../../../../packages/shared/api.ts'
import type {
  ActionResult,
  Alert,
  By,
  Module,
  ModuleStatus,
  Params,
} from '../../../../packages/shared/module.ts'
import type { Db, RuleRow } from '../db/db.ts'
import { asks, type Hub } from '../hub/hub.ts'
import { scrub, type Log } from '../log.ts'
import type { BroadcastModule } from '../modules/broadcast/broadcast.ts'
import { short } from '../modules/broadcast/prepare.ts'
import { dayOf } from '../modules/broadcast/runs.ts'
import { createButtons, isButton, isOwn } from './buttons.ts'

const MIN = 60_000
/** 자동으로 실행하기 전에 알리는 시간. 방송 종료는 되돌릴 수 없어 더 길다 */
const LEAD_MS = 30_000
const LEAD_END_MS = 60_000
const LATER_MIN = 5
const LATER_END_MIN = 10
/** 실패하거나 놓쳤다는 경고를 두는 시간 */
const TOLD_MS = 30 * MIN
const STEPS_MAX = 10
const IDS = Object.keys(BUTTONS) as ButtonId[]
/** 이음길이 스스로 실행할 때의 이름 */
const SELF: By = { name: '이음길', role: 'admin', how: 'auto' }

const rule = (button: ButtonId, at: string, mode: Rule['mode'], lateMin = 10): Rule => ({
  button,
  at,
  mode,
  lateMin,
})
/** 주일2부예배의 처음 값. 방송 준비는 제목을 적는 시간이, 방송 종료는 예배가 길어지는 때가 있어 더 기다린다 */
export const RULES: Rule[] = [
  rule('obs.launch', '10:40', 'off'),
  rule('prepare', '10:50', 'ask', 30),
  rule('start', '11:20', 'ask'),
  rule('worship', '11:30', 'ask'),
  rule('sermon', '11:50', 'off'),
  rule('sermonEnd', '12:30', 'off'),
  rule('end', '13:00', 'ask', 30),
]
const ownStep = (button: ButtonId): Step => ({
  module: 'broadcast',
  action: button,
  label: BUTTONS[button],
  params: {},
  must: true,
})
const STEPS = Object.fromEntries(IDS.map((id) => [id, [ownStep(id)]])) as Automation['steps']

const obj = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
const line = (v: unknown, max: number) => String(v ?? '').slice(0, max)

type Options = {
  hub: Hub
  db: Db
  broadcast: BroadcastModule
  log: Log
  journal: (item: Omit<JournalItem, 'id'>) => void
  /** 물음에 아무도 답하지 않고 지나갔을 때 밖에 알린다 */
  tell: (text: string) => unknown
}
/** 지금 떠 있는 물음 */
type Asking = {
  id: number
  mode: Prompt['mode']
  /** 띄운 때 */
  from: number
  /** auto: 실행할 때 */
  runAt: number
  running: boolean
  problem: string
}

export type AutomationModule = ReturnType<typeof createAutomation>

export function createAutomation({ hub, db, broadcast, log, journal, tell }: Options) {
  const { prepare } = broadcast
  // PC 시계가 틀려도 맞는 시각에 돌게 유튜브의 시각을 쓴다
  const clock = broadcast.youtube.clock
  let conf = read()
  const buttons = createButtons(hub, (id) => conf.steps[id])
  let change = () => {}
  let lastId = 0
  /** rows 가 어느 날의 것인지 */
  let key = ''
  let rows = new Map<string, RuleRow>()
  const asking = new Map<ButtonId, Asking>()

  /** 저장한 것. 나중에 버튼이 늘어도 빠진 줄은 처음 값으로 채운다 */
  function read(): Automation {
    const kept = (prepare.automation() ?? {}) as Partial<Automation>
    return {
      rules: RULES.map((r) => kept.rules?.find((k) => k.button === r.button) ?? r),
      steps: { ...STEPS, ...kept.steps },
    }
  }

  const timeOf = (day: string, hm: string) => Date.parse(`${day}T${hm}:00+09:00`)
  /** 전용 키도 만들지 않은 이음길은 아직 방송에 쓰지 않는 것이라 묻지 않는다 */
  const ready = () => !!broadcast.streamKey.streamId()
  const today = () => ready() && prepare.current().day === dayOf(clock())
  const write = (who: string, text: string, ok = true) =>
    journal({
      at: Date.now(),
      service: prepare.runKey(),
      kind: 'note',
      module: 'automation',
      who,
      how: '',
      text,
      ok,
    })

  /** 저장하지 못해도 켜져 있는 동안은 기억한다 */
  function put(r: Rule, day: string, result: RuleResult, text = '', until = 0) {
    const row: RuleRow = { run: day, rule: r.button, result, at: clock(), due: r.at, until, text }
    if (day === key) rows.set(r.button, row)
    try {
      db.putRuleRun(row)
    } catch (e) {
      log.add('rule-fail', { rule: r.button, error: scrub((e as Error).message) })
    }
    change()
  }
  /** 오늘 더 하지 않을 줄인지. 놓치거나 건너뛴 뒤에 시각을 바꿨으면 새로 한다. 한 번 실행한 것은 다시 하지 않는다 */
  function settled(r: Rule) {
    const row = rows.get(r.button)
    if (!row || row.result === 'later') return false
    return ['running', 'done', 'failed'].includes(row.result) || row.due === r.at
  }

  async function execute(r: Rule, a: Asking, by: By, params: Params): Promise<ActionResult> {
    const day = key
    const until = rows.get(r.button)?.until ?? 0
    a.running = true
    // 하기 전에 적는다. 하는 도중에 이음길이 꺼져도 다시 켜서 또 하지 않게
    put(r, day, 'running')
    const result = await buttons.press(r.button, params, by)
    // 하는 사이에 시간표를 고쳤으면 물음은 이미 없어졌다
    const same = asking.get(r.button) === a
    if (result.ok) put(r, day, 'done', result.text)
    else if (by.how === 'auto') put(r, day, 'failed', result.text)
    // 사람이 눌렀는데 안 된 것은 고친 뒤에 다시 누를 수 있게 물음을 그대로 둔다
    else {
      put(r, day, 'later', result.text, until)
      Object.assign(a, { running: false, problem: result.text, from: clock() })
      return result
    }
    if (same) asking.delete(r.button)
    return result
  }

  function step(r: Rule, day: string) {
    const c = clock()
    const row = rows.get(r.button)
    const due = Math.max(timeOf(day, r.at), row?.result === 'later' ? row.until : 0)
    const lead = r.mode !== 'auto' ? 0 : r.button === 'end' ? LEAD_END_MS : LEAD_MS
    const a = asking.get(r.button)
    if (a?.running) return
    if (r.mode === 'off' || settled(r) || c < due - lead) return void asking.delete(r.button)
    if (buttons.own(r.button)?.done) {
      // 사람이 먼저 눌렀다. 정한 시각 전이면 되돌릴 수도 있어 아직 적지 않는다
      asking.delete(r.button)
      if (c >= due) put(r, key, 'skipped', '이미 되어 있었습니다')
      return
    }
    const wait = r.lateMin * MIN
    if (!a) {
      // 예배가 끝날 때가 지나서 켰다. 끝내는 것 말고는 이제 할 일이 아니다
      if (r.button !== 'end' && c >= timeOf(day, prepare.service().end))
        return put(r, key, 'skipped', '예배가 끝날 시각이 지났습니다')
      const auto = r.mode === 'auto' && c < due + wait && buttons.canAuto(r.button)
      if (!auto && c < due) return
      asking.set(r.button, {
        id: ++lastId,
        mode: auto ? 'auto' : 'ask',
        from: c,
        // 조금 늦게 켜졌어도 알리는 시간은 다 준다
        runAt: Math.max(due, c + lead),
        running: false,
        problem: '',
      })
      return change()
    }
    if (a.mode === 'auto') {
      if (c >= a.runAt)
        void execute(r, a, SELF, {}).catch((e) =>
          log.add('rule-fail', { rule: r.button, error: scrub((e as Error).message) }),
        )
    } else if (c - a.from >= wait) {
      asking.delete(r.button)
      put(r, key, 'missed')
      const text = `${r.at} [${BUTTONS[r.button]}] 물음에 답이 없어 하지 않고 지나갔습니다.`
      write('이음길', text, false)
      tell(text)
    }
  }

  /** 1초마다 부른다 */
  function tick() {
    if (!today()) {
      // 실행하는 중인 것은 끝나고 결과를 적는다
      for (const [id, a] of asking) if (!a.running) asking.delete(id)
      return
    }
    const { day, service } = prepare.current()
    // 같은 날 방송을 하나 더 만들어도(실수로 끝냈을 때) 시간표는 처음부터 다시 돌지 않는다
    if (key !== `${day} ${service}`) {
      key = `${day} ${service}`
      asking.clear()
      rows = new Map(db.ruleRuns(key).map((r) => [r.rule, r]))
    }
    for (const r of conf.rules) step(r, day)
  }

  function prompts(): Prompt[] {
    return conf.rules.flatMap((r) => {
      const a = asking.get(r.button)
      if (!a || a.running) return []
      const own = buttons.own(r.button)
      if (own?.done) return []
      return {
        id: a.id,
        button: r.button,
        label: own?.label ?? BUTTONS[r.button],
        at: r.at,
        mode: a.mode,
        left: a.mode === 'auto' ? Math.max(0, Math.ceil((a.runAt - clock()) / 1000)) : 0,
        text: buttons.confirm(r.button),
        blocked: own?.blocked ?? '',
        problem: a.problem,
        later: a.mode === 'ask' ? LATER_MIN : r.button === 'end' ? LATER_END_MIN : 0,
        params: own?.params,
      }
    })
  }

  async function answer(
    me: Me,
    id: unknown,
    what: unknown,
    params: Params,
    confirmed: Confirmed,
  ): Promise<ActionResult> {
    const p = prompts().find((x) => x.id === id)
    const r = conf.rules.find((x) => x.button === p?.button)
    const a = p && asking.get(p.button)
    if (!p || !r || !a) throw new Error('다른 화면에서 이미 답했거나 지난 물음입니다.')
    if (what === 'run') {
      if (p.mode === 'auto') throw new Error('시간이 되면 저절로 실행합니다.')
      // 물음에 보인 글이 누르는 사이에 달라졌으면 새 글로 다시 묻는다
      if (asks(p.text, confirmed)) return { ok: false, need: 'confirm', text: p.text }
      return execute(r, a, { name: me.name, role: me.role, how: 'ask' }, params)
    }
    const name = `${r.at} [${p.label}]`
    if (what === 'later' && p.later) {
      asking.delete(r.button)
      // 자동은 실행하기로 한 때부터, 물음은 누른 때부터 센다
      put(r, key, 'later', '', Math.max(clock(), a.runAt) + p.later * MIN)
      write(me.name, `시간표의 ${name}을(를) ${p.later}분 미뤘습니다`)
      return {
        ok: true,
        text: `${p.later}분 뒤에 다시 ${a.mode === 'auto' ? '합니다' : '묻습니다'}.`,
      }
    }
    if (what !== 'skip') throw new Error('모르는 답입니다.')
    asking.delete(r.button)
    const done = p.mode === 'auto' ? '멈췄습니다' : '이번에는 하지 않기로 했습니다'
    put(r, key, 'skipped', done)
    write(me.name, `시간표의 ${name}을(를) ${done}`)
    return { ok: true, text: `${done}. 필요하면 [${p.label}] 버튼을 눌러 주세요.` }
  }

  // ── 고치기 ───────────────────────────────────────────────
  function checkRule(raw: Record<string, unknown>, button: ButtonId): Rule {
    const { at, mode, lateMin } = raw
    const name = BUTTONS[button]
    if (typeof at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(at))
      throw new Error(`[${name}]의 시각은 11:20 처럼 적어 주세요.`)
    if (typeof mode !== 'string' || !Object.hasOwn(MODES, mode))
      throw new Error(`[${name}]의 방식을 골라 주세요.`)
    if (!Number.isInteger(lateMin) || (lateMin as number) < 1 || (lateMin as number) > 60)
      throw new Error(`[${name}]의 기다리는 시간은 1~60분입니다.`)
    return { button, at, mode: mode as Rule['mode'], lateMin: lateMin as number }
  }
  function checkSteps(raw: unknown, button: ButtonId): Step[] {
    const list = (Array.isArray(raw) ? raw : []).map(obj)
    if (list.length > STEPS_MAX)
      throw new Error(`[${BUTTONS[button]}]에는 ${STEPS_MAX}단계까지 넣을 수 있습니다.`)
    const steps = list.map((s): Step => {
      const [module, action] = [line(s.module, 40), line(s.action, 40)]
      if (module === 'broadcast' && action === button) return ownStep(button)
      // 예배 버튼 안에 다른 예배 버튼이 들어가면 [설교 시작]이 방송을 끝내는 일이 생긴다
      if (module === 'broadcast' && isButton(action) && action !== 'obs.launch')
        throw new Error(`[${BUTTONS[action]}]은(는) 다른 버튼에 넣을 수 없습니다.`)
      const found = hub.action(module, action)
      const was = conf.steps[button].find((k) => k.module === module && k.action === action)
      if (!found && !was) throw new Error('연결되지 않은 프로그램의 동작은 새로 넣을 수 없습니다.')
      const params: Params = {}
      for (const p of found?.params ?? []) {
        const value = line(obj(s.params)[p.id], 500).trim()
        if (!value && !p.optional) throw new Error(`${found!.label}: ${p.label}을(를) 넣어 주세요.`)
        if (value) params[p.id] = value
      }
      const name = hub.views().find((m) => m.info.id === module)?.info.name
      return {
        module,
        action,
        label: found ? `${name} ${found.label}` : was!.label,
        params: found ? params : was!.params,
        must: s.must === true,
      }
    })
    if (steps.filter((s) => isOwn(button, s)).length !== 1)
      throw new Error(`[${BUTTONS[button]}]의 방송 단계는 하나여야 합니다.`)
    return steps
  }
  /** 검사해서 저장하고, 바뀐 것의 이름을 돌려준다 */
  function save(raw: unknown): string[] {
    const given = obj(raw)
    const list = (Array.isArray(given.rules) ? given.rules : []).map(obj)
    const next = {
      rules: IDS.map((id) => checkRule(obj(list.find((r) => r.button === id)), id)),
      steps: Object.fromEntries(IDS.map((id) => [id, checkSteps(obj(given.steps)[id], id)])),
    } as Automation
    for (const r of next.rules) {
      const by = next.steps[r.button].find((s) => hub.action(s.module, s.action)?.auto === false)
      if (r.mode === 'auto' && by)
        throw new Error(
          `[${BUTTONS[r.button]}]은(는) 자동으로 할 수 없습니다. 「${by.label}」은(는) 사람이 눌러야 합니다.`,
        )
    }
    const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
    const changed = IDS.filter(
      (id, n) => differs(next.rules[n], conf.rules[n]) || differs(next.steps[id], conf.steps[id]),
    )
    if (!changed.length) return []
    prepare.saveAutomation(next)
    conf = next
    // 떠 있던 물음은 새 시간표로 다시 정한다
    for (const [id, a] of asking) if (!a.running) asking.delete(id)
    change()
    return changed.map((id) => `[${BUTTONS[id]}]`)
  }

  // ── 이음 규격으로 내주기 ─────────────────────────────────
  function alerts(): Alert[] {
    if (!today()) return []
    return conf.rules.flatMap((r) => {
      const row = rows.get(r.button)
      if (!row || Math.abs(clock() - row.at) > TOLD_MS || buttons.own(r.button)?.done) return []
      const name = `${row.due} [${BUTTONS[r.button]}]`
      const at = row.at
      if (row.result === 'failed')
        return {
          id: `failed-${r.button}`,
          level: 'bad' as const,
          text: `시간표가 ${name}을(를) 하지 못했습니다. ${row.text}`,
          at,
        }
      if (row.result === 'missed')
        return {
          id: `missed-${r.button}`,
          level: 'warn' as const,
          text: `${name} 물음에 답이 없어 지나갔습니다. 필요하면 지금 눌러 주세요.`,
          at,
        }
      return []
    })
  }
  /** 다음에 할 줄 */
  function upcoming() {
    return conf.rules
      .filter((r) => r.mode !== 'off' && !settled(r))
      .toSorted((a, b) => a.at.localeCompare(b.at))[0]
  }
  function when() {
    if (!ready()) return '이음길 전용 스트림 키를 만들면 돕니다'
    const { day } = prepare.current()
    return today() ? '오늘 돕니다' : `${short(day)}에 돕니다`
  }
  function status(): ModuleStatus {
    const list = alerts()
    const rest = { detail: when(), metrics: [], alerts: list, actions: [] }
    if (conf.rules.every((r) => r.mode === 'off'))
      return { ...rest, level: 'off', headline: '꺼짐', detail: '모든 줄을 껐습니다' }
    if (!ready()) return { ...rest, level: 'off', headline: '설정 전' }
    const level = list.some((a) => a.level === 'bad') ? 'bad' : list.length ? 'warn' : 'ok'
    if (!today()) return { ...rest, level, headline: '예배 날에 돎' }
    const next = upcoming()
    return {
      ...rest,
      level,
      headline: next ? `다음 ${next.at}` : '오늘 할 일 끝',
      detail: next ? `${BUTTONS[next.button]} · ${MODES[next.mode]}` : '',
    }
  }

  const module: Module = {
    info: { id: 'automation', name: '시간표' },
    status,
    onChange: (f) => void (change = f),
    run: async () => ({ ok: false, need: 'no', text: '할 수 있는 동작이 없습니다.' }),
    close: () => {},
  }
  return {
    module,
    press: buttons.press,
    tick,
    prompts,
    answer,
    save,
    view(): AutomationView {
      const results = today() ? [...rows.values()] : []
      return {
        ...conf,
        today: today(),
        when: when(),
        results: Object.fromEntries(
          results.map((r) => [r.rule, { result: r.result as RuleResult, at: r.at, text: r.text }]),
        ),
      }
    },
  }
}
