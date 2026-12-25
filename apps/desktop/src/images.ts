// Electron 이 있어야 되는 그림 일. 시험에서는 가짜로 바꿔 끼운다.
import { once } from 'node:events'
import { constants, setPriority } from 'node:os'
import { nativeImage, utilityProcess } from 'electron'
import type { CutReply } from './cutter.ts'
import type { Images, Segment } from './modules/broadcast/cutout.ts'

export const images: Images = {
  small: (jpg) => nativeImage.createFromBuffer(jpg).resize({ width: 320 }).toJPEG(75),
  read(jpg) {
    const image = nativeImage.createFromBuffer(jpg)
    return { ...image.getSize(), data: image.toBitmap() }
  },
  png: ({ width, height, data }) =>
    nativeImage.createFromBitmap(Buffer.from(data), { width, height }).toPNG(),
}

/** cutter.js 를 따로 띄워 한 장을 맡기고 닫는다. signal 이 오면 도중에라도 닫는다 */
export const segmentWith =
  (cutter: string): Segment =>
  async (job, signal) => {
    const child = utilityProcess.fork(cutter, [], { serviceName: '이음길 배경 지우기' })
    // 방송 중에도 하므로 OBS 가 CPU 를 먼저 쓰게 한다. 못 낮춰도 놓친 화면이 늘면 그만둔다
    child.once('spawn', () => {
      try {
        setPriority(child.pid!, constants.priority.PRIORITY_LOW)
      } catch {}
    })
    try {
      child.postMessage(job)
      const [reply]: CutReply[] = await Promise.race([
        once(child, 'message', { signal }),
        once(child, 'exit', { signal }).then(([code]) => {
          throw new Error(`배경을 지우는 프로그램이 멈췄습니다(${code}).`)
        }),
      ])
      if ('error' in reply) throw new Error(reply.error)
      return reply
    } finally {
      // 다 뜨기 전에는 닫히지 않는다. 뜨는 대로 닫는다
      if (!child.kill()) child.once('spawn', () => child.kill())
    }
  }
