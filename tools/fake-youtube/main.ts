// npm run fake-youtube [-- 포트 상황]
// 이음길을 실제 유튜브 없이 켜 볼 때 쓴다. 켜 둔 채로 아래 명령을 치면 사람이 고르거나 스튜디오에서 한 것처럼 바뀐다.
import { createInterface } from 'node:readline'
import {
  CONSENTS,
  OP_NAMES,
  SCENARIOS,
  startFakeYoutube,
  type Consent,
  type Op,
  type Scenario,
} from './youtube.ts'

const PRIVACIES = ['private', 'unlisted', 'public']
const [port = '4470', first = 'normal'] = process.argv.slice(2)
const youtube = await startFakeYoutube({ port: Number(port) })
youtube.scenario = SCENARIOS.includes(first as Scenario) ? (first as Scenario) : 'normal'

console.log(`가상 유튜브 준비: ${youtube.url} · 상황 ${youtube.scenario}`)
console.log(
  '다른 PowerShell 창에서 이음길을 이렇게 켭니다. 실제 구글과 유튜브로는 나가지 않습니다.',
)
console.log(`  $env:IEUMGIL_FAKE_YOUTUBE='${youtube.url}'; npm run dev`)
console.log('설정 탭 「유튜브」에서 tools/fake-youtube/fake-client.json 을 고르고 로그인하세요.')
console.log(`상황: ${SCENARIOS.join(' · ')}`)
console.log(`login ${CONSENTS.join('|')} : 다음 로그인 때 고를 계정`)
console.log('add 제목 · describe ID 설명 · share ID private|unlisted|public · remove ID')
console.log('  : 스튜디오에서 사람이 한 것처럼')
console.log('turn ID live|complete : 방송이 켜지거나 끝난 것처럼')
console.log('fail 요청 error|drop|상태 이유 : 다음 요청 하나를 실패시킴')
console.log('  예) fail liveBroadcasts.insert drop · fail thumbnails.set 403 forbidden')
console.log('list(방송과 스트림) · expire(토큰 만료) · quit(끝내기)')

function show() {
  for (const b of youtube.broadcasts.values())
    console.log(
      `${b.id} ${b.by === 'api' ? '이음길' : '사람'} ${b.status.lifeCycleStatus}`,
      `${b.status.privacyStatus} ${b.contentDetails.boundStreamId ?? '-'} ${b.snippet.title}`,
    )
  for (const s of youtube.streams.values())
    console.log(`${s.id} 키 끝 ${s.cdn.ingestionInfo.streamName.slice(-4)} ${s.snippet.title}`)
}

const lines = createInterface({ input: process.stdin })
lines.on('line', async (raw) => {
  const [cmd, one = '', ...rest] = raw.trim().split(/\s+/)
  if (SCENARIOS.includes(cmd as Scenario)) youtube.scenario = cmd as Scenario
  else if (cmd === 'login' && CONSENTS.includes(one as Consent)) youtube.consent = one as Consent
  else if (cmd === 'add') youtube.studio.add({ title: [one, ...rest].join(' ') || '사람의 방송' })
  else if (cmd === 'describe') youtube.studio.describe(one, rest.join(' '))
  else if (cmd === 'share' && PRIVACIES.includes(rest[0])) youtube.studio.share(one, rest[0])
  else if (cmd === 'turn' && (rest[0] === 'live' || rest[0] === 'complete'))
    youtube.studio.turn(one, rest[0])
  else if (cmd === 'remove') youtube.studio.remove(one)
  else if (cmd === 'expire') youtube.expireTokens()
  else if (cmd === 'fail') {
    if (!OP_NAMES.includes(one as Op)) return console.log(`요청 이름: ${OP_NAMES.join(' ')}`)
    const [how, reason = 'backendError'] = rest
    const status = Number(how)
    youtube.failNext(one as Op, how === 'drop' || !status ? (how as 'drop') : { status, reason })
  } else if (cmd === 'list') show()
  else if (cmd === 'quit') {
    await youtube.close()
    lines.close()
    return
  } else if (cmd) return console.log('모르는 명령입니다.')
  console.log(`상황 ${youtube.scenario} · 다음 로그인 ${youtube.consent}`)
})
