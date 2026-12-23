// 배경 제거의 셈: 그림을 모델에 넣을 모양으로 바꾸고, 모델이 준 값으로 사람만 남긴다.
// 전처리는 모델을 나눠 주는 rembg 와 같게 한다(크기, 평균, 나눔값).
import type { CutModel } from '../../../../../packages/shared/api.ts'

/** 한 점이 4바이트(파랑·초록·빨강·투명)인 그림. Electron nativeImage 의 순서다 */
export type Bitmap = { width: number; height: number; data: Uint8Array }
/** 0–1 로 적은 네모 */
export type Box = { x: number; y: number; w: number; h: number }

const INPUT: Record<CutModel, { size: number; mean: number[]; std: number[] }> = {
  isnet: { size: 1024, mean: [0.5, 0.5, 0.5], std: [1, 1, 1] },
  human: { size: 320, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
}
/** 이보다 옅으면 배경, 짙으면 사람으로 본다. 배경에 남는 얼룩을 없앤다 */
const LOW = 0.1
const HIGH = 0.9

/** 크기를 바꾼다. 줄일 때는 겹치는 점을 모두 평균 내어 계단이 지지 않게 한다 */
export function resize(
  from: ArrayLike<number>,
  [w, h]: [number, number],
  [W, H]: [number, number],
  channels: number,
) {
  /** 새 점 하나가 원래 점 어디부터 얼마씩 섞이는지 */
  const mix = (n: number, N: number) => {
    const scale = n / N
    const reach = Math.max(1, scale)
    return Array.from({ length: N }, (_, i) => {
      const center = (i + 0.5) * scale - 0.5
      const first = Math.ceil(center - reach)
      const parts: [number, number][] = []
      for (let k = Math.max(first, 0); k <= Math.min(center + reach, n - 1); k++) {
        const weight = 1 - Math.abs(k - center) / reach
        if (weight > 0) parts.push([k, weight])
      }
      const sum = parts.reduce((s, [, x]) => s + x, 0)
      return parts.map(([k, x]): [number, number] => [k, x / sum])
    })
  }
  const wide = new Float32Array(W * h * channels)
  const across = mix(w, W)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < W; x++)
      for (const [k, weight] of across[x])
        for (let c = 0; c < channels; c++)
          wide[(y * W + x) * channels + c] += from[(y * w + k) * channels + c] * weight
  const out = new Float32Array(W * H * channels)
  mix(h, H).forEach((parts, y) => {
    for (const [k, weight] of parts)
      for (let i = 0; i < W * channels; i++)
        out[y * W * channels + i] += wide[k * W * channels + i] * weight
  })
  return out
}

/** 모델에 넣을 값: 빨강·초록·파랑을 한 장씩 */
export function toInput(model: CutModel, { width, height, data }: Bitmap) {
  const { size, mean, std } = INPUT[model]
  const small = resize(data, [width, height], [size, size], 4)
  let max = 1e-6
  for (let i = 0; i < small.length; i++) if (i % 4 !== 3 && small[i] > max) max = small[i]
  const input = new Float32Array(3 * size * size)
  for (let i = 0; i < size * size; i++)
    for (let c = 0; c < 3; c++)
      input[c * size * size + i] = (small[i * 4 + 2 - c] / max - mean[c]) / std[c]
  return { input, size }
}

/** 모델이 준 값(size×size)을 그림 크기의 0–1 로. 1 이 사람이다 */
export function toAlpha(raw: Float32Array, size: number, { width, height }: Bitmap) {
  let min = Infinity
  let max = -Infinity
  for (const v of raw) {
    if (v < min) min = v
    if (v > max) max = v
  }
  const range = max - min || 1
  const even = raw.map((v) => (v - min) / range)
  return resize(even, [size, size], [width, height], 1).map((v) =>
    Math.min(Math.max((v - LOW) / (HIGH - LOW), 0), 1),
  )
}

function slice({ width, data }: Bitmap, left: number, top: number, w: number, h: number): Bitmap {
  const out = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const at = ((top + y) * width + left) * 4
    out.set(data.subarray(at, at + w * 4), y * w * 4)
  }
  return { width: w, height: h, data: out }
}

/** 네모 안만 잘라 낸다 */
export function crop(image: Bitmap, box: Box): Bitmap {
  const { width, height } = image
  const left = Math.min(width - 1, Math.floor(box.x * width))
  const top = Math.min(height - 1, Math.floor(box.y * height))
  const w = Math.max(1, Math.min(width - left, Math.round(box.w * width)))
  const h = Math.max(1, Math.min(height - top, Math.round(box.h * height)))
  return slice(image, left, top, w, h)
}

/** 사람만 남기고 빈 가장자리를 잘라 낸다. 사람이 없으면 undefined */
export function cut(image: Bitmap, alpha: Float32Array): Bitmap | undefined {
  const { width, height, data } = image
  const out = new Uint8Array(data.length)
  let [left, top, right, bottom] = [width, height, -1, -1]
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const a = alpha[i]
      // nativeImage 는 색에 투명도를 미리 곱해 둔 것을 받는다
      for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(data[i * 4 + c] * a)
      out[i * 4 + 3] = Math.round(a * 255)
      if (a < 0.5) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  if (right < 0) return undefined
  return slice({ width, height, data: out }, left, top, right - left + 1, bottom - top + 1)
}
