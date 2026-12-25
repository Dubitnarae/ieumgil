// 시간표: 정한 시각이 되면 모든 화면에 묻거나(물어보기), 미리 알리고 저절로 실행한다(자동).
// 어느 쪽이든 버튼 묶음을 거쳐 Hub.run 으로만 실행한다. 이음길이 켜져 있어야 돈다.
// 같은 줄은 예배 날마다 한 번만 한다. 그날의 결과를 DB 에 적어 껐다 켜도 다시 하지 않는다.
import {
  BUTTONS,
  MODES,
  privacyName,
  privacyOf,
  type Automation,
  type AutomationView,
  type ButtonId,
  type Confirmed,
  type Me,
  type NewJournal,
  type Prompt,
  type Rule,
  type RuleResult,
  type ServiceSettings,
  type ServiceTodo,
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
import { dayOf, timeOf } from '../modules/broadcast/runs.ts'
import { createButtons, isButton, isOwn } from './buttons.ts'

const MIN = 60_000
/** 자동으로 실행하기 전에 알리는 시간. 방송 종료는 되돌릴 수 없어 더 길다 */
const LEAD_MS = 30_000
const LEAD_END_MS = 60_000
const LATER_MIN = 5
const LATER_END_MIN = 10
/** 실패하거나 놓쳤다는 경고를 두는 시간 */
const TOLD_MS = 30 * MIN
/** 다음 줄이 이만큼 안에 있으면 PC 가 잠들지 않게 한다 */
const AWAKE_MS = 180 * MIN
const STEPS_MAX = 10
/** 되어 있다가도 같은 날 다시 해야 할 수 있는 버튼. 시험 방송이나 잘못 누른 [방송 종료] 뒤가 그렇다 */
const REDO: ButtonId[] = ['prepare', 'sermon', 'sermonEnd', 'end']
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
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
const line = (v: unknown, max: number) => String(v ?? '').slice(0, max)

type Options = {
  hub: Hub
  db: Db
  broadcast: BroadcastModule
  log: Log
  journal: (item: NewJournal) => void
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
  /** 예배마다 시간표와 버튼 묶음이 따로 있다 */
  const tables = new Map<string, Automation>()
  const buttons = createButtons(hub, (id) => conf().steps[id])
  let change = () => {}
  let lastId = 0
  /** rows 가 어느 날의 것인지 */
  let key = ''
  let rows = new Map<string, RuleRow>()
  const asking = new Map<ButtonId, Asking>()
  /** 정한 시각에 이미 되어 있던 줄. 그 뒤에 다시 할 일이 되면 자동이라도 묻는다 */
  const early = new Set<ButtonId>()
  /** 떠 있는 물음을 유튜브의 시각으로 정했는지 */
  let timed = false

  /** 저장한 것. 나중에 버튼이 늘어도 빠진 줄은 처음 값으로 채운다 */
  function tableOf(id: string): Automation {
    let table = tables.get(id)
    if (!table) {
      const kept = (prepare.automation(id) ?? {}) as Partial<Automation>
      table = {
        rules: RULES.map((r) => kept.rules?.find((k) => k.button === r.button) ?? r),
        steps: { ...STEPS, ...kept.steps },
      }
      tables.set(id, table)
    }
    return table
  }
  /** 지금 다루는 예배의 것 */
  const conf = () => tableOf(prepare.current().service)
  /** 전용 키도 만들지 않은 이음길은 아직 방송에 쓰지 않는 것이라 묻지 않는다 */
  const ready = () => !!broadcast.streamKey.streamId()
  const today = () => ready() && prepare.current().day === dayOf(clock())
  const write = (who: string, text: string, ok = true) =>
    journal({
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
  const putOff = (row: RuleRow | undefined) => row?.result === 'later' || row?.result === 'again'
  /** 오늘 더 하지 않을 줄인지. 놓치거나 건너뛴 뒤에 시각을 바꿨으면 새로 한다. 한 번 실행한 것은 다시 하지 않는다 */
  function settled(r: Rule) {
    const row = rows.get(r.button)
    if (!row || putOff(row)) return false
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
    // 실행하기 직전에 유튜브의 공개 범위가 바뀌었다. 새 물음으로 띄운다
    else if (by.how === 'auto' && doubtful(r)) {
      put(r, day, 'again', result.text, until)
      tellDoubt(r)
    } else if (by.how === 'auto') put(r, day, 'failed', result.text)
    // 사람이 눌렀는데 안 된 것은 고친 뒤에 다시 누를 수 있게 물음을 그대로 둔다
    else {
      put(r, day, 'again', result.text, until)
      Object.assign(a, { running: false, problem: result.text, from: clock() })
      return result
    }
    if (same) asking.delete(r.button)
    return result
  }

  /** 설정과 유튜브의 공개 범위가 다르면 저절로 시작하지 않는다 */
  const doubtful = (r: Rule) => r.button === 'start' && !!prepare.differs(prepare.current())
  /** 자동으로 두면 방송실에 사람이 없을 수 있어 밖에도 알린다 */
  function tellDoubt(r: Rule) {
    const text = `공개 범위가 설정과 달라 ${r.at} [${BUTTONS[r.button]}]을(를) 저절로 하지 않았습니다. 이음길 화면에서 답해 주세요.`
    write('이음길', text, false)
    tell(text)
  }
  const over = (r: Rule, day: string, c: number) =>
    r.button !== 'end' && c >= timeOf(day, prepare.service().end)
  function step(r: Rule, day: string) {
    const c = clock()
    const row = rows.get(r.button)
    const due = Math.max(timeOf(day, r.at), row && putOff(row) ? row.until : 0)
    const lead = r.mode !== 'auto' ? 0 : r.button === 'end' ? LEAD_END_MS : LEAD_MS
    const a = asking.get(r.button)
    // 사람이 같은 버튼을 눌러 하는 중이면 끝난 뒤에 됐는지 보고 정한다.
    // 시작과 종료는 오래 걸리면 먼저 답하고 이어서 하므로 따로 본다
    if (a?.running || buttons.busy(r.button) || broadcast.air.working()) return
    // 안 됐거나 놓친 것을 사람이 해냈다. 적어 두지 않으면 나중에 화면을 바꿀 때 옛 경고가 다시 뜬다
    const late = row?.result === 'failed' || row?.result === 'missed'
    if (late && conf().steps[r.button].length === 1 && buttons.own(r.button)?.done)
      return put(r, key, 'done', '나중에 되었습니다')
    if (r.mode === 'off' || settled(r) || c < due - lead) return void asking.delete(r.button)
    const wait = r.lateMin * MIN
    if (buttons.own(r.button)?.done) {
      // 사람이 먼저 눌렀다. 정한 시각 전이면 되돌릴 수도 있어 아직 적지 않는다
      asking.delete(r.button)
      // PC 시계가 크게 틀린 채 켜졌을 수 있다. 유튜브의 시각을 받기 전에는 하루치를 정하지 않는다
      if (c < due || !broadcast.youtube.timed()) return
      early.add(r.button)
      if (c >= due + (REDO.includes(r.button) ? wait : 0))
        put(r, key, 'skipped', '이미 되어 있었습니다')
      return
    }
    if (!a) {
      // 예배가 끝날 때가 지나서 켰다. 끝내는 것 말고는 이제 할 일이 아니다.
      // 시계가 틀렸던 것일 수 있어 적지는 않는다
      if (over(r, day, c)) return
      const auto =
        r.mode === 'auto' &&
        row?.result !== 'again' &&
        !early.has(r.button) &&
        !doubtful(r) &&
        // 끝낼 시각이 지나서 켠 방송이다. 막 켠 것을 저절로 끝내지 않고 묻는다
        !(r.button === 'end' && prepare.current().startedAt > timeOf(day, r.at)) &&
        c < due + wait &&
        buttons.canAuto(r.button)
      if (!auto && c < due) return
      // 껐다 켜도 묻게 적어 둔다. 잘못 끝내고 다시 켠 방송을 저절로 끝내면 안 된다
      // 유튜브의 시각을 받기 전에는 정하지 않는다. 틀린 PC 시계로 적어 두면 제 시각에 저절로 하지 않는다
      const doubt = r.mode === 'auto' && broadcast.youtube.timed() && doubtful(r)
      if ((early.has(r.button) || doubt) && row?.result !== 'again') {
        put(r, key, 'again', '', due)
        if (doubt) tellDoubt(r)
      }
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
      // 알리는 사이에 PC 가 잠들었다 깼다. 늦었으니 다시 정한다
      // 공개 범위가 그사이 달라졌으면 묻는 것으로 다시 정한다
      if (c >= a.runAt + wait || doubtful(r)) asking.delete(r.button)
      else if (c >= a.runAt)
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
      early.clear()
      rows = new Map(db.ruleRuns(key).map((r) => [r.rule, r]))
      // 하는 도중에 이음길이 꺼졌다. 또 하지는 않지만 됐는지 모르므로 알린다
      for (const r of conf().rules)
        if (rows.get(r.button)?.result === 'running')
          put(r, key, 'failed', '하는 도중에 이음길이 꺼졌습니다. 됐는지 확인해 주세요.')
    }
    // PC 시계로 띄운 물음은 유튜브의 시각을 받으면 새로 정한다. 시계가 늦었으면 알리는 시간 없이 바로 실행된다
    if (timed !== broadcast.youtube.timed()) {
      timed = broadcast.youtube.timed()
      for (const [id, a] of asking) if (!a.running) asking.delete(id)
    }
    for (const r of conf().rules) step(r, day)
  }

  /** 저절로 하기 전에 알릴 글. 방송 시작의 확인 글에는 예배와 공개 범위가 이미 있다 */
  function notice(button: ButtonId) {
    const text = buttons.confirm(button)
    if (button === 'start' && text) return text
    const run = prepare.today()
    const head = `${run.service} · 공개 범위: ${privacyName(privacyOf(run))}`
    return [head, text].filter(Boolean).join('\n')
  }

  function prompts(): Prompt[] {
    return conf().rules.flatMap((r) => {
      const a = asking.get(r.button)
      const own = buttons.own(r.button)
      if (!a || (own?.done && !a.running)) return []
      return {
        id: a.id,
        button: r.button,
        label: own?.label ?? BUTTONS[r.button],
        at: r.at,
        mode: a.mode,
        running: a.running,
        left: a.mode === 'auto' ? Math.max(0, Math.ceil((a.runAt - clock()) / 1000)) : 0,
        text: a.mode === 'auto' ? notice(r.button) : buttons.confirm(r.button),
        blocked: buttons.blocked(r.button),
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
    const r = conf().rules.find((x) => x.button === p?.button)
    const a = p && asking.get(p.button)
    if (!p || !r || !a || a.running) throw new Error('다른 화면에서 이미 답했거나 지난 물음입니다.')
    if (what === 'run') {
      if (p.mode === 'auto') throw new Error('시간이 되면 저절로 실행합니다.')
      // 물음에 보인 글이 누르는 사이에 달라졌으면 새 글로 다시 묻는다
      if (asks(p.text, confirmed)) return { ok: false, need: 'confirm', text: p.text }
      return execute(r, a, { name: me.name, role: me.role, how: 'ask' }, params)
    }
    const name = `${r.at} [${p.label}]`
    if (what === 'later' && p.later) {
      asking.delete(r.button)
      // 자동은 실행하기로 한 때부터, 물음은 누른 때부터 센다. 물음에서 미룬 것은 자동이어도 다시 묻는다
      if (a.mode === 'auto') put(r, key, 'later', '', a.runAt + p.later * MIN)
      else put(r, key, 'again', '', clock() + p.later * MIN)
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
  function checkSteps(raw: unknown, button: ButtonId, before: Step[]): Step[] {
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
      // 같은 동작을 다른 값으로 두 번 넣을 수 있다. 연결이 없으면 값을 검사할 수 없어 저장한 것과 같아야 한다
      const was = before.find(
        (k) =>
          k.module === module && k.action === action && (found || !differs(k.params, s.params)),
      )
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
  /** before: 저장해 둔 묶음. 연결이 없어 검사할 수 없는 단계는 이것과 같아야 한다.
   *  lower: 자동으로 할 수 없는 줄을 거절하지 않고 물어보기로 둔다 */
  function check(raw: unknown, before: Automation['steps'], lower = false): Automation {
    const given = obj(raw)
    const list = (Array.isArray(given.rules) ? given.rules : []).map(obj)
    const next = {
      rules: IDS.map((id) => checkRule(obj(list.find((r) => r.button === id)), id)),
      steps: Object.fromEntries(
        IDS.map((id) => [id, checkSteps(obj(given.steps)[id], id, before[id])]),
      ),
    } as Automation
    for (const r of next.rules) {
      const by = next.steps[r.button].find((s) => hub.action(s.module, s.action)?.auto === false)
      if (r.mode !== 'auto' || !by) continue
      if (!lower)
        throw new Error(
          `[${BUTTONS[r.button]}]은(는) 자동으로 할 수 없습니다. 「${by.label}」은(는) 사람이 눌러야 합니다.`,
        )
      r.mode = 'ask'
    }
    return next
  }
  /** 백업 파일의 시간표. 새 PC 에는 아직 다른 프로그램이 이어지지 않았으므로 그 단계는 모양만 보고 받는다.
   *  자동으로 하면 안 되는 동작은 이어진 뒤에 실행할 때 막히고, 이미 이어져 있으면 물어보기로 둔다 */
  function fromFile(raw: unknown, name: string): Automation {
    const { rules, steps } = obj(raw)
    const step = (s: Record<string, unknown>): Step => ({
      ...{ module: line(s.module, 40), action: line(s.action, 40), label: line(s.label, 80) },
      params: Object.fromEntries(
        Object.entries(obj(s.params))
          .slice(0, 20)
          .map(([k, v]) => [k.slice(0, 40), line(v, 500)]),
      ),
      must: s.must === true,
    })
    const shaped = Object.fromEntries(
      IDS.map((id) => {
        const list = obj(steps)[id]
        return [id, (Array.isArray(list) ? list : []).map((s) => step(obj(s)))]
      }),
    ) as Automation['steps']
    try {
      return check({ rules, steps: shaped }, shaped, true)
    } catch (e) {
      throw new Error(`「${name}」 시간표: ${(e as Error).message}`)
    }
  }
  /** 검사해서 그 예배의 것으로 저장하고, 바뀐 것의 이름을 돌려준다 */
  function save(raw: unknown, service: string): string[] {
    const old = tableOf(service)
    const next = check(raw, old.steps)
    const changed = IDS.filter(
      (id, n) => differs(next.rules[n], old.rules[n]) || differs(next.steps[id], old.steps[id]),
    )
    if (!changed.length) return []
    prepare.saveAutomation(service, next)
    tables.set(service, next)
    const names = changed.map((id) => `[${BUTTONS[id]}]`)
    // 지금 돌고 있는 것은 다른 예배의 시간표다
    if (service !== prepare.current().service) return names
    // 시각이나 방식을 바꾼 줄은 새로 정한 대로 한다. 앞서 다시 묻기로 한 것은 잊는다
    for (const [n, r] of next.rules.entries()) {
      const was = old.rules[n]
      if (r.at === was.at && r.mode === was.mode) continue
      early.delete(r.button)
      const row = rows.get(r.button)
      if (row && putOff(row)) put(r, key, 'later', '', r.at === was.at ? row.until : 0)
    }
    // 떠 있던 물음은 새 시간표로 다시 정한다
    for (const [id, a] of asking) if (!a.running) asking.delete(id)
    change()
    return names
  }
  /** 새 예배가 쓸 시간표. from 의 것을 시작 시각(방송 종료는 끝 시각)이 다른 만큼 옮긴다.
   *  처음 하는 예배이므로 저절로 하던 것은 물어보기로 둔다 */
  function copyFor(from: string, s: ServiceSettings): Automation {
    const { rules, steps } = tableOf(from)
    const was = prepare.serviceOf({ service: from })
    const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))
    const move = (r: Rule) => {
      const by = r.button === 'end' ? [s.end, was.end] : [s.start, was.start]
      const m = Math.min(Math.max(minutes(r.at) + minutes(by[0]) - minutes(by[1]), 0), 1439)
      return [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':')
    }
    return {
      rules: rules.map((r) => ({ ...r, at: move(r), mode: r.mode === 'auto' ? 'ask' : r.mode })),
      steps,
    }
  }

  /** 새 예배를 더한 뒤 남은 할 일. 비공개가 아닌 방송을 한 번 마쳤으면 다 해 본 예배라 없다 */
  function todos(id: string): ServiceTodo[] {
    const s = prepare.serviceOf({ service: id })
    const seen = prepare
      .all()
      .filter((r) => r.service === id && r.state === 'done' && r.seen)
      .map((r) => r.seen!.privacy)
    if (seen.some((p) => p !== 'private')) return []
    const on = tableOf(id).rules.filter((r) => r.mode !== 'off')
    const at = (b: ButtonId) => on.find((r) => r.button === b)?.at
    return [
      {
        name: '재생목록',
        done: !!s.playlist,
        text: '아래에 유튜브의 재생목록 이름을 적어 주세요. 넣지 않을 예배면 그대로 두어도 됩니다.',
      },
      {
        name: '시간표 시각',
        done: (at('start') ?? '') < s.start && (at('end') ?? s.end) >= s.end,
        text: `첫 화면의 「시간표」에서 방송 시작은 ${s.start}보다 앞, 방송 종료는 ${s.end}이거나 그 뒤로 맞춰 주세요.`,
      },
      {
        name: '비공개 시험',
        done: seen.length > 0,
        text: '공개 범위를 비공개로 두고 준비부터 종료까지 한 번 해 보세요.',
      },
      {
        name: '공개 범위',
        done: s.privacy !== 'private',
        text: '시험이 잘 되면 공개나 일부 공개로 바꿔 주세요. 비공개로 두면 아무도 볼 수 없습니다.',
      },
    ]
  }

  // ── 이음 규격으로 내주기 ─────────────────────────────────
  function alerts(): Alert[] {
    if (!today()) return []
    const { rules, steps } = conf()
    return rules.flatMap((r) => {
      const row = rows.get(r.button)
      if (!row || Math.abs(clock() - row.at) > TOLD_MS) return []
      // 묶음은 방송 단계가 됐어도 뒤의 단계가 안 됐을 수 있다
      const more = row.result === 'failed' && steps[r.button].length > 1
      if (buttons.own(r.button)?.done && !more) return []
      const name = `${row.due} [${BUTTONS[r.button]}]`
      const at = row.at
      if (row.result === 'failed')
        return {
          id: `failed-${r.button}`,
          level: 'bad' as const,
          text: `시간표가 ${name}을(를) 하지 못했습니다. ${row.text}`,
          at,
          once: true,
        }
      if (row.result === 'missed')
        return {
          id: `missed-${r.button}`,
          level: 'warn' as const,
          text: `${name} 물음에 답이 없어 지나갔습니다. 필요하면 지금 눌러 주세요.`,
          at,
          once: true,
        }
      return []
    })
  }
  /** 다음에 할 줄 */
  function upcoming() {
    const { day } = prepare.current()
    const c = clock()
    const passed = (r: Rule) =>
      over(r, day, c) || (c >= timeOf(day, r.at) && buttons.own(r.button)?.done)
    return conf()
      .rules.filter((r) => r.mode !== 'off' && !settled(r) && !passed(r))
      .toSorted((a, b) => a.at.localeCompare(b.at))[0]
  }
  function when(service: string) {
    if (!ready()) return '이음길 전용 스트림 키를 만들면 돕니다'
    const run = prepare.current()
    const day = service === run.service ? run.day : prepare.dayFor(service)
    if (!day) return '날짜가 지난 예배입니다'
    return day === dayOf(clock()) ? '오늘 돕니다' : `${short(day)}에 돕니다`
  }
  function status(): ModuleStatus {
    const list = alerts()
    const rest = { detail: when(prepare.current().service), metrics: [], alerts: list, actions: [] }
    if (conf().rules.every((r) => r.mode === 'off'))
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
    /** 곧 할 줄이 있어 PC 가 잠들면 안 되는지 */
    waiting() {
      const next = today() ? upcoming() : undefined
      const c = clock()
      if (next && timeOf(prepare.current().day, next.at) - c < AWAKE_MS) return true
      // 앞 예배의 시간표가 꺼져 있어도 오늘 다음 예배의 줄이 가까우면 깨어 있어야 한다
      const day = dayOf(c)
      return (
        ready() &&
        prepare.services().some(
          ({ id }) =>
            id !== prepare.current().service &&
            prepare.dayFor(id) === day &&
            tableOf(id).rules.some((r) => {
              const left = timeOf(day, r.at) - c
              return r.mode !== 'off' && left > 0 && left < AWAKE_MS
            }),
        )
      )
    },
    prompts,
    answer,
    save,
    table: tableOf,
    fromFile,
    /** 지금 이어진 프로그램의 동작인지 */
    linked: (s: Step) => !!hub.action(s.module, s.action),
    /** 시간표가 버튼을 실행하는 중인지 */
    running: () => [...asking.values()].some((a) => a.running),
    /** 백업에서 되돌린 시간표를 새로 읽는다. 떠 있던 물음도 새로 정한다 */
    reload() {
      tables.clear()
      key = ''
      asking.clear()
      change()
    },
    copyFor,
    todos,
    view(service: string): AutomationView {
      const current = service === prepare.current().service
      const results = current && today() ? [...rows.values()] : []
      return {
        ...tableOf(service),
        service,
        name: prepare.serviceOf({ service }).name,
        today: current && today(),
        when: when(service),
        results: Object.fromEntries(
          results.map((r) => [r.rule, { result: r.result as RuleResult, at: r.at, text: r.text }]),
        ),
      }
    },
  }
}
