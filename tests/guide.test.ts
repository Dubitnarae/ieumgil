// 도움말에 적은 버튼 이름이 실제 화면에 있는지. 버튼 이름을 바꾸면 여기서 걸려 도움말도 고치게 된다.
import { globSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

/** OBS 의 버튼이라 이음길 코드에 이름표로 없는 것 */
const IN_OBS = ['방송 중단', '일반 모드로 실행']

test('도움말의 [버튼]은 모두 이음길 화면에 있는 이름이다', () => {
  const names = readFileSync('apps/ui/src/Guide.tsx', 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .match(/\[[^\]]*[가-힣][^\]]*\]/g)!
    .map((s) => s.slice(1, -1).replace(/\s+/g, ' '))
  expect(names.length).toBeGreaterThan(20)
  // 주석과, 다른 안내 글 속의 [이름]은 버튼이 있다는 증거가 아니다
  const code = globSync(['apps/**/*.ts', 'apps/**/*.tsx'])
    .filter((f) => !f.endsWith('Guide.tsx'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\[[^\]\n]*[가-힣][^\]\n]*\]/g, '')
  // 몇 분 뒤인지는 시간표가 정한다
  const shown = (name: string) =>
    code.includes(name) || code.includes(name.replace(/^\d+/, '${p.later}'))
  expect([...new Set(names)].filter((n) => !IN_OBS.includes(n) && !shown(n))).toEqual([])
})
