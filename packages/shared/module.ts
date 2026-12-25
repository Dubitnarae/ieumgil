// 이음 규격 v1: 이음길에 붙는 모든 것(방송, PC, 소리지기, 빛길 …)이 따르는 한 가지 모양.
// 이음길 안에 든 모듈도, 따로 켜진 프로그램도 똑같이 이 모양으로 상태를 내주고 동작을 받는다.
// 바꿀 때는 docs/MODULES.md 의 「판 올리기」를 먼저 읽는다.

export const IEUM = 1

/** off: 연결하지 않았거나 꺼짐. 전체 판정에서 뺀다 */
export type Level = 'ok' | 'warn' | 'bad' | 'off'

export type Role = 'admin' | 'volunteer' | 'viewer'
export const ROLES: Record<Role, string> = { admin: '관리자', volunteer: '봉사자', viewer: '보기' }

/** button: 사람이 버튼을 누름 / ask: 시간표나 원격 지원이 물었고 사람이 승인함 / auto: 사람 없이 실행 */
export type How = 'button' | 'ask' | 'auto'
export const HOWS: Record<How, string> = { button: '버튼', ask: '승인', auto: '자동' }
export type By = { name: string; role: Role; how: How }

export type Metric = {
  id: string
  label: string
  /** 화면에 그대로 보일 글. 단위까지 적는다("37%", "-18 dB") */
  value: string
  /** 값 아래 작은 글 */
  sub?: string
  level?: Exclude<Level, 'off'>
  /** 첫 화면 위쪽 큰 숫자 칸에 올릴 만한 값 */
  main?: boolean
  /** 막대로 그릴 값(0–1). 소리 크기처럼 계속 움직이는 값에 쓴다 */
  bar?: number
}

/** 지금 이어지고 있는 문제. 풀리면 목록에서 뺀다. id 는 같은 문제면 늘 같아야 한다.
 *  once: 한 번 있었던 일을 잠시 보이는 것. 사라져도 풀린 것이 아니라서 풀렸다고 알리지 않는다 */
export type Alert = {
  id: string
  level: 'warn' | 'bad'
  text: string
  at: number
  once?: boolean
}

export type Param = {
  id: string
  label: string
  type: 'text' | 'choice'
  /** choice 일 때 고를 수 있는 것 */
  options?: { value: string; label: string }[]
  optional?: boolean
}
export type Params = Record<string, string>

export type ActionInfo = {
  id: string
  label: string
  /** 있으면 버튼을 눌렀을 때 이 글로 한 번 더 묻는다 */
  confirm?: string
  /** 사람 없이 시간표만으로 실행해도 되는지. false 면 이음길이 자동 실행을 막는다 */
  auto: boolean
  /** 지금 누를 수 없는 이유. 없으면 누를 수 있다 */
  blocked?: string
  /** 지금 누를 차례인 동작. 화면이 눈에 띄게 보인다. 모듈마다 많아야 하나 */
  next?: boolean
  /** 이미 된 일이라 시간표가 묻지 않고 넘어가도 되는지. 적지 않으면 시간표는 정한 시각에 늘 묻거나 실행한다 */
  done?: boolean
  params?: Param[]
}

export type ModuleStatus = {
  level: Level
  /** 타일의 큰 글: "송출 중" */
  headline: string
  /** 타일의 작은 글: "11:20부터 · 끊김 없음" */
  detail: string
  metrics: Metric[]
  alerts: Alert[]
  actions: ActionInfo[]
}

export type ModuleInfo = {
  /** 영문 소문자. 저장소 이름과 같게 한다 */
  id: string
  name: string
  version?: string
  /** 이음길 안에서 열 화면 주소 */
  ui?: string
}

/** already: 이미 그 상태라 할 일이 없었음 / confirm: 한 번 더 확인하고 confirmed 로 다시 부르면 된다 */
export type ActionResult =
  | { ok: true; text: string; already?: boolean }
  | { ok: false; need: 'confirm' | 'no'; text: string }

/** url 이 ":8130/app/" 처럼 포트로 시작하면 이음길이 켜진 PC 의 것이고, 빈 글이면 지금은 열 수 없다.
 *  note: 여는 데 필요한 것이나, 열 수 없을 때 켜는 방법 */
export type PhoneScreen = { url: string; note: string }

export type Module = {
  info: ModuleInfo
  status: () => ModuleStatus
  /** 상태가 바뀔 때마다 부른다 */
  onChange: (tell: () => void) => void
  run: (action: string, params: Params, by: By) => Promise<ActionResult>
  close: () => void
  /** 안에 든 모듈만: 작은 화면 미리보기(data URL). 상태판에 넣기엔 커서, 화면이 보고 있을 때만 부른다 */
  preview?: () => string | undefined
  /** 바깥 프로그램만: 그동안 그 프로그램에서 바꾼 것. 예배 요약에 넣는다 */
  journal?: (from: number, to: number) => Promise<{ at: number; text: string; ok: boolean }[]>
  /** 안에 든 모듈만: 이음길 창에 연 그 모듈의 화면이 알려 온 기록을 읽는다. 모양이 어긋나면 던진다.
   *  sum 이 있으면 예배 요약에 넣는다. 같은 sum 은 마지막 것만 */
  report?: (raw: unknown) => { who: string; text: string; sum?: string }
  /** 휴대폰에서 새 탭으로 열 화면 */
  phone?: () => Promise<PhoneScreen>
}
