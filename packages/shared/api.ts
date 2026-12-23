// 앱 내부 서버와 화면이 주고받는 형식.
import type { ActionResult, How, Level, ModuleInfo, ModuleStatus, Params, Role } from './module.ts'
import type { Card } from './thumb.ts'

export const PC_NAME = '방송실 PC'
/** local: 방송실 PC 의 창인지(휴대폰·태블릿이 아닌지) */
export type Me = {
  name: string
  role: Role
  local: boolean
  /** 원격 지원 링크로 들어온 개발자. names: 이름과 그림도 보기로 했는지 */
  support?: { names: boolean }
}
export const SUPPORT_NAME = '원격 지원'

export type ModuleView = { info: ModuleInfo; status: ModuleStatus }

/** 맨 위 큰 판정 */
export type Overall = { level: Exclude<Level, 'off'>; title: string; reason: string }

/** 기록 한 줄. service 는 어느 예배의 일인지("2026-12-27 sunday2"), 예배와 상관없으면 빈 글 */
export type JournalItem = {
  id: number
  at: number
  service: string
  kind: 'action' | 'alert' | 'note'
  module: string
  who: string
  how: How | ''
  text: string
  ok: boolean
}

export type Board = {
  at: number
  version: string
  /** 연습 모드: 가상 OBS 와 가상 유튜브로 돌고 있음 */
  demo: boolean
  /** 받을 수 있는 새 버전. 없으면 빈 글 */
  newVersion: string
  overall: Overall
  modules: ModuleView[]
}

/** 새 버전. found: 있음, loading: 받는 중, ready: 다 받아 끌 때 설치함 */
export type UpdateState = {
  version: string
  /** 바뀐 점 */
  notes: string
  stage: 'found' | 'loading' | 'ready'
  percent: number
}

/** OBS 의 장면이나 입력. 사람이 이름을 바꿀 수 있어 UUID 와 함께 둔다(옛 OBS 는 UUID 가 빈 글) */
export type ObsRef = { name: string; uuid: string }
export type ObsSettings = {
  url: string
  /** OBS 실행 파일. [OBS 켜기]가 쓴다 */
  exe: string
  waitingScene: ObsRef | null
  mainScene: ObsRef | null
  /** 유튜브로 나가는 소리가 들어오는 입력 */
  audioInput: ObsRef | null
}
/** password 가 없으면 그대로 두고, 빈 글이면 지운다 */
export type ObsInput = ObsSettings & { password?: string }
/** ProPresenter 가 켜진 PC. 주소가 빈 글이면 잇지 않는다 */
export type SubtitleSettings = { host: string; port: number }
/** 화면으로 보내는 설정. 비밀값은 넣어 두었는지만 알린다 */
export type SettingsView = {
  obs: ObsSettings & { passwordSet: boolean }
  subtitle: SubtitleSettings
}
export type ObsChoices = { scenes: ObsRef[]; inputs: (ObsRef & { kind: string })[] }

/** picture 는 data URL. 못 받았으면 빈 글 */
export type YoutubeChannel = { id: string; name: string; picture: string }
export type YoutubeView = {
  /** 구글에서 받은 열쇠 파일을 넣어 두었는지 */
  keySet: boolean
  /** none: 로그인하지 않음 / checking: 확인하는 중 / expired: 로그인이 풀림 /
   *  other: 로그인한 계정의 채널이 처음 확인한 채널이 아님 / offline: 인터넷이 안 되어 확인하지 못함 */
  state: 'none' | 'checking' | 'ok' | 'expired' | 'other' | 'offline'
  /** 사람이 맞다고 확인한 채널 */
  channel: YoutubeChannel | null
  /** 브라우저에서 로그인하기를 기다리는 중 */
  waiting: boolean
  /** 로그인했지만 아직 [이 채널이 맞음]을 누르지 않은 채널 */
  found: YoutubeChannel | null
  /** 마지막 로그인이 안 된 이유. 없으면 빈 글 */
  problem: string
}

/** 이음길 전용 스트림 키. 키는 끝 4자리만 보낸다 */
export type StreamKeyView = {
  /** 끝 4자리. 아직 만들지 않았으면 빈 글 */
  tail: string
  /** 지금 연결한 채널이 아니라 다른 채널에서 만든 키라 쓸 수 없음 */
  otherChannel: boolean
  /** OBS 에 들어 있는 것. ours: 지금 채널의 전용 키 / other: 다른 키 / off: OBS 와 이어져 있지 않아 모름 */
  obs: 'ours' | 'other' | 'off'
  /** 사람이 쓰던 원래 설정을 보관해 두었는지 */
  original: boolean
}

export type Privacy = 'public' | 'unlisted' | 'private'
export const PRIVACIES: Record<Privacy, string> = {
  private: '비공개',
  unlisted: '일부 공개',
  public: '공개',
}
/** 예배 종류. 방송을 만들 때 쓰는 값이다 */
export type ServiceSettings = {
  id: string
  /** 방송 제목에 들어가는 이름 */
  name: string
  /** 0 일요일 – 6 토요일 */
  weekday: number
  /** 한국 시각 'HH:MM' */
  start: string
  end: string
  /** 유튜브 재생목록의 이름 */
  playlist: string
  privacy: Privacy
  /** 유튜브 카테고리 번호. 빈 글이면 유튜브가 정한다 */
  category: string
  /** 방송을 만들 때 한 번 넣는 설명 */
  description: string
  preacher: string
  /** 아래 셋은 썸네일에 쓰는 글: 직분, 교회 이름, 예배 이름 */
  role: string
  church: string
  cardName: string
}
/** 가장 최근에 방송한 영상에서 읽은 것 */
export type LastBroadcast = { title: string; category: string; description: string }

/** [방송 준비]의 단계, 하는 차례대로 */
export const STEPS = {
  key: '전용 키 확인',
  clash: '같은 키의 다른 방송 확인',
  make: '방송 만들기',
  bind: '키에 연결',
  playlist: '재생목록에 넣기',
  thumbnail: '썸네일 올리기',
  address: '시청 주소',
}
export type StepId = keyof typeof STEPS
export type StepResult = { state: 'done' | 'skipped' | 'failed'; text: string }
/** 회차가 어디까지 왔는지 */
export const RUN_STATES = {
  planned: '예정',
  preparing: '준비 중',
  ready: '준비됨',
  stopped: '멈춤',
  live: '송출 중',
  done: '마침',
}
/** 지금 다루는 회차. 오늘이 예배 날이면 오늘 것, 아니면 다음 예배 날 것이다 */
export type RunView = {
  /** '2026-12-27 sunday2' */
  key: string
  day: string
  /** 예배 이름과 시작 시각 */
  service: string
  start: string
  state: keyof typeof RUN_STATES
  sermon: string
  passage: string
  steps: { id: StepId; state: StepResult['state'] | 'doing' | 'left'; text: string }[]
  /** 이음길이 만든 유튜브 방송. privacy 는 readAt 때 유튜브에서 읽은 것이다 */
  broadcast: {
    title: string
    url: string
    /** 유튜브 스튜디오의 이 영상 수정 화면 */
    edit: string
    privacy: string
    readAt: number
  } | null
  /** 넣어 둔 썸네일 그림의 지문. 바뀌었을 때만 그림을 다시 받게. 없으면 빈 글 */
  picture: string
  /** 그 그림을 유튜브에 올렸는지 */
  uploaded: boolean
  /** 송출을 시작한 때와 끝낸 때. 아직이면 0 */
  startedAt: number
  endedAt: number
  /** 가장 많을 때 본 사람 수 */
  peak: number
  /** 썸네일에 쓰는 글 */
  card: Card
}

/** 설교 중에 저장한 사진. subtitle 이 null 이면 자막이 있었는지 모름, used 면 썸네일로 썼음 */
export type ShotView = { id: number; at: number; subtitle: boolean | null; used: boolean }

/** 배경을 지우는 방법(모델) */
export const CUT_MODELS = { isnet: '기본', human: '사람 전용' }
export type CutModel = keyof typeof CUT_MODELS
/** percent 는 모델을 받는 동안만. ready 는 받아 둔 모델 */
export type CutView = { stage: 'idle' | 'loading' | 'cutting'; percent: number; ready: CutModel[] }

/** 시작 전 점검 항목. bad 는 [방송 시작]을 막고 warn 은 알리기만 한다. text 는 고치는 법 */
export const CHECKS = {
  obs: 'OBS 연결',
  scene: 'OBS 장면',
  key: '스트림 키',
  today: '오늘 방송',
  login: '유튜브 로그인',
  youtube: '유튜브 방송',
  clash: '같은 키의 다른 방송',
  privacy: '공개 범위',
  pc: '방송실 PC',
}
export type Check = { id: keyof typeof CHECKS; state: 'ok' | 'warn' | 'bad'; text: string }
/** at 은 점검한 때. 아직이면 0 */
export type ChecksView = { at: number; busy: boolean; list: Check[] }

/** 저장한 장면·입력을 OBS 목록에서 찾는다. 이름을 바꿔도 찾게 UUID 먼저, 다시 만든 것도 찾게 다음은 이름 */
export const findRef = <T extends ObsRef>(list: T[], want: ObsRef | null | undefined) =>
  want
    ? (list.find((r) => !!want.uuid && r.uuid === want.uuid) ??
      list.find((r) => r.name === want.name))
    : undefined

/** 지원 쪽이 보낸 글(say) 또는 제안. 제안은 현장에서 [실행]을 눌러야 실행된다 */
export type SupportItem = {
  id: number
  at: number
  /** 글, 또는 제안하는 이유 */
  text: string
  suggestion?: {
    module: string
    action: string
    /** 버튼 이름 */
    label: string
    params: Params
    /** 넣을 값을 화면에 보일 글 */
    values: { label: string; value: string }[]
    /** closed: 답하지 않은 채 시간이 지남 */
    state: 'open' | 'running' | 'done' | 'failed' | 'refused' | 'closed'
    result: string
  }
}
export type SupportState = {
  /** retrying: 한 번에 열리지 않아 다시 하는 중 */
  stage: 'starting' | 'retrying' | 'on'
  /** 개발자에게 보낼 링크. 방송실 PC 의 창에만 보낸다 */
  url: string
  until: number
  /** 보고 있는 개발자 화면의 수 */
  watching: number
  /** 요청할 때 적은 문제 */
  problem: string
  items: SupportItem[]
}

/** 확인받았는지. 글이면 사람이 보고 누른 확인 글이고, 그사이 달라졌으면 새 글로 다시 묻는다 */
export type Confirmed = boolean | string
/** 화면이 부르는 서버 기능 */
export type Api = {
  run: (module: string, action: string, params: Params, confirmed: Confirmed) => ActionResult
  /** 최근 기록, 새것부터 */
  journal: (limit: number) => JournalItem[]
  /** 화면에서 난 오류를 기록에 남긴다 */
  logError: (text: string) => void
  settings: () => SettingsView
  /** 검사해서 저장하고 새 설정을 돌려준다. OBS 주소·비밀번호·위치는 방송실 PC 에서만 바꾼다 */
  saveObs: (input: ObsInput) => SettingsView
  /** 자막(ProPresenter)의 주소. 방송실 PC 의 관리자만 */
  saveSubtitle: (input: SubtitleSettings) => SettingsView
  /** OBS 에서 읽은 장면과 입력. 연결 전이면 null */
  obsChoices: () => ObsChoices | null
  /** 모듈의 작은 화면 미리보기. 없으면 null */
  preview: (module: string) => string | null
  youtube: () => YoutubeView
  /** OBS 에 무엇이 들어 있는지까지 읽어 온다 */
  streamKey: () => StreamKeyView
  /** 아래는 모두 방송실 PC 의 관리자만. 화면에 띄울 글을 돌려준다.
   *  구글에서 받은 열쇠 파일(JSON)의 내용을 넣는다 */
  saveGoogleKey: (file: string) => string
  /** 브라우저를 열고, 로그인이 끝날 때까지(길면 5분) 기다렸다가 답한다 */
  youtubeLogin: () => string
  youtubeCancel: () => string
  /** 화면에서 본 채널이 맞다고 함 */
  youtubeConfirm: (channelId: string) => string
  youtubeDisconnect: () => string
  /** again 이 true 면 이미 있어도 새로 만들어 바꾼다 */
  makeStreamKey: (again: boolean) => string
  putStreamKey: () => string
  restoreStreamKey: () => string
  /** 예배 종류를 읽고 바꾸는 것은 관리자만. 저장하면 새 값을 돌려준다 */
  service: () => ServiceSettings
  saveService: (input: ServiceSettings) => ServiceSettings
  /** 가장 최근에 방송한 영상을 유튜브에서 읽어 온다. 저장은 하지 않는다 */
  lastBroadcast: () => LastBroadcast
  today: () => RunView
  /** 마지막 시작 전 점검의 결과 */
  checks: () => ChecksView
  /** 지금 다시 점검한다. 보기 역할은 못 한다. 송출 중에는 하지 않고 마지막 결과를 준다 */
  recheck: () => ChecksView
  /** 오늘 회차의 설교 사진. 자막이 없던 것부터 */
  shots: () => ShotView[]
  /** 사진 하나(data URL). small 이면 목록에 쓰는 작은 그림 */
  shotImage: (id: number, small: boolean) => string
  /** 지금 회차에 넣어 둔 썸네일 그림(data URL). 없으면 null */
  thumbnail: () => string | null
  /** 연습 모드를 켜고 끈다. 방송실 PC 에서만. 바뀌면 연결이 끊겼다가 다시 이어진다 */
  setDemo: (on: boolean) => string
  /** 새 버전. 없으면 null */
  update: () => UpdateState | null
  /** 아래 둘은 방송실 PC 의 관리자만. 새 버전이 있으면 true */
  checkUpdate: () => boolean
  /** 다 받으면 답한다. 방송 중에는 받지 않는다 */
  downloadUpdate: () => void
  /** 썸네일 그림(data URL, jpg·png, 2 MB 까지)을 넣어 둔다. 빈 글이면 뺀다. 보기 역할은 못 한다.
   *  유튜브에 올리는 것은 방송 모듈의 동작 prepare 와 thumbnail 이다.
   *  shot 은 이 그림에 쓴 설교 사진. 4주 뒤에도 지우지 않고, 오려 낸 사람을 다음에도 쓰게 남긴다 */
  setThumbnail: (image: string, shot?: number) => string
  cutState: () => CutView
  /** 배경을 지우는 파일을 받는다. 다 받으면 답한다. 방송 중에는 받지 않는다 */
  loadCutter: (model: CutModel) => void
  /** 설교 사진의 네모(0–1) 안에서 사람만 남긴 PNG(data URL). 방송 중에는 하지 않는다 */
  cutOut: (
    shot: number,
    box: { x: number; y: number; w: number; h: number },
    model: CutModel,
  ) => string
  /** 지난번 썸네일에 쓴 사람(data URL). 없으면 null */
  lastPerson: () => string | null
  /** 원격 지원을 연다. 방송실 PC 에서만. 열리거나 실패할 때까지 기다린다.
   *  names 가 true 면 사람·채널 이름과 화면 그림도 보낸다 */
  startSupport: (problem: string, names: boolean) => void
  /** 보기 역할만 빼고 누구나 끝낼 수 있다 */
  stopSupport: () => void
  /** 제안에 답한다. yes 면 누른 사람의 이름과 역할로 실행한다 */
  answerSupport: (id: number, yes: boolean, confirmed: Confirmed) => ActionResult
  /** 아래 셋은 지원 쪽만 쓴다. 링크의 열쇠로 들어온다 */
  enter: (key: string) => boolean
  say: (text: string) => void
  suggest: (module: string, action: string, params: Params, reason: string) => void
}

/** 서버 → 화면 */
export type ServerMessage =
  | { t: 'me'; me: Me }
  | { t: 'board'; board: Board }
  | { t: 'journal'; item: JournalItem }
  /** 원격 지원 중이 아니면 null */
  | { t: 'support'; support: SupportState | null }
  | { t: 'reply'; id: number; value?: unknown; error?: string }
/** 화면 → 서버 */
export type ClientMessage = { id: number; name: keyof Api; args: unknown[] }
