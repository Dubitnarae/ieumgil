// 설교 사진을 저장하는 부분만 따로: 자막 판정, 파일 이름, 저장하지 못했을 때, 어느 회차의 사진인지.
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { NO_LOG } from '../apps/desktop/src/log.ts'
import type { Run } from '../apps/desktop/src/modules/broadcast/runs.ts'
import { createShots } from '../apps/desktop/src/modules/broadcast/shots.ts'

const at = (korean: string) => Date.parse(`${korean}+09:00`)
const DAY = 86_400_000
const SUNDAY = '2026-12-27'

let db: Db
let folder: string
let clock: number
let run: Run
let marks: (boolean | undefined)[]
/** OBS 가 줄 그림의 끝에 붙는 글. 오류를 넣으면 거절한다 */
let picture: string | Error
let onMain: boolean
let shots: ReturnType<typeof createShots>
beforeEach(() => {
  db = openDb(':memory:')
  folder = join(mkdtempSync(join(tmpdir(), 'ieumgil-shots-')), '사진')
  clock = at('2026-12-27T11:50:10')
  run = { key: 'a', day: SUNDAY, state: 'live', sermonAt: 1, sermonEnd: 0 } as Run
  marks = []
  picture = 'A'
  onMain = true
  shots = make(folder)
})
afterEach(() => db.close())
const make = (folder: string) =>
  createShots({
    ...{ db, folder, log: NO_LOG, now: () => clock, change: () => {} },
    small: (jpg) => jpg,
    current: () => run,
    shooting: () => onMain && run.state === 'live' && !run.sermonEnd,
    onAir: () => run.state === 'live',
    scene: () => ({ name: '본 화면', uuid: '' }),
    ask: (async () => {
      if (picture instanceof Error) throw picture
      const jpg = Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.from(picture)])
      return { imageData: `data:image/jpg;base64,${jpg.toString('base64')}` }
    }) as never,
    subtitle: async () => marks.shift(),
  })
const files = () => (existsSync(join(folder, SUNDAY)) ? readdirSync(join(folder, SUNDAY)) : [])
const sub = () => shots.metrics()[0]?.sub
async function shoot(when: string, name = 'A') {
  clock = at(when)
  picture = name
  await shots.tick()
}

test('앞뒤로 물어 둘 다 「없음」일 때만 자막 없음으로 적는다', async () => {
  const cases: [boolean | undefined, boolean | undefined, boolean | null][] = [
    [false, false, false],
    [false, undefined, null],
    [undefined, false, null],
    [undefined, undefined, null],
    [undefined, true, true],
    [true, false, true],
  ]
  for (const [before, after] of cases) {
    marks = [before, after]
    clock += 30_000
    await shots.tick()
  }
  const seen = shots.list().toSorted((a, b) => a.at - b.at)
  expect(seen.map((s) => s.subtitle)).toEqual(cases.map((c) => c[2]))
})

test('전날 같은 시각에 시험한 사진과 섞이지 않고, 서로 덮어쓰거나 함께 지우지 않는다', async () => {
  await shoot('2026-12-26T11:50:10', '토요일')
  const [saturday] = shots.list()
  // 시험을 마치고 주일에 새로 준비했다
  run = { ...run, key: 'b' }
  expect(shots.metrics()[0].value).toBe('0장')
  await shoot('2026-12-27T11:50:10', '주일')
  expect(shots.metrics()[0].value).toBe('1장')
  const [sunday] = shots.list()
  expect(shots.list()).toHaveLength(1)
  expect(files()).toHaveLength(2)
  expect(shots.read(saturday.id).toString()).toContain('토요일')
  expect(shots.read(sunday.id).toString()).toContain('주일')
  // 예배 중에 잘못 끝내고 다시 준비했으면 그날 찍은 것은 그대로 보인다
  run = { ...run, key: 'c' }
  expect(shots.list().map((s) => s.id)).toEqual([sunday.id])

  shots.use(sunday.id)
  run = { ...run, state: 'done' }
  clock += 40 * DAY
  await shots.tick()
  expect(files()).toHaveLength(1)
  expect(shots.read(sunday.id).toString()).toContain('주일')
})

test('전날 시험한 회차를 그대로 다시 써도 전날 사진은 빠지고, 자정을 넘긴 예배의 사진은 남는다', async () => {
  await shoot('2026-12-26T20:00:00')
  expect(shots.metrics()[0].value).toBe('1장')
  clock = at('2026-12-27T11:00:00')
  expect(shots.list()).toEqual([])
  expect(shots.metrics()[0].value).toBe('0장')
  await shoot('2026-12-27T23:59:00')
  await shoot('2026-12-28T00:01:00')
  expect(shots.list().filter((s) => s.at > at('2026-12-27T00:00:00'))).toHaveLength(2)
})

test('사진 폴더를 옮겨도, 파일째 옮겼든 위치만 바꿨든 열리고 4주 뒤에 지워진다', async () => {
  for (const whole of [true, false]) {
    await shoot(whole ? '2026-12-27T11:50:00' : '2026-12-27T11:51:00', '옮김')
    const { id } = shots.list().at(-1)!
    const next = join(mkdtempSync(join(tmpdir(), 'ieumgil-shots-')), '사진')
    if (whole) renameSync(folder, next)
    const old = folder
    folder = next
    shots = make(next)
    expect(shots.read(id).toString()).toContain('옮김')
    const live = run
    run = { ...run, state: 'done' }
    clock += 40 * DAY
    await shots.tick()
    run = live
    expect(files()).toEqual([])
    expect(existsSync(join(old, SUNDAY))).toBe(false)
    shots = make(folder)
  }
})

test('적어 두지 못한 사진은 남기지 않고, 이미 있는 파일은 덮거나 지우지 않는다', async () => {
  await shoot('2026-12-27T11:50:10', '처음')
  // PC 시계가 뒤로 맞춰져 같은 이름이 된다
  await shoot('2026-12-27T11:49:00', '둘째')
  await shoot('2026-12-27T11:50:10', '셋째')
  expect(files()).toHaveLength(2)
  expect(readFileSync(join(folder, SUNDAY, files()[1]), 'utf8')).toContain('처음')

  const { addShot } = db
  db.addShot = () => {
    throw Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR' })
  }
  await shoot('2026-12-27T11:52:00')
  await shoot('2026-12-27T11:53:00')
  expect(files()).toHaveLength(2)
  expect(shots.alerts()[0].text).toContain('저장 공간')
  db.addShot = addShot
  await shoot('2026-12-27T11:54:00')
  expect(shots.alerts()).toEqual([])
})

test('OBS가 화면을 주지 않은 것이면 저장 공간을 보라고 하지 않는다', async () => {
  for (const minute of [51, 52]) {
    clock = at(`2026-12-27T11:${minute}:00`)
    picture = Object.assign(new Error('거절'), { code: 702 })
    await shots.tick()
  }
  expect(shots.alerts()[0].text).toContain('OBS에서 화면을 받지 못해')
  expect(shots.alerts()[0].text).not.toContain('저장 공간')
})

test('사진을 둔 드라이브가 빠져 있으면 지운 것으로 치지 않는다', async () => {
  // 없는 드라이브. 이 PC 에 모든 글자가 쓰이고 있지는 않다
  const gone = [...'QWXYZ'].map((c) => `${c}:\\`).find((d) => !existsSync(d))!
  db.addShot({
    ...{ run: 'a', day: SUNDAY, at: 1, file: join(gone, '사진', 'x.jpg'), subtitle: 0 },
    small: new Uint8Array(1),
  })
  run = { ...run, state: 'done' }
  await shots.tick()
  expect(db.shot(1)).toBeDefined()
})

test('설교 중인데 본 화면이 아니면 멈춤으로, 설교를 마치면 저장 끝으로 보인다', async () => {
  onMain = false
  expect(shots.metrics()[0].value).toBe('0장')
  expect(sub()).toContain('지금은 멈춤')
  onMain = true
  await shots.tick()
  expect(sub()).toContain('30초마다 저장하는 중')
  run.sermonEnd = 2
  expect(sub()).toContain('저장 끝')
})
