// 썸네일의 자리: 제목이 몇 줄이든, 사람이 넓든 좁든, 뒤집든 글자가 사람이나 이름표와 겹치지 않는다.
import { expect, test } from 'vitest'
import { layout, THUMB_H, THUMB_W, type Line, type Rect } from '../packages/shared/thumb.ts'

/** 한글은 한 글자, 그 밖은 0.6글자 너비로 본다 */
const measure = (text: string, size: number) =>
  [...text].reduce((n, c) => n + (/[가-힣]/.test(c) ? 1 : 0.6), 0) * size
const box = (l: Line): Rect => {
  const w = measure(l.text, l.size)
  return { x: l.align === 'left' ? l.x : l.x - w, y: l.y - l.size * 0.6, w, h: l.size * 1.2 }
}
const apart = (a: Rect, b: Rect) =>
  // 줄끼리는 딱 맞닿아 소수점 오차가 있다
  a.x + a.w <= b.x + 0.01 ||
  b.x + b.w <= a.x + 0.01 ||
  a.y + a.h <= b.y + 0.01 ||
  b.y + b.h <= a.y + 0.01
const card = { church: '가상교회', name: '주일예배', role: '담임목사', preacher: '홍길동' }
const make = (more: Partial<Parameters<typeof layout>[0]> = {}) =>
  layout({
    ...{ card, title: '가상 설교', passage: '창세기 1:1-5', flip: false, measure },
    person: { width: 700, height: 900 },
    ...more,
  })

const TITLES = [
  '은혜',
  '한 줄',
  '두 줄로\n나눈 제목',
  '세 줄로\n길게 나눈\n제목입니다',
  '넷으로\n나눈\n아주 긴\n제목',
  '띄어쓰기가 아주 많은 긴 제목을 넣어도 알아서 세 줄까지만 나누어 보여 줍니다',
  '띄어쓰기없이길게이어적은제목도줄여서넣는다',
]
const PEOPLE = [
  { width: 300, height: 900 },
  { width: 700, height: 900 },
  { width: 1600, height: 700 },
  null,
]

test('어떤 제목과 사람에서도 글자가 사람·이름표·위아래 글과 겹치지 않고 화면 안에 있다', () => {
  for (const title of TITLES)
    for (const person of PEOPLE)
      for (const flip of [false, true]) {
        const at = make({ title, person, flip })
        const why = JSON.stringify({ title, person, flip })
        expect(at.title.length, why).toBeLessThanOrEqual(3)
        const texts = [...at.title, at.name, at.passage].map(box)
        const things = [at.underline, ...(at.person ? [at.person] : []), at.tag!.box]
        for (const [i, t] of texts.entries()) {
          expect(t.x >= 0 && t.x + t.w <= THUMB_W && t.y >= 0 && t.y + t.h <= THUMB_H, why).toBe(
            true,
          )
          for (const thing of things) expect(apart(t, thing), why).toBe(true)
          for (const other of texts.slice(i + 1)) expect(apart(t, other), why).toBe(true)
        }
        const { box: tag, role, preacher } = at.tag!
        expect(apart(box(role), box(preacher)), why).toBe(true)
        for (const t of [role, preacher].map(box))
          expect(t.x >= tag.x && t.x + t.w <= tag.x + tag.w, why).toBe(true)
      }
})

test('사람이 없어도 긴 성경 본문이 이름표에 가려지지 않고, 긴 교회 이름은 사람 머리에 닿지 않는다', () => {
  const long = {
    ...card,
    church: '가'.repeat(30),
    role: '가상신학대학교 교수',
    preacher: '홍길동 목사',
  }
  const passage = '고린도전서 13:1-13, 고린도후서 5:17-21, 갈라디아서 2:20, 창세기 1:1-5'
  for (const flip of [false, true]) {
    const alone = make({ card: long, passage, person: null, flip })
    expect(apart(box(alone.passage), alone.tag!.box)).toBe(true)
    expect(alone.church.size).toBe(30)
    const { church } = make({ card: long, flip })
    expect(box(church).w).toBeLessThanOrEqual(200.01)
    expect(make({ flip }).church.size).toBe(30)
  }
})

test('줄바꿈을 적으면 그대로 나누고, 안 적으면 글자가 커지는 쪽으로 나눈다', () => {
  const lines = (title: string) => make({ title }).title.map((l) => l.text)
  expect(lines('은혜의\n강가로 오라')).toEqual(['은혜의', '강가로 오라'])
  expect(lines('은혜')).toEqual(['은혜'])
  expect(lines('하나님의 사랑')).toEqual(['하나님의', '사랑'])
  // 어떻게 나눠도 글자 크기가 같으면 한 낱말만 따로 떨어지지 않게
  const wide = make({ title: '빛 가운데로 걸어가라', person: null }).title.map((l) => l.text)
  expect(wide).toEqual(['빛 가운데로', '걸어가라'])
  expect(lines('가\n나\n다\n라')).toEqual(['가', '나', '다 라'])
  // 지우는 도중에 비어도 멈추지 않는다
  expect(make({ title: '' }).title).toHaveLength(1)
  expect(make({ title: '\n' }).title.length).toBeLessThanOrEqual(1)
})

test('뒤집으면 사람과 이름표가 왼쪽으로 가고, 이름표 안의 차례는 그대로다', () => {
  const at = make({ flip: true })
  expect(at.person!.x + at.person!.w).toBeLessThanOrEqual(650)
  expect(at.tag!.box.x).toBeCloseTo(40)
  expect(at.tag!.role.x).toBeLessThan(at.tag!.preacher.x)
  expect(at.church).toMatchObject({ x: 37, align: 'left' })
})

test('설교자를 적지 않으면 이름표가 없고, 긴 이름표는 줄여서 글과 떨어뜨린다', () => {
  expect(make({ card: { ...card, preacher: '' } }).tag).toBeNull()
  const at = make({ card: { ...card, role: '가'.repeat(20), preacher: '나'.repeat(40) } })
  expect(at.tag!.box.x).toBeGreaterThan(at.person!.x)
})
