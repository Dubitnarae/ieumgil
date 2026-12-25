// 배경 제거: 셈이 맞는지, 모델을 받고 확인하는지, 방송 중에는 하지 않는지.
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { NO_LOG } from '../apps/desktop/src/log.ts'
import {
  createCutout,
  fakeSegment,
  type Segment,
} from '../apps/desktop/src/modules/broadcast/cutout.ts'
import { crop, cut, resize, toAlpha, toInput } from '../apps/desktop/src/modules/broadcast/mask.ts'
import { FAKE_IMAGES } from './fake-module.ts'

const JPG = Buffer.from('ffd8ff', 'hex')
const BOX = { x: 0.25, y: 0, w: 0.5, h: 1 }
const BODY = Buffer.alloc(200_000, 7)
let http: Server
let folder: string
let onAir: boolean
let skipped: number | undefined
let free: number
let send: 'all' | 'broken' | 'slow' | 'none'
beforeEach(async () => {
  onAir = false
  skipped = 100
  free = 8e9
  send = 'all'
  folder = mkdtempSync(join(tmpdir(), 'ieumgil-models-'))
  http = createServer((_, res) => {
    if (send === 'none') return void res.writeHead(404).end()
    if (send === 'slow') return void res.write(BODY.subarray(0, 100_000))
    res.end(send === 'broken' ? Buffer.alloc(BODY.length, 8) : BODY)
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
})
afterEach(() => {
  http.close()
  http.closeAllConnections()
})
function make(segment: Segment = fakeSegment) {
  const file = {
    url: `http://127.0.0.1:${(http.address() as { port: number }).port}/model`,
    size: BODY.length,
    sha: createHash('sha256').update(BODY).digest('hex'),
  }
  const files = { isnet: file, human: file }
  return createCutout({
    ...{ folder, images: FAKE_IMAGES, segment, files, log: NO_LOG },
    onAir: () => onAir,
    free: () => free,
    skipped: async () => skipped ?? Promise.reject(new Error('끊김')),
  })
}

test('크기를 줄이고 키워도 고른 색은 그대로이고, 줄일 때는 평균을 낸다', () => {
  for (const to of [3, 7, 40]) {
    const out = resize(new Uint8Array(100).fill(9), [10, 10], [to, to], 1)
    expect(out).toHaveLength(to * to)
    for (const v of out) expect(v).toBeCloseTo(9, 3)
  }
  const stripes = Uint8Array.from({ length: 64 }, (_, i) => (i % 2 ? 100 : 0))
  for (const v of resize(stripes, [64, 1], [4, 1], 1)) expect(Math.abs(v - 50)).toBeLessThan(2)
})

test('모델에는 빨강·초록·파랑 차례로 넣는다', () => {
  // 파랑 255, 초록 0, 빨강 0 인 그림
  const data = Uint8Array.from({ length: 16 }, (_, i) => (i % 4 === 0 || i % 4 === 3 ? 255 : 0))
  const { input, size } = toInput('isnet', { width: 2, height: 2, data })
  expect(input).toHaveLength(3 * size * size)
  expect([input[0], input[size * size], input[2 * size * size]]).toEqual([-0.5, -0.5, 0.5])
})

test('옅은 얼룩은 지우고, 사람 둘레의 빈 곳을 잘라 낸다', () => {
  const image = { width: 4, height: 4, data: new Uint8Array(64).fill(200) }
  const raw = new Float32Array(16)
  raw[0] = 0.05
  raw[5] = raw[6] = 1
  const alpha = toAlpha(raw, 4, image)
  expect(alpha[0]).toBe(0)
  expect(alpha[5]).toBe(1)
  const person = cut(image, alpha)!
  expect([person.width, person.height]).toEqual([2, 1])
  expect([...person.data]).toEqual([200, 200, 200, 255, 200, 200, 200, 255])
  expect(cut(image, new Float32Array(16))).toBeUndefined()
  expect(crop(image, { x: 0.99, y: 0.99, w: 1, h: 1 })).toMatchObject({ width: 1, height: 1 })
})

test('모델을 받아 해시를 확인한 뒤에만 쓴다', async () => {
  const c = make()
  await expect(c.cut(JPG, BOX, 'isnet')).rejects.toThrow('먼저 받아 주세요')
  await c.load('isnet')
  expect(c.view()).toEqual({ stage: 'idle', percent: 0, ready: ['isnet'] })
  expect(readdirSync(folder)).toEqual(['isnet.onnx'])
  expect((await c.cut(JPG, BOX, 'isnet')).toString('hex', 0, 4)).toBe('89504e47')
})

test('깨진 채 왔거나 못 받으면 남기지 않고, 저장된 뒤에 깨진 것도 쓰지 않는다', async () => {
  for (const how of ['broken', 'none'] as const) {
    send = how
    await expect(make().load('isnet')).rejects.toThrow('받지 못했습니다')
    expect(readdirSync(folder)).toEqual([])
  }
  // 크기는 같은데 속이 다르다
  writeFileSync(join(folder, 'human.onnx'), Buffer.alloc(BODY.length, 9))
  const segment = vi.fn(fakeSegment)
  await expect(make(segment).cut(JPG, BOX, 'human')).rejects.toThrow('깨져 있어')
  expect(segment).not.toHaveBeenCalled()
  expect(readdirSync(folder)).toEqual([])
})

test('방송 중에는 받지 않고, 받거나 지우는 중에 방송이 시작되면 그만둔다', async () => {
  const segment = vi.fn<Segment>(
    (_, signal) =>
      new Promise((_done, fail) => signal.addEventListener('abort', () => fail(signal.reason))),
  )
  const c = make(segment)
  onAir = true
  await expect(c.load('isnet')).rejects.toThrow('방송 중에는')
  onAir = false
  send = 'slow'
  const loading = expect(c.load('isnet')).rejects.toThrow('방송 중에는')
  await vi.waitFor(() => expect(c.view().percent).toBeGreaterThan(0))
  await expect(c.load('human')).rejects.toThrow('앞의 일이')
  onAir = true
  void c.tick()
  await loading
  expect(readdirSync(folder)).toEqual([])

  onAir = false
  send = 'all'
  await c.load('isnet')
  // 해시를 확인하는 사이에 시작돼도 일을 맡기지 않는다
  const again = make(segment)
  const checking = expect(again.cut(JPG, BOX, 'isnet')).rejects.toThrow('방송이 시작되어')
  onAir = true
  void again.tick()
  await checking
  expect(segment).not.toHaveBeenCalled()
  onAir = false
  const cutting = expect(c.cut(JPG, BOX, 'isnet')).rejects.toThrow('방송이 시작되어')
  await vi.waitFor(() => expect(segment).toHaveBeenCalled())
  onAir = true
  void c.tick()
  await cutting
  expect(c.view().stage).toBe('idle')
})

test('방송 중에 지우다가 OBS 가 화면을 놓치기 시작하거나 끊기면 그만두고, 메모리가 모자라면 시작하지 않는다', async () => {
  const segment = vi.fn<Segment>(
    (_, signal) =>
      new Promise((_done, fail) => signal.addEventListener('abort', () => fail(signal.reason))),
  )
  await make().load('isnet')
  onAir = true
  // 잘 나가고 있으면 된다
  expect((await make().cut(JPG, BOX, 'isnet')).toString('hex', 0, 4)).toBe('89504e47')

  const c = make(segment)
  free = 1.5e9
  await expect(c.cut(JPG, BOX, 'isnet')).rejects.toThrow('2 GB 넘게')
  free = 8e9
  skipped = undefined
  await expect(c.cut(JPG, BOX, 'isnet')).rejects.toThrow('볼 수 없어')
  expect(segment).not.toHaveBeenCalled()

  for (const [then, text] of [
    [106, '끊기기 시작해'],
    [undefined, '볼 수 없어'],
  ] as const) {
    skipped = 100
    segment.mockClear()
    const cutting = expect(c.cut(JPG, BOX, 'isnet')).rejects.toThrow(text)
    await vi.waitFor(() => expect(segment).toHaveBeenCalled())
    // 한두 장은 평소에도 놓친다. OBS 를 껐다 켜면 0 부터 다시 센다
    for (const few of [105, 3, 8]) {
      skipped = few
      await c.tick()
      expect(c.view().stage).toBe('cutting')
    }
    skipped = then && then - 97
    await c.tick()
    await cutting
    expect(c.view().stage).toBe('idle')
  }
})

test('네모와 방법은 검사한 뒤에만 쓴다', async () => {
  const c = make()
  await c.load('isnet')
  for (const box of [null, {}, { ...BOX, x: '0' }, { ...BOX, x: -1 }, { ...BOX, w: NaN }])
    await expect(c.cut(JPG, box, 'isnet')).rejects.toThrow('네모로')
  for (const box of [
    { ...BOX, w: 0.01 },
    { ...BOX, x: 0.9 },
  ])
    await expect(c.cut(JPG, box, 'isnet')).rejects.toThrow('더 크게')
  await expect(c.cut(JPG, BOX, '../x')).rejects.toThrow('모르는 방법')
  await expect(c.load('constructor')).rejects.toThrow('모르는 방법')
})
