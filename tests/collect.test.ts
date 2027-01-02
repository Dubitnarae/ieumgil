// [로그 파일 수집]: 세 프로그램의 폴더를 흉내 내고, 만든 압축 파일을 풀어 그 시각이 되살아나는지 본다.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { collectLogs } from '../apps/desktop/src/collect.ts'
import { chunks, openRecord, readChunk, stateAt } from '../apps/desktop/src/record.ts'

const TAR = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
const MIN = 60_000
const at = (hm: string, day = '2026-12-27') => Date.parse(`${day}T${hm}:00`)

let base: string
let out: string
beforeEach(() => {
  // 사용자 이름과 폴더가 한글이어도 되는지 함께 본다
  const root = mkdtempSync(join(tmpdir(), '이음길 모으기 '))
  base = join(root, 'Roaming')
  out = join(root, '다운로드')
})

/** 그 프로그램이 from 부터 to 까지 켜져 있었던 것처럼 1분마다 값을 바꾼다 */
async function ran(name: string, from: number, to: number) {
  let t = from
  const record = openRecord({
    ...{ folder: join(base, name, 'logs', 'detail'), shared: base, app: name, version: '1' },
    ...{ fail: (e) => expect.unreachable(String(e)), now: () => t },
  })
  record.add('thumb', `${name} 그림`)
  for (; t < to; t += MIN) {
    record.set({ minute: t, name })
    await record.tick()
  }
  record.close()
}
/** 모으는 동안만 쓰는 폴더 */
const stages = () => readdirSync(tmpdir()).filter((f) => f.startsWith('ieumgil-logs-'))
const take = (from: number, to: number) =>
  collectLogs({ base, out, from, to, about: { version: '9' } })
function unpack(file: string) {
  const folder = mkdtempSync(join(tmpdir(), 'ieumgil-unpack-'))
  writeFileSync(join(folder, 'x.zip'), readFileSync(file))
  execFileSync(TAR, ['-xf', 'x.zip'], { cwd: folder })
  return folder
}

test('고른 시간의 기록만 세 프로그램에서 모아, 푼 파일로 그때를 되살린다', async () => {
  for (const name of ['이음길', '소리지기', '빛길']) await ran(name, at('10:30'), at('12:31'))
  writeFileSync(join(base, '이음길', 'logs', '2026-12-27.log'), '그날')
  writeFileSync(join(base, '이음길', 'logs', '2026-12-26.log'), '전날')
  writeFileSync(join(base, '이음길', 'ieumgil.db'), '넣지 않을 것')
  writeFileSync(join(base, '빛길', 'error.log'), '오류')
  writeFileSync(join(base, '빛길', 'settings.json'), '넣지 않을 것')
  const { file, text } = await take(at('11:00'), at('12:00'))
  expect(text).toContain('이음길_로그_2026-12-27_11-00~2026-12-27_12-00.zip')
  expect(text).not.toContain('없음')

  const made = unpack(file)
  expect(readdirSync(made).toSorted()).toEqual([
    ...['about.json', 'bitgil', 'ieumgil', 'sorijigi', 'x.zip'],
  ])
  for (const id of ['ieumgil', 'sorijigi', 'bitgil']) {
    const folder = join(made, id, 'logs', 'detail')
    for (const hm of ['11:00', '11:31', '12:00'])
      expect(stateAt(folder, at(hm) + 500)?.minute, `${id} ${hm}`).toBe(at(hm))
    expect(stateAt(folder, at('10:45'))).toBeUndefined()
    expect(stateAt(folder, at('12:30'))).toBeUndefined()
    // 켠 때에만 적는 것(씬 그림, 프리셋)
    const kinds = chunks(folder).flatMap((f) => readChunk(f).map((l) => l.e))
    expect(kinds).toContain('thumb')
  }
  expect(readdirSync(join(made, 'ieumgil', 'logs')).toSorted()).toEqual([
    '2026-12-27.log',
    'detail',
  ])
  expect(readdirSync(join(made, 'bitgil')).toSorted()).toEqual(['error.log', 'logs'])
  expect(JSON.parse(readFileSync(join(made, 'about.json'), 'utf8'))).toMatchObject({
    ...{ from: new Date(at('11:00')).toISOString(), version: '9', missed: 0 },
  })
}, 20_000)

test('없는 프로그램은 없음이라고 적고 나머지를 모은다. 모을 것이 없으면 파일을 만들지 않는다', async () => {
  await ran('이음길', at('11:00'), at('11:10'))
  mkdirSync(join(base, '소리지기', 'logs'), { recursive: true })
  writeFileSync(join(base, '소리지기', 'logs', '2026-12-27.log'), '옛 버전')
  const { text } = await take(at('10:00'), at('12:00'))
  expect(text).toMatch(/이음길 \d+개, 소리지기 기본 기록만, 빛길 없음/)
  await expect(take(at('10:00', '2026-12-20'), at('12:00', '2026-12-20'))).rejects.toThrow(
    '없습니다',
  )
  expect(readdirSync(out)).toHaveLength(1)
})

test('저장하지 못하면 알리고 쓰다 만 것을 남기지 않는다', async () => {
  await ran('이음길', at('11:00'), at('11:03'))
  writeFileSync(out, '폴더 자리에 파일이 있음')
  const before = stages()
  await expect(take(at('11:00'), at('12:00'))).rejects.toThrow()
  expect(stages()).toEqual(before)
})
