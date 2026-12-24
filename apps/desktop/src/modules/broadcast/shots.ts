// 설교 캡처: [설교 시작]부터 [설교 끝]까지 30초마다 본 화면을 사진으로 저장한다. 썸네일의 후보가 된다.
// 사람 얼굴이 들어 있으므로 저장소 밖(사진 폴더)에 두고, 4주가 지나면 썸네일로 쓴 것만 남기고 지운다.
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, parse, resolve } from 'node:path'
import type { ObsRef, ShotView } from '../../../../../packages/shared/api.ts'
import type { Alert, Metric } from '../../../../../packages/shared/module.ts'
import type { Db } from '../../db/db.ts'
import { scrub, type Log } from '../../log.ts'
import type { linkObs } from './obs.ts'
import { dayOf, kst, type Run } from './runs.ts'

const EVERY_MS = 30_000
const DAY_MS = 86_400_000
const KEEP_MS = 28 * DAY_MS
const PICTURE = { imageFormat: 'jpg', imageWidth: 1920, imageCompressionQuality: 90 }
/** 한 번 놓친 것은 알리지 않는다 */
const FAILS = 2

type Options = {
  db: Db
  /** 사진을 두는 폴더. 그 아래 날짜마다 폴더를 만든다 */
  folder: string
  /** 후보 목록에 쓸 작은 그림을 만든다 */
  small: (jpg: Buffer) => Buffer
  current: () => Run
  /** 설교 중이고 본 화면이 나가고 있는지 */
  shooting: () => boolean
  onAir: () => boolean
  scene: () => ObsRef | undefined
  ask: ReturnType<typeof linkObs>['ask']
  /** 지금 자막이 떠 있는지. 모르면 undefined */
  subtitle: () => Promise<boolean | undefined>
  log: Log
  now: () => number
  change: () => void
}

export function createShots(o: Options) {
  const { db, folder, current, shooting, log, now, change } = o
  let busy = false
  let sweptAt = -Infinity
  let fails = 0
  let failedAt = 0
  /** 마지막 실패가 저장하다가 난 것인지. 아니면 OBS 가 화면을 주지 않은 것이다 */
  let diskFail = false
  /** 상태판은 자주 만들어지므로 센 것을 외워 둔다 */
  let count = { of: '', all: 0, clean: 0 }
  let lastAt = db.lastShotAt()

  /** 이 회차의 사진. 같은 날 다른 예배의 것은 뺀다. 잘못 끝내고 다시 준비한 앞 회차의 것도 예배 날에 찍었으면 넣고, 전날 시험에서 찍은 것은 뺀다 */
  function mine() {
    const { key, day, service } = current()
    // 시험하는 날과, 자정을 넘긴 예배에서는 찍은 날이 예배 날과 다르다
    const other = dayOf(now()) !== day
    return db
      .shots(day)
      .filter((s) => s.run.split(' ')[1] === service)
      .filter((s) => dayOf(s.at) === day || (other && s.run === key))
  }
  function counted() {
    const of = `${current().key} ${dayOf(now())}`
    if (count.of !== of) {
      const list = mine()
      count = { of, all: list.length, clean: list.filter((s) => s.subtitle === 0).length }
    }
    return count
  }

  async function take() {
    const run = current()
    const scene = o.scene()
    if (!scene?.name) return
    // 찍는 사이에 자막이 바뀔 수 있어 앞뒤로 묻는다
    const before = await o.subtitle()
    const source = scene.uuid ? { sourceUuid: scene.uuid } : { sourceName: scene.name }
    const { imageData } = await o.ask('GetSourceScreenshot', { ...source, ...PICTURE })
    const after = await o.subtitle()
    // 그사이 대기 화면으로 바꿨거나 설교가 끝났으면 버린다
    if (!shooting() || current() !== run) return
    const jpg = Buffer.from(String(imageData).replace(/^data:image\/jpe?g;base64,/, ''), 'base64')
    if (jpg.toString('hex', 0, 3) !== 'ffd8ff') throw new Error('OBS가 준 그림을 읽지 못했습니다.')
    const at = now()
    // 전날 시험한 사진도 예배 날의 폴더에 들어가므로 이름에 찍은 날을 넣는다.
    // 「사진」 폴더의 위치만 바꾸면 파일은 그대로 있으므로 전체 위치를 적는다. 파일까지 옮긴 것은 find 가 찾는다
    const name = `${kst(at).slice(0, 19).replace('T', ' ').replaceAll(':', '-')}.jpg`
    const file = join(folder, run.day, name)
    const small = o.small(jpg)
    const subtitle = before || after ? 1 : before === false && after === false ? 0 : null
    mkdirSync(dirname(file), { recursive: true })
    try {
      writeFileSync(file, jpg, { flag: 'wx' })
      db.addShot({ run: run.key, day: run.day, at, file, subtitle, small })
    } catch (e) {
      // 적어 두지 못한 사진은 4주 뒤에도 지워지지 않으므로 남기지 않는다. 전부터 있던 파일은 건드리지 않는다
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') drop(file)
      throw e
    }
    // 다음에 볼 때 새로 센다
    count.of = ''
  }

  /** 적어 둔 자리에 없으면 지금 사진 폴더에서 찾는다(폴더를 파일째 옮겼을 때) */
  function find(file: string) {
    const path = resolve(folder, file)
    const moved = join(folder, basename(dirname(file)), basename(file))
    return !existsSync(path) && existsSync(moved) ? moved : path
  }

  function drop(file: string) {
    try {
      rmSync(file, { force: true })
    } catch {
      // 지우지 못해도 저장하지 못한 이유를 알리는 것이 먼저다
    }
  }

  /** 오래된 사진을 지운다. 이음길이 저장했다고 적어 둔 파일만 지운다 */
  function sweep() {
    for (const { id, file } of db.oldShots(now() - KEEP_MS))
      try {
        const path = find(file)
        // 드라이브가 빠져 있으면 지운 것으로 치지 않고 다음에 다시 본다
        if (!existsSync(parse(path).root)) continue
        rmSync(path, { force: true })
        db.removeShot(id)
        rmdirSync(dirname(path))
      } catch (e) {
        // 폴더에 다른 사진이 남아 있는 것은 정상이다
        const { code } = e as NodeJS.ErrnoException
        if (code !== 'ENOTEMPTY' && code !== 'ENOENT') log.add('sweep-fail', { code })
      }
  }

  const row = (id: unknown) => {
    const found = Number.isInteger(id) ? db.shot(id as number) : undefined
    if (!found) throw new Error('이 사진을 찾지 못했습니다. 다른 사진을 골라 주세요.')
    return found
  }
  const url = (jpg: Uint8Array) => `data:image/jpeg;base64,${Buffer.from(jpg).toString('base64')}`

  return {
    /** 1초마다. 찍을 때가 됐으면 찍는다 */
    async tick() {
      const t = now()
      if (Math.abs(t - sweptAt) >= DAY_MS && !o.onAir()) {
        sweptAt = t
        sweep()
      }
      if (!shooting()) return void (fails = 0)
      if (busy || (t >= lastAt && t - lastAt < EVERY_MS)) return
      busy = true
      lastAt = t
      try {
        await take()
        fails = 0
      } catch (e) {
        if (++fails === FAILS) failedAt = now()
        // 파일과 DB 의 오류는 code 가 글자이고, OBS 가 거절한 것은 숫자이거나 없다
        diskFail = typeof (e as NodeJS.ErrnoException).code === 'string'
        log.add('shot-save-fail', { error: scrub((e as Error).message) })
      } finally {
        busy = false
        change()
      }
    },
    alerts: (): Alert[] =>
      fails < FAILS
        ? []
        : [
            {
              id: 'shots-fail',
              level: 'warn',
              text: diskFail
                ? '설교 사진을 저장하지 못하고 있습니다. PC의 저장 공간과 사진 폴더를 확인해 주세요. 방송은 그대로 나갑니다.'
                : 'OBS에서 화면을 받지 못해 설교 사진을 저장하지 못하고 있습니다. 방송은 그대로 나갑니다.',
              at: failedAt,
            },
          ],
    metrics(): Metric[] {
      const { all, clean } = counted()
      const { state, sermonAt, sermonEnd } = current()
      const preaching = state === 'live' && sermonAt > 0 && !sermonEnd
      if (!all && !preaching) return []
      let how = '저장 끝'
      if (shooting()) how = '30초마다 저장하는 중'
      else if (preaching) how = '지금은 멈춤(본 화면이 나갈 때만 저장)'
      return [
        {
          id: 'shots',
          label: '설교 사진',
          value: `${all}장`,
          sub: `${how} · 자막 없는 것 ${clean}장`,
        },
      ]
    },
    /** 이 회차에 쓸 것. 자막이 없던 것을 앞에, 저마다 찍은 차례로 */
    list: (): ShotView[] =>
      mine()
        .map(({ id, at, subtitle, used }) => ({
          ...{ id, at, used: used === 1 },
          subtitle: subtitle === null ? null : subtitle === 1,
        }))
        .toSorted((a, b) => Number(a.subtitle ?? 0.5) - Number(b.subtitle ?? 0.5) || a.at - b.at),
    small: (id: unknown) => url(row(id).small),
    /** 원래 크기의 사진 */
    read(id: unknown): Buffer {
      const { file } = row(id)
      try {
        return readFileSync(find(file))
      } catch {
        throw new Error('사진 파일이 없습니다. 다른 사진을 골라 주세요.')
      }
    },
    big(id: unknown) {
      return url(this.read(id))
    },
    /** 썸네일로 쓴 것으로 적는다. 4주 뒤에도 지우지 않는다 */
    use: (id: unknown) => db.useShot(row(id).id),
  }
}
