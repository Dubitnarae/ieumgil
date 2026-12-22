// 가상 OBS 가 obs-websocket 5 처럼 동작하는지, 실제로 쓰는 라이브러리(obs-websocket-js)로 붙어 본다.
import OBSWebSocket, { EventSubscription } from 'obs-websocket-js/json'
import { afterEach, expect, test, vi } from 'vitest'
import { startFakeObs, type FakeObs } from '../tools/fake-obs/obs.ts'

let fake: FakeObs
const clients: OBSWebSocket[] = []
const client = () => {
  const c = new OBSWebSocket()
  clients.push(c)
  return c
}
afterEach(async () => {
  for (const c of clients.splice(0)) await c.disconnect()
  await fake.close()
})

test('비밀번호가 맞으면 붙고, 틀리거나 없으면 4009로 끊는다', async () => {
  fake = await startFakeObs({ password: '지어낸-비밀번호' })
  const good = client()
  await good.connect(fake.url, '지어낸-비밀번호')
  expect(await good.call('GetVersion')).toMatchObject({ rpcVersion: 1 })
  await expect(client().connect(fake.url, '틀린-비밀번호')).rejects.toMatchObject({ code: 4009 })
  await expect(client().connect(fake.url)).rejects.toMatchObject({ code: 4009 })
})

test('구독한 이벤트만 보내고, 소리는 따로 구독해야 온다', async () => {
  fake = await startFakeObs()
  const scenesOnly = client()
  const everything = client()
  const got = new Map<OBSWebSocket, string[]>([
    [scenesOnly, []],
    [everything, []],
  ])
  for (const [c, list] of got) {
    c.on('CurrentProgramSceneChanged', (d) => list.push(d.sceneName))
    c.on('StreamStateChanged', (d) => list.push(d.outputState))
    c.on('InputVolumeMeters', () => list.includes('소리') || list.push('소리'))
  }
  await scenesOnly.connect(fake.url, undefined, { eventSubscriptions: EventSubscription.Scenes })
  await everything.connect(fake.url, undefined, {
    eventSubscriptions: EventSubscription.All | EventSubscription.InputVolumeMeters,
  })
  fake.setScene('본 화면')
  fake.startStream()
  await vi.waitFor(() => expect(got.get(everything)).toContain('소리'))
  expect(got.get(everything)).toEqual(
    expect.arrayContaining(['본 화면', 'OBS_WEBSOCKET_OUTPUT_STARTED']),
  )
  expect(got.get(scenesOnly)).toEqual(['본 화면'])
})

test('갑자기 꺼지면 연결이 끊기고, 같은 포트로 다시 켜면 송출하지 않는 상태로 붙는다', async () => {
  fake = await startFakeObs()
  const c = client()
  const closed = new Promise((done) => c.once('ConnectionClosed', done))
  await c.connect(fake.url)
  fake.startStream()
  await fake.kill()
  await closed
  await expect(client().connect(fake.url)).rejects.toBeTruthy()
  await fake.restart()
  const again = client()
  await again.connect(fake.url)
  expect(await again.call('GetStreamStatus')).toMatchObject({ outputActive: false })
  expect(fake.requests).toEqual(['GetStreamStatus'])
})

test('화면 그림은 매번 달라지고, 멈춤 상황에서는 같다', async () => {
  fake = await startFakeObs()
  const c = client()
  await c.connect(fake.url)
  const shot = async () =>
    (await c.call('GetSourceScreenshot', { sourceName: '본 화면', imageFormat: 'jpg' })).imageData
  const first = await shot()
  expect(first).toMatch(/^data:image\/jpg;base64,\/9j\//)
  expect(await shot()).not.toBe(first)
  fake.scenario = 'frozen'
  const frozen = await shot()
  expect(await shot()).toBe(frozen)
})
