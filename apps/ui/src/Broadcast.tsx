// 방송 전용 화면: 지금 장면을 크게, 송출 상태와 시간, 작은 화면 미리보기, 빠진 프레임과 소리 막대
import { useEffect, useState } from 'react'
import type { ModuleView } from '../../../packages/shared/api.ts'
import { Actions, Alerts, Metrics } from './parts.tsx'
import { api } from './store.ts'

const SHOT_MS = 5000
/** 위에 크게 보이므로 아래 숫자 칸에서는 뺀다 */
const ON_TOP = new Set(['scene', 'time'])

export function Broadcast({ m }: { m: ModuleView }) {
  const { status, info } = m
  const [shot, setShot] = useState<string | null>(null)
  // 이 화면이 보이는 동안만 5초마다 받는다. 상태판에 넣기엔 그림이 크다
  useEffect(() => {
    let alive = true
    const load = () => {
      if (document.visibilityState === 'visible')
        api.preview(info.id).then(
          (s) => alive && setShot(s),
          () => {},
        )
    }
    load()
    const timer = setInterval(load, SHOT_MS)
    // 다른 창에 가렸다가 돌아오면 다음 5초를 기다리지 않고 바로 받는다. 옛 장면 그림이 남지 않게
    document.addEventListener('visibilitychange', load)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [info.id])
  const scene = status.metrics.find((x) => x.id === 'scene')
  const time = status.metrics.find((x) => x.id === 'time')
  const live = time && time.value !== '–' ? ` · ${time.value}` : ''
  return (
    <section className="card">
      <h2>{info.name}</h2>
      <Alerts list={status.alerts} />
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
      <Metrics list={status.metrics.filter((x) => !ON_TOP.has(x.id))} />
      <Actions module={info.id} list={status.actions} />
    </section>
  )
}
