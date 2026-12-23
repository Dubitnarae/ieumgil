// 아직 연결하지 않은 자리. 해당 Phase 에서 진짜 모듈로 바꿔 끼운다.
import type { Module } from '../../../../packages/shared/module.ts'

export const WAITING = [
  { id: 'subtitle', name: '자막', detail: '나중 버전에서 연결합니다' },
  { id: 'sorijigi', name: '음향 · 소리지기', detail: '나중 버전에서 연결합니다' },
  { id: 'bitgil', name: '조명 · 빛길', detail: '나중 버전에서 연결합니다' },
  { id: 'sorigil', name: '점검 · 소리길', detail: '나중 버전에서 연결합니다' },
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
