// 설교 사진에서 사람만 오려 낸다. 모델은 처음 쓸 때 받고, 쓸 때마다가 아니라 켜고 처음 쓸 때 해시를 확인한다.
// 메모리와 CPU 를 많이 쓰므로, 방송 중에는 메모리가 넉넉할 때만 하고 OBS 가 화면을 놓치기 시작하면 그만둔다(절대 규칙 7).
// 모델은 방송 중에 받지 않는다.
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { CUT_MODELS, type CutModel, type CutView } from '../../../../../packages/shared/api.ts'
import { scrub, type Log } from '../../log.ts'
import { crop, cut, type Bitmap, type Box } from './mask.ts'
import { rec } from './youtube-api.ts'

const CUT_MS = 120_000
/** 받다가 이만큼 아무것도 오지 않으면 그만둔다 */
const STALL_MS = 30_000
/** 사람을 이보다 작게 잡으면 썸네일에 쓸 수 없다 */
const BOX_MIN = 0.05
const FROM = 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/'
export type ModelFile = { url: string; size: number; sha: string }
const FILES: Record<CutModel, ModelFile> = {
  isnet: {
    url: `${FROM}isnet-general-use.onnx`,
    size: 178_648_008,
    sha: '60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a',
  },
  human: {
    url: `${FROM}u2net_human_seg.onnx`,
    size: 175_997_641,
    sha: '01eb6a29a5c4d8edb30b56adad9bb3a2a0535338e480724a213e0acfd2d1c73c',
  },
}
/** 방송 중에는 이만큼 비어 있어야 시작한다. 모델이 1 GB 쯤 쓰고, OBS 가 쓸 것도 남겨 둔다 */
const FREE = 2 * 1024 ** 3
/** 한두 장은 평소에도 놓친다. 이보다 늘면 이 일 때문에 버거운 것으로 본다 */
const SKIPS = 5
const NOT_NOW = '방송 중에는 받을 수 없습니다. 방송이 끝난 뒤에 받아 주세요.'
const STARTED = '방송이 시작되어 그만두었습니다. 화면이 잘 나가는 것을 보고 다시 눌러 주세요.'
const NO_ROOM =
  '방송 중이라 메모리가 2 GB 넘게 비어 있을 때만 합니다. 안 쓰는 프로그램을 닫거나 방송이 끝난 뒤에 해 주세요.'
const BLIND =
  'OBS가 화면을 놓치는지 볼 수 없어 방송 중에는 하지 않습니다. OBS와 이어진 뒤에 다시 눌러 주세요.'
const HEAVY = '방송 화면이 끊기기 시작해 배경 지우기를 그만두었습니다. 방송이 끝난 뒤에 해 주세요.'

export type Images = {
  /** 목록에 쓸 작은 JPG */
  small: (jpg: Buffer) => Buffer
  read: (jpg: Buffer) => Bitmap
  /** 색에 투명도를 미리 곱해 둔 그림을 PNG 로 */
  png: (image: Bitmap) => Buffer
}
/** 점마다 사람이면 1, 배경이면 0 */
export type Segment = (
  job: { model: CutModel; file: string; image: Bitmap },
  signal: AbortSignal,
) => Promise<Float32Array>

type Options = {
  /** 모델을 두는 폴더 */
  folder: string
  images: Images
  segment: Segment
  onAir: () => boolean
  /** PC 가 버거워 OBS 가 지금까지 놓친 화면의 수. OBS 와 끊겼으면 던진다 */
  skipped: () => Promise<number>
  /** 비어 있는 메모리(바이트) */
  free?: () => number
  log: Log
  /** null 이면 모델 없이 한다(연습 모드) */
  files?: Record<CutModel, ModelFile> | null
}

export function createCutout(o: Options) {
  const { folder, images, log, files = FILES, free = freemem } = o
  let state: { stage: CutView['stage']; percent: number } = { stage: 'idle', percent: 0 }
  let stop: AbortController | undefined
  /** 방송 중에 하는 일이면 시작할 때까지 놓친 화면의 수 */
  let base: number | undefined
  let asking = false
  /** 스스로 그만둔 이유 */
  let why = ''
  /** 켠 뒤에 해시를 확인한 모델 */
  const sure = new Set<CutModel>()

  const pathOf = (model: CutModel) => join(folder, `${model}.onnx`)
  const has = (model: CutModel) =>
    !files || statSync(pathOf(model), { throwIfNoEntry: false })?.size === files[model].size
  const modelOf = (raw: unknown) => {
    if (typeof raw !== 'string' || !Object.hasOwn(CUT_MODELS, raw))
      throw new Error('모르는 방법입니다.')
    return raw as CutModel
  }
  /** 저장된 것을 다시 읽어 확인한다. 받는 도중이나 디스크에서 깨진 것까지 걸러진다 */
  async function right(file: string, sha: string) {
    const hash = createHash('sha256')
    await pipeline(createReadStream(file), hash)
    return hash.digest('hex') === sha
  }

  function quit(text: string) {
    why = text
    stop?.abort()
  }
  /** 한 번에 하나만 한다. 방송 전에 하던 일은 방송이 시작되면 멈춘다 */
  async function alone<T>(stage: 'loading' | 'cutting', job: (c: AbortController) => Promise<T>) {
    const live = o.onAir()
    if (live && stage === 'loading') throw new Error(NOT_NOW)
    if (state.stage !== 'idle') throw new Error('앞의 일이 끝난 뒤에 다시 눌러 주세요.')
    if (live && free() < FREE) throw new Error(NO_ROOM)
    state = { stage, percent: 0 }
    const mine = new AbortController()
    stop = mine
    why = ''
    base = undefined
    try {
      if (live) {
        asking = true
        base = await o
          .skipped()
          .catch(() => {
            throw new Error(BLIND)
          })
          .finally(() => (asking = false))
      }
      return await job(mine)
    } catch (e) {
      throw why ? new Error(why) : e
    } finally {
      state = { stage: 'idle', percent: 0 }
      stop = undefined
    }
  }

  async function download(model: CutModel, { url, size, sha }: ModelFile, c: AbortController) {
    const part = `${pathOf(model)}.part`
    let stall = setTimeout(() => c.abort(), STALL_MS)
    try {
      mkdirSync(folder, { recursive: true })
      const res = await fetch(url, { signal: c.signal })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      let got = 0
      const count = new Transform({
        transform(chunk: Buffer, _, done) {
          clearTimeout(stall)
          stall = setTimeout(() => c.abort(), STALL_MS)
          got += chunk.length
          state.percent = Math.min(99, Math.floor((got / size) * 100))
          done(got > size ? new Error('정해진 크기보다 큼') : null, chunk)
        },
      })
      await pipeline(
        Readable.from(res.body as AsyncIterable<Uint8Array>),
        count,
        createWriteStream(part),
        {
          signal: c.signal,
        },
      )
      if (!(await right(part, sha))) throw new Error('해시가 다름')
      renameSync(part, pathOf(model))
      sure.add(model)
      log.add('model', { model })
    } catch (e) {
      rmSync(part, { force: true })
      log.add('model-fail', { model, error: scrub((e as Error).message) })
      throw new Error('받지 못했습니다. 인터넷과 저장 공간을 확인하고 다시 눌러 주세요.')
    } finally {
      clearTimeout(stall)
    }
  }

  function boxOf(raw: unknown): Box {
    const { x, y, w, h } = rec(raw)
    const all = [x, y, w, h]
    if (!all.every((n): n is number => typeof n === 'number' && n >= 0 && n <= 1))
      throw new Error('사람 부분을 네모로 잡아 주세요.')
    const [left, top, wide, high] = all
    if (wide < BOX_MIN || high < BOX_MIN || left + wide > 1.001 || top + high > 1.001)
      throw new Error('사람 부분을 더 크게 잡아 주세요.')
    return { x: left, y: top, w: wide, h: high }
  }

  return {
    view: (): CutView => ({
      ...state,
      ready: (Object.keys(CUT_MODELS) as CutModel[]).filter(has),
    }),
    /** 모델을 받는다. 다 받으면 끝난다 */
    async load(raw: unknown) {
      const model = modelOf(raw)
      if (!files || has(model)) return
      await alone('loading', (c) => download(model, files[model], c))
    },
    /** 사진의 네모 안에서 사람만 남긴 PNG */
    async cut(jpg: Buffer, rawBox: unknown, rawModel: unknown): Promise<Buffer> {
      const model = modelOf(rawModel)
      const box = boxOf(rawBox)
      if (!has(model)) throw new Error('배경을 지우는 파일을 먼저 받아 주세요.')
      return alone('cutting', async (c) => {
        const file = pathOf(model)
        if (files && !sure.has(model)) {
          if (!(await right(file, files[model].sha))) {
            rmSync(file, { force: true })
            throw new Error('배경을 지우는 파일이 깨져 있어 지웠습니다. 다시 받아 주세요.')
          }
          sure.add(model)
        }
        const image = crop(images.read(jpg), box)
        const timer = setTimeout(() => c.abort(), CUT_MS)
        let alpha
        try {
          // 해시를 확인하는 사이에 방송이 시작됐을 수 있다
          c.signal.throwIfAborted()
          alpha = await o.segment({ model, file, image }, c.signal)
        } catch (e) {
          log.add('cut-fail', { model, error: scrub((e as Error).message) })
          throw new Error(
            '배경을 지우지 못했습니다. 안 쓰는 프로그램을 닫고 다시 눌러 주세요(메모리가 1 GB쯤 필요합니다).',
          )
        } finally {
          clearTimeout(timer)
        }
        const person = cut(image, alpha)
        if (!person) throw new Error('사람을 찾지 못했습니다. 네모를 다시 잡아 주세요.')
        return images.png(person)
      })
    },
    /** 1초마다. 방송이 시작되거나, 방송 중에 OBS 가 화면을 놓치기 시작하면 하던 일을 그만둔다 */
    async tick() {
      const mine = stop
      if (!mine || !o.onAir()) return
      if (base === undefined) {
        // 방송 중에 누른 것은 놓친 수를 읽는 중이다
        if (!asking) quit(state.stage === 'loading' ? NOT_NOW : STARTED)
        return
      }
      const count = await o.skipped().catch(() => undefined)
      if (stop !== mine) return
      if (count === undefined) quit(BLIND)
      // OBS 를 껐다 켜면 0 부터 다시 센다
      else if (count < base) base = count
      else if (count - base > SKIPS) quit(HEAVY)
    },
    close: () => stop?.abort(),
  }
}

/** 연습 모드와 시험에서 쓰는 가짜: 네모 안의 타원을 사람으로 본다 */
export const fakeSegment: Segment = async ({ image: { width, height } }) =>
  Float32Array.from({ length: width * height }, (_, i) => {
    const x = ((i % width) + 0.5) / width - 0.5
    const y = (Math.floor(i / width) + 0.5) / height - 0.5
    return x * x + y * y < 0.2 ? 1 : 0
  })
