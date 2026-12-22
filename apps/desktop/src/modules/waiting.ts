// 아직 연결하지 않은 자리. 해당 Phase 에서 진짜 모듈로 바꿔 끼운다.
import type { Module } from '../../../../packages/shared/module.ts'

export const WAITING = [
  { id: 'broadcast', name: '방송', detail: 'Phase 1–3에서 연결' },
  { id: 'subtitle', name: '자막', detail: 'Phase 4에서 연결' },
  { id: 'sorijigi', name: '음향 · 소리지기', detail: 'Phase 9에서 연결' },
  { id: 'bitgil', name: '조명 · 빛길', detail: 'Phase 10에서 연결' },
  { id: 'sorigil', name: '점검 · 소리길', detail: 'Phase 11에서 연결' },
]

export const createWaiting = ({ id, name, detail }: (typeof WAITING)[number]): Module => ({
  info: { id, name },
  status: () => ({
    level: 'off',
    headline: '연결 전',
    detail,
    metrics: [],
    alerts: [],
    actions: [],
  }),
  onChange: () => {},
  run: async () => ({ ok: false, need: 'no', text: '아직 연결하지 않았습니다.' }),
  close: () => {},
})
