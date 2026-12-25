// 설정 백업: 예배 종류, 시간표, OBS 와 자막 설정을 파일 하나로 내보내고 그대로 되돌린다.
// 비밀값과 PIN 은 이 PC 의 Windows 계정으로 잠가 둔 것이라 다른 PC 로 옮길 수 없고, 파일로 새지 않게 넣지 않는다.
import {
  BUTTONS,
  privacyName,
  type Automation,
  type Confirmed,
  type ObsSettings,
  type ServiceSettings,
  type Step,
  type SubtitleSettings,
} from '../../../packages/shared/api.ts'
import type { ActionResult } from '../../../packages/shared/module.ts'
import type { AutomationModule } from './automation/automation.ts'
import { asks } from './hub/hub.ts'
import type { BroadcastModule } from './modules/broadcast/broadcast.ts'
import { NAMES } from './modules/broadcast/runs.ts'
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
  /** 예배 이름만으로는 알 수 없는 것: 누구에게 보이는지, 무엇이 저절로 되는지, 버튼 하나로 무엇을 함께 하는지 */
  function serviceLines(
    next: ServiceSettings,
    table: Automation,
    given: unknown,
    old?: ServiceSettings,
  ) {
    const was = old && automation.table(old.id)
    const keys = Object.keys(NAMES) as (keyof typeof NAMES)[]
    const moved = [
      ...keys.filter((k) => old && !same(next[k], old[k])).map((k) => NAMES[k]),
      ...table.rules
        .filter((r, n) => was && !same(r, was.rules[n]))
        .map((r) => `시간표의 [${BUTTONS[r.button]}]`),
    ]
    const autos = table.rules.filter((r, n) => r.mode === 'auto' && !same(r, was?.rules[n]))
    // 파일에는 자동인데 이어진 프로그램이 허락하지 않아 낮춘 것
    const rules = (obj(given).rules as unknown[]).map(obj)
    const lowered = table.rules.filter(
      (r, n) =>
        r.mode === 'ask' &&
        was?.rules[n].mode !== 'ask' &&
        rules.find((x) => x.button === r.button)?.mode === 'auto',
    )
    const joined = table.rules
      .map((r) => r.button)
      .filter((b) => (was ? !same(table.steps[b], was.steps[b]) : table.steps[b].length > 1))
    // 이어지지 않은 프로그램의 이름표는 파일에 적힌 것이라, 정말 하는 일을 함께 보인다
    const step = (s: Step) =>
      automation.linked(s) ? s.label : `${s.label}(연결 전: ${s.module}/${s.action})`
    return [
      ...(moved.length ? [`달라지는 것: ${moved.join(', ')}`] : []),
      ...(old?.privacy === next.privacy
        ? []
        : [
            `공개 범위: ${old ? `${privacyName(old.privacy)} → ` : ''}${privacyName(next.privacy)}`,
          ]),
      ...(autos.length
        ? [`자동으로 실행할 것: ${autos.map((r) => `${r.at} [${BUTTONS[r.button]}]`).join(', ')}`]
        : []),
      ...(lowered.length
        ? [
            `자동으로 할 수 없어 물어보기로 둘 것: ${lowered.map((r) => `[${BUTTONS[r.button]}]`).join(', ')}`,
          ]
        : []),
      ...joined.map((b) => `[${BUTTONS[b]}]이 할 일: ${table.steps[b].map(step).join(', ')}`),
    ].map((text) => `「${next.name}」 ${text}`)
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
        // 실행할 파일과 비밀번호를 보낼 곳이 긴 글 아래로 밀려 안 보이지 않게 맨 앞에
        ...obsLines(obs, settings.obs()),
        ...names(
          '바꿀',
          changed.map((k) => k.settings),
        ),
        ...names('더할', added),
        ...names('지울', gone, ' (지난 기록은 남습니다)'),
        ...kept.flatMap((k, n) =>
          serviceLines(k.settings, k.automation, list[n].automation, was.get(k.settings.id)),
        ),
        ...(same(subtitle, settings.subtitle()) ? [] : [subtitleLine(subtitle)]),
        ...(summary === report.sends()
          ? []
          : [`예배 요약을 텔레그램으로 ${summary ? '보내기' : '보내지 않기'}`]),
      ]
      if (!lines.length)
        return { ok: true, already: true, text: '지금 설정이 백업 파일과 같습니다.' }
      // 파일에 적힌 글이라 때의 모양일 때만 보인다
      const at = /^\d{4}-\d\d-\d\d \d\d:\d\d/.exec(String(file.at))
      const question = [
        `${at ? `${at[0]}에 저장한 ` : ''}백업 파일대로 바꿀까요? 지금 설정은 사라집니다.`,
        // 이름과 이름표에 줄바꿈이나 글자 방향을 뒤집는 글자를 넣어 다른 줄처럼 보이게 하지 못한다
        ...lines.map((t) => t.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ')),
      ].join('\n')
      if (asks(question, confirmed)) return { ok: false, need: 'confirm', text: question }
      let tell = () => {}
      prepare.replaceServices(kept, () => {
        tell = settings.put(obs, subtitle)
        report.setSends(summary)
      })
      automation.reload()
      tell()
      const run = prepare.today()
      const again = run.broadcast && run.state !== 'done'
      return {
        ok: true,
        text: `설정을 백업 파일대로 되돌렸습니다.${again ? ' 준비해 둔 방송에는 [다시 준비]를 눌러야 들어갑니다.' : ''}`,
      }
    },
  }
}
