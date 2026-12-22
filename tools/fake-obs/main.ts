// npm run fake-obs [-- 포트 비밀번호 상황]
// 이음길을 실제 OBS 없이 켜 볼 때 쓴다. 켜 둔 채로 아래 명령을 치면 OBS 에서 사람이 누른 것처럼 바뀐다.
import { createInterface } from 'node:readline'
import { SCENARIOS, startFakeObs, type Scenario } from './obs.ts'

const [port = '4455', password = '', first = 'normal'] = process.argv.slice(2)
const obs = await startFakeObs({ port: Number(port), password })
obs.scenario = SCENARIOS.includes(first as Scenario) ? (first as Scenario) : 'normal'

console.log(`가상 OBS 준비: ${obs.url} · 비밀번호 ${password || '없음'} · 상황 ${obs.scenario}`)
console.log('이음길 설정 탭의 OBS 주소와 비밀번호에 위 값을 넣으세요.')
console.log('장면은 「대기 화면」「본 화면」, 소리 입력은 「송출 소리」를 고르면 됩니다.')
console.log(`명령: start(송출 시작) · stop(송출 끝) · scene 이름 · ${SCENARIOS.join('·')}`)
console.log('      key 글자(설정 → 방송에서 사람이 스트림 키를 바꿈)')
console.log('      kill(갑자기 꺼짐) · restart(다시 켜기) · quit(끝내기)')

const lines = createInterface({ input: process.stdin })
lines.on('line', async (raw) => {
  const [cmd, ...rest] = raw.trim().split(/\s+/)
  if (cmd === 'start') obs.startStream()
  else if (cmd === 'stop') obs.stopStream()
  else if (cmd === 'scene') obs.setScene(rest.join(' '))
  else if (cmd === 'key')
    obs.setService(obs.service.type, { ...obs.service.settings, key: rest[0] })
  else if (SCENARIOS.includes(cmd as Scenario)) obs.scenario = cmd as Scenario
  else if (cmd === 'kill') await obs.kill()
  else if (cmd === 'restart') await obs.restart()
  else if (cmd === 'quit') {
    await obs.close()
    lines.close()
    return
  } else if (cmd) return console.log('모르는 명령입니다.')
  const last4 = String(obs.service.settings.key ?? '').slice(-4)
  console.log(
    `송출 ${obs.streaming ? '중' : '안 함'} · 장면 ${obs.scene} · 상황 ${obs.scenario} · 키 끝 ${last4}`,
  )
})
