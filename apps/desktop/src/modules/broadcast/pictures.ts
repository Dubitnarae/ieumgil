// 회차에 넣어 둔 썸네일 그림. 사람 얼굴이 들어 있을 수 있으므로 저장소 밖(사용자 데이터 폴더)에 파일로 둔다.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 유튜브의 한도 2 MB */
const MAX = 2 << 20
const TOO_BIG = '그림이 너무 큽니다. 2 MB보다 작은 그림을 골라 주세요.'
const NOT_IMAGE = '그림을 읽지 못했습니다. JPG나 PNG 파일을 골라 주세요.'

/** 파일 이름과 지문. 같은 그림을 유튜브에 두 번 올리지 않으려고 지문을 둔다 */
export type Picture = { file: string; sha: string }

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
/** 이름이나 적힌 형식을 믿지 않고 앞 바이트로 가린다 */
function typeOf(data: Buffer) {
  if (data.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg'
  if (data.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png'
  throw new Error(NOT_IMAGE)
}

export function openPictures(folder: string) {
  return {
    /** 화면이 보낸 그림(data URL)을 회차의 그림으로 둔다 */
    put(run: string, raw: unknown): Picture {
      const base64 = typeof raw === 'string' && /^data:image\/(?:jpeg|png);base64,/.exec(raw)?.[0]
      if (!base64) throw new Error(NOT_IMAGE)
      const text = (raw as string).slice(base64.length)
      // 풀기 전에 길이부터 본다. 네 글자가 세 바이트다
      if (text.length > (MAX / 3) * 4 + 4) throw new Error(TOO_BIG)
      const data = Buffer.from(text, 'base64')
      const file = `${run}.${typeOf(data) === 'image/png' ? 'png' : 'jpg'}`
      if (data.length > MAX) throw new Error(TOO_BIG)
      try {
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, file), data)
      } catch {
        throw new Error('그림을 저장하지 못했습니다. PC의 저장 공간을 확인해 주세요.')
      }
      return { file, sha: sha256(data) }
    },
    read({ file }: Picture) {
      let data
      try {
        data = readFileSync(join(folder, file))
      } catch {
        throw new Error('넣어 둔 썸네일 그림을 찾지 못했습니다. 그림을 다시 넣어 주세요.')
      }
      return { data, type: typeOf(data), sha: sha256(data) }
    },
    remove: ({ file }: Picture) => rmSync(join(folder, file), { force: true }),
  }
}
