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

test('스트림 서비스: 같은 종류면 합치고 다르면 바꾸며, 송출 중이면 거절하고, 앞의 방식(protocol)이 남는다', async () => {
  fake = await startFakeObs()
  const c = client()
  await c.connect(fake.url)
  const set = (type: string, settings: Record<string, string>) =>
    c.call('SetStreamServiceSettings', {
      streamServiceType: type,
      streamServiceSettings: settings,
    })
  await set('rtmp_common', { key: 'fake-new-key' })
  expect(await c.call('GetStreamServiceSettings')).toEqual({
    streamServiceType: 'rtmp_common',
    streamServiceSettings: {
      service: 'YouTube - RTMPS',
      server: 'rtmps://a.rtmps.youtube.com:443/live2',
      key: 'fake-new-key',
      bwtest: false,
      protocol: 'RTMPS',
    },
  })
  // 서비스만 바꾸고 protocol 을 비우지 않으면, 적힌 것은 새것인데 실제로는 앞의 방식으로 나간다
  await set('rtmp_common', { service: 'YouTube - HLS' })
  expect([fake.service.settings.protocol, fake.protocol]).toEqual(['HLS', 'RTMPS'])
  await set('rtmp_common', { protocol: '' })
  expect(fake.protocol).toBe('HLS')
  await set('rtmp_custom', { server: 'rtmp://live.example/app', key: 'fake-custom-key' })
  expect(fake.service).toEqual({
    type: 'rtmp_custom',
    settings: { server: 'rtmp://live.example/app', key: 'fake-custom-key' },
  })
  await expect(set('없는 종류', {})).rejects.toMatchObject({ code: 700 })
  fake.startStream()
  await expect(set('rtmp_custom', { key: 'x' })).rejects.toMatchObject({ code: 500 })
  expect(fake.service.settings.key).toBe('fake-custom-key')
})

test('송출 시작과 종료: 바로 성공으로 답하고, 됐는지는 이벤트로만 온다', async () => {
  fake = await startFakeObs()
  Object.assign(fake, { startMs: 40, stopMs: 40 })
  const sent: [string, boolean][] = []
  fake.onSend = (key, on) => void sent.push([key, on])
  const c = client()
  const states: string[] = []
  c.on('StreamStateChanged', (d) => states.push(d.outputState.replace('OBS_WEBSOCKET_OUTPUT_', '')))
  await c.connect(fake.url)
  const last = (state: string) => vi.waitFor(() => expect(states.at(-1)).toBe(state))
  await c.call('StartStream')
  expect(fake.streaming).toBe(false)
  await last('STARTED')
  await expect(c.call('StartStream')).rejects.toMatchObject({ code: 500 })
  await c.call('StopStream')
  await last('STOPPED')
  await expect(c.call('StopStream')).rejects.toMatchObject({ code: 501 })
  expect(sent).toEqual([
    ['fake-old-key-0000', true],
    ['fake-old-key-0000', false],
  ])
  // 서버에 못 붙으면 성공이라고 답하고 STOPPED 가 온다
  fake.scenario = 'refuse-start'
  await c.call('StartStream')
  await last('STOPPED')
  expect(states.slice(-2)).toEqual(['STARTING', 'STOPPED'])
  fake.scenario = 'no-start'
  await c.call('StartStream')
  expect(states.at(-1)).toBe('STOPPED')
  expect([fake.streaming, fake.doubleStarts]).toEqual([false, 0])
})
