// 이어진 프로그램의 화면을 이음길 창 안에 연다. 화면은 본체가 이 자리 위에 얹고, 여기서는 자리만 알려 준다.
import { useEffect, useRef, useState } from 'react'
import { api, toast, useStore } from './store.ts'

const LOOK_MS = 100
/** 이보다 조금 보이면 치운다 */
const LEAST = 80

export function Program({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false)
  const local = useStore((s) => !!s.me?.local)
  if (!local) return null
  return (
    <>
      <div className="actions">
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '화면 닫기' : '화면 열기'}
        </button>
      </div>
      {open && <Place id={id} name={name} />}
    </>
  )
}

function Place({ id, name }: { id: string; name: string }) {
  const place = useRef<HTMLDivElement>(null)
  // 얹은 화면은 이음길 화면보다 늘 위에 있어, 물음과 위험, 결과 글이 떠 있는 동안은 치운다
  const covered = useStore(
    (s) =>
      !!(s.ask || s.why || s.toast || s.board?.prompts.length) ||
      !!s.board?.alerts.some((a) => a.level === 'bad'),
  )
  const hidden = useRef(covered)
  useEffect(() => {
    hidden.current = covered
  }, [covered])
  useEffect(() => {
    let sent = ''
    place.current?.scrollIntoView({ block: 'end' })
    const look = () => {
      const r = place.current?.getBoundingClientRect()
      if (!r) return
      // 맨 위의 줄은 화면을 내려도 그 자리에 있다
      const head = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0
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
  }, [id])
  return (
    <div className="program" ref={place}>
      {covered
        ? '알림을 확인하면 화면이 다시 보입니다.'
        : `${name} 화면을 여는 중입니다. 오래 걸리면 [화면 닫기]를 눌렀다가 다시 열어 주세요.`}
    </div>
  )
}
