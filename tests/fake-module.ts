// 시험용 모듈. 상태를 마음대로 바꾸고, 받은 동작을 적어 둔다.
import type { Secret } from '../apps/desktop/src/settings.ts'
import type {
  ActionInfo,
  ActionResult,
  By,
  Module,
  ModuleStatus,
  Params,
} from '../packages/shared/module.ts'

export function fakeModule(id: string, first: Partial<ModuleStatus> = {}) {
  let status: ModuleStatus = {
    level: 'ok',
    headline: '정상',
    detail: '',
    metrics: [],
    alerts: [],
    actions: [],
    ...first,
  }
  let tell = () => {}
  const calls: { action: string; params: Params; by: By }[] = []
  const module: Module = {
    info: { id, name: `이름 ${id}` },
    status: () => status,
    onChange: (f) => void (tell = f),
    run: async (action, params, by): Promise<ActionResult> => {
      calls.push({ action, params, by })
      return { ok: true, text: '했습니다.' }
    },
    close: () => {},
  }
  return {
    module,
    calls,
    set(next: Partial<ModuleStatus>) {
      status = { ...status, ...next }
      tell()
    },
  }
}

export const action = (id: string, more: Partial<ActionInfo> = {}): ActionInfo => ({
  id,
  label: `동작 ${id}`,
  auto: true,
  ...more,
})

/** 시험용 잠금. 진짜(safeStorage)처럼 잠근 글에 원래 글이 보이지 않는다 */
export const FAKE_SECRET: Secret = {
  seal: (text) => `잠김:${Buffer.from(text).toString('hex')}`,
  open: (sealed) => Buffer.from(sealed.replace(/^잠김:/, ''), 'hex').toString(),
}
