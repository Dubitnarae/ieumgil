import { afterEach, expect, test } from 'vitest'
import { createPc, type Sample } from '../apps/desktop/src/modules/pc.ts'

const GB = 1024 ** 3
let pc: ReturnType<typeof createPc>
afterEach(() => pc.close())

/** busy 는 0–1. 한 번 읽을 때마다 CPU 시간이 100씩 흐른다 */
function make(first: Partial<Sample> & { busy?: number } = {}) {
  const set = { busy: 0.1, free: 8 * GB, memory: 16 * GB, disk: 200 * GB, ...first }
  const t = { idle: 0, total: 0, now: 0 }
  pc = createPc({
    folder: '.',
    everyMs: 1e9,
    now: () => t.now,
    read: async () => {
      t.total += 100
      t.idle += 100 * (1 - set.busy)
      return { idle: t.idle, total: t.total, free: set.free, memory: set.memory, disk: set.disk }
    },
  })
  const step = async (ms: number) => {
    t.now += ms
    await pc.tick()
  }
  return { set, step }
}

test('여유가 있으면 정상이고 숫자를 보여 준다', async () => {
  const { step } = make()
  await step(0)
  await step(2000)
  const s = pc.status()
  expect(s.level).toBe('ok')
  expect(s.metrics.map((m) => m.value)).toEqual(['10%', '50%', '200 GB'])
})

test('CPU는 30초 넘게 이어서 바쁠 때만 알린다', async () => {
  const { set, step } = make({ busy: 0.97 })
  await step(0)
  await step(2000)
  await step(20_000)
  expect(pc.status().level).toBe('ok')
  await step(10_000)
  expect(pc.status().alerts).toMatchObject([{ id: 'cpu', level: 'warn' }])
  set.busy = 0.2
  await step(2000)
  expect(pc.status().alerts).toEqual([])
})

test('저장 공간이 모자라면 주의, 거의 없으면 위험이고 시작한 때를 기억한다', async () => {
  const { set, step } = make({ disk: 5 * GB })
  await step(1000)
  expect(pc.status()).toMatchObject({ level: 'warn', alerts: [{ id: 'disk', at: 1000 }] })
  set.disk = GB
  await step(5000)
  expect(pc.status()).toMatchObject({ level: 'bad', alerts: [{ id: 'disk', at: 1000 }] })
})

test('값을 읽지 못해도 멈추지 않는다', async () => {
  pc = createPc({ folder: '.', everyMs: 1e9, read: () => Promise.reject(new Error('없음')) })
  await pc.tick()
  expect(pc.status().headline).toBe('확인하는 중')
})

test('실제 PC 값도 읽힌다', async () => {
  pc = createPc({ folder: '.', everyMs: 1e9 })
  await pc.tick()
  expect(pc.status().metrics).toHaveLength(3)
})
