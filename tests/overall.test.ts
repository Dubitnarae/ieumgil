import { expect, test } from 'vitest'
import { overall } from '../apps/desktop/src/hub/overall.ts'
import type { ModuleView } from '../packages/shared/api.ts'
import type { ModuleStatus } from '../packages/shared/module.ts'
import { fakeModule } from './fake-module.ts'

const view = (id: string, s: Partial<ModuleStatus>): ModuleView => {
  const { module } = fakeModule(id, s)
  return { info: module.info, status: module.status() }
}

test('가장 나쁜 모듈을 따라가고 이유를 적는다', () => {
  const r = overall([
    view('a', { level: 'ok' }),
    view('b', { level: 'warn', headline: '느림' }),
    view('c', {
      level: 'bad',
      alerts: [
        { id: '1', level: 'bad', text: '소리 없음', at: 0 },
        { id: '2', level: 'warn', text: '작은 문제', at: 0 },
      ],
    }),
  ])
  expect(r.level).toBe('bad')
  expect(r.reason).toBe('이름 c: 소리 없음')
})

test('연결하지 않은 모듈은 판정에 넣지 않는다', () => {
  expect(overall([view('a', { level: 'off' }), view('b', { level: 'ok' })])).toMatchObject({
    level: 'ok',
    reason: '보고 있는 것: 이름 b',
  })
})

test('문제를 따로 적지 않은 모듈은 상태 글로 대신한다', () => {
  expect(overall([view('a', { level: 'warn', headline: '느림' })]).reason).toBe('이름 a: 느림')
})
