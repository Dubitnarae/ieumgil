// 앱 내부 서버와 화면이 주고받는 형식.
import type { ActionResult, How, Level, ModuleInfo, ModuleStatus, Params, Role } from './module.ts'

export const PC_NAME = '방송실 PC'
/** local: 방송실 PC 의 창인지(휴대폰·태블릿이 아닌지) */
export type Me = { name: string; role: Role; local: boolean }

export type ModuleView = { info: ModuleInfo; status: ModuleStatus }

/** 맨 위 큰 판정 */
export type Overall = { level: Exclude<Level, 'off'>; title: string; reason: string }

/** 기록 한 줄. service 는 어느 예배의 일인지("2026-12-27 sunday2"), 예배와 상관없으면 빈 글 */
export type JournalItem = {
  id: number
  at: number
  service: string
  kind: 'action' | 'alert' | 'note'
  module: string
  who: string
  how: How | ''
  text: string
  ok: boolean
}

export type Board = { at: number; version: string; overall: Overall; modules: ModuleView[] }

/** 화면이 부르는 서버 기능 */
export type Api = {
  run: (module: string, action: string, params: Params, confirmed: boolean) => ActionResult
  /** 최근 기록, 새것부터 */
  journal: (limit: number) => JournalItem[]
  /** 화면에서 난 오류를 기록에 남긴다 */
  logError: (text: string) => void
}

/** 서버 → 화면 */
export type ServerMessage =
  | { t: 'me'; me: Me }
  | { t: 'board'; board: Board }
  | { t: 'journal'; item: JournalItem }
  | { t: 'reply'; id: number; value?: unknown; error?: string }
/** 화면 → 서버 */
export type ClientMessage = { id: number; name: keyof Api; args: unknown[] }
