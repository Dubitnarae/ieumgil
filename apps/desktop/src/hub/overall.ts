// 맨 위 큰 판정. 가장 나쁜 모듈을 따라가고, 연결하지 않은 모듈(off)은 세지 않는다.
import type { Overall } from '../../../../packages/shared/api.ts'
import type { ModuleStatus } from '../../../../packages/shared/module.ts'

const TITLES: Record<Overall['level'], string> = {
  ok: '모두 정상입니다',
  warn: '살펴볼 것이 있습니다',
  bad: '바로 확인이 필요합니다',
}

export function overall(modules: { info: { name: string }; status: ModuleStatus }[]): Overall {
  const at = (level: 'bad' | 'warn') => modules.filter((m) => m.status.level === level)
  const level = at('bad').length ? 'bad' : at('warn').length ? 'warn' : 'ok'
  if (level === 'ok') {
    const on = modules.filter((m) => m.status.level === 'ok').map((m) => m.info.name)
    return { level, title: TITLES.ok, reason: on.length ? `보고 있는 것: ${on.join(', ')}` : '' }
  }
  // 같은 등급의 문제를 모두 적는다. 문제를 적지 않은 모듈은 상태 글로 대신한다
  const reason = at(level)
    .flatMap(({ info, status }) => {
      const texts = status.alerts.filter((a) => a.level === level).map((a) => a.text)
      return (
        texts.length ? texts : [[status.headline, status.detail].filter(Boolean).join(' · ')]
      ).map((t) => `${info.name}: ${t}`)
    })
    .join(' · ')
  return { level, title: TITLES[level], reason }
}
