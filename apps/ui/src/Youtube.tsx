// 설정의 유튜브 칸: 구글 로그인, 채널 확인, 이음길 전용 스트림 키. 하는 일은 모두 서버 기능이고 여기서는 부르기만 한다.
// 비밀값은 화면으로 오지 않는다. 열쇠 파일은 고른 때 한 번 보내고 화면에 남기지 않는다.
import { useCallback, useEffect, useState } from 'react'
import type { StreamKeyView, YoutubeChannel, YoutubeView } from '../../../packages/shared/api.ts'
import { Metrics } from './parts.tsx'
import { api, ask, toast, useStore } from './store.ts'

const LOAD_MS = 5000
/** 구글의 열쇠 파일은 1 KB 도 안 된다 */
const FILE_MAX = 10_000
const STATES: Record<YoutubeView['state'], string> = {
  none: '로그인하지 않음',
  checking: '확인하는 중',
  ok: '로그인됨',
  expired: '로그인 풀림',
  other: '다른 채널로 로그인됨',
  offline: '확인 못 함',
}
const TODOS: Partial<typeof STATES> = {
  expired: '유튜브 로그인이 풀렸습니다. 다시 로그인해 주세요.',
  other:
    '로그인한 계정의 채널이 처음 확인한 채널과 다릅니다. 채널 주인 계정으로 다시 로그인해 주세요.',
  offline: '인터넷이 안 되어 확인하지 못했습니다. 인터넷이 되면 저절로 이어집니다.',
}
const IN_OBS: Record<StreamKeyView['obs'], [value: string, sub: string]> = {
  ours: ['전용 키', '바르게 들어 있습니다'],
  other: ['다른 키', '지금 쓰는 전용 키가 아닙니다'],
  off: ['모름', 'OBS와 이어져 있지 않습니다'],
}

const Channel = ({ channel, note }: { channel: YoutubeChannel; note: string }) => (
  <div className="channel">
    {channel.picture && <img src={channel.picture} alt="" />}
    <div>
      <b>{channel.name}</b>
      <small>{note}</small>
    </div>
  </div>
)

export function Youtube() {
  const [yt, setYt] = useState<YoutubeView | null>(null)
  const [key, setKey] = useState<StreamKeyView | null>(null)
  const [busy, setBusy] = useState(false)
  // 열쇠 파일은 휴대폰의 Wi-Fi 로 보내지 않는다. 로그인 창도 방송실 PC 의 브라우저에 뜬다
  const local = useStore((s) => s.me?.local === true)
  const load = useCallback(() => {
    // 연결이 끊긴 것은 화면 맨 위에 보이므로 여기서는 마지막에 읽은 것을 둔다
    api.youtube().then(setYt, () => {})
    api.streamKey().then(setKey, () => {})
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(load, LOAD_MS)
    return () => clearInterval(timer)
  }, [load])
  if (!yt || !key)
    return (
      <section className="card">
        <h2>유튜브</h2>
        <p className="empty">유튜브 설정을 읽는 중입니다.</p>
      </section>
    )

  const act = async (job: Promise<string>) => {
    setBusy(true)
    // 로그인은 몇 분을 기다리기도 하므로, 기다리는 중인 것이 바로 보이게 한다
    load()
    await job.then(toast, (e: Error) => toast(e.message))
    setBusy(false)
    load()
  }
  const sure = async (question: string, job: () => Promise<string>) => {
    if (await ask(question)) await act(job())
  }
  const readFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0]
    if (!file) return
    // 너무 큰 것은 열쇠 파일이 아니라서 읽지 않는다. 빈 글을 보내면 서버가 맞는 파일을 고르라고 알린다
    const text = file.size > FILE_MAX ? '' : await file.text()
    // 같은 이름의 파일을 다시 골라도 알아채게 비운다
    input.value = ''
    await act(api.saveGoogleKey(text))
  }

  const { channel, found, state } = yt
  const mustLogin = state === 'none' || state === 'expired' || state === 'other'
  const usable = !!channel && !!key.tail && !key.otherChannel
  const [inObs, obsNote] = IN_OBS[key.obs]
  let next = ''
  if (found) next = '위에서 [이 채널이 맞음]을 눌러 주세요.'
  else if (mustLogin) next = '먼저 유튜브에 로그인해 주세요.'
  else if (!usable) next = '[전용 스트림 키 만들기]를 눌러 주세요.'
  else if (key.obs === 'off') next = 'OBS를 켜면 넣거나 되돌릴 수 있습니다.'
  else if (key.obs === 'other') next = '[OBS에 넣기]를 눌러 주세요.'

  return (
    <section className="card">
      <h2>유튜브</h2>
      <div className="form">
        {channel ? (
          <Channel channel={channel} note={STATES[state]} />
        ) : (
          <p className="empty">아직 유튜브 채널을 연결하지 않았습니다.</p>
        )}
        {[TODOS[state], yt.problem].map(
          (text) =>
            text && (
              <p key={text} className="alert" role="alert">
                {text}
              </p>
            ),
        )}
        {!local && (
          <p className="empty">
            유튜브 로그인과 새 스트림 키 만들기는 방송실 PC에서만 할 수 있습니다.
          </p>
        )}
        {local && (
          <label>
            <span>구글 열쇠 파일{yt.keySet && ' · 넣어 둠'}</span>
            <input type="file" accept=".json" onChange={(e) => void readFile(e.currentTarget)} />
            <small>
              {yt.keySet
                ? '바꿀 때만 다시 고릅니다.'
                : '구글 클라우드에서 받은 JSON 파일입니다. 넣어야 로그인할 수 있습니다.'}
            </small>
          </label>
        )}
        {local && yt.waiting && (
          <>
            <p role="status">브라우저에서 교회 계정을 골라 주세요. 끝나면 저절로 이어집니다.</p>
            <div className="actions">
              <button onClick={() => void act(api.youtubeCancel())}>그만두기</button>
            </div>
          </>
        )}
        {local && found && (
          <>
            <Channel channel={found} note="이 채널이 맞나요? 아니면 다시 로그인해 주세요." />
            <div className="actions">
              <button
                className="primary"
                disabled={busy}
                onClick={() => void act(api.youtubeConfirm(found.id))}
              >
                이 채널이 맞음
              </button>
              <button disabled={busy} onClick={() => void act(api.youtubeLogin())}>
                다시 로그인
              </button>
            </div>
          </>
        )}
        {local && !yt.waiting && !found && (
          <div className="actions">
            {mustLogin && (
              <button
                className="primary"
                disabled={busy || !yt.keySet}
                onClick={() => void act(api.youtubeLogin())}
              >
                구글로 로그인
              </button>
            )}
            {channel && (
              <button
                disabled={busy}
                onClick={() =>
                  void sure(
                    '유튜브 연결을 끊을까요? 다시 쓰려면 로그인하고 채널을 확인해야 합니다.',
                    api.youtubeDisconnect,
                  )
                }
              >
                연결 끊기
              </button>
            )}
          </div>
        )}
        <fieldset>
          <legend>전용 스트림 키</legend>
          <p className="empty">
            방송이 엉뚱한 제목으로 나가지 않게, 이음길만 쓰는 스트림 키를 따로 만들어 OBS에
            넣습니다.
          </p>
          <Metrics
            list={[
              {
                id: 'tail',
                label: '전용 키(끝 4자리)',
                value: key.tail ? `····${key.tail}` : '아직 없음',
                sub: key.otherChannel ? '다른 채널에서 만든 키라 쓸 수 없습니다' : '',
              },
              { id: 'obs', label: 'OBS에 들어 있는 키', value: inObs, sub: obsNote },
              {
                id: 'original',
                label: '원래 키',
                value: key.original ? '보관함' : '없음',
                sub: key.original ? '되돌릴 수 있습니다' : 'OBS에 넣을 때 보관합니다',
              },
            ]}
          />
          {next && <p>{next}</p>}
          <div className="actions">
            {local && (
              <button
                disabled={busy || mustLogin}
                onClick={() =>
                  void sure(
                    usable
                      ? '새 전용 키를 만들어 바꿀까요? 만든 뒤에는 [OBS에 넣기]를 다시 누르고, 준비해 둔 방송은 [다시 준비]를 눌러야 합니다. 앞의 키는 유튜브에 그대로 남습니다.'
                      : '유튜브에 이음길 전용 스트림 키를 만들까요?',
                    () => api.makeStreamKey(usable),
                  )
                }
              >
                {usable ? '새 전용 키로 바꾸기' : '전용 스트림 키 만들기'}
              </button>
            )}
            <button
              disabled={busy || !usable || key.obs !== 'other'}
              onClick={() =>
                void sure(
                  'OBS의 스트림 키를 이음길 전용 키로 바꿀까요? 지금 들어 있는 설정은 이음길이 잠가서 보관합니다.',
                  api.putStreamKey,
                )
              }
            >
              OBS에 넣기
            </button>
            <button
              disabled={busy || !key.original || key.obs === 'off'}
              onClick={() =>
                void sure(
                  'OBS를 전용 키를 넣기 전의 설정으로 되돌릴까요? 되돌리면 이음길이 준비한 방송은 나가지 않고, 끊긴 방송도 다시 이을 수 없습니다. 다시 하려면 [OBS에 넣기]를 눌러야 합니다.',
                  api.restoreStreamKey,
                )
              }
            >
              원래 키로 되돌리기
            </button>
          </div>
        </fieldset>
      </div>
    </section>
  )
}
