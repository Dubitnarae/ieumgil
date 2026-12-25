// 설정의 「연습 모드」와 「업데이트」 칸
import { useState } from 'react'
import type { UpdateState } from '../../../packages/shared/api.ts'
import { usePoll } from './parts.tsx'
import { api, ask, leave, toast, useStore } from './store.ts'

const LOAD_MS = 1000
const fail = (e: Error) => toast(e.message)

/** here: 방송실 PC 에서 누른 것인지. 휴대폰에서 바꾸면 방송실의 화면도 바뀌므로 묻는다 */
export async function setDemo(on: boolean, here = false) {
  if (!(await leave())) return
  const text = on
    ? '방송실 PC의 화면도 함께 연습 모드로 바뀝니다. 방송실에서 쓰는 사람이 없는지 확인해 주세요. 켤까요?'
    : '방송실 PC도 실제 화면으로 돌아옵니다. 그때부터 누르는 것은 실제로 실행됩니다. 끝낼까요?'
  if (here || (await ask(text))) await api.setDemo(on).then(toast, fail)
}

export function Demo() {
  const demo = useStore((s) => s.board?.demo)
  const local = useStore((s) => s.me?.local)
  const mine = useStore((s) => s.me?.local || s.me?.role === 'admin')
  if (!mine || demo) return null
  return (
    <section className="card">
      <h2>연습 모드</h2>
      <p>
        가상 OBS와 가상 유튜브로 방송 준비부터 종료까지 눌러 봅니다. 실제 OBS와 유튜브로는 아무것도
        나가지 않고, 연습한 기록은 끝내면 사라집니다. 연습하는 동안에는 실제 OBS를 지켜보지
        않습니다.
      </p>
      <div className="actions">
        <button onClick={() => void setDemo(true, local)}>연습 모드 켜기</button>
      </div>
    </section>
  )
}

export function Update() {
  const version = useStore((s) => s.board?.version)
  const mine = useStore((s) => s.me?.role === 'admin')
  const [state, setState] = useState<UpdateState | null>(null)
  usePoll(() => void api.update().then(setState, () => {}), LOAD_MS)
  if (!mine) return null
  return (
    <section className="card">
      <h2>업데이트</h2>
      <p>지금 버전: {version}</p>
      {state && (
        <div className="preview">
          <p>
            새 버전 <b>{state.version}</b>
          </p>
          <p className="notes">{state.notes || '바뀐 점이 적혀 있지 않습니다.'}</p>
        </div>
      )}
      {state?.stage === 'loading' && <p role="status">받는 중 {state.percent}%</p>}
      {state?.stage === 'ready' && (
        <p role="status">
          다 받았습니다. 방송실 PC의 이음길을 끄면 화면 없이 설치됩니다. 끈 뒤 1분쯤 기다렸다가 다시
          켜거나 PC를 꺼 주세요.
        </p>
      )}
      <div className="actions">
        {state?.stage === 'found' && (
          <button className="primary" onClick={() => api.downloadUpdate().catch(fail)}>
            받기
          </button>
        )}
        {(!state || state.stage === 'found') && (
          <button
            onClick={() =>
              api
                .checkUpdate()
                .then((found) => toast(found ? '새 버전이 있습니다.' : '최신 버전입니다.'), fail)
            }
          >
            새 버전 확인
          </button>
        )}
      </div>
    </section>
  )
}
