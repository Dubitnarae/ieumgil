// 방송실 PC 상태. 한 대에서 OBS·소리지기·빛길이 함께 돌므로, 버거워지는 것을 먼저 알아챈다.
import { statfs } from 'node:fs/promises'
import { cpus, freemem, release, totalmem } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { PC_NAME } from '../../../../packages/shared/api.ts'
import type { Alert, Level, Module, ModuleStatus } from '../../../../packages/shared/module.ts'
import { keeper } from '../detail.ts'
import { NO_RECORD, type Recorder } from '../record.ts'
import type { readPrograms } from './programs.ts'

const EVERY_MS = 2000
const BUSY = 0.9
/** 잠깐 바쁜 것은 정상이라, 이만큼 이어질 때만 알린다 */
const BUSY_MS = 30_000
const GB = 1024 ** 3
const DISK_WARN = 10 * GB
const DISK_BAD = 2 * GB
const MEM_WARN = 0.08
const DISK_MS = 1000

export type Sample = {
  idle: number
  total: number
  free: number
  memory: number
  disk: number
  /** 코어마다 [쉰 시간, 전체 시간] */
  cores?: [idle: number, total: number][]
}

/** 답을 기다리는 중인 것. 네트워크 드라이브가 답하지 않을 때 자꾸 물으면 파일과 인터넷을 쓰는 다른 일까지 밀린다 */
const asking = new Map<string, Promise<number>>()
function freeOf(folder: string) {
  const job =
    asking.get(folder) ??
    statfs(folder)
      .then((s) => s.bavail * s.bsize)
      .finally(() => asking.delete(folder))
  asking.set(folder, job)
  const late = sleep(DISK_MS, undefined, { ref: false }).then(() => {
    throw new Error('저장 공간을 묻는데 답이 없습니다.')
  })
  return Promise.race([job, late])
}

/** 이음길이 저장하는 곳 가운데 적게 남은 쪽. 하나를 읽지 못하면(빠졌거나 답이 없는 드라이브) 나머지로 본다 */
async function freeDisk(folders: string[]) {
  const all = await Promise.allSettled(folders.map(freeOf))
  const left = all.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
  if (!left.length) throw new Error('저장 공간을 읽지 못했습니다.')
  return Math.min(...left)
}

async function readSample(folders: string[]): Promise<Sample> {
  const all = cpus().map((c) => c.times)
  const cores = all.map((t): [number, number] => [t.idle, t.user + t.nice + t.sys + t.idle + t.irq])
  return {
    cores,
    idle: cores.reduce((n, [idle]) => n + idle, 0),
    total: cores.reduce((n, [, total]) => n + total, 0),
    free: freemem(),
    memory: totalmem(),
    disk: await freeDisk(folders),
  }
}

type Options = {
  /** 이음길이 저장하는 폴더들(기록, 설교 사진). 드라이브가 다를 수 있다 */
  folders: string[]
  record?: Recorder
  /** 프로그램마다 CPU 와 메모리를 읽는 법. 기록하는 동안만 돈다 */
  programs?: typeof readPrograms
  /** 시험용 */
  read?: () => Promise<Sample>
  now?: () => number
  everyMs?: number
}

export function createPc(o: Options) {
  const { folders, read, now = Date.now, everyMs = EVERY_MS, record = NO_RECORD } = o
  const sample = read ?? (() => readSample(folders))
  const keep = keeper(record)
  let stopPrograms: (() => unknown) | undefined
  const [core] = cpus()
  const info = { windows: release(), cpu: core?.model, cores: cpus().length, memory: totalmem() }
  record.set({ 'pc/info': info })
  let last: Sample | undefined
  let busy = 0
  let busySince: number | undefined
  const since = new Map<string, number>()
  let tell = () => {}
  let closed = false

  async function tick() {
    const s = await sample().catch(() => undefined)
    if (!s || closed) return
    if (last && s.total > last.total) busy = 1 - (s.idle - last.idle) / (s.total - last.total)
    const { free, disk } = s
    const used = s.cores?.map(([idle, total], n) => {
      const [wasIdle, wasTotal] = last?.cores?.[n] ?? [idle, total]
      return total > wasTotal ? Math.round((1 - (idle - wasIdle) / (total - wasTotal)) * 100) : 0
    })
    const cpu = Math.round(busy * 1000) / 10
    record.set({ 'pc/sample': { cpu, cores: used, free, disk } })
    last = s
    watchPrograms()
    if (busy < BUSY) busySince = undefined
    else busySince ??= now()
    tell()
  }
  /** 기록을 끄면 도우미도 끈다 */
  function watchPrograms() {
    const { on } = record.state()
    if (on && !stopPrograms) stopPrograms = o.programs?.((all) => keep('pc/program', all))
    if (!on && stopPrograms) {
      stopPrograms()
      stopPrograms = undefined
    }
  }
  const timer = setInterval(tick, everyMs)
  void tick()

  function alerts(s: Sample): Alert[] {
    const found: Omit<Alert, 'at'>[] = []
    if (busySince !== undefined && now() - busySince >= BUSY_MS)
      found.push({
        id: 'cpu',
        level: 'warn',
        text: 'CPU가 계속 90%를 넘습니다. 안 쓰는 창을 닫아 주세요.',
      })
    if (s.free / s.memory < MEM_WARN)
      found.push({ id: 'memory', level: 'warn', text: '메모리가 거의 찼습니다.' })
    if (s.disk < DISK_WARN) {
      const left = (s.disk / GB).toFixed(1)
      const level = s.disk < DISK_BAD ? 'bad' : 'warn'
      found.push({ id: 'disk', level, text: `저장 공간이 ${left} GB 남았습니다.` })
    }
    for (const id of since.keys()) if (!found.some((f) => f.id === id)) since.delete(id)
    return found.map((f) => {
      if (!since.has(f.id)) since.set(f.id, now())
      return { ...f, at: since.get(f.id)! }
    })
  }

  function status(): ModuleStatus {
    if (!last)
      return {
        level: 'ok',
        headline: '확인하는 중',
        detail: '',
        metrics: [],
        alerts: [],
        actions: [],
      }
    const list = alerts(last)
    const level: Level = list.some((a) => a.level === 'bad') ? 'bad' : list.length ? 'warn' : 'ok'
    const cpu = `${Math.round(busy * 100)}%`
    const memory = `${Math.round((1 - last.free / last.memory) * 100)}%`
    const disk = `${Math.round(last.disk / GB)} GB`
    return {
      level,
      headline: level === 'ok' ? '여유 있음' : '확인 필요',
      detail: `CPU ${cpu} · 메모리 ${memory}`,
      metrics: [
        { id: 'cpu', label: 'CPU 사용', value: cpu, sub: `코어 ${cpus().length}개`, main: true },
        {
          id: 'memory',
          label: '메모리 사용',
          value: memory,
          sub: `전체 ${Math.round(last.memory / GB)} GB`,
          main: true,
        },
        {
          id: 'disk',
          label: '남은 저장 공간',
          value: disk,
          sub: '사진과 기록을 저장하는 곳',
          main: true,
        },
      ],
      alerts: list,
      actions: [],
    }
  }

  const module: Module = {
    info: { id: 'pc', name: PC_NAME },
    status,
    onChange: (f) => void (tell = f),
    run: async () => ({ ok: false, need: 'no', text: '할 수 있는 동작이 없습니다.' }),
    close() {
      closed = true
      clearInterval(timer)
      stopPrograms?.()
    },
  }
  return { ...module, tick }
}
