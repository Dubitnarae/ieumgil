// npm run fake-telegram [-- 포트]
// 이음길을 실제 텔레그램 없이 켜 볼 때 쓴다. 받은 글을 화면에 보인다.
import { createInterface } from 'node:readline'
import { FAKE_CHAT, FAKE_TOKEN, MODES, startFakeTelegram, type Mode } from './telegram.ts'

const fake = await startFakeTelegram({ port: Number(process.argv[2] ?? 4490) })
fake.onMessage = (text) => console.log(`받음: ${text}`)
console.log(`가상 텔레그램 준비: ${fake.url}`)
console.log('가상 유튜브로 켠 이음길(IEUMGIL_FAKE_YOUTUBE)은 텔레그램도 여기로만 보냅니다.')
console.log(`설정의 「알림」에 넣을 값: 토큰 ${FAKE_TOKEN} · 채팅 ID ${FAKE_CHAT}`)
console.log(`명령: ${MODES.join(' · ')} · quit(끝내기)`)
const lines = createInterface({ input: process.stdin })
lines.on('line', async (raw) => {
  const cmd = raw.trim()
  if (cmd === 'quit') {
    await fake.close()
    return lines.close()
  }
  if (MODES.includes(cmd as Mode)) fake.mode = cmd as Mode
  else if (cmd) return console.log('모르는 명령입니다.')
  console.log(`상황 ${fake.mode}`)
})
