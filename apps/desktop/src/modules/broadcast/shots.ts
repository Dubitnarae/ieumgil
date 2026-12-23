// 설교 캡처: [설교 시작]부터 [설교 끝]까지 30초마다 본 화면을 사진으로 저장한다. 썸네일의 후보가 된다.
// 사람 얼굴이 들어 있으므로 저장소 밖(사진 폴더)에 두고, 4주가 지나면 썸네일로 쓴 것만 남기고 지운다.
import { mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ObsRef, ShotView } from '../../../../../packages/shared/api.ts'
import type { Alert, Metric } from '../../../../../packages/shared/module.ts'
import type { Db } from '../../db/db.ts'
import { scrub, type Log } from '../../log.ts'
import type { linkObs } from './obs.ts'
import { kst, type Run } from './runs.ts'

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
  /** 상태판은 자주 만들어지므로 센 것을 외워 둔다 */
  let count = { day: '', all: 0, clean: 0 }
  let lastAt = db.lastShotAt()

  function counted() {
    const { day } = current()
    if (count.day !== day) {
      const list = db.shots(day)
      count = { day, all: list.length, clean: list.filter((s) => s.subtitle === 0).length }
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
    const file = `${run.day}/${kst(at).slice(11, 19).replaceAll(':', '-')}.jpg`
    const small = o.small(jpg)
    mkdirSync(join(folder, run.day), { recursive: true })
    writeFileSync(join(folder, file), jpg)
    const known = before ?? after
    const subtitle = known === undefined ? null : before || after ? 1 : 0
    db.addShot({ run: run.key, day: run.day, at, file, subtitle, small })
    // 다음에 볼 때 새로 센다
    count.day = ''
  }

  /** 오래된 사진을 지운다. 이음길이 저장했다고 적어 둔 파일만 지운다 */
  function sweep() {
    for (const { id, file } of db.oldShots(now() - KEEP_MS))
      try {
        rmSync(join(folder, file), { force: true })
        db.removeShot(id)
        rmdirSync(dirname(join(folder, file)))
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
              text: '설교 화면을 저장하지 못하고 있습니다. PC의 저장 공간을 확인해 주세요. 방송은 그대로 나갑니다.',
              at: failedAt,
            },
          ],
    metrics(): Metric[] {
      const { all, clean } = counted()
      if (!all && !shooting()) return []
      return [
        {
          id: 'shots',
          label: '설교 사진',
          value: `${all}장`,
          sub: `${shooting() ? '30초마다 저장하는 중' : '저장 끝'} · 자막 없는 것 ${clean}장`,
        },
      ]
    },
    /** 그날 찍은 것. 자막이 없던 것을 앞에, 저마다 찍은 차례로 */
    list: (): ShotView[] =>
      db
        .shots(current().day)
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
        return readFileSync(join(folder, file))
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
