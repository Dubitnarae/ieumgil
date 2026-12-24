// 썸네일의 색과 자리. 1280×720 좌표로 정하고, 그리는 것은 화면(apps/ui/src/draw.ts)이 1.5배로 한다.
// 자리 셈을 그리기와 나눠, 글자가 사람이나 이름표와 겹치지 않는지 시험할 수 있게 한다.

export const THUMB_W = 1280
export const THUMB_H = 720

/** 글 쪽 → 가운데 → 사람 쪽 */
export const COLORS = {
  purple: { name: '보라', stops: ['#3C2B62', '#5F4A8D', '#7F66B7'] },
  green: { name: '초록', stops: ['#224F3B', '#3B7157', '#509370'] },
  navy: { name: '남색', stops: ['#273D54', '#3C5C71', '#4C7A91'] },
  blue: { name: '파랑', stops: ['#164174', '#376EAE', '#458ACF'] },
  sky: { name: '하늘', stops: ['#5EAADB', '#8EC4E8', '#ADDAF1'] },
  white: { name: '흰색', stops: ['#FFFFFF', '#F7F8FA', '#ECF1F5'] },
}
export type Color = keyof typeof COLORS

/** 예배 종류의 설정에서 오는 글 */
export type Card = { church: string; name: string; role: string; preacher: string }
export type Rect = { x: number; y: number; w: number; h: number }
/** y 는 글자의 세로 가운데 */
export type Line = {
  text: string
  x: number
  y: number
  size: number
  weight: number
  align: 'left' | 'right'
}
export type Layout = {
  title: Line[]
  name: Line
  passage: Line
  church: Line
  underline: Rect
  /** 사람 사진의 자리. 사진이 없으면 null */
  person: Rect | null
  /** 이름표. 설교자를 적지 않았으면 null */
  tag: { box: Rect; role: Line; preacher: Line } | null
}
/** 글의 너비 */
export type Measure = (text: string, size: number, weight: number) => number

const LEFT = 91
/** 뒤집었을 때 글의 오른쪽 끝과 교회 이름의 왼쪽 끝 */
const FLIP_RIGHT = 1186
const FLIP_CHURCH = 37
const TITLE_W = 640
/** 사람 사진이 없으면 글을 더 넓게 쓴다 */
const WIDE_W = 1098
const TITLE_Y = 362
/** 예배 이름의 밑줄과 성경 본문 사이. 위아래로 조금 띈다 */
const TITLE_H = 350
/** 줄 수마다 가장 큰 글자 */
const TITLE_MAX = [170, 140, 104]
const TITLE_WEIGHT = 800
const LINE_HEIGHT = 1.2
const PERSON = { x: 630, y: 55, w: 650, h: 665 }
/** 흰 테두리와 글 사이 */
const GAP = 28
const TAG = { right: 1240, y: 570, w: 231, h: 63, pad: 20, between: 10 }
/** 교회 이름이 사람의 머리(사진의 가운데)에 닿지 않는 너비 */
const CHURCH_W = 200
export const LINES_MAX = TITLE_MAX.length

/** 사람 사진의 자리: 아래에 붙이고, 사람 쪽 가운데에 둔다 */
function place({ width, height }: { width: number; height: number }): Rect {
  const scale = Math.min(PERSON.w / width, PERSON.h / height)
  const [w, h] = [width * scale, height * scale]
  return { x: PERSON.x + (PERSON.w - w) / 2, y: THUMB_H - h, w, h }
}

/** 이 줄들이 들어가는 가장 큰 글자 */
function fit(lines: string[], width: number, measure: Measure) {
  const widest = Math.max(...lines.map((l) => measure(l, 100, TITLE_WEIGHT)), 1)
  return Math.min(
    TITLE_MAX[lines.length - 1],
    (width / widest) * 100,
    TITLE_H / (lines.length * LINE_HEIGHT),
  )
}

/** 띄어쓰기에서 나눠 글자가 가장 커지는 줄바꿈을 고른다. 같으면 줄이 적은 것, 그다음은 줄 길이가 고른 것 */
function breakUp(title: string, width: number, measure: Measure) {
  const words = title.trim().split(/\s+/)
  const cut = (...at: number[]) =>
    [0, ...at].map((from, i) => words.slice(from, at[i] ?? words.length).join(' '))
  const all = [cut()]
  for (let a = 1; a < words.length; a++) {
    all.push(cut(a))
    for (let b = a + 1; b < words.length; b++) all.push(cut(a, b))
  }
  const widest = (lines: string[]) => Math.max(...lines.map((l) => measure(l, 100, TITLE_WEIGHT)))
  let best = { lines: all[0], size: 0 }
  for (const lines of [...all].sort((a, b) => a.length - b.length || widest(a) - widest(b))) {
    const size = fit(lines, width, measure)
    if (size > best.size + 0.5) best = { lines, size }
  }
  return best.lines
}

/** 사람이 나눈 줄. 정해진 수를 넘는 줄은 마지막 줄에 잇는다 */
function byHand(text: string) {
  const lines = text.split('\n').map((l) => l.trim())
  const some = lines.filter(Boolean)
  return some.length > LINES_MAX
    ? [...some.slice(0, LINES_MAX - 1), some.slice(LINES_MAX - 1).join(' ')]
    : some
}

export function layout(p: {
  card: Card
  /** 줄바꿈이 있으면 그대로 나누고, 없으면 알아서 나눈다 */
  title: string
  passage: string
  person: { width: number; height: number } | null
  flip: boolean
  measure: Measure
}): Layout {
  const { card, title, passage, flip, measure } = p
  const person = p.person && place(p.person)
  const width = person ? Math.min(TITLE_W, person.x - GAP - LEFT) : WIDE_W
  const lines = title.trim().includes('\n') ? byHand(title) : breakUp(title, width, measure)
  const size = fit(lines, width, measure)
  const step = size * LINE_HEIGHT
  /** 넘치면 줄인 글자 크기 */
  const shrink = (text: string, big: number, weight: number, room: number) =>
    Math.min(big, (big * room) / Math.max(measure(text, big, weight), 1))
  /** 한 줄짜리 글 */
  const one = (text: string, y: number, big: number, weight: number, room = width): Line => ({
    ...{ text, x: LEFT, y, weight, align: 'left' },
    size: shrink(text, big, weight, room),
  })
  const at = (y: number, text: string): Line => ({
    ...{ text, x: LEFT, y, size, weight: TITLE_WEIGHT, align: 'left' },
  })

  let tag: Layout['tag'] = null
  if (card.preacher) {
    const limit = THUMB_W - (person?.x ?? THUMB_W - PERSON.w) - 60
    const wide = (k: number) => {
      const role = card.role ? measure(card.role, 24 * k, 500) + TAG.between * k : 0
      return { role, all: role + measure(card.preacher, 32 * k, 700) }
    }
    const k = Math.min(1, (limit - TAG.pad * 2) / wide(1).all)
    const { role, all } = wide(k)
    const w = Math.max(TAG.w, all + TAG.pad * 2)
    const box = { x: TAG.right - w, y: TAG.y, w, h: TAG.h }
    const x = box.x + (w - all) / 2
    const y = TAG.y + TAG.h / 2
    tag = {
      box,
      role: { text: card.role, x, y, size: 24 * k, weight: 500, align: 'left' },
      preacher: { text: card.preacher, x: x + role, y, size: 32 * k, weight: 700, align: 'left' },
    }
  }
  // 사람이 없으면 성경 본문이 이름표까지 갈 수 있다
  const beside = tag ? Math.min(width, tag.box.x - GAP - LEFT) : width
  const churchSize = person ? shrink(card.church, 30, 700, CHURCH_W) : 30
  const made: Layout = {
    title: lines.map((text, i) => at(TITLE_Y + (i - (lines.length - 1) / 2) * step, text)),
    name: one(card.name, 117.5, 38, 500),
    passage: one(passage, 596, 38, 500, beside),
    church: { text: card.church, x: 1237, y: 62, size: churchSize, weight: 700, align: 'right' },
    underline: { x: LEFT, y: 168, w: 31, h: 3 },
    person,
    tag,
  }
  if (!flip) return made
  const turn = (r: Rect): Rect => ({ ...r, x: THUMB_W - r.x - r.w })
  const right = (l: Line): Line => ({ ...l, x: FLIP_RIGHT, align: 'right' })
  /** 이름표 안의 글은 차례를 그대로 두고 이름표와 함께 옮긴다 */
  const moved = (t: NonNullable<Layout['tag']>) => {
    const box = turn(t.box)
    const by = box.x - t.box.x
    return {
      box,
      role: { ...t.role, x: t.role.x + by },
      preacher: { ...t.preacher, x: t.preacher.x + by },
    }
  }
  return {
    title: made.title.map(right),
    name: right(made.name),
    passage: right(made.passage),
    church: { ...made.church, x: FLIP_CHURCH, align: 'left' },
    underline: { ...made.underline, x: FLIP_RIGHT - made.underline.w },
    person: person && turn(person),
    tag: tag && moved(tag),
  }
}
