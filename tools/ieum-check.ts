// npm run ieum:check -- sorijigi [폴더]
// 켜져 있는 프로그램의 창구가 규격(docs/MODULES.md)대로 답하는지 본다. 상태를 읽기만 하고 동작은 실행하지 않는다.
import { request } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import {
  askProgram,
  readCard,
  readJournal,
  readResult,
  readStatus,
} from '../apps/desktop/src/modules/linked.ts'

const ASK_MS = 1000
/** 어느 프로그램에도 없는 동작의 이름 */
const NOTHING = 'ieum.check-nothing'

export async function checkProgram(folder: string, id: string) {
  const card = await readCard(folder, id)
  if (!card) throw new Error('연결 카드가 없습니다. 프로그램을 한 번 켜 주세요.')
  if (!card.url) throw new Error('프로그램이 꺼져 있습니다. 켠 뒤에 다시 해 주세요.')
  /** 머리글을 마음대로 보내 답 번호만 본다 */
  const code = async (headers: Record<string, string>) => {
    const req = request(`${card.url}/ieum/v1/status`, { headers, timeout: ASK_MS }).end()
    const [res] = await once(req, 'response')
    res.resume()
    return res.statusCode as number
  }
  const right = { authorization: `Bearer ${card.token}` }
  const by = { name: '규격 검사', role: 'admin', how: 'button' }
  const want = (ok: boolean, why: string) => {
    if (!ok) throw new Error(why)
  }
  const checks: [string, () => Promise<void>][] = [
    [
      '상태를 1초 안에 규격대로 답한다',
      async () => {
        const { actions } = readStatus(await askProgram(card, 'status', ASK_MS))
        want(!actions.some((a) => a.id === NOTHING), '있을 수 없는 동작')
        want(new Set(actions.map((a) => a.id)).size === actions.length, '이름이 같은 동작')
      },
    ],
    ['열쇠가 없으면 401', async () => want((await code({})) === 401, '401 이 아님')],
    [
      '열쇠가 틀리면 401',
      async () => want((await code({ authorization: 'Bearer x' })) === 401, '401 이 아님'),
    ],
    [
      '웹페이지가 보낸 것(Origin)은 거절한다',
      async () => want((await code({ ...right, origin: 'http://127.0.0.1' })) >= 400, '받아 줌'),
    ],
    [
      '다른 이름의 주소(Host)는 거절한다',
      async () => want((await code({ ...right, host: 'evil.test' })) >= 400, '받아 줌'),
    ],
    [
      '모르는 동작은 하지 않는다',
      async () => {
        const body = { action: NOTHING, params: {}, by }
        want(!readResult(await askProgram(card, 'run', ASK_MS, body)).ok, '했다고 답함')
      },
    ],
    [
      '64 KB 가 넘는 본문은 받지 않는다',
      async () => {
        const body = { action: NOTHING, params: { x: 'x'.repeat(70_000) }, by }
        const took = await askProgram(card, 'run', ASK_MS, body).then(
          () => true,
          () => false,
        )
        want(!took, '받아 줌')
      },
    ],
    [
      '기록을 규격대로 답한다',
      async () => {
        const to = Date.now()
        readJournal(await askProgram(card, `journal?from=${to - 3_600_000}&to=${to}`, ASK_MS))
      },
    ],
  ]
  const results: { what: string; error: string }[] = []
  for (const [what, check] of checks)
    results.push({
      what,
      error: await check().then(
        () => '',
        (e: Error) => e.message || e.name,
      ),
    })
  return results
}

if (import.meta.main) {
  const [id = 'sorijigi', folder = join(process.env.APPDATA ?? '.', 'ieum', 'links')] =
    process.argv.slice(2)
  const results = await checkProgram(folder, id)
  for (const { what, error } of results) console.log(`${error ? '✗' : '✓'} ${what} ${error}`)
  if (results.some((r) => r.error)) process.exitCode = 1
}
