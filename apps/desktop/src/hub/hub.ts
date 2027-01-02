// 모든 모듈의 상태를 모으고, 모든 동작을 여기 한 곳(run)에서만 실행한다.
// 버튼, 시간표, 휴대폰이 모두 같은 길을 지나므로 막을 것과 남길 것이 빠지지 않는다.
import type { Confirmed, ModuleView, NewJournal } from '../../../../packages/shared/api.ts'
import type { ActionResult, By, Module, Params } from '../../../../packages/shared/module.ts'
import type { Recorder } from '../record.ts'

export const RUN_MS = 20_000

type Deps = {
  journal: (item: NewJournal) => void
  onChange: () => void
  /** 지금 진행 중인 예배. 없으면 빈 글 */
  service?: () => string
  runMs?: number
  record?: Recorder
}

const no = (text: string): ActionResult => ({ ok: false, need: 'no', text })

/** 확인 글을 보고 눌렀는데 이제 물을 것이 없다. 다음 예배로 넘어갔을 수 있어 하지 않는다 */
export const CHANGED = '그사이 상황이 바뀌어 하지 않았습니다. 화면을 보고 다시 눌러 주세요.'

/** 사람에게 확인 글을 (다시) 보여 줘야 하는지 */
export const asks = (text: string | undefined, confirmed: Confirmed): text is string =>
  !!text && confirmed !== true && confirmed !== text

export class Hub {
  #modules = new Map<string, Module>()
  #running = new Set<string>()
  #d: Deps

  constructor(deps: Deps) {
    this.#d = deps
  }

  /** 넣은 차례대로 화면에 나온다 */
  add(module: Module) {
    if (this.#modules.has(module.info.id)) throw new Error(`이미 있는 모듈: ${module.info.id}`)
    this.#modules.set(module.info.id, module)
    module.onChange(this.#d.onChange)
    this.#d.onChange()
  }

  views = (): ModuleView[] =>
    [...this.#modules.values()].map(({ info, status }) => ({
      info: { id: info.id, name: info.name, version: info.version, ui: !!info.ui },
      status: status(),
    }))

  action = (module: string, action: string) =>
    this.#modules
      .get(module)
      ?.status()
      .actions.find((a) => a.id === action)

  async run(
    module: string,
    action: string,
    params: Params,
    by: By,
    confirmed: Confirmed = false,
  ): Promise<ActionResult> {
    const from = performance.now()
    const result = await this.#run(module, action, params, by, confirmed)
    const ms = Math.round(performance.now() - from)
    this.#d.record?.add('run', { module, action, params, by, confirmed, result, ms })
    return result
  }
  async #run(
    id: string,
    actionId: string,
    params: Params,
    by: By,
    confirmed: Confirmed,
  ): Promise<ActionResult> {
    const module = this.#modules.get(id)
    const action = this.action(id, actionId)
    if (!module || !action) return no('지금은 할 수 없는 동작입니다.')
    const refuse = (text: string) => {
      // 사람이 보고 있지 않을 때 막힌 것은 나중에 알 수 있게 남긴다
      if (by.how === 'auto') this.#write(id, by, `${action.label}: ${text}`, false)
      return no(text)
    }
    if (by.role === 'viewer') return refuse('보기만 할 수 있는 역할입니다.')
    if (by.how === 'auto' && !action.auto) return refuse('사람이 눌러야 하는 동작입니다.')
    if (action.blocked) return refuse(action.blocked)
    if (by.how === 'button' && asks(action.confirm, confirmed))
      return { ok: false, need: 'confirm', text: action.confirm }
    const missing = action.params?.find((p) => !p.optional && !params[p.id]?.trim())
    if (missing) return refuse(`${missing.label}을(를) 넣어 주세요.`)

    const key = `${id}/${actionId}`
    if (this.#running.has(key)) return no('이미 실행하는 중입니다.')
    this.#running.add(key)
    const result = await this.#limited(() => module.run(actionId, params, by))
    this.#running.delete(key)
    this.#write(id, by, `${action.label}: ${result.text}`, result.ok)
    return result
  }

  close() {
    for (const m of this.#modules.values()) m.close()
    this.#modules.clear()
  }

  /** 모듈이 답하지 않거나 오류를 던져도 이음길은 멈추지 않는다 */
  async #limited(run: () => Promise<ActionResult>): Promise<ActionResult> {
    let timer: NodeJS.Timeout | undefined
    const ms = this.#d.runMs ?? RUN_MS
    const late = new Promise<ActionResult>((done) => {
      timer = setTimeout(
        () =>
          done(no(`${Math.round(ms / 1000)}초 안에 답이 없습니다. 실제로 됐는지 확인해 주세요.`)),
        ms,
      )
    })
    try {
      return await Promise.race([run(), late])
    } catch (e) {
      return no((e as Error).message)
    } finally {
      clearTimeout(timer)
    }
  }

  #write(module: string, by: By, text: string, ok: boolean) {
    this.#d.journal({
      service: this.#d.service?.() ?? '',
      kind: 'action',
      module,
      who: by.how === 'auto' ? '이음길' : by.name,
      how: by.how,
      text,
      ok,
    })
  }
}
