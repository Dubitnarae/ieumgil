// 방송 전용 화면: 지금 장면을 크게, 송출 상태와 시간, 작은 화면 미리보기, 빠진 프레임과 소리 막대. 아래에 「오늘 방송」 칸
import { useState } from 'react'
import type { ModuleView, RunView } from '../../../packages/shared/api.ts'
import { FLOW } from './Flow.tsx'
import { Actions, Alerts, Metrics, usePoll } from './parts.tsx'
import { Program } from './Program.tsx'
import { api, useStore } from './store.ts'
import { Studio, Today } from './Today.tsx'

const SHOT_MS = 5000
/** 위의 큰 칸, 예배 버튼 줄, 「오늘 방송」 칸에 보이므로 숫자 칸과 버튼 줄에서는 뺀다 */
const ELSEWHERE = new Set(['scene', 'time', 'privacy', ...FLOW, 'title', 'thumbnail', 'cleanup'])

export function Broadcast({ m, fill }: { m: ModuleView; fill: number }) {
  const { status, info } = m
  const [shot, setShot] = useState<string | null>(null)
  // 상태판에 넣기엔 그림이 커서 이 화면이 보이는 동안만 받는다
  usePoll(() => void api.preview(info.id).then(setShot, () => {}), SHOT_MS)
  const scene = status.metrics.find((x) => x.id === 'scene')
  const time = status.metrics.find((x) => x.id === 'time')
  const live = time && time.value !== '–' ? ` · ${time.value}` : ''
  return (
    <div className="onair">
      <div>
        <section className="card">
          <h2>{info.name}</h2>
          <Alerts module={info.id} list={status.alerts} />
          <div className="live">
            <div className="now">
              <small>{scene ? `지금 장면${scene.sub ? ` · ${scene.sub}` : ''}` : 'OBS'}</small>
              <strong>{scene?.value ?? status.headline}</strong>
              <p>{scene ? `${status.headline}${live}` : status.detail}</p>
            </div>
            {shot && scene ? (
              <img className="shot" src={shot} alt="지금 송출 화면의 작은 미리보기" />
            ) : (
              <div className="shot empty">미리보기 없음</div>
            )}
          </div>
          <Metrics
            list={status.metrics.filter(
              // 왼쪽과 오른쪽이 따로 보이면 둘 가운데 큰 쪽은 되풀이다
              (x) =>
                !ELSEWHERE.has(x.id) &&
                !(x.id === 'sound' && status.metrics.some((y) => y.id === 'sound0')),
            )}
          />
          <Actions module={info.id} list={status.actions.filter((a) => !ELSEWHERE.has(a.id))} />
        </section>
        <Today module={info.id} actions={status.actions} fill={fill} />
      </div>
      <Chat module={info.id} />
    </div>
  )
}

/** 이번 방송의 유튜브 채팅(보기만)과 스튜디오. 방송실 PC 에서, 준비한 방송이 있을 때만 */
function Chat({ module }: { module: string }) {
  const [run, setRun] = useState<RunView | null>(null)
  const local = useStore((s) => s.me?.local)
  usePoll(() => void api.today().then(setRun, () => {}), SHOT_MS)
  if (!local || !run?.broadcast) return null
  const { url, edit, privacy } = run.broadcast
  return (
    <section className="card chat">
      <h2>
        채팅 <small>보기만 됩니다</small>
      </h2>
      {/* 다른 방송으로 넘어가면 앞 방송의 채팅을 닫는다 */}
      <Program key={url} id={module} name="채팅" auto />
      {privacy === 'private' && (
        <small>비공개 방송의 채팅은 로그인해야 보여서 여기에는 나오지 않을 수 있습니다.</small>
      )}
      <Studio href={edit}>스튜디오 열기</Studio>
    </section>
  )
}
