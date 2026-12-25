// 설정 읽기·쓰기. db 의 settings 표에 이름과 JSON 으로 둔다.
// 비밀값은 잠가서(safeStorage) 'secret.' 으로 시작하는 이름에 두고, 화면으로는 넣어 두었는지만 보낸다.
import type {
  ObsInput,
  ObsRef,
  ObsSettings,
  SettingsView,
  SubtitleSettings,
} from '../../../packages/shared/api.ts'
import type { Db } from './db/db.ts'

/** 비밀값을 저장할 때 잠그고 쓸 때 푼다(Electron safeStorage) */
export type Secret = { seal: (text: string) => string; open: (sealed: string) => string }

const OBS = 'obs'
const OBS_PASSWORD = 'secret.obs.password'
/** 잠가서 두는 값의 이름. 이 이름으로 읽고 쓰는 것만 비밀값이다 */
export type SecretName = `secret.${string}`
export const OBS_DEFAULT: ObsSettings = {
  url: 'ws://127.0.0.1:4455',
  exe: 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe',
  waitingScene: null,
  mainScene: null,
  audioInput: null,
}
const SUBTITLE = 'subtitle'
const SUBTITLE_DEFAULT: SubtitleSettings = { host: '', port: 50001 }
/** 기록에 남길 이름 */
const NAMES: Record<keyof ObsInput, string> = {
  url: '주소',
  password: '비밀번호',
  exe: '위치',
  waitingScene: '대기 화면',
  mainScene: '본 화면',
  audioInput: '소리 입력',
}

/** 앞뒤 빈칸을 뺀 글. 칸을 비워 저장하면 외워서 적지 않아도 되게 기본값으로 되돌린다 */
const textOr = (raw: unknown, normal: string) =>
  typeof raw === 'string' ? raw.trim() || normal : ''

/** 줄바꿈이나 글자 방향을 뒤집는 글자. 묻는 글에서 진짜 주소와 위치를 감출 수 있다 */
const SLY = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

function url(raw: unknown) {
  const text = textOr(raw, OBS_DEFAULT.url)
  const u = URL.parse(text)
  // 주소에 아이디·비밀번호를 섞으면 화면과 기록에 그대로 보이므로 받지 않는다
  const odd = SLY.test(text) || text.length > 200
  if (!u || odd || !['ws:', 'wss:'].includes(u.protocol) || u.username || u.password)
    throw new Error('OBS 주소는 ws://127.0.0.1:4455 처럼 적어 주세요.')
  return text
}

/** 드라이브 글자로 시작하는 .exe 만. 네트워크 폴더의 프로그램은 [OBS 켜기]로 실행하지 않는다 */
function exe(raw: unknown) {
  const text = textOr(raw, OBS_DEFAULT.exe)
  if (text.length > 260 || SLY.test(text) || !/^[a-z]:\\[^<>:"|?*]+\.exe$/i.test(text))
    throw new Error(
      'OBS 위치는 C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe 처럼 적어 주세요.',
    )
  return text
}

export function ref(raw: unknown): ObsRef | null {
  if (raw === null || raw === undefined) return null
  const { name, uuid } = raw as Partial<ObsRef>
  if (typeof name !== 'string' || !name || name.length > 200)
    throw new Error('장면과 소리 입력을 다시 골라 주세요.')
  if (typeof uuid !== 'string' || uuid.length > 64)
    throw new Error('장면과 소리 입력을 다시 골라 주세요.')
  return { name, uuid }
}

/** 빈 글이면 자막과 잇지 않는다 */
function host(raw: unknown) {
  const text = typeof raw === 'string' ? raw.trim() : undefined
  if (text === undefined || !/^([a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)?$/i.test(text))
    throw new Error('ProPresenter 주소는 192.168.0.10 처럼 숫자 주소나 PC 이름만 적어 주세요.')
  return text
}

/** 칸을 비워 저장하면 기본값으로 되돌린다 */
function port(raw: unknown) {
  if (raw === '') return SUBTITLE_DEFAULT.port
  if (!Number.isInteger(raw) || (raw as number) < 1 || (raw as number) > 65535)
    throw new Error('포트는 1~65535 사이의 숫자로 적어 주세요.')
  return raw as number
}

function password(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 200 || /\p{Cc}/u.test(raw))
    throw new Error('OBS 비밀번호를 다시 복사해 주세요.')
  return raw
}

const rec = (raw: unknown) => (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
/** 검사한 OBS 설정. 하나라도 틀리면 던진다 */
export function checkObs(raw: unknown): ObsSettings {
  const input = rec(raw)
  return {
    url: url(input.url),
    exe: exe(input.exe),
    waitingScene: ref(input.waitingScene),
    mainScene: ref(input.mainScene),
    audioInput: ref(input.audioInput),
  }
}
export function checkSubtitle(raw: unknown): SubtitleSettings {
  const input = rec(raw)
  return { host: host(input.host), port: port(input.port) }
}

export type Settings = ReturnType<typeof openSettings>

export function openSettings(db: Db, secret: Secret) {
  const listeners = new Set<() => void>()
  const subtitleListeners = new Set<() => void>()
  const obs = (): ObsSettings => ({ ...OBS_DEFAULT, ...JSON.parse(db.getSetting(OBS) ?? '{}') })
  const subtitle = (): SubtitleSettings => ({
    ...SUBTITLE_DEFAULT,
    ...JSON.parse(db.getSetting(SUBTITLE) ?? '{}'),
  })
  /** 잠가 둔 글. 다른 PC 나 다른 Windows 계정에서 가져온 DB 처럼 풀 수 없으면 넣지 않은 것으로 본다 */
  function unseal(name: SecretName) {
    const sealed = db.getSetting(name)
    try {
      return sealed ? secret.open(sealed) : ''
    } catch {
      return ''
    }
  }
  /** 잠근 글. 빈 글은 지운다는 뜻이라 그대로 둔다 */
  function seal(text: string, what = '비밀값을') {
    try {
      return text && secret.seal(text)
    } catch {
      throw new Error(`${what} 잠그지 못했습니다. 이음길을 다시 켜 주세요.`)
    }
  }
  const obsPassword = () => unseal(OBS_PASSWORD)
  return {
    obs,
    obsPassword,
    /** 잠가 둔 값. 없거나 읽을 수 없으면 null */
    getSecret<T>(name: SecretName): T | null {
      try {
        return JSON.parse(unseal(name) || 'null')
      } catch {
        return null
      }
    },
    /** 잠가서 저장한다. null 이면 지운다. 잠그지 못하면 저장하지 않고 오류를 낸다 */
    setSecret: (name: SecretName, value: object | null) =>
      db.setSetting(name, seal(value ? JSON.stringify(value) : '')),
    view: (): SettingsView => ({
      obs: { ...obs(), passwordSet: !!db.getSetting(OBS_PASSWORD) },
      subtitle: subtitle(),
    }),
    subtitle,
    /** 검사한 뒤에 저장하고, 바뀐 것의 이름을 돌려준다 */
    saveSubtitle(raw: unknown): string[] {
      const next = checkSubtitle(raw)
      const was = subtitle()
      const changed = [
        ...(next.host === was.host ? [] : ['주소']),
        ...(next.port === was.port ? [] : ['포트']),
      ]
      if (!changed.length) return []
      db.setSetting(SUBTITLE, JSON.stringify(next))
      for (const tell of subtitleListeners) tell()
      return changed
    },
    /** 백업에서 되돌린 것을 적기만 한다. 돌려준 것을 부르면 바뀌었다고 알린다 */
    put(nextObs: ObsSettings, nextSubtitle: SubtitleSettings) {
      const told = [
        ...(JSON.stringify(nextObs) === JSON.stringify(obs()) ? [] : listeners),
        ...(JSON.stringify(nextSubtitle) === JSON.stringify(subtitle()) ? [] : subtitleListeners),
      ]
      db.setSetting(OBS, JSON.stringify(nextObs))
      db.setSetting(SUBTITLE, JSON.stringify(nextSubtitle))
      return () => told.forEach((tell) => tell())
    },
    /** 자막 설정이 바뀌면 부른다 */
    onSubtitle: (tell: () => void) => void subtitleListeners.add(tell),
    /** 검사한 뒤에 저장하고, 바뀐 것의 이름을 돌려준다. 하나라도 틀리면 아무것도 저장하지 않는다 */
    saveObs(raw: unknown): string[] {
      const next = checkObs(raw)
      const given = rec(raw).password
      const secretNext = given === undefined ? undefined : password(given)
      const before = obs()
      const changed: (keyof ObsInput)[] = (Object.keys(next) as (keyof ObsSettings)[]).filter(
        (k) => JSON.stringify(next[k]) !== JSON.stringify(before[k]),
      )
      if (secretNext !== undefined && secretNext !== obsPassword()) changed.push('password')
      if (!changed.length) {
        // 같은 비밀번호라도 사람이 적어 저장했으면 알린다. OBS 쪽 비밀번호를 맞춘 뒤 다시 붙어 보게
        if (secretNext !== undefined) for (const tell of listeners) tell()
        return []
      }
      // 잠그다 실패하면 주소만 저장되고 비밀번호는 옛것으로 남지 않게, 저장하기 전에 먼저 잠근다
      const sealed = seal(secretNext ?? '', '비밀번호를')
      db.setSetting(OBS, JSON.stringify(next))
      if (secretNext !== undefined) db.setSetting(OBS_PASSWORD, sealed)
      for (const tell of listeners) tell()
      return changed.map((k) => NAMES[k])
    },
    /** OBS 설정이 바뀌면 부른다 */
    onObs: (tell: () => void) => void listeners.add(tell),
  }
}
