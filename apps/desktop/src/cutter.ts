// 배경을 지우는 프로세스. 메모리를 1 GB 쯤 쓰므로 본체와 따로 띄우고, 한 장을 마치면 본체가 닫는다.
import { readFile } from 'node:fs/promises'
import * as ort from 'onnxruntime-web'
import type { CutModel } from '../../../packages/shared/api.ts'
import { toAlpha, toInput, type Bitmap } from './modules/broadcast/mask.ts'

export type CutJob = { model: CutModel; file: string; image: Bitmap }

process.parentPort.on('message', async ({ data }: { data: CutJob }) => {
  const { model, file, image } = data
  const session = await ort.InferenceSession.create(await readFile(file))
  const { input, size } = toInput(model, image)
  const tensor = new ort.Tensor('float32', input, [1, 3, size, size])
  const out = await session.run({ [session.inputNames[0]]: tensor })
  const raw = out[session.outputNames[0]].data as Float32Array
  process.parentPort.postMessage(toAlpha(raw.subarray(0, size * size), size, image))
})
