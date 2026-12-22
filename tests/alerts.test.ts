// 방송 경고: 실제로 기다리지 않고 시계를 돌려 가며 정한 시간에 뜨고 풀리는지 본다.
import { expect, test } from 'vitest'
import { toBar, toDb, Watch, type Seen } from '../apps/desktop/src/modules/broadcast/alerts.ts'

/** 본 화면으로 송출 중. 소리는 따로 켠다 */
const LIVE: Seen = {
  connected: true,
  badPassword: false,
  streaming: true,
  reconnecting: false,
  onMain: true,
  hasAudio: false,
}
const ids = (w: Watch, now: number, s: Partial<Seen> = {}) =>
  w.check(now, { ...LIVE, ...s }).map((a) => `${a.id}:${a.level}`)
const SOUND = [
  { mag: -20, peak: -10 },
  { mag: -22, peak: -12 },
]
const QUIET = [
  { mag: -100, peak: -100 },
  { mag: -100, peak: -100 },
]

test('OBS 의 곱 값을 dB 와 막대 길이로 바꾼다', () => {
  expect([toDb(1), toDb(0.1), toDb(0), toDb(-1), toDb('x')]).toEqual([0, -20, -100, -100, -100])
  expect([toBar(-80), toBar(-30), toBar(0), toBar(3)]).toEqual([0, 0.5, 1, 1])
})

test('비밀번호가 틀리면 바로 주의', () => {
  const w = new Watch()
  const s = { connected: false, badPassword: true, streaming: false }
  expect(w.check(0, { ...LIVE, ...s })).toMatchObject([
    {
      id: 'obs-password',
      level: 'warn',
      text: 'OBS 비밀번호가 맞지 않습니다. 설정에서 확인해 주세요.',
    },
  ])
})

test('송출 중에 OBS와 끊긴 지 5초면 위험, 다시 붙으면 풀린다', () => {
  const w = new Watch()
  expect(ids(w, 0, { connected: false })).toEqual([])
  expect(ids(w, 4999, { connected: false })).toEqual([])
  expect(w.check(5000, { ...LIVE, connected: false })).toMatchObject([
    { id: 'obs-lost', level: 'bad', at: 0 },
  ])
  expect(ids(w, 6000)).toEqual([])
  // 송출하지 않을 때 OBS 를 끈 것은 문제가 아니다
  expect(ids(w, 7000, { connected: false, streaming: false })).toEqual([])
  expect(ids(w, 60_000, { connected: false, streaming: false })).toEqual([])
})

test('유튜브로 다시 연결하는 중이 5초 이어지면 위험, 다시 붙으면 풀린다', () => {
  const w = new Watch()
  expect(ids(w, 0, { reconnecting: true })).toEqual([])
  expect(w.check(5000, { ...LIVE, reconnecting: true })).toMatchObject([
    { id: 'stream-reconnecting', level: 'bad', at: 0 },
  ])
  expect(ids(w, 5100)).toEqual([])
})

test('최근 1분에 빠진 프레임이 1% 넘으면 주의, 5% 넘으면 위험, 1분 동안 좋으면 풀린다', () => {
  const w = new Watch()
  const sum = { skipped: 0, total: 0 }
  let t = 0
  /** 5초마다 150 프레임 가운데 rate 만큼 빠진다 */
  const run = (ms: number, rate: number) => {
    for (const end = t + ms; t < end; t += 5000) {
      sum.total += 150
      sum.skipped += 150 * rate
      w.frames(t, 'render', sum.skipped, sum.total)
    }
  }
  run(60_000, 0.005)
  expect(ids(w, t)).toEqual([])
  run(60_000, 0.02)
  expect(w.check(t, LIVE)).toMatchObject([
    {
      id: 'frames',
      level: 'warn',
      text: 'PC가 버거워 화면이 끊깁니다. 안 쓰는 프로그램을 닫아 주세요.',
    },
  ])
  run(65_000, 0.08)
  expect(ids(w, t)).toEqual(['frames:bad'])
  expect(w.dropped().ratio).toBeCloseTo(0.08)
  // 송출하지 않을 때는 보지 않는다
  expect(ids(w, t, { streaming: false })).toEqual([])
  run(65_000, 0)
  expect(ids(w, t)).toEqual([])
})

test('인터넷으로 못 보낸 프레임이 가장 많으면 인터넷을 보라고 알린다', () => {
  const w = new Watch()
  w.frames(0, 'stream', 0, 0)
  // 새 송출 첫 몇 초는 몇 개만 빠져도 비율이 커 보이므로 300프레임(30fps 로 10초)이 모일 때까지 보지 않는다
  w.frames(2000, 'stream', 3, 60)
  expect(ids(w, 2000)).toEqual([])
  w.frames(10_000, 'stream', 9, 300)
  w.frames(10_000, 'render', 1, 300)
  expect(w.check(10_000, LIVE)).toMatchObject([
    { id: 'frames', level: 'warn', text: expect.stringContaining('인터넷') },
  ])
  // OBS 를 다시 켜면 수가 0 부터 다시 시작한다
  w.frames(12_000, 'stream', 0, 10)
  w.frames(14_000, 'stream', 0, 70)
  expect(ids(w, 14_000)).toEqual([])
})

test('본 화면에서 송출 중 소리가 60초 없으면 위험, 소리가 돌아오면 풀린다', () => {
  const w = new Watch()
  const s = { hasAudio: true }
  w.meter(0, SOUND)
  expect(ids(w, 0, s)).toEqual([])
  w.meter(50, QUIET)
  expect(ids(w, 59_999, s)).toEqual([])
  expect(w.check(60_000, { ...LIVE, ...s })).toMatchObject([{ id: 'silence', level: 'bad', at: 0 }])
  // 소리 입력에서 값이 오지 않는 것도 소리가 없는 것이다
  expect(ids(w, 90_000, s)).toEqual(['silence:bad'])
  w.meter(90_000, [{ mag: -40, peak: -30 }])
  expect(ids(w, 90_000, s)).toEqual([])
})

test('대기 화면이거나 송출 중이 아니면 소리 없음과 화면 멈춤을 보지 않는다', () => {
  const w = new Watch()
  const s = { hasAudio: true }
  w.meter(0, QUIET)
  for (let t = 0; t <= 200_000; t += 5000) {
    w.shot(t, '같은 그림')
    expect(ids(w, t, { ...s, onMain: false })).toEqual([])
  }
  expect(ids(w, 200_000, { ...s, streaming: false })).toEqual([])
  // 본 화면이 된 때부터 센다
  expect(ids(w, 200_001, s)).toEqual([])
  expect(ids(w, 260_001, s)).toEqual(['silence:bad'])
  w.shot(320_001, '같은 그림')
  expect(ids(w, 320_001, s)).toEqual(['silence:bad', 'frozen:warn'])
  // 소리 입력을 고르지 않았으면 소리는 보지 않는다
  expect(ids(w, 320_001)).toEqual(['frozen:warn'])
})

test('-1 dB 를 넘는 순간이 10초 안에 5번이면 주의, 60초 동안 없으면 풀린다', () => {
  const w = new Watch()
  const loud = [{ mag: -8, peak: 0 }]
  const calm = [{ mag: -20, peak: -12 }]
  // 1초 안에서는 넘은 채로 이어져도 한 번으로 센다(50 ms 마다 오는 값을 하나씩 세지 않는다)
  for (let t = 0; t < 1000; t += 50) w.meter(t, loud)
  expect(ids(w, 1000)).toEqual([])
  for (const t of [3000, 5000, 7000]) {
    w.meter(t, calm)
    w.meter(t + 100, loud)
  }
  expect(ids(w, 7100)).toEqual([])
  w.meter(9000, calm)
  w.meter(9100, loud)
  expect(w.check(9100, LIVE)).toMatchObject([{ id: 'loud', level: 'warn', at: 0 }])
  w.meter(9200, calm)
  expect(ids(w, 69_099)).toEqual(['loud:warn'])
  expect(ids(w, 69_100)).toEqual([])

  // 12초에 걸쳐 5번이면 10초 안에는 4번뿐이다
  const slow = new Watch()
  for (const t of [0, 3000, 6000, 9000, 12_000]) {
    slow.meter(t, calm)
    slow.meter(t + 1, loud)
  }
  expect(ids(slow, 12_001)).toEqual([])
  // 송출하지 않을 때는 보지 않는다
  const idle = new Watch()
  for (let t = 0; t < 5000; t += 1000) {
    idle.meter(t, calm)
    idle.meter(t + 1, loud)
  }
  expect(ids(idle, 5000, { streaming: false })).toEqual([])
})

test('-1 dB 위에 붙어 있으면 1초마다 한 번 더 세어 4초에 주의, 붙어 있는 동안은 풀리지 않는다', () => {
  const w = new Watch()
  const pinned = [{ mag: -6, peak: -0.5 }]
  let t = 0
  const hold = (until: number) => {
    for (; t <= until; t += 50) w.meter(t, pinned)
  }
  hold(3950)
  expect(ids(w, 3950)).toEqual([])
  hold(4000)
  expect(w.check(4000, LIVE)).toMatchObject([{ id: 'loud', level: 'warn', at: 0 }])
  hold(70_000)
  expect(ids(w, 70_000)).toEqual(['loud:warn'])
})

test('본 화면에서 송출 중 그림이 120초 같으면 주의, 바뀌면 풀리고, 그림을 못 받는 동안은 보지 않는다', () => {
  const w = new Watch()
  w.check(0, LIVE)
  for (let t = 0; t < 120_000; t += 5000) w.shot(t, 'A')
  expect(ids(w, 115_000)).toEqual([])
  w.shot(120_000, 'A')
  expect(w.check(120_000, LIVE)).toMatchObject([{ id: 'frozen', level: 'warn', at: 0 }])
  w.shot(125_000, 'B')
  expect(ids(w, 125_000)).toEqual([])
  // 그림이 더 오지 않으면 멈췄다고 하지 않는다
  expect(ids(w, 400_000)).toEqual([])
})
