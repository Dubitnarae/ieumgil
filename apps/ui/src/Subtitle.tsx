// 설정의 「자막」 칸: ProPresenter 가 켜진 PC 의 주소. 검사와 저장은 서버(api.saveSubtitle)가 한다.
import { useEffect, useState } from 'react'
import type { SubtitleSettings } from '../../../packages/shared/api.ts'
import { useUnsaved } from './parts.tsx'
import { api, toast, useStore } from './store.ts'

export function Subtitle() {
  const [saved, setSaved] = useState<SubtitleSettings | null>(null)
  const [draft, setDraft] = useState<{ host: string; port: string } | null>(null)
  const local = useStore((s) => s.me?.local === true)
  const now = useStore((s) => s.board?.modules.find((m) => m.info.id === 'subtitle')?.status)
  useEffect(() => {
    api.settings().then(
      (v) => setSaved(v.subtitle),
      (e: Error) => toast(e.message),
    )
  }, [])
  const send = async () => {
    const port = draft!.port.trim() && Number(draft!.port)
    try {
      setSaved((await api.saveSubtitle({ host: draft!.host, port })).subtitle)
      setDraft(null)
      toast('저장했습니다.')
      return true
    } catch (e) {
      toast((e as Error).message)
      return false
    }
  }
  const drop = () => setDraft(null)
  useUnsaved('subtitle', draft && { name: '자막', save: send, drop })
  if (!saved || !local) return null
  const value = draft ?? { host: saved.host, port: String(saved.port) }
  return (
    <section className="card">
      <h2>자막 (ProPresenter)</h2>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          // 고친 것이 없으면 [저장]이 막혀 있어, 엔터를 눌러도 여기로 오지 않는다
          void send()
        }}
      >
        <p>
          지금: <b>{now?.headline}</b>
        </p>
        <label>
          <span>주소</span>
          <input
            value={value.host}
            maxLength={253}
            spellCheck={false}
            placeholder="192.168.0.10"
            onChange={(e) => setDraft({ ...value, host: e.target.value })}
          />
          <small>ProPresenter가 켜진 컴퓨터의 주소입니다. 비워 두면 잇지 않습니다.</small>
        </label>
        <label>
          <span>포트</span>
          <input
            inputMode="numeric"
            maxLength={5}
            value={value.port}
            onChange={(e) => setDraft({ ...value, port: e.target.value })}
          />
          <small>
            ProPresenter 설정 → Network에서 네트워크를 켜면 보이는 번호입니다. 지우고 저장하면
            기본값으로 돌아갑니다. 이음길은 읽기만 합니다.
          </small>
        </label>
        <div className="actions">
          <button className="primary" disabled={!draft}>
            저장
          </button>
        </div>
      </form>
    </section>
  )
}
