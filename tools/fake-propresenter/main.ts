// npm run fake-propresenter [-- 포트]
// 켜 둔 채로 아래 명령을 치면 자막 담당자가 누른 것처럼 바뀐다.
import { createInterface } from 'node:readline'
import { startFakeProPresenter } from './propresenter.ts'

const fake = await startFakeProPresenter({ port: Number(process.argv[2] ?? 4480) })
console.log(`가상 ProPresenter 준비: 주소 127.0.0.1 · 포트 ${fake.port}`)
console.log('명령: on [글](자막 띄우기) · off · hang(답하지 않음) · kill · restart · quit')
const lines = createInterface({ input: process.stdin })
lines.on('line', async (raw) => {
  const [cmd, ...rest] = raw.trim().split(/\s+/)
  if (cmd === 'on')
    Object.assign(fake, { slide: true, ...(rest.length && { text: rest.join(' ') }) })
  else if (cmd === 'off') fake.slide = false
  else if (cmd === 'hang') fake.hang = !fake.hang
  else if (cmd === 'kill') await fake.kill()
  else if (cmd === 'restart') await fake.restart()
  else if (cmd === 'quit') {
    await fake.close()
    return lines.close()
  } else if (cmd) return console.log('모르는 명령입니다.')
  console.log(`자막 ${fake.slide ? '있음' : '없음'}${fake.hang ? ' · 답하지 않음' : ''}`)
})
