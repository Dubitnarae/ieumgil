// 설정 백업: 예배 종류, 시간표, OBS 와 자막 설정을 파일 하나로 내보내고 그대로 되돌린다.
// 비밀값과 PIN 은 이 PC 의 Windows 계정으로 잠가 둔 것이라 다른 PC 로 옮길 수 없고, 파일로 새지 않게 넣지 않는다.
import type { Confirmed, ObsSettings, SubtitleSettings } from '../../../packages/shared/api.ts'
import type { ActionResult } from '../../../packages/shared/module.ts'
import type { AutomationModule } from './automation/automation.ts'
import { asks } from './hub/hub.ts'
import type { BroadcastModule } from './modules/broadcast/broadcast.ts'
import { checkObs, checkSubtitle, type Settings } from './settings.ts'

const APP = 'ieumgil-backup'
/** 파일의 모양이 달라지면 올린다 */
const VERSION = 1

type Options = {
  settings: Settings
  broadcast: BroadcastModule
  automation: AutomationModule
  report: { sends: () => boolean; setSends: (on: boolean) => void }
}
const obj = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function read(text: unknown) {
  let file: Record<string, unknown> = {}
  try {
    file = obj(JSON.parse(String(text)))
  } catch {
    // 아래에서 알린다
  }
  if (file.app !== APP) throw new Error('이음길의 설정 백업 파일이 아닙니다.')
  if (typeof file.v !== 'number' || file.v > VERSION)
    throw new Error('더 새 버전의 이음길에서 저장한 파일입니다. 이음길을 업데이트해 주세요.')
  return file
}

export function createBackup({ settings, broadcast, automation, report }: Options) {
  const { prepare } = broadcast

  /** 무엇이 달라지는지. 저장한 비밀번호를 보낼 곳(주소)과 실행할 파일(위치)은 값까지 보인다 */
  function obsLines(next: ObsSettings, was: ObsSettings) {
    const scenes = (['waitingScene', 'mainScene', 'audioInput'] as const).some(
      (k) => !same(next[k], was[k]),
    )
    return [
      ...(next.url === was.url ? [] : [`OBS 주소: ${next.url}`]),
      ...(next.exe === was.exe ? [] : [`OBS 위치: ${next.exe}`]),
      ...(scenes ? ['OBS 장면과 소리 입력'] : []),
    ]
  }
  const subtitleLine = (s: SubtitleSettings) => `자막 주소: ${s.host || '(비움)'} ${s.port}`

  return {
    make: () =>
      JSON.stringify(
        {
          ...{ app: APP, v: VERSION, at: new Date().toLocaleString('sv') },
          ...{ obs: settings.obs(), subtitle: settings.subtitle(), summary: report.sends() },
          services: prepare
            .services()
            .map((s) => ({ settings: s, automation: automation.table(s.id) })),
        },
        null,
        1,
      ),

    /** 모두 검사한 뒤에 묻고, 답을 받으면 파일대로 바꾼다. 하나라도 틀리면 아무것도 바꾸지 않는다 */
    restore(text: unknown, confirmed: Confirmed): ActionResult {
      if (broadcast.air.onAir() || broadcast.air.working())
        throw new Error('방송이 끝난 뒤에 되돌려 주세요.')
      if (broadcast.youtube.busy()) throw new Error(broadcast.youtube.busy())
      if (automation.running()) throw new Error('시간표가 실행하는 중입니다. 끝난 뒤에 해 주세요.')
      const file = read(text)
      const obs = checkObs(file.obs)
      const subtitle = checkSubtitle(file.subtitle)
      const summary = file.summary === true
      const list = (Array.isArray(file.services) ? file.services : []).map(obj)
      const { next, now, gone } = prepare.checkServices(list.map((s) => s.settings))
      const kept = next.map((s, n) => ({
        settings: s,
        automation: automation.fromFile(list[n].automation, s.name),
      }))

      const was = new Map(now.map((s) => [s.id, s]))
      const added = next.filter((s) => !was.has(s.id))
      const changed = kept.filter(({ settings: s, automation: table }) => {
        const old = was.get(s.id)
        return old && !(same(s, old) && same(table, automation.table(s.id)))
      })
      const names = (what: string, all: { name: string }[], more = '') =>
        all.length ? [`${what} 예배: ${all.map((s) => s.name).join(', ')}${more}`] : []
      const lines = [
        ...names(
          '바꿀',
          changed.map((k) => k.settings),
        ),
        ...names('더할', added),
        ...names('지울', gone, ' (지난 기록은 남습니다)'),
        ...obsLines(obs, settings.obs()),
        ...(same(subtitle, settings.subtitle()) ? [] : [subtitleLine(subtitle)]),
        ...(summary === report.sends()
          ? []
          : [`예배 요약을 텔레그램으로 ${summary ? '보내기' : '보내지 않기'}`]),
      ]
      if (!lines.length)
        return { ok: true, already: true, text: '지금 설정이 백업 파일과 같습니다.' }
      const question = [
        `${String(file.at ?? '').slice(0, 20)}에 저장한 백업 파일대로 바꿀까요? 지금 설정은 사라집니다.`,
        ...lines,
      ].join('\n')
      if (asks(question, confirmed)) return { ok: false, need: 'confirm', text: question }
      prepare.replaceServices(kept)
      automation.reload()
      settings.saveObs(obs)
      settings.saveSubtitle(subtitle)
      report.setSends(summary)
      const run = prepare.today()
      const again = run.broadcast && run.state !== 'done'
      return {
        ok: true,
        text: `설정을 백업 파일대로 되돌렸습니다.${again ? ' 준비해 둔 방송에는 [다시 준비]를 눌러야 들어갑니다.' : ''}`,
      }
    },
  }
}
