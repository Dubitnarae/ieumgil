// 앱 내부 서버: 화면 파일을 내주고, 상태판을 WebSocket 으로 보낸다.
// 방송실 PC 창은 이 PC 에서만 닿는 문(127.0.0.1)으로만 들어온다. 원격 지원의 문은 요청한 동안만 따로 연다(support.ts).
// 휴대폰용 문은 켰을 때만 따로 연다(door.ts). 누가 무엇을 할 수 있는지는 answer 와 api 에서 가린다.
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import nodePath, { extname } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  PC_NAME,
  privacyName,
  privacyOf,
  type AccessView,
  type Api,
  type Board,
  type Box,
  type ClientMessage,
  type Me,
  type NewJournal,
  type ObsInput,
  type OutsideView,
  type RecordState,
  type ServerMessage,
} from '../../../../packages/shared/api.ts'
import { ROLES, type Module } from '../../../../packages/shared/module.ts'
import { createAutomation } from '../automation/automation.ts'
import { isButton } from '../automation/buttons.ts'
import { createBackup } from '../backup.ts'
import type { Db } from '../db/db.ts'
import { boardValues, callOf, keeper } from '../detail.ts'
import { Hub } from '../hub/hub.ts'
import { overall } from '../hub/overall.ts'
import { NO_LOG, scrub, type Log } from '../log.ts'
import type { BroadcastModule } from '../modules/broadcast/broadcast.ts'
import type { Done } from '../modules/broadcast/youtube.ts'
import { createNotify } from '../notify/notify.ts'
import { createTelegram } from '../notify/telegram.ts'
import { NO_RECORD, writeSwitch, type Recorder } from '../record.ts'
import { createReport } from '../report/report.ts'
import type { Settings } from '../settings.ts'
import type { Updater } from '../updater.ts'
import { createAccess, OUTSIDE, type Access, type Session } from './access.ts'
import { createDoor } from './door.ts'
import { createOutside } from './outside.ts'
import { cleanParams, createSupport, mask, type Guest, type OpenTunnel } from './support.ts'

const FLUSH_MS = 100 // 바뀐 상태를 모아서 보내는 간격
const TICK_MS = 1000 // 시간표와 경고를 보는 간격
const JOURNAL_MAX = 500
/** 휴대폰에는 Wi-Fi 가 막히지 않게 천천히 보내고, 끊긴 것을 화면이 알 수 있게 바뀐 것이 없어도 가끔 보낸다 */
const PHONE_MS = 1000
const BEAT_MS = 5000
const BACKLOG = 64 * 1024
/** 휴대폰용 문에서 PIN 을 넣지 않은 화면의 한도: 함께 붙어 있는 수와 한 번에 보내는 글의 길이.
 *  한 기기가 자리를 다 차지하거나 큰 글로 방송실 PC 의 버튼을 늦추지 못하게 한다 */
const WAITING_MAX = 20
const LOGIN_BYTES = 8192
/** 보기 역할이 한 주소에서 부를 수 있는 수. 화면이 되풀이해 읽는 것은 1초에 몇 번이다 */
const RUSH_MS = 10_000
const RUSH_MAX = 200
/** PIN 을 넣지 않은 화면 하나가 보낼 수 있는 글의 수. 사람이 PIN 을 넣는 데는 몇 번이면 된다 */
const ASKED_MAX = 100
/** 휴대폰이나 원격 지원이 부른 것 가운데 거절한 것을 RUSH_MS 마다 여기까지만 상세 기록에 적는다 */
const REFUSED_MAX = 60
/** 교회 밖에서 1분에 새로 들어올 수 있는 수. 되풀이해 들어와 기록을 덮거나 PC 를 바쁘게 하지 못하게 */
const LOGINS_MS = 60_000
const LOGINS_MAX = 30
/** 교회 밖에서 들어온 접속을 기억하는 수 */
const OUTSIDE_MAX = 100
/** 교회 밖의 문으로 1분에 내주는 화면 파일의 크기. 송출과 같은 인터넷을 나눠 쓴다(약 4 Mbps) */
const FILES_MS = 60_000
const FILES_MAX = 30 << 20
/** 휴대폰 하나(한 주소)가 하루에 문제 기록에 남길 수 있는 줄 수. 하루치를 다 채우지 못하게 한다 */
const PHONE_LOGS = 100
/** 서버가 접속을 끝냄(내보냄, 시간 지남, PIN 바뀜) */
const ENDED = 4001
/** 원격 지원 링크로 붙어 열쇠를 내지 않는 화면을 두는 시간. 자리가 정해져 있어 진짜 지원이 못 들어온다 */
const ENTER_MS = 10_000
/** 원격 지원에서 처음 훑을 때 보내는 기록과 문제 기록의 줄 수 */
const REPORT_JOURNAL = 30
const REPORT_LOG = 40
/** [로그 파일 수집]의 파일에 넣는 줄 수 */
const EXPORT_LINES = 5000
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

const ADMIN_ONLY = '설정은 관리자만 바꿀 수 있습니다.'
const VIEW_ONLY = '보기만 할 수 있는 역할입니다.'

/** 원격 지원으로 들어온 개발자가 부를 수 있는 기능. 여기 없는 것은 모두 막는다 */
export const SUPPORT_CAN: ReadonlySet<string> = new Set<keyof Api>([
  ...([
    'journal',
    'today',
    'checks',
    'preview',
    'thumbnail',
    'automation',
    'say',
    'suggest',
  ] as const),
])

/** 보기 역할이 부를 수 있는 기능. 여기 없는 것은 모두 막는다 */
export const VIEWER_CAN: ReadonlySet<string> = new Set<keyof Api>([
  ...([
    'journal',
    'today',
    'checks',
    'preview',
    'thumbnail',
    'automation',
    'runs',
    'report',
    'logError',
    'resume',
    'logout',
  ] as const),
])

/** 교회 밖에서 부를 수 있는 기능과 받는 글. 여기 없는 것은 모두 막는다 */
const OUTSIDE_CAN: ReadonlySet<string> = new Set<keyof Api>(['outside', 'logout'])
/** 교회 밖에 보이는 숫자. 방송 타일에 칸을 더해도 저절로 나가지 않게 이름으로 적는다 */
const OUTSIDE_METRICS: ReadonlySet<string> = new Set(['time', 'viewers'])
const OUTSIDE_GETS: ReadonlySet<string> = new Set<ServerMessage['t']>(['login', 'me', 'reply'])

/** guest: 원격 지원 링크로 붙은 화면. phone: 휴대폰용 문이나 교회 밖의 문으로 붙은 화면.
 *  열쇠나 PIN 을 내기 전에는 me 가 없다. ok 는 교회 밖의 문에만 있고 링크의 열쇠가 맞는지 본다 */
type Peer = {
  ws: WebSocket
  me?: Me
  guest?: Guest
  phone?: { ip: string; session?: Session; ok?: (key: unknown) => boolean }
  /** 상태판이 바뀌었는데 아직 보내지 않음, 마지막으로 보낸 때 */
  old?: boolean
  sentAt?: number
  /** PIN 을 넣기 전에 보낸 글의 수 */
  asked?: number
}

export type Options = {
  db: Db
  log?: Log
  /** 상세 기록(docs/RECORD.md) */
  record?: Recorder
  /** 로그 수집 스위치가 있는, 세 프로그램이 함께 쓰는 폴더. 없으면 바꿀 수 없다 */
  shared?: string
  /** 세 프로그램의 기록을 파일 하나로 모은다. 만든 파일의 이름이 든 글을 돌려준다 */
  collect?: (from: number, to: number, about: object) => Promise<string>
  uiDir: string
  port: number
  version?: string
  /** 개발 서버처럼 주소가 다른 화면을 허용할 때 */
  devOrigin?: string
  modules: Module[]
  settings: Settings
  /** 설정 화면이 쓰는 방송 모듈의 기능(OBS 목록, 유튜브, 전용 스트림 키). 시험에서만 없다 */
  broadcast?: BroadcastModule
  /** 연습 모드인지 */
  demo?: boolean
  /** 연습 모드로 바꾸거나 돌아온다. 서버를 닫고 다시 여는 일이라 답만 바로 한다 */
  setDemo?: (on: boolean) => string
  /** 설치한 앱에만 있다 */
  updater?: Updater
  /** 원격 지원과 교회 밖에서 보기 때 인터넷 주소를 얻는 법. 없으면 둘 다 쓸 수 없다 */
  openTunnel?: OpenTunnel
  /** 시험용: 교회 밖의 문을 다시 여는 간격 */
  outsideWaits?: number[]
  /** PIN 과 접속. 연습 모드로 바꿔도 휴대폰이 그대로 이어지게 밖에서 넣는다 */
  access?: Access
  /** 휴대폰용 문을 열 곳. 없으면 휴대폰을 쓸 수 없다 */
  phone?: { host: string; port: number }
  /** 가상 텔레그램의 주소. 없으면 진짜 텔레그램 */
  telegramUrl?: string
  /** PC 를 켤 때 함께 켜기. 설치한 앱에만 있다 */
  autoStart?: { get: () => boolean; set: (on: boolean) => void }
  /** 이어진 프로그램의 화면을 이음길 창 안에 연다. ui 가 빈 글이면 닫는다 */
  showProgram?: (id: string, ui: string, box: Box | null, shown: boolean, demo: boolean) => void
  /** 시험용: 기록, 경고, 텔레그램이 보는 시계 */
  now?: () => number
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text // 적는 도중에 PC 가 꺼진 줄
  }
}

/** 주소가 가리키는 화면 파일. Windows 에서는 주소에 역슬래시를 섞어 화면 폴더 밖을 가리킬 수 있어 끝에서 한 번 더 확인한다 */
export function uiFile(uiDir: string, address: string, { join, sep } = nodePath) {
  const path = decodeURIComponent(new URL(address, 'http://x').pathname)
  const file = join(uiDir, path.endsWith('/') ? 'index.html' : path)
  return file.startsWith(join(uiDir, sep)) ? file : undefined
}

export async function startServer(o: Options) {
  const { db, log = NO_LOG, uiDir, version = '', devOrigin, settings, demo = false, updater } = o
  const { now = Date.now, autoStart, access = createAccess(db), record = NO_RECORD, shared } = o
  // 경고와 텔레그램은 흐른 시간만 잰다. PC 시계를 뒤로 맞춰도 멈추지 않게 따로 잰다
  const steady = o.now ?? (() => performance.now())
  const peers = new Set<Peer>()
  const logs = new Map<string, number>()
  const rush = new Map<string, { from: number; count: number }>()
  /** 접속을 여러 개 붙여도 함께 세도록 주소마다 센다. 교회 밖은 주소를 몰라 들어온 사람마다 센다 */
  function rushing(who: string, max = RUSH_MAX, ms = RUSH_MS, by = 1) {
    const at = performance.now()
    let r = rush.get(who)
    if (!r || at - r.from >= ms) rush.set(who, (r = { from: at, count: 0 }))
    return (r.count += by) > max
  }
  /** 문제 기록에 남겨도 되는지. 링크로 붙은 쪽과 아직 PIN 을 넣지 않은 쪽은 남기지 못한다 */
  function mayLog({ me, guest, phone }: Peer) {
    if (guest || !me) return false
    if (!phone) return true
    // 나갔다 다시 들어와도 이어서 세도록 주소로 센다
    const key = `${new Date().toDateString()} ${phone.ip}`
    logs.set(key, (logs.get(key) ?? 0) + 1)
    return logs.get(key)! <= PHONE_LOGS
  }
  /** 원격 지원과 교회 밖의 화면으로 가는 것은 모두 여기서 가린다 */
  const send = ({ ws, guest, phone }: Peer, msg: ServerMessage) => {
    if (phone?.ok && !OUTSIDE_GETS.has(msg.t)) return
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(guest ? guest.hide(msg) : msg))
  }
  const broadcast = (msg: ServerMessage) => {
    for (const p of peers) if (p.me) send(p, msg)
  }
  /** 저장 공간이 없어 적지 못해도, 이미 한 일을 실패로 만들지 않는다.
   *  회차의 시각과 견줄 수 있게, PC 시계가 틀려도 맞는 유튜브의 시각으로 적는다 */
  const journal = (item: NewJournal) => {
    try {
      const at = o.broadcast?.youtube.clock() ?? now()
      record.add('journal', { ...item, at })
      broadcast({ t: 'journal', item: db.addJournal({ ...item, at }) })
    } catch (e) {
      log.add('journal-fail', { error: scrub((e as Error).message) })
    }
  }

  /** 동작(Hub.run) 말고 사람이 바꾼 것의 기록. service 는 어느 회차의 일인지 */
  const addNote = (who: string, text: string, service = '', module = 'broadcast') =>
    journal({
      service,
      kind: 'note',
      module,
      who,
      how: '',
      text,
      ok: true,
    })
  const noteSetting = (me: Me, text: string) => addNote(me.name, `설정: ${text}`)
  function adminOnly(me: Me) {
    if (me.role !== 'admin') throw new Error(ADMIN_ONLY)
    if (me.local) access.touch()
  }
  function pcAdmin(me: Me, what: string) {
    adminOnly(me)
    if (!me.local) throw new Error(`${what} 방송실 PC에서만 바꿀 수 있습니다.`)
  }
  /** 연습하다가 진짜 PIN 과 문을 바꾸지 않게 */
  function doorAdmin(me: Me, what: string) {
    pcAdmin(me, what)
    if (demo) throw new Error(`연습 모드에서는 ${what} 바꿀 수 없습니다.`)
  }
  /** 링크는 이 PC 의 관리자에게만. 휴대폰은 암호화되지 않은 Wi-Fi 로 붙는다 */
  const outsideView = (me: Me) => {
    const state = outside?.state() ?? { on: false, url: '', problem: '' }
    return { ...state, url: me.local && me.role === 'admin' ? state.url : '' }
  }
  const accessView = (me: Me): AccessView => ({
    ...door.state(),
    outside: outsideView(me),
    pins: access.pins(),
    lock: access.lock(),
    devices: access.sessions().map((s) => ({
      ...{ id: s.id, name: s.name, role: s.role, ip: s.ip, at: s.at },
      online: [...peers].some((p) => p.phone?.session === s),
    })),
  })
  const accessNote = (who: string, text: string) => addNote(who, text, '', 'access')
  const manyWrong = (where: string) => () =>
    accessNote('이음길', `${where}에서 PIN을 5번 틀려 1분 동안 막았습니다`)
  /** 접속이 끝난 기기를 끊고, 설정 잠금이 바뀌었으면 방송실 PC 의 역할을 맞춘다 */
  function sweep() {
    const role = access.pcRole()
    for (const p of peers) {
      const { session } = p.phone ?? {}
      // 나가기나 시간이 끝났다는 답이 먼저 가게 한다
      if (session && !access.valid(session)) setImmediate(() => p.ws.close(ENDED, 'session ended'))
      if (!p.me?.local || p.me.role === role) continue
      p.me = { ...p.me, role }
      send(p, { t: 'me', me: p.me })
    }
  }
  function onAir() {
    if (!o.broadcast) throw new Error('방송 모듈이 없습니다.')
    return o.broadcast
  }
  async function keyJob(me: Me, job: (b: BroadcastModule) => Done | Promise<Done>) {
    adminOnly(me)
    const { text, note } = await job(onAir())
    if (note) noteSetting(me, note)
    return text
  }
  /** 유튜브 연결과 새 스트림 키는 방송실 PC 의 관리자만 바꾼다. 휴대폰은 암호화되지 않은 Wi-Fi 로 붙고(Phase 6),
   *  로그인 창도 이 PC 의 브라우저에 뜬다 */
  async function setUp(me: Me, job: (b: BroadcastModule) => Done | Promise<Done>) {
    adminOnly(me)
    if (!me.local) throw new Error('유튜브 연결과 새 키는 방송실 PC에서만 바꿀 수 있습니다.')
    return keyJob(me, job)
  }

  /** 방송을 마감하려면 로그인이 있어야 한다. 쓸 수 있는 로그인이 없으면 막지 않는다(새로 시작하는 길) */
  function keepLogin(b: BroadcastModule) {
    if (b.air.onAir() && !b.youtube.trouble())
      throw new Error('방송이 끝난 뒤에 바꿔 주세요. 지금 바꾸면 유튜브 방송을 끝낼 수 없습니다.')
  }

  function updates(me: Me) {
    adminOnly(me)
    if (!updater) throw new Error('설치한 이음길에서만 새 버전을 받을 수 있습니다.')
    return updater
  }

  let changed = false
  /** 누른 것이 있어 설정과 회차를 다시 적어야 하는지 */
  let touched = false
  const service = () => o.broadcast?.prepare.runKey() ?? ''
  const hub = new Hub({ journal, onChange: () => void (changed = true), service, record })
  for (const m of o.modules) hub.add(m)
  const telegram = createTelegram({
    settings,
    log,
    record,
    now: steady,
    url: o.telegramUrl,
    failed: (problem) => addNote('이음길', `텔레그램: ${problem}`, service(), 'automation'),
  })
  /** 늦게 닿아도 언제 일인지 알게 시각을 적는다 */
  const tell = (text: string, lost?: () => void) => {
    const at = new Date(now()).toLocaleTimeString('sv', { timeZone: 'Asia/Seoul' })
    return telegram.send(`[이음길 ${at.slice(0, 5)}] ${text}`, lost)
  }
  const notify = createNotify({ hub, journal, service, now: steady, send: tell })
  const automation =
    o.broadcast &&
    createAutomation({
      hub,
      db,
      broadcast: o.broadcast,
      log,
      journal,
      tell: (t) => tell(`🟡 ${t}`),
    })
  if (automation) hub.add(automation.module)
  /** 회차의 시각은 유튜브의 것이고 다른 프로그램은 PC 시계로 적으므로 맞춰 묻는다. 답이 없는 프로그램은 뺀다 */
  async function gather(from: number, to: number) {
    const off = now() - o.broadcast!.youtube.clock()
    const all = o.modules.map(async ({ info, journal: ask }) => {
      const list = (await ask?.(from + off, to + off).catch(() => [])) ?? []
      const program = info.name.split(' · ').at(-1)
      const text = list.map((f) => f.text).join('\n')
      return text ? [{ module: info.id, text: `${program} 기록: ${text}` }] : []
    })
    return (await Promise.all(all)).flat()
  }
  const report =
    o.broadcast &&
    createReport({
      ...{ db, broadcast: o.broadcast, steady, gather, journal },
      send: (t) => telegram.send(t),
    })
  o.broadcast?.onMoment((what, run) => {
    if (what === 'off') report?.ended(run)
    const made = o.broadcast!.prepare.today().broadcast
    tell(
      what === 'on'
        ? `▶️ 방송이 나가기 시작했습니다.${made ? ` ${made.title}\n${made.url}` : ''}`
        : '⏹️ 방송을 마쳤습니다.',
    )
  })
  function timetable() {
    if (!automation) throw new Error('방송 모듈이 없습니다.')
    return automation
  }
  function reports() {
    if (!report) throw new Error('방송 모듈이 없습니다.')
    return report
  }
  const backups =
    o.broadcast &&
    automation &&
    report &&
    createBackup({ settings, broadcast: o.broadcast, automation, report })
  /** 파일에는 OBS 주소와 실행할 파일이 들어 있어 방송실 PC 에서만 */
  function backup(me: Me) {
    pcAdmin(me, '설정 백업은')
    if (demo) throw new Error('연습 모드를 끝낸 뒤에 해 주세요.')
    if (!backups) throw new Error('방송 모듈이 없습니다.')
    return backups
  }
  const telegramView = () => ({ ...telegram.view(), summary: report?.sends() ?? false })
  /** 하나가 잘못돼도 다른 것은 계속 돈다 */
  function tick() {
    const jobs = [
      ...[() => automation?.tick(), notify.tick, () => report?.tick()],
      ...[() => void telegram.pump(), sweep, keepRest],
    ]
    for (const job of jobs)
      try {
        job()
      } catch (e) {
        log.add('tick-fail', { error: scrub((e as Error).message) })
      }
  }
  const deaf = updater?.onChange(() => void (changed = true))

  /** 이 창구에 적힌 것이 없으면 그 프로그램은 아직 상세 기록이 없는 버전이다 */
  function recording(): RecordState[] {
    const { on, error } = record.state()
    const mine = !on ? '꺼짐' : error ? '쓰지 못함' : '기록 중'
    const others = o.modules
      .filter((m) => m.journal)
      .map(({ info, status }) => {
        const { level, metrics } = status()
        const said = metrics.find((m) => m.id === 'record')?.value
        const value = said ?? (level === 'off' ? '꺼져 있음' : '새 버전부터 적음')
        return { id: info.id, name: info.name.split(' · ').at(-1)!, value }
      })
    const all = [{ id: 'ieumgil', name: '이음길', value: mine }, ...others]
    return all.map((r) => ({ ...r, ok: r.value === '기록 중' }))
  }

  // ── 상세 기록 ── 무엇을 적는지는 docs/RECORD.md
  const keep = keeper(record)
  /** 바뀔 때마다, 1초에 10번까지 */
  function keepBoard(b: Board) {
    keep('board', boardValues(b))
    record.set({ ...o.broadcast?.detail() })
  }
  /** 바뀌었다고 알려 주지 않는 것을 1초마다 */
  function keepRest() {
    const b = o.broadcast
    const { url, ...away } = outside?.state() ?? { on: false, url: '', problem: '' }
    record.set({
      app: {
        ...{ version, demo, newVersion: updater?.state()?.version ?? '' },
        ...{ waiting: automation?.waiting() ?? false, prompts: automation?.prompts().length ?? 0 },
      },
      access: {
        ...{ ...door.state(), pins: access.pins(), lock: access.lock(), pcRole: access.pcRole() },
        devices: access
          .sessions()
          .map(({ id, name, role, ip, at }) => ({ id, name, role, ip, at })),
        // 링크에는 열쇠가 있어 열렸는지만 적는다
        outside: { ...away, open: !!url },
      },
      screens: [...peers].flatMap(({ me, phone }) => (me ? { ...me, ip: phone?.ip } : [])),
      // 보기 역할에게는 링크를 주지 않는다
      support: support.state({ name: '', role: 'viewer', local: false }),
      ...{ notify: notify.detail(), telegram: telegramView(), update: updater?.state() ?? null },
      ...(b && {
        ...{ 'youtube/state': b.youtube.detail(), today: b.prepare.today() },
        ...{ checks: b.air.checks(), shots: b.shots.list(), cutout: b.cutout.view() },
        timetable: automation?.view(b.prepare.current().service),
      }),
    })
  }
  /** 사람이 바꿀 때만 달라지는 것. 켤 때와, 누른 것이 있을 때. 읽는 데 몇 ms 걸려 부를 때마다 하지 않는다 */
  function keepSettings() {
    const services = o.broadcast?.prepare.services()
    record.set({
      settings: { ...settings.view(), autoStart: autoStart?.get(), summary: report?.sends() },
      services,
      timetables:
        services && Object.fromEntries(services.map((s) => [s.id, automation?.table(s.id)])),
      runs: o.broadcast?.prepare.all(),
    })
  }
  /** 기록을 못 남긴다고 다른 일이 멈추면 안 된다 */
  function safely(job: () => void) {
    try {
      job()
    } catch (e) {
      log.add('record-fail', { error: scrub((e as Error).message) })
    }
  }

  const board = (): Board => {
    const modules = hub.views()
    const newVersion = updater?.state()?.version ?? ''
    return {
      at: Date.now(),
      version,
      demo,
      newVersion,
      overall: overall(modules),
      modules,
      alerts: notify.alerts(),
      prompts: automation?.prompts() ?? [],
      record: recording(),
    }
  }

  /** socket: 이 화면이 붙을 WebSocket 주소. 옛 Safari 는 'self' 에 넣어 주지 않는다.
   *  away: 교회 밖의 문. 큰 글꼴은 보내지 않고(휴대폰의 글꼴로 보인다) 한도까지만 내준다 */
  const files = async (req: IncomingMessage, res: ServerResponse, socket = '', away = false) => {
    try {
      const file = uiFile(uiDir, req.url!)
      if (!file) throw new Error('화면 폴더 밖')
      if (away && extname(file) === '.woff2') throw new Error('교회 밖에는 보내지 않는 파일')
      const body = await readFile(file)
      // HEAD 는 보내는 것이 없고, 문이 살아 있는지 스스로 볼 때 쓴다(outside.ts)
      if (
        away &&
        req.method !== 'HEAD' &&
        rushing('교회 밖 파일', FILES_MAX, FILES_MS, body.length)
      )
        throw new Error('너무 많이 받음')
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-security-policy':
          `default-src 'self'; connect-src 'self' ${socket}; ` +
          "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'",
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  }
  const http = createServer((req, res) => void files(req, res))
  const names = () => o.broadcast?.names() ?? []
  /** 개발자가 문제를 찾을 때 보는 것. 내보내기 전에 이름을 가린다 */
  const facts = (journalLines: number, logLines: number) => ({
    ...board(),
    at: new Date().toLocaleString('sv'),
    checks: o.broadcast?.air.checks(),
    today: o.broadcast?.prepare.today(),
    scenes: o.broadcast?.choices()?.scenes.map((s) => s.name) ?? null,
    journal: db.journal(journalLines),
    log: log.read().slice(-logLines).map(parsed),
  })
  const support = createSupport({
    openTunnel: o.openTunnel,
    hub,
    log,
    page: (req, res) => void files(req, res),
    join(ws, guest) {
      serve({ ws, guest })
    },
    watching: () => [...peers].filter((p) => p.guest && p.me).length,
    names,
    report: () => ({ app: 'ieumgil-support', ...facts(REPORT_JOURNAL, REPORT_LOG) }),
    note: (who, text) => void addNote(who, text, service(), 'support'),
    tell: tellSupport,
  })
  function tellSupport() {
    for (const p of peers) if (p.me) send(p, { t: 'support', support: support.state(p.me) })
  }
  /** PIN 을 넣어야 하는 화면이 붙었다 */
  function arrive(ws: WebSocket, phone: { ip: string; ok?: (key: unknown) => boolean }) {
    // 넘치면 같은 주소의 오래된 것부터 끊는다. 한 기기가 새로 열기를 되풀이해도 PIN 을 적던 다른 기기가 밀려나지 않게
    const mine = (p: Peer) => Number(p.phone?.ip === phone.ip)
    // 두 문의 자리는 따로 센다. 밖에서 자리를 채워 교회 안의 휴대폰을 밀어내지 못하게
    const waiting = [...peers]
      .filter((p) => p.phone && !p.me && !p.phone.ok === !phone.ok)
      .toSorted((a, b) => mine(b) - mine(a))
    for (const p of waiting.slice(0, 1 - WAITING_MAX)) p.ws.terminate()
    const peer: Peer = { ws, phone }
    serve(peer)
    send(peer, { t: 'login' })
  }
  const door = createDoor({
    ...(o.phone ?? { host: '127.0.0.1', port: 0 }),
    page: (req, res, socket) => void files(req, res, socket),
    join: (ws, ip) => arrive(ws, { ip }),
  })
  // 연습은 밖에서 볼 것이 아니다. 끝나면 서버를 새로 열 때 저절로 다시 열린다
  const outside =
    o.openTunnel && !demo
      ? createOutside({
          ...{ openTunnel: o.openTunnel, log, waits: o.outsideWaits },
          page: (req, res, socket) => void files(req, res, socket, true),
          join: (ws, ok) => arrive(ws, { ip: OUTSIDE, ok }),
          opened(link) {
            // 링크는 기록에 남기지 않는다
            const sent = tell(
              `🔗 교회 밖에서 보는 새 주소입니다. 앞의 주소는 더 쓸 수 없습니다. 이름과 「보기」 PIN을 넣어 주세요.\n${link}`,
            )
            const how = sent ? '새 주소를 텔레그램으로 보냈습니다' : '새 주소는 설정에 있습니다'
            accessNote('이음길', `교회 밖에서 보는 문을 열었습니다(${how})`)
          },
        })
      : undefined
  http.listen(o.port, '127.0.0.1')
  await once(http, 'listening')
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`

  // 다른 웹사이트가 이 PC 의 서버에 몰래 붙지 못하게 출처를 확인한다. 출처를 적지 않은 것도 받지 않는다
  const wss = new WebSocketServer({
    server: http,
    maxPayload: 1 << 20,
    verifyClient: ({ origin }: { origin?: string }) =>
      !!origin && (origin === url || origin === devOrigin),
  })
  wss.on('error', (e) => log.add('server-fail', { error: scrub(e.message) }))

  /** 화면이 보내지 않은 값은 JSON 을 거치며 null 이 된다 */
  const serviceId = (id: unknown) => String(id || onAir().prepare.current().service)
  const seenText = (x: unknown) => (typeof x === 'string' ? x : x === true)
  /** 화면이 부를 수 있는 기능. 인자는 밖에서 온 값이므로 그대로 믿지 않는다 */
  const api: {
    [K in keyof Api]: (
      me: Me,
      ...args: Parameters<Api[K]>
    ) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>>
  } = {
    run: (me, module, action, params, confirmed) =>
      hub.run(
        String(module),
        String(action),
        cleanParams(params),
        { name: me.name, role: me.role, how: 'button' },
        seenText(confirmed),
      ),
    press(me, button, params, confirmed) {
      if (!isButton(button)) throw new Error('모르는 버튼입니다.')
      const by = { name: me.name, role: me.role, how: 'button' } as const
      return timetable().press(button, cleanParams(params), by, seenText(confirmed))
    },
    automation: (_me, id) => timetable().view(serviceId(id)),
    saveAutomation(me, input, id) {
      adminOnly(me)
      const which = serviceId(id)
      const names = timetable().save(input, which)
      const { name } = onAir().prepare.serviceOf({ service: which })
      if (names.length) noteSetting(me, `「${name}」 시간표 ${names.join(', ')}을(를) 바꿨습니다`)
      return timetable().view(which)
    },
    answerPrompt(me, id, what, params, confirmed) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      return timetable().answer(me, id, what, cleanParams(params), seenText(confirmed))
    },
    hushAlert(me, module, id) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      const text = notify.hush(String(module), String(id))
      if (text === undefined) return
      changed = true
      addNote(
        me.name,
        `[괜찮음]을 눌러 30분 동안 띄우지 않습니다: ${text}`,
        service(),
        String(module),
      )
    },
    telegram: telegramView,
    saveTelegram(me, token, chat) {
      pcAdmin(me, '텔레그램은')
      if (demo) throw new Error('연습 모드에서는 텔레그램을 바꿀 수 없습니다.')
      telegram.save(token, chat)
      noteSetting(me, telegram.view().set ? '텔레그램을 넣었습니다' : '텔레그램을 지웠습니다')
      return telegramView()
    },
    setSummary(me, on) {
      pcAdmin(me, '텔레그램은')
      if (demo) throw new Error('연습 모드에서는 텔레그램을 바꿀 수 없습니다.')
      reports().setSends(on === true)
      const what = on === true ? '보내기로 했습니다' : '보내지 않기로 했습니다'
      noteSetting(me, `예배 요약을 텔레그램으로 ${what}`)
      return telegramView()
    },
    async testTelegram(me) {
      pcAdmin(me, '텔레그램은')
      await telegram.test('[이음길] 시험 메시지입니다. 이 글이 보이면 알림을 받을 수 있습니다.')
      return '시험 메시지를 보냈습니다. 텔레그램을 확인해 주세요.'
    },
    autoStart: () => autoStart?.get() ?? null,
    setAutoStart(me, on) {
      pcAdmin(me, '함께 켜기는')
      if (!autoStart) throw new Error('설치한 이음길에서만 쓸 수 있습니다.')
      autoStart.set(on === true)
      noteSetting(me, `PC를 켤 때 이음길도 함께 켜기를 ${on === true ? '켰습니다' : '껐습니다'}`)
      return autoStart.get()
    },
    journal: (_me, limit, run) =>
      db.journal(Math.min(Math.max(Number(limit) || 50, 1), JOURNAL_MAX), String(run ?? '')),
    runs: () => report?.list() ?? [],
    report: (_me, run) => report?.view(run) ?? null,
    setTodo(me, run, id, on) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      return reports().setTodo(run, id, on === true)
    },
    async collectLogs(me, from, to) {
      adminOnly(me)
      if (!me.local) throw new Error('로그 파일은 방송실 PC에서만 모을 수 있습니다.')
      // 연습의 기록이 실제 기록인 것처럼 들어가지 않게
      if (demo) throw new Error('연습 모드를 끝낸 뒤에 해 주세요.')
      if (o.broadcast?.air.onAir())
        throw new Error('방송이 끝난 뒤에 모아 주세요. 방송 중에는 원격 지원을 써 주세요.')
      const times = [from, to].map((t) => new Date(typeof t === 'number' ? t : NaN).getTime())
      if (!(times[0] < times[1])) throw new Error('시작과 끝 시각을 다시 골라 주세요.')
      if (!o.collect) throw new Error('이 이음길에서는 로그 파일을 모을 수 없습니다.')
      return o.collect(times[0], times[1], mask(facts(EXPORT_LINES, EXPORT_LINES)))
    },
    async setRecord(me, on) {
      adminOnly(me)
      // 연습하다가 진짜 소리지기와 빛길의 기록까지 끄지 않게
      if (demo) throw new Error('연습 모드를 끝낸 뒤에 해 주세요.')
      const next = on === true
      try {
        if (!shared) throw new Error('함께 쓰는 폴더가 없음')
        await writeSwitch(shared, next, me.name)
      } catch (e) {
        log.add('record-switch-fail', { error: scrub((e as Error).message) })
        throw new Error('로그 수집을 바꾸지 못했습니다. 잠시 뒤 다시 눌러 주세요.')
      }
      const text = `로그 수집(이음길·소리지기·빛길)을 ${next ? '켰습니다' : '껐습니다'}`
      addNote(me.name, `설정: ${text}`, service(), 'record')
    },
    backup: (me) => backup(me).make(),
    restoreBackup(me, file, confirmed) {
      const done = backup(me).restore(file, seenText(confirmed))
      if (done.ok && !done.already) noteSetting(me, '백업 파일대로 되돌렸습니다')
      return done
    },
    logError: (me, text) => log.add('ui-error', { who: me.name, error: scrub(text) }),
    settings: () => settings.view(),
    saveObs(me, input) {
      const raw = (input && typeof input === 'object' ? input : {}) as Partial<ObsInput>
      adminOnly(me)
      // 휴대폰은 암호화되지 않은 Wi-Fi 로 붙으므로(Phase 6) 비밀값, 실행할 프로그램, 그리고 저장된 비밀번호를
      // 보낼 곳(주소)은 이 PC 에서만 바꾼다. 주소를 바꿀 수 있으면 비밀번호를 아무 곳에나 보내게 만들 수 있다
      const was = settings.obs()
      if (!me.local && (raw.password !== undefined || raw.exe !== was.exe || raw.url !== was.url))
        throw new Error('OBS 주소·비밀번호·위치는 방송실 PC에서만 바꿀 수 있습니다.')
      // 연습하다가 진짜 OBS 에 붙지 않게
      if (demo && (raw.password !== undefined || raw.exe !== was.exe || raw.url !== was.url))
        throw new Error('연습 모드에서는 OBS 주소·비밀번호·위치를 바꿀 수 없습니다.')
      const names = settings.saveObs(raw)
      if (names.length) noteSetting(me, `OBS ${names.join(', ')}을(를) 바꿨습니다`)
      return settings.view()
    },
    saveSubtitle(me, input) {
      adminOnly(me)
      // 연습하다가 진짜 자막 PC 에 붙지 않게
      if (demo) throw new Error('연습 모드에서는 자막 주소를 바꿀 수 없습니다.')
      const names = settings.saveSubtitle(input)
      if (names.length) noteSetting(me, `자막 ${names.join(', ')}을(를) 바꿨습니다`)
      return settings.view()
    },
    showProgram(me, id, raw, shown) {
      if (!me.local) throw new Error('방송실 PC의 이음길 창에서만 열 수 있습니다.')
      const { x, y, width, height } = (raw ?? {}) as Partial<Box>
      const sides = [x, y, width, height].map((n) => Math.round(Number(n)))
      const right = !!raw && sides.every((n) => n >= 0 && n < 20_000)
      const box = right ? { x: sides[0], y: sides[1], width: sides[2], height: sides[3] } : null
      const ui = o.modules.find((m) => m.info.id === String(id))?.info.ui ?? ''
      o.showProgram?.(String(id), ui, box, shown === true, demo)
    },
    async phoneScreen(me, id) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      // 연습하다가 진짜 믹서와 조명을 만지지 않게
      if (demo) return { url: '', note: '연습 모드에서는 실제 프로그램의 화면을 열지 않습니다.' }
      const found = o.modules.find((m) => m.info.id === String(id))
      return (await found?.phone?.()) ?? { url: '', note: '휴대폰에서 열 화면이 없습니다.' }
    },
    obsChoices: () => o.broadcast?.choices() ?? null,
    preview: (me, id) =>
      me.support?.names === false
        ? null
        : (o.modules.find((m) => m.info.id === String(id))?.preview?.() ?? null),
    youtube: () => onAir().youtube.view(),
    streamKey: () => onAir().streamKey.view(),
    saveGoogleKey: (me, file) =>
      setUp(me, (b) => {
        keepLogin(b)
        return b.youtube.saveKey(file)
      }),
    youtubeLogin: (me) => setUp(me, (b) => b.youtube.login()),
    youtubeCancel: (me) => setUp(me, (b) => b.youtube.cancel()),
    youtubeConfirm: (me, id) => setUp(me, (b) => b.youtube.confirm(id)),
    youtubeDisconnect: (me) =>
      setUp(me, (b) => {
        keepLogin(b)
        return b.youtube.disconnect()
      }),
    makeStreamKey: (me, again) => setUp(me, (b) => b.streamKey.make(again === true)),
    putStreamKey: (me) => keyJob(me, (b) => b.streamKey.put()),
    restoreStreamKey: (me) => keyJob(me, (b) => b.streamKey.restore()),
    services(me) {
      adminOnly(me)
      return onAir().prepare.services()
    },
    saveService(me, input) {
      adminOnly(me)
      const { prepare } = onAir()
      const names = prepare.saveService(input)
      const saved = prepare.serviceOf({ service: input.id })
      if (names.length)
        noteSetting(me, `예배 종류 「${saved.name}」의 ${names.join(', ')}을(를) 바꿨습니다`)
      return saved
    },
    addService(me, input, from) {
      adminOnly(me)
      const table = timetable()
      const made = onAir().prepare.addService(input, (s) => table.copyFor(serviceId(from), s))
      noteSetting(me, `예배 종류 「${made.name}」을(를) 더했습니다`)
      return made
    },
    serviceTodos(me, id) {
      adminOnly(me)
      return timetable().todos(serviceId(id))
    },
    removeService(me, id) {
      adminOnly(me)
      noteSetting(me, `예배 종류 「${onAir().prepare.removeService(id)}」을(를) 지웠습니다`)
    },
    pickService(me, id) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      const text = onAir().prepare.pick(id)
      addNote(me.name, `예배 고르기: ${text}`)
      return text
    },
    lastBroadcast(me) {
      adminOnly(me)
      return onAir().prepare.lastBroadcast()
    },
    today: () => onAir().prepare.today(),
    checks: () => onAir().air.checks(),
    recheck(me) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      return onAir().air.recheck()
    },
    setDemo(me, on) {
      if (me.role !== 'admin' && !(me.local && me.role === 'volunteer'))
        throw new Error('휴대폰에서는 관리자만 연습 모드를 켜고 끌 수 있습니다.')
      if (!o.setDemo) throw new Error('연습 모드가 없습니다.')
      return o.setDemo(on === true)
    },
    update: () => updater?.state() ?? null,
    checkUpdate: (me) => updates(me).check(),
    downloadUpdate: (me) => updates(me).download(),
    shots: () => onAir().shots.list(),
    shotImage: (_me, id, small) =>
      small === true ? onAir().shots.small(id) : onAir().shots.big(id),
    cutState: () => onAir().cutout.view(),
    loadCutter(me, model) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      return onAir().cutout.load(model)
    },
    cutOut(me, shot, box, model) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      return onAir().cutPerson(shot, box, model)
    },
    lastPerson: () => onAir().lastPerson(),
    thumbnail: (me) => (me.support?.names === false ? null : onAir().prepare.picture()),
    setThumbnail(me, image, shot) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      const { prepare } = onAir()
      const { uploaded } = prepare.today()
      const done = image === '' ? '뺐습니다' : '넣었습니다'
      addNote(me.name, `썸네일 그림을 ${done}`, prepare.putPicture(image))
      // 화면이 보내지 않은 값은 JSON 을 거치며 null 이 된다
      if (shot !== undefined && shot !== null) onAir().useShot(shot)
      return image === '' && uploaded
        ? '이음길에서만 뺐습니다. 유튜브에 올린 그림은 그대로이니, 바꾸려면 새 그림을 넣어 올려 주세요.'
        : `썸네일 그림을 ${done}.`
    },
    access(me) {
      // 설정 화면이 되풀이해 읽으므로, 잠기는 때를 미루지 않게 역할만 본다
      if (me.role === 'admin') return accessView(me)
      if (!me.local) throw new Error(ADMIN_ONLY)
      // 설정을 잠가 둔 방송실 PC 에서도 봉사자가 휴대폰을 붙일 수 있게 주소만 보인다
      const rest = { pins: [], lock: access.lock(), devices: [] }
      return { ...door.state(), ...rest, outside: outsideView(me) }
    },
    async savePin(me, role, pin) {
      doorAdmin(me, 'PIN은')
      await access.savePin(role, pin)
      sweep()
      accessNote(me.name, `설정: ${ROLES[role]} PIN을 ${pin ? '정했습니다' : '지웠습니다'}`)
      return accessView(me)
    },
    async setDoor(me, on) {
      doorAdmin(me, '휴대폰 접속은')
      if (!o.phone) throw new Error('여기서는 휴대폰 접속을 쓸 수 없습니다.')
      if (on === true && !access.pins().length) throw new Error('먼저 역할의 PIN을 정해 주세요.')
      await door.turn(on === true)
      access.setDoor(on === true)
      accessNote(me.name, `설정: 휴대폰 접속을 ${on === true ? '켰습니다' : '껐습니다'}`)
      return accessView(me)
    },
    setOutside(me, on) {
      doorAdmin(me, '교회 밖에서 보기는')
      if (!outside) throw new Error('여기서는 교회 밖에서 보기를 쓸 수 없습니다.')
      access.setOutside(on === true)
      outside.turn(on === true)
      accessNote(me.name, `설정: 교회 밖에서 보기를 ${on === true ? '켰습니다' : '껐습니다'}`)
      return accessView(me)
    },
    outside(): OutsideView {
      const b = onAir()
      const run = b.prepare.today()
      const { headline, metrics } = b.status()
      // reason 에는 다른 프로그램의 이름과 상태 글이 들어간다
      const { level, title } = overall(hub.views())
      return {
        ...{ at: Date.now(), overall: { level, title } },
        alerts: notify
          .alerts()
          .map(({ name, level, text, at }) => ({ level, text: `${name}: ${text}`, at })),
        ...{ headline, metrics: metrics.filter((m) => m.main && OUTSIDE_METRICS.has(m.id)) },
        ...{ service: run.service, day: run.day, start: run.start },
        ...{ title: run.broadcast?.title ?? '', privacy: privacyName(privacyOf(run)) },
        picture: b.onScreen(),
      }
    },
    setLock(me, on) {
      doorAdmin(me, '설정 잠금은')
      access.setLock(on === true)
      sweep()
      accessNote(me.name, `설정: 설정 잠금을 ${on === true ? '켰습니다' : '껐습니다'}`)
      return accessView(me)
    },
    async unlock(me, pin) {
      if (!me.local) throw new Error('설정 잠금은 방송실 PC에서만 풀 수 있습니다.')
      await access.unlock(pin, manyWrong(PC_NAME))
      sweep()
    },
    lockNow(me) {
      if (!me.local) throw new Error('설정은 방송실 PC에서만 잠글 수 있습니다.')
      access.lockNow()
      sweep()
    },
    kick(me, id) {
      adminOnly(me)
      const found = access.sessions().find((s) => s.id === Number(id))
      if (!found) return
      access.kick(found.id)
      sweep()
      // 「」 안의 글은 원격 지원으로 나갈 때 가려진다
      accessNote(me.name, `「${found.name}」의 접속을 끊었습니다`)
    },
    login() {
      throw new Error('이미 들어와 있습니다.')
    },
    resume: () => true,
    // 휴대폰은 answer 에서 내보낸다. 방송실 PC 는 나갈 것이 없다
    logout: () => {},
    startSupport(me, problem, names) {
      if (me.role !== 'admin' && !(me.local && me.role === 'volunteer'))
        throw new Error('휴대폰에서는 관리자만 원격 지원을 요청할 수 있습니다.')
      return support.start(String(problem ?? ''), names === true, me.name)
    },
    stopSupport(me) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      support.stop('현장에서 끝냄', false, me.name)
    },
    answerSupport(me, id, yes, confirmed) {
      if (me.role === 'viewer') throw new Error(VIEW_ONLY)
      return support.answer(me, id, yes === true, seenText(confirmed))
    },
    enter: () => true,
    say(me, text) {
      if (!me.support) throw new Error('원격 지원 쪽에서만 쓰는 기능입니다.')
      support.say(text)
    },
    suggest(me, module, action, params, reason) {
      if (!me.support) throw new Error('원격 지원 쪽에서만 쓰는 기능입니다.')
      support.suggest(String(module), String(action), cleanParams(params), reason)
    },
  }

  /** 누구인지 정해졌으니 화면에 필요한 것을 모두 보낸다 */
  function welcome(peer: Peer, me: Me) {
    peer.me = me
    send(peer, { t: 'me', me })
    send(peer, { t: 'board', board: board() })
    if (me.support) tellSupport()
    else send(peer, { t: 'support', support: support.state(me) })
  }
  /** 휴대폰이 들어오는 길. PIN 이나 전에 받은 열쇠로만 들어온다 */
  async function enter(peer: Peer, phone: NonNullable<Peer['phone']>, msg: ClientMessage) {
    const accept = (s: Session) => {
      phone.session = s
      const me = { name: s.name, role: s.role, local: false }
      welcome(peer, phone.ok ? { ...me, outside: true } : me)
    }
    // 링크를 모르는 사람이 PIN 을 맞혀 보거나 틀린 횟수를 채우지 못하게 열쇠부터 본다
    const asked = msg.name === 'login' || msg.name === 'resume'
    if (phone.ok && asked && !phone.ok(msg.args[msg.name === 'login' ? 2 : 1]))
      throw new Error('링크가 맞지 않습니다. 마지막으로 받은 링크를 통째로 열어 주세요.')
    if (msg.name === 'resume') {
      const found = access.resume(msg.args[0], phone.ip)
      if (found) accept(found)
      return !!found
    }
    if (msg.name !== 'login') throw new Error('먼저 PIN을 넣어 주세요.')
    const { ip } = phone
    // 들어온 것만 센다. PIN 을 모르는 사람이 이 한도를 채워 남을 막지 못하게(틀린 것은 access 가 막는다)
    const entered = (by: number) => rushing('교회 밖 로그인', LOGINS_MAX - 1, LOGINS_MS, by)
    if (phone.ok && entered(0))
      throw new Error('들어오는 사람이 많습니다. 1분 뒤에 다시 해 주세요.')
    const [name, pin] = msg.args
    const { token, session } = await access.login(
      ...([ip, name, pin, manyWrong(phone.ok ? OUTSIDE : `휴대폰(${ip})`)] as const),
    )
    // PIN 을 확인하는 사이에 문을 끄거나 화면이 끊겼으면 들어온 것이 아니다
    if (peer.ws.readyState !== peer.ws.OPEN) return access.kick(session.id)
    accept(session)
    if (phone.ok) {
      entered(1)
      // 화면을 닫은 접속부터 끝낸다. 보고 있는 사람은 SCREENS_MAX 보다 많지 않다
      const away = access.sessions().filter((s) => s.ip === OUTSIDE)
      const left = away.find((s) => ![...peers].some((p) => p.phone?.session === s))
      if (away.length > OUTSIDE_MAX && left) access.kick(left.id)
    }
    const where = phone.ok ? '교회 밖에서' : '휴대폰으로'
    accessNote(session.name, `${where} 들어왔습니다(${ROLES[session.role]})`)
    return token
  }
  /** 화면이 부른 기능 하나 */
  function answer(peer: Peer, msg: ClientMessage): unknown {
    if (peer.me?.local) sweep()
    const { me, guest, phone } = peer
    if (typeof msg.name !== 'string' || !Array.isArray(msg.args) || !Object.hasOwn(api, msg.name))
      throw new Error('모르는 요청입니다.')
    if (guest && !me) {
      if (msg.name !== 'enter') throw new Error('원격 지원 링크로만 들어올 수 있습니다.')
      if (!guest.ok(msg.args[0])) return false
      welcome(peer, guest.me)
      return true
    }
    if (phone && !me) return enter(peer, phone, msg)
    if (phone?.session && !access.valid(phone.session)) {
      sweep()
      throw new Error('접속 시간이 끝났습니다. PIN을 다시 넣어 주세요.')
    }
    if (phone?.session && msg.name === 'logout') {
      access.kick(phone.session.id)
      return sweep()
    }
    if (phone?.ok && !OUTSIDE_CAN.has(msg.name))
      throw new Error('교회 밖에서는 보기만 할 수 있습니다.')
    guest?.check()
    if (guest && !SUPPORT_CAN.has(msg.name))
      throw new Error('원격 지원에서는 보기와 제안만 할 수 있습니다.')
    if (msg.name === 'logError' && !mayLog(peer)) return
    if (!guest && me!.role === 'viewer' && !phone?.ok && !VIEWER_CAN.has(msg.name))
      throw new Error(VIEW_ONLY)
    return (api[msg.name] as (me: Me, ...args: unknown[]) => unknown)(me!, ...msg.args)
  }
  function serve(peer: Peer) {
    const { ws } = peer
    peers.add(peer)
    const late = peer.guest && setTimeout(() => peer.me ?? ws.terminate(), ENTER_MS)
    ws.on('close', () => {
      clearTimeout(late)
      peers.delete(peer)
      if (peer.guest) tellSupport()
    })
    ws.on('error', () => {})
    ws.on('message', async (raw) => {
      const { me, phone } = peer
      if (phone && !me) {
        peer.asked = (peer.asked ?? 0) + 1
        if ((raw as Buffer).length > LOGIN_BYTES || peer.asked > ASKED_MAX) return ws.terminate()
      }
      if (phone && me?.role === 'viewer') {
        const who = phone.ok ? `${OUTSIDE} ${phone.session!.id}` : phone.ip
        // 교회 밖의 화면이 답을 읽지 않은 채 부르기만 하면 보낼 그림이 메모리에 쌓인다
        if (rushing(who) || (phone.ok && ws.bufferedAmount > 4 * BACKLOG)) return ws.terminate()
      }
      let msg: ClientMessage
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      if (typeof msg?.id !== 'number') return
      const began = performance.now()
      const note = (value?: unknown, error?: string) =>
        safely(() => {
          const call = callOf(String(msg.name), Array.isArray(msg.args) ? msg.args : [], value)
          // PIN 이나 열쇠를 내기 전에 부를 수 있는 것은 들어오는 것뿐이다
          const who = me ?? peer.me
          if (!call || !(who ?? ['login', 'resume', 'enter'].includes(call.name))) return
          // 링크나 주소만 아는 쪽이 마구 불러 기록을 채우지 못하게, 안 받아들인 것은 한도까지만
          const refused = !who || error !== undefined
          const from = phone?.ip ?? '원격 지원'
          if (refused && (phone || peer.guest) && rushing(`거절 ${from}`, REFUSED_MAX)) return
          const ms = Math.round(performance.now() - began)
          const by = { ...who, ip: phone?.ip }
          record.add('call', { by, ...call, ms, ...(error && { error: scrub(error) }) })
          touched ||= !refused
        })
      try {
        const value = await answer(peer, msg)
        note(value)
        send(peer, { t: 'reply', id: msg.id, value })
      } catch (e) {
        const error = (e as Error).message
        note(undefined, error)
        if (mayLog(peer))
          log.add('error', { name: String(msg.name).slice(0, 40), error: scrub(error) })
        send(peer, { t: 'reply', id: msg.id, error })
      }
    })
  }
  wss.on('connection', (ws) => {
    const peer: Peer = { ws }
    serve(peer)
    welcome(peer, { name: PC_NAME, role: access.pcRole(), local: true })
  })

  const flush = setInterval(() => {
    support.expire()
    let msg: ServerMessage | undefined
    if (changed) {
      for (const p of peers) p.old = true
      const made = board()
      msg = { t: 'board', board: made }
      safely(() => keepBoard(made))
    }
    changed = false
    if (touched) safely(keepSettings)
    if (touched) safely(keepRest)
    touched = false
    const at = performance.now()
    for (const p of peers) {
      const since = at - (p.sentAt ?? 0)
      const wait = p.phone && (since < PHONE_MS || p.ws.bufferedAmount > BACKLOG)
      if (!p.me || wait || !(p.old || (p.phone && since > BEAT_MS))) continue
      p.old = false
      p.sentAt = at
      msg ??= { t: 'board', board: board() }
      send(p, msg)
    }
  }, FLUSH_MS)
  const ticking = setInterval(tick, TICK_MS)
  safely(keepSettings)
  safely(keepRest)
  // 못 열면 설정의 「휴대폰·태블릿」 칸에 이유가 보인다. 이음길은 그대로 쓴다
  if (o.phone && access.door())
    void door.turn(true).catch((e: Error) => log.add('door-fail', { error: scrub(e.message) }))

  if (access.outside()) outside?.turn(true)

  return {
    url,
    hub,
    /** 시험용: 휴대폰처럼 다른 사람으로 불러 볼 때 */
    api,
    /** 시험용: 시계를 돌린 뒤에 1초마다 하는 일을 바로 한다 */
    tick,
    /** 곧 시간표가 할 일이 있어 PC 가 잠들면 안 되는지 */
    waiting: () => automation?.waiting() ?? false,
    /** 사람이 봐야 할 물음(하는 중인 것까지)과 위험의 수. 이음길 창이 가려져 있으면 작은 창을 띄운다 */
    popups: () =>
      (automation?.prompts().length ?? 0) + notify.alerts().filter((a) => a.level === 'bad').length,
    close() {
      clearInterval(flush)
      clearInterval(ticking)
      deaf?.()
      support.stop('이음길을 끄거나 연습 모드를 바꿈', true)
      for (const m of o.modules) o.showProgram?.(m.info.id, '', null, false, demo)
      door.close()
      outside?.close()
      hub.close()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      http.close()
      http.closeAllConnections()
    },
  }
}
