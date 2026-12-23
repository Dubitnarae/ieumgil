// 썸네일 그리기. 자리는 thumb.ts 가 정하고, 여기서는 그 1.5배(1920×1080)로 그려 JPG 로 만든다.
import {
  COLORS,
  layout,
  THUMB_H,
  THUMB_W,
  type Card,
  type Color,
  type Line,
  type Rect,
} from '../../../packages/shared/thumb.ts'

export const WIDTH = 1920
export const HEIGHT = 1080
const SCALE = WIDTH / THUMB_W
/** 서버는 한 번에 1 MB 까지만 받고, 넘으면 연결이 끊긴다 */
const IMAGE_MAX = 900_000
/** 사람 둘레의 흰 테두리 */
const BORDER = 8
const FONT = "'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif"

export type Design = {
  card: Card
  title: string
  passage: string
  color: Color
  flip: boolean
  person: HTMLImageElement | null
}

export function sheet(width: number, height: number) {
  const canvas = document.createElement('canvas')
  Object.assign(canvas, { width, height })
  return [canvas, canvas.getContext('2d')!] as const
}

/** decode() 는 창이 다른 창에 가려 있으면 끝나지 않아 쓰지 않는다 */
export const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((done, fail) => {
    const image = new Image()
    image.onload = () => done(image)
    image.onerror = () => fail(new Error('그림을 읽지 못했습니다. 다시 눌러 주세요.'))
    image.src = url
  })

/** 서버가 받는 크기에 들 때까지 화질을 낮춘다 */
export function toJpg(canvas: HTMLCanvasElement) {
  for (let quality = 9; quality > 0; quality--) {
    const url = canvas.toDataURL('image/jpeg', quality / 10)
    if (url.length <= IMAGE_MAX) return url
  }
  throw new Error('그림이 너무 큽니다. 더 작은 그림을 골라 주세요.')
}

/** 사람 모양을 희게 칠해 둘레로 조금씩 밀어 찍고, 그 위에 사람을 얹는다 */
function outlined(person: HTMLImageElement, { x, y, w, h }: Rect) {
  const [white, w1] = sheet(WIDTH, HEIGHT)
  w1.scale(SCALE, SCALE)
  w1.drawImage(person, x, y, w, h)
  w1.globalCompositeOperation = 'source-in'
  w1.fillStyle = '#fff'
  w1.fillRect(0, 0, THUMB_W, THUMB_H)
  const [all, g] = sheet(WIDTH, HEIGHT)
  for (let i = 0; i < 48; i++) {
    const turn = (i / 48) * Math.PI * 2
    const far = BORDER * SCALE
    g.drawImage(white, Math.cos(turn) * far, Math.sin(turn) * far)
  }
  g.scale(SCALE, SCALE)
  g.drawImage(person, x, y, w, h)
  return all
}

/** canvas 는 1920×1080 이어야 한다 */
export async function draw(canvas: HTMLCanvasElement, d: Design) {
  // 글꼴이 오기 전에 재면 너비가 달라 줄바꿈과 글자 크기가 틀어진다
  await document.fonts.load(`800 100px ${FONT}`, '가')
  const g = canvas.getContext('2d')!
  const style = (size: number, weight: number) => `${weight} ${size}px ${FONT}`
  const at = layout({
    ...d,
    measure(text, size, weight) {
      g.font = style(size, weight)
      return g.measureText(text).width
    },
  })
  const white = d.color === 'white'
  const ink = white ? '#1A1C22' : '#fff'
  const shadow = (color: string, blur: number, down: number) => {
    // 그림자의 크기에는 배율(scale)이 듣지 않는다
    g.shadowColor = color
    g.shadowBlur = blur * SCALE
    g.shadowOffsetY = down * SCALE
  }
  const write = (l: Line, color = ink) => {
    g.font = style(l.size, l.weight)
    g.textAlign = l.align
    g.fillStyle = color
    // 이름마다 세로 자리가 달라지지 않게 늘 같은 글자로 가운데를 잡는다
    const { actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = g.measureText('가')
    g.fillText(l.text, l.x, l.y + (up - down) / 2)
  }
  const bar = ({ x, y, w, h }: Rect, color: string) => {
    g.fillStyle = color
    g.fillRect(x, y, w, h)
  }

  g.save()
  g.scale(SCALE, SCALE)
  const [from, to] = d.flip ? [THUMB_W, 0] : [0, THUMB_W]
  const back = g.createLinearGradient(from, 0, to, 0)
  COLORS[d.color].stops.forEach((color, i) => back.addColorStop(i / 2, color))
  g.fillStyle = back
  g.fillRect(0, 0, THUMB_W, THUMB_H)
  for (const y of [20, 698])
    bar({ x: 0, y, w: THUMB_W, h: 3 }, white ? '#CED3D7' : 'rgb(255 255 255 / 35%)')
  if (d.person && at.person) {
    shadow('rgb(0 0 0 / 35%)', 18, 4)
    const { x, y, w, h } = at.person
    if (white) g.drawImage(d.person, x, y, w, h)
    else g.drawImage(outlined(d.person, at.person), 0, 0, THUMB_W, THUMB_H)
  }
  shadow('transparent', 0, 0)
  bar(at.underline, ink)
  for (const line of [at.name, at.passage, at.church]) write(line)
  if (at.tag) {
    const { x, y, w, h } = at.tag.box
    g.fillStyle = 'rgb(0 0 0 / 75%)'
    g.beginPath()
    g.roundRect(x, y, w, h, 8)
    g.fill()
    write(at.tag.role, '#fff')
    write(at.tag.preacher, '#fff')
  }
  if (!white) shadow('rgb(0 0 0 / 30%)', 8, 3)
  for (const line of at.title) write(line)
  g.restore()
}
