// 이음길 전용 스트림 키: 유튜브에 만들고, OBS 에 넣고, 사람이 쓰던 원래 설정으로 되돌린다.
// 전용 키와 원래 설정은 잠가서 두고, 화면으로는 끝 4자리만 보낸다. 기록과 오류 글에는 키를 적지 않는다.
import type { OBSRequestTypes } from 'obs-websocket-js/json'
import type { StreamKeyView } from '../../../../../packages/shared/api.ts'
import type { Settings } from '../../settings.ts'
import type { linkObs } from './obs.ts'
import { rec, text } from './youtube-api.ts'
import type { Done, Youtube } from './youtube.ts'

/** 유튜브의 스트림 하나. old 는 이음길이 전에 만든 키들(사람이 넣은 키와 가려내려고 둔다) */
type Key = { id: string; channelId: string; key: string; old: string[] }
/** OBS 의 설정 → 방송 */
type Service = OBSRequestTypes['SetStreamServiceSettings']

const KEY = 'secret.youtube.stream'
// shortcut: 되돌릴 설정은 마지막으로 바꾼 것 하나만 둔다, OBS 프로필을 여러 개 쓰게 되면 프로필마다 둔다
const ORIGINAL = 'secret.obs.original'
const TYPE = 'rtmp_common'
/** protocol 을 비우면 OBS 는 앞서 쓰던 방식(HLS 따위)을 그대로 쓴다(rtmp-common.c) */
const YOUTUBE = {
  service: 'YouTube - RTMPS',
  server: 'rtmps://a.rtmps.youtube.com:443/live2',
  protocol: 'RTMPS',
}
/** OBS 가 송출 중이라 거절할 때의 번호 */
const OUTPUT_RUNNING = 500
const LIVE = '송출 중에는 OBS의 스트림 키를 바꿀 수 없습니다. 송출이 끝난 뒤 다시 눌러 주세요.'

const keyIn = (s: Service) => text(s.streamServiceSettings.key, 1000)

type Options = {
  settings: Settings
  youtube: Youtube
  ask: ReturnType<typeof linkObs>['ask']
  /** 끝내지 않은 방송이 있는지 */
  onAir: () => boolean
}

export function createStreamKey(o: Options) {
  const { settings, youtube } = o
  let kept = settings.getSecret<Key>(KEY)

  /** OBS 는 거절한 이유를 영어로 적으므로 쉬운 말로 바꾼다 */
  const ask: Options['ask'] = async (type, data) => {
    try {
      return await o.ask(type, data)
    } catch (e) {
      const { code } = e as { code?: unknown }
      if (code === OUTPUT_RUNNING) throw new Error(LIVE)
      throw typeof code === 'number' ? new Error(`OBS가 요청을 받지 않았습니다(${code}).`) : e
    }
  }
  async function read(): Promise<Service> {
    const s = await ask('GetStreamServiceSettings')
    const type = text(s.streamServiceType)
    if (!type) throw new Error('OBS의 방송 설정을 읽지 못했습니다.')
    // 그대로 되돌려 넣을 것이라 모르는 칸도 버리지 않는다
    const more = rec(s.streamServiceSettings) as Service['streamServiceSettings']
    return { streamServiceType: type, streamServiceSettings: more }
  }
  /** 바꿔도 되는 때인지 보고, OBS 에 지금 들어 있는 것을 읽는다 */
  async function open() {
    if ((await ask('GetStreamStatus')).outputActive !== false) throw new Error(LIVE)
    return read()
  }
  async function write(next: Service) {
    await ask('SetStreamServiceSettings', next)
    if (keyIn(await read()) !== keyIn(next))
      throw new Error(
        'OBS에 넣은 키가 그대로 들어 있지 않습니다. OBS의 설정 → 방송을 확인한 뒤 다시 눌러 주세요.',
      )
  }

  /** 지금 채널에서 만든 전용 키 */
  const current = () => (kept?.channelId === youtube.view().channel?.id ? kept : null)
  const isOurs = (s: Service) =>
    s.streamServiceType === TYPE &&
    s.streamServiceSettings.service === YOUTUBE.service &&
    keyIn(s) === kept?.key
  /** 사람이 넣은 설정인지. 이음길이 만든 키이거나, 유튜브 키 칸이나 직접 적는 주소 칸이 비어 있으면 아니다 */
  const isTheirs = (s: Service) =>
    keyIn(s)
      ? ![kept?.key, ...(kept?.old ?? [])].includes(keyIn(s))
      : s.streamServiceType !== TYPE && !!text(s.streamServiceSettings.server)

  return {
    /** 방송을 걸(bind) 전용 스트림의 ID. 키가 없거나 다른 채널 것이면 빈 글 */
    streamId: () => current()?.id ?? '',
    /** 유튜브에서 읽은 키가 보관한 것과 같은지. 스튜디오에서 키를 재설정하면 달라진다. 못 읽었으면 막지 않는다 */
    same: (key: string) => !key || key === current()?.key,
    async view(): Promise<StreamKeyView> {
      const channel = youtube.view().channel
      const otherChannel = !!kept && !!channel && kept.channelId !== channel.id
      return {
        tail: kept?.key.slice(-4) ?? '',
        otherChannel,
        // 못 읽는 것은 OBS 가 꺼졌거나 답이 없는 상태라 오류로 다루지 않는다
        obs: await read().then(
          (s) => (isOurs(s) && !otherChannel ? 'ours' : 'other'),
          () => 'off',
        ),
        original: !!settings.getSecret(ORIGINAL),
      }
    },

    /** again: 이미 있어도 새로 만들어 바꾼다. 앞의 스트림은 유튜브에 그대로 둔다 */
    make: (again: boolean): Promise<Done> =>
      youtube.alone('전용 스트림 키 만들기', async () => {
        const api = youtube.api()
        const channelId = youtube.view().channel!.id
        if (current() && !again) return { text: '전용 스트림 키를 이미 만들어 두었습니다.' }
        // 나가고 있는 방송은 앞의 키에 걸려 있다. 바꾸면 다시 이을 때 새 키로 나가 아무도 보지 못한다
        if (again && o.onAir())
          throw new Error(
            '방송이 나가는 중이거나 끝내지 않은 방송이 있어 전용 키를 바꿀 수 없습니다. [방송 종료]를 누른 뒤 다시 눌러 주세요.',
          )
        // shortcut: 만들어 놓고 답이 끊기면 그 스트림은 쓰이지 않은 채 유튜브에 남는다, 자주 생기면 목록에서 찾아 쓴다
        const { id, key } = await api.insertStream('이음길 전용')
        const next = { id, channelId, key, old: kept ? [kept.key, ...kept.old] : [] }
        settings.setSecret(KEY, next)
        const fresh = !kept
        kept = next
        return {
          text: '전용 스트림 키를 만들었습니다. 이제 [OBS에 넣기]를 눌러 주세요.',
          note: `이음길 전용 스트림 키를 ${fresh ? '' : '새로 '}만들었습니다`,
        }
      }),

    put: (): Promise<Done> =>
      youtube.alone('OBS에 넣기', async () => {
        const mine = current()
        if (!mine)
          throw new Error(
            '이음길 전용 스트림 키가 없습니다. 먼저 [전용 스트림 키 만들기]를 눌러 주세요.',
          )
        const was = await open()
        if (isOurs(was)) return { text: 'OBS에 이미 이음길 전용 키가 들어 있습니다.' }
        // 보관하지 못하면 여기서 멈춰 OBS 를 바꾸지 않는다
        if (isTheirs(was)) settings.setSecret(ORIGINAL, was)
        await write({
          streamServiceType: TYPE,
          streamServiceSettings: { ...YOUTUBE, key: mine.key },
        })
        return {
          text: 'OBS에 이음길 전용 키를 넣었습니다.',
          note: 'OBS에 이음길 전용 스트림 키를 넣었습니다',
        }
      }),

    restore: (): Promise<Done> =>
      youtube.alone('원래 키로 되돌리기', async () => {
        const original = settings.getSecret<Service>(ORIGINAL)
        if (!original) throw new Error('되돌릴 원래 키가 없습니다.')
        // 이미 되돌렸거나 사람이 그 뒤에 새로 넣은 것을 덮지 않는다
        if (isTheirs(await open()))
          return { text: 'OBS에 이음길 전용 키가 들어 있지 않아 그대로 두었습니다.' }
        await write(original)
        return {
          text: 'OBS를 원래 키로 되돌렸습니다. 이음길로 방송하려면 [OBS에 넣기]를 다시 눌러 주세요.',
          note: 'OBS를 원래 스트림 키로 되돌렸습니다',
        }
      }),
  }
}
export type StreamKey = ReturnType<typeof createStreamKey>
