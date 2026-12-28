// 이어진 프로그램의 화면(방송은 유튜브 채팅)을 이음길 창 안에 연다. 화면은 본체가 이 자리 위에 얹고, 여기서는 자리만 알려 준다.
// 휴대폰에는 얹을 수 없어, 그 프로그램이 다른 기기에 내주는 화면을 새 탭으로 연다.
import { useEffect, useRef, useState } from 'react'
import type { PhoneScreen } from '../../../packages/shared/module.ts'
import { usePoll } from './parts.tsx'
import { api, toast, useStore } from './store.ts'

const LOOK_MS = 100
const PHONE_MS = 5000
/** 이보다 조금 보이면 치운다 */
const LEAST = 80

export function Program({ id, name, auto }: { id: string; name: string; auto?: boolean }) {
  const [open, setOpen] = useState(!!auto)
  const [pressed, setPressed] = useState(false)
  const me = useStore((s) => s.me)
  if (!me || me.support || (!me.local && me.role === 'viewer')) return null
  if (!me.local) return <Tab id={id} />
  return (
    <>
      <div className="actions">
        <button
          aria-expanded={open}
          onClick={() => {
            setPressed(true)
            setOpen(!open)
          }}
        >
          {open ? '화면 닫기' : '화면 열기'}
        </button>
      </div>
      {open && <Place id={id} name={name} scroll={pressed} />}
    </>
  )
}

function Tab({ id }: { id: string }) {
  const [screen, setScreen] = useState<PhoneScreen | null>(null)
  // 누른 뒤에 물으면 휴대폰이 새 탭을 막으므로 미리 물어 둔다
  usePoll(() => void api.phoneScreen(id).then(setScreen, () => {}), PHONE_MS)
  if (!screen) return null
  const { url, note } = screen
  return (
    <div className="action">
      {url && (
        <a
          className="button"
          href={url.startsWith(':') ? `http://${location.hostname}${url}` : url}
          target="_blank"
          rel="noreferrer"
        >
          화면 열기(새 탭)
        </a>
      )}
      <small>{note}</small>
    </div>
  )
}

function Place({ id, name, scroll }: { id: string; name: string; scroll: boolean }) {
  const place = useRef<HTMLDivElement>(null)
  // 얹은 화면은 이음길 화면보다 늘 위에 있어, 물음과 위험, 결과 글이 떠 있는 동안은 치운다
  const covered = useStore(
    (s) =>
      !!(s.ask || s.unsaved || s.why || s.toast || s.board?.prompts.length) ||
      !!s.board?.alerts.some((a) => a.level === 'bad'),
  )
  const hidden = useRef(covered)
  useEffect(() => {
    hidden.current = covered
  }, [covered])
  useEffect(() => {
    let sent = ''
    // 저절로 열릴 때 내려가면, 좁은 창에서는 탭에 올 때마다 화면이 맨 아래로 간다
    if (scroll) place.current?.scrollIntoView({ block: 'nearest' })
    const look = () => {
      const r = place.current?.getBoundingClientRect()
      if (!r) return
      // 맨 위의 줄은 화면을 내려도 그 자리에 있다. 연습 모드와 원격 지원 중에는 그 대신 띠(.bars)가 남는다
      const tops = [...document.querySelectorAll('header, .bars')]
      const head = Math.max(...tops.map((e) => e.getBoundingClientRect().bottom))
      const y = Math.max(r.top, head, 0)
      const height = Math.max(0, Math.min(r.bottom, innerHeight) - y)
      const shown = !hidden.current && height >= LEAST
      const box = { x: Math.max(0, r.left), y, width: r.width, height }
      const next = JSON.stringify([box, shown])
      if (next === sent) return
      sent = next
      api.showProgram(id, box, shown).catch((e: Error) => toast(e.message))
    }
    look()
    const timer = setInterval(look, LOOK_MS)
    return () => {
      clearInterval(timer)
      // 연습 모드가 바뀌어 끊긴 때에는 본체가 스스로 닫는다
      void api.showProgram(id, null, false).catch(() => {})
    }
  }, [id, scroll])
  return (
    <div className="program" ref={place}>
      {covered
        ? '알림을 확인하면 화면이 다시 보입니다.'
        : `${name} 화면을 여는 중입니다. 오래 걸리면 [화면 닫기]를 눌렀다가 다시 열어 주세요.`}
    </div>
  )
}
