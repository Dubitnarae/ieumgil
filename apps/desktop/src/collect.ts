// [로그 파일 수집]: 이음길·소리지기·빛길이 쌓아 둔 기록에서 고른 시간의 것을 압축 파일 하나로 만든다.
// 창구에 묻지 않고 폴더를 바로 읽는다. 꺼졌거나 멈춘 프로그램의 기록도 모여야 하기 때문이다.
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { chunks, readChunk } from './record.ts'

/** 압축 파일 안의 폴더 이름과 %APPDATA% 안의 폴더 이름 */
const PROGRAMS = { ieumgil: '이음길', sorijigi: '소리지기', bitgil: '빛길' }
/** Windows 에 들어 있는 것. Git 의 tar 는 zip 을 만들지 못하므로 자리를 적는다 */
const TAR = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
const MB = 1 << 20

const day = (ms: number) => new Date(ms).toLocaleDateString('sv')
const stamp = (ms: number) =>
  new Date(ms).toLocaleString('sv').slice(0, 16).replace(' ', '_').replace(':', '-')

/** 그 시간에 걸친 상세 기록 */
function details(folder: string, from: number, to: number) {
  const files = chunks(join(folder, 'logs', 'detail'), from, to)
  // 씬 그림과 프리셋의 내용은 프로그램을 켠 때의 묶음에만 있다
  const run = files[0] && readChunk(files[0])[0]?.full?.run
  const first = run ? chunks(join(folder, 'logs', 'detail'), run, run) : []
  return [...new Set([...first, ...files])]
}
/** 그 날짜들의 기본 로그와 빛길의 오류 기록 */
async function plain(folder: string, from: number, to: number) {
  const names = (at: string) => readdir(at).catch(() => [] as string[])
  const daily = (await names(join(folder, 'logs')))
    .filter((f) => /^\d{4}-\d\d-\d\d\.log$/.test(f))
    .filter((f) => f >= day(from) && f <= `${day(to)}.log`)
  const errors = (await names(folder)).filter((f) => /^error(\.old)?\.log$/.test(f))
  return [...daily.map((f) => join(folder, 'logs', f)), ...errors.map((f) => join(folder, f))]
}

/** 만든 파일의 자리와 화면에 띄울 글을 돌려준다 */
export async function collectLogs(o: {
  /** 세 프로그램의 자료 폴더가 있는 곳(%APPDATA%) */
  base: string
  /** 압축 파일을 둘 곳 */
  out: string
  from: number
  to: number
  /** 함께 넣을 이음길의 기록과 상태 */
  about: object
}) {
  const { base, out, from, to, about } = o
  const stage = await mkdtemp(join(tmpdir(), 'ieumgil-logs-'))
  try {
    const found: string[] = []
    let all = 0
    let missed = 0
    for (const [id, name] of Object.entries(PROGRAMS)) {
      const folder = join(base, name)
      const detail = details(folder, from, to)
      const files = [...detail, ...(await plain(folder, from, to))]
      all += files.length
      const how = detail.length ? `${detail.length}개` : files.length ? '기본 기록만' : '없음'
      found.push(`${name} ${how}`)
      for (const file of files) {
        const copy = join(stage, 'logs', id, relative(folder, file))
        await mkdir(dirname(copy), { recursive: true })
        // 백신이 잡고 있는 하나 때문에 나머지까지 못 가져오지 않게 한다
        await copyFile(file, copy).catch(() => missed++)
      }
    }
    if (!all) throw new Error('그 시간에 쌓인 기록이 없습니다. 시각을 다시 골라 주세요.')
    const facts = { from: new Date(from).toISOString(), to: new Date(to).toISOString() }
    await writeFile(
      join(stage, 'logs', 'about.json'),
      JSON.stringify({ ...facts, found, missed, ...about }, null, 1),
    )
    // 이름이 한글인 폴더를 명령에 적으면 글자가 깨질 수 있어 그 안에서 실행한다
    const names = await readdir(join(stage, 'logs'))
    await promisify(execFile)(TAR, ['-a', '-cf', 'logs.zip', '-C', 'logs', ...names], {
      cwd: stage,
      windowsHide: true,
    })
    const name = `이음길_로그_${stamp(from)}~${stamp(to)}.zip`
    const file = join(out, name)
    await mkdir(out, { recursive: true })
    try {
      await copyFile(join(stage, 'logs.zip'), file)
    } catch (e) {
      // 저장 공간이 모자라 쓰다 만 파일을 다 된 것으로 알지 않게 지운다
      await rm(file, { force: true }).catch(() => {})
      throw e
    }
    const size = ((await stat(file)).size / MB).toFixed(1)
    const lost = missed ? ` 읽지 못한 파일이 ${missed}개 있습니다.` : ''
    return { file, text: `${name} (${size} MB)을 만들었습니다. ${found.join(', ')}.${lost}` }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}
