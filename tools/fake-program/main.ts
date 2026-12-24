// npm run fake-program [-- 폴더]
// 폴더를 주지 않으면 가상 장비로 켠 이음길(IEUMGIL_FAKE_YOUTUBE)이 보는 곳에 카드를 둔다.
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { startFakeProgram } from './program.ts'

const folder = process.argv[2] ?? join(process.env.APPDATA ?? '.', '이음길-fake', 'links')
const fakes = {
  sorijigi: await startFakeProgram({ folder }),
  bitgil: await startFakeProgram({ folder, id: 'bitgil' }),
}
console.log(`가짜 소리지기와 빛길 준비: ${folder}`)
console.log(
  '명령: sorijigi 또는 bitgil 뒤에 slow(느리게) · broken(규격 어김) · kill(갑자기 꺼짐) · start, 끝내기는 quit',
)
const lines = createInterface({ input: process.stdin })
lines.on('line', async (raw) => {
  const [id, cmd] = raw.trim().split(/\s+/)
  if (id === 'quit') {
    for (const fake of Object.values(fakes)) await fake.close()
    return lines.close()
  }
  if (id !== 'sorijigi' && id !== 'bitgil') return id && console.log('모르는 명령입니다.')
  const fake = fakes[id]
  if (cmd === 'slow') fake.slowMs = fake.slowMs ? 0 : 5000
  else if (cmd === 'broken') fake.broken = fake.broken ? undefined : '{"level":"?"}'
  else if (cmd === 'kill') await fake.kill()
  else if (cmd === 'start') await fake.start()
  else console.log('모르는 명령입니다.')
})
