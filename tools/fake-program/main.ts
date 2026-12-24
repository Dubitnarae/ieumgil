// npm run fake-program [-- 폴더]
// 폴더를 주지 않으면 가상 장비로 켠 이음길(IEUMGIL_FAKE_YOUTUBE)이 보는 곳에 카드를 둔다.
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { startFakeProgram } from './program.ts'

const folder = process.argv[2] ?? join(process.env.APPDATA ?? '.', '이음길-fake', 'links')
const fake = await startFakeProgram({ folder })
console.log(`가짜 소리지기 준비: ${folder}`)
console.log('명령: slow(느리게) · broken(규격 어김) · kill(갑자기 꺼짐) · start · quit')
const lines = createInterface({ input: process.stdin })
lines.on('line', async (raw) => {
  const cmd = raw.trim()
  if (cmd === 'slow') fake.slowMs = fake.slowMs ? 0 : 5000
  else if (cmd === 'broken') fake.broken = fake.broken ? undefined : '{"level":"?"}'
  else if (cmd === 'kill') await fake.kill()
  else if (cmd === 'start') await fake.start()
  else if (cmd === 'quit') {
    await fake.close()
    return lines.close()
  } else if (cmd) return console.log('모르는 명령입니다.')
  console.log(`예배 모드 ${fake.on ? '켜짐' : '꺼짐'}`)
})
