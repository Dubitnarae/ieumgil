// 버튼 묶음: 예배 버튼 하나로 여러 프로그램의 동작을 차례로 실행한다. 단계마다 Hub.run 을 지난다.
// 방송 모듈의 동작은 늘 들어 있고 뺄 수 없다. 다른 프로그램의 단계는 화면에서 더한다.
import {
  BUTTONS,
  type ButtonId,
  type Confirmed,
  type Step,
} from '../../../../packages/shared/api.ts'
import type { ActionResult, By, Params } from '../../../../packages/shared/module.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { asks, type Hub } from '../hub/hub.ts'

/** 자동으로 OBS 를 켠 뒤 이어질 때까지 기다리는 시간 */
const LAUNCH_MS = 30_000
const LOOK_MS = 250

const no = (text: string): ActionResult => ({ ok: false, need: 'no', text })

export const isButton = (id: unknown): id is ButtonId =>
  typeof id === 'string' && Object.hasOwn(BUTTONS, id)
/** 그 버튼의 방송 단계인지 */
export const isOwn = (button: ButtonId, s: Pick<Step, 'module' | 'action'>) =>
  s.module === 'broadcast' && s.action === button

const isLaunch = (s: Step) => isOwn('obs.launch', s)

export type Buttons = ReturnType<typeof createButtons>

export function createButtons(hub: Hub, stepsOf: (button: ButtonId) => Step[]) {
  const running = new Set<ButtonId>()
  const find = (s: Step) => hub.action(s.module, s.action)
  const own = (button: ButtonId) => hub.action('broadcast', button)
  /** 이 버튼을 누르면 무엇을 하게 되는지. 물을 것이 없으면 빈 글 */
  const confirm = (button: ButtonId) =>
    stepsOf(button)
      .flatMap((s) => find(s)?.confirm ?? [])
      .join('\n\n')

  /** OBS 를 켜고 이어졌는지 */
  async function linked() {
    const until = performance.now() + LAUNCH_MS
    while (!own('obs.launch')?.done && performance.now() < until) await sleep(LOOK_MS)
  }

  return {
    own,
    /** 지금 누를 수 없는 이유. OBS 켜기가 든 묶음은 OBS 가 꺼져 있어도 누를 수 있다 */
    blocked: (button: ButtonId) =>
      stepsOf(button).some((s) => isLaunch(s) && !find(s)?.done)
        ? ''
        : (own(button)?.blocked ?? ''),
    confirm,
    /** 누가 눌러 하는 중인지 */
    busy: (button: ButtonId) => running.has(button),
    /** 사람 없이 실행해도 되는지. 연결되지 않은 프로그램은 어차피 건너뛰므로 보지 않는다 */
    canAuto: (button: ButtonId) => stepsOf(button).every((s) => find(s)?.auto !== false),

    async press(
      button: ButtonId,
      params: Params,
      by: By,
      confirmed: Confirmed = false,
    ): Promise<ActionResult> {
      let steps = stepsOf(button)
      // 방송 단계를 할 수 없으면 앞의 단계도 하지 않는다. 왜 안 되는지는 Hub 가 답한다.
      // OBS 켜기는 남긴다. OBS 가 꺼져 있어서 못 하는 때에 쓰라고 넣은 것이다
      if (by.role === 'viewer' || own(button)?.blocked)
        steps = steps.filter((s) => isOwn(button, s) || isLaunch(s))
      const texts = steps.map((s) => find(s)?.confirm)
      const all = texts.filter(Boolean).join('\n\n')
      if (by.how === 'button' && by.role !== 'viewer' && asks(all, confirmed))
        return { ok: false, need: 'confirm', text: all }
      // 확인 글을 보고 눌렀는데 이제 물을 것이 없다. 그사이 다음 예배로 넘어갔을 수 있어 하지 않는다
      if (by.how === 'button' && typeof confirmed === 'string' && !all && !own(button)?.blocked)
        return no('그사이 상황이 바뀌어 하지 않았습니다. 화면을 보고 다시 눌러 주세요.')
      if (running.has(button)) return no('이미 실행하는 중입니다.')
      running.add(button)
      try {
        const said: string[] = []
        let ok = true
        for (const [n, step] of steps.entries()) {
          const found = find(step)
          const seen = texts[n] ?? false
          // 앞 단계를 하는 사이에 묻는 글이 달라졌으면 사람이 보지 못한 일이다.
          // Hub 는 버튼으로 누른 것만 견주므로 시간표의 물음에 답한 것은 여기서 본다
          const r: ActionResult = !found
            ? no('연결 안 됨')
            : by.how === 'ask' && asks(found.confirm, seen)
              ? { ok: false, need: 'confirm', text: found.confirm }
              : await hub.run(
                  step.module,
                  step.action,
                  isOwn(button, step) ? params : step.params,
                  by,
                  seen,
                )
          if (steps.length === 1) return r
          // 사람은 이어진 뒤에 새 확인 글을 보고 다시 누르지만, 자동은 한 번뿐이라 기다렸다가 이어서 한다
          // 사람이 막 켜서 아직 뜨는 중이면 켜기는 실패로 답하므로 됐는지는 따지지 않는다
          if (isLaunch(step) && by.how === 'auto') await linked()
          const changed = !r.ok && r.need === 'confirm'
          said.push(
            `${step.label}: ${changed ? '확인할 내용이 달라져 실행하지 않았습니다. 다시 눌러 주세요.' : r.text}`,
          )
          // 연결되지 않은 프로그램은 꼭 해야 하는 단계여도 건너뛴다. 그 PC 가 꺼졌다고 방송을 막지 않는다
          if (!r.ok && step.must && found) {
            ok = false
            const left = steps.length - n - 1
            if (left) said.push(`여기서 멈췄습니다. 남은 ${left}개는 하지 않았습니다.`)
            break
          }
        }
        const text = said.join('\n')
        return ok ? { ok, text } : no(text)
      } finally {
        running.delete(button)
      }
    },
  }
}
