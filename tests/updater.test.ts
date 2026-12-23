// 업데이트: 누를 때만 받고, 방송 중에는 받지 않으며, 받는 도중에 방송이 시작되면 그만둔다.
import { EventEmitter } from 'node:events'
import type { CancellationToken } from 'builder-util-runtime'
import { beforeEach, expect, test, vi } from 'vitest'
import { createUpdater, notesText } from '../apps/desktop/src/updater.ts'

/** electron-updater 흉내 */
class Fake extends EventEmitter {
  autoDownload = true
  available = true
  downloads = 0
  finish: (ok: boolean) => void = () => {}
  async checkForUpdates() {
    return {
      isUpdateAvailable: this.available,
      updateInfo: { version: '9.0.0', releaseNotes: '<ul><li>가 &amp; 나</li></ul>' },
    } as never
  }
  downloadUpdate(token?: CancellationToken) {
    this.downloads++
    return new Promise<string[]>((done, fail) => {
      this.finish = (ok) => (ok ? done([]) : fail(new Error('끊김')))
      token?.once('cancel', () => fail(new Error('cancelled')))
    })
  }
}
let fake: Fake
let why: string
let updater: ReturnType<typeof createUpdater>
beforeEach(() => {
  fake = new Fake()
  why = ''
  updater = createUpdater(fake as never, () => why)
})

test('있는지만 확인하고, 누를 때만 한 번 받으며, 진행률과 끝을 알린다', async () => {
  const heard = vi.fn()
  const deaf = updater.onChange(heard)
  expect(await updater.check()).toBe(true)
  expect(updater.state()).toEqual({
    version: '9.0.0',
    notes: '- 가 & 나',
    stage: 'found',
    percent: 0,
  })
  expect([fake.autoDownload, fake.downloads]).toEqual([false, 0])
  const done = updater.download()
  fake.emit('download-progress', { percent: 41.6 })
  expect(updater.state()).toMatchObject({ stage: 'loading', percent: 42 })
  await updater.download()
  fake.finish(true)
  await done
  expect(updater.state()?.stage).toBe('ready')
  expect(fake.downloads).toBe(1)
  expect(heard).toHaveBeenCalledTimes(4)
  deaf()
  // 다 받은 것은 다시 확인해도 그대로다
  expect(await updater.check()).toBe(true)
  expect(updater.state()?.stage).toBe('ready')
})

test('새 버전이 없거나 받다가 끊기면 그렇게 알리고 다시 받을 수 있다', async () => {
  fake.available = false
  expect(await updater.check()).toBe(false)
  fake.available = true
  await updater.check()
  const done = updater.download()
  fake.emit('error', new Error('끊김'))
  fake.finish(false)
  await expect(done).rejects.toThrow('받지 못했습니다')
  expect(updater.state()?.stage).toBe('found')
})

test('방송 중에는 받지 않고, 받는 도중에 방송이 시작되면 그만둔다', async () => {
  await updater.check()
  why = '방송이 끝난 뒤에 받아 주세요.'
  await expect(updater.download()).rejects.toThrow(why)
  expect(fake.downloads).toBe(0)
  why = ''
  const done = updater.download()
  why = '방송이 끝난 뒤에 받아 주세요.'
  fake.emit('download-progress', { percent: 50 })
  await expect(done).rejects.toThrow('받기를 멈췄습니다. 방송이 끝난 뒤에 받아 주세요.')
  expect(updater.state()?.stage).toBe('found')
})

test('릴리스 설명을 평범한 글로 바꾼다', () => {
  expect(notesText('<h2>v1</h2><p>가<br>나</p><script>x</script>')).toBe('v1\n가\n나\nx')
  expect(notesText(null)).toBe('')
})
