// 실제 서버와 연습 서버를 바꿔 끼운다. 연습은 빈 메모리 DB 와 이 프로그램 안의 가상 OBS·가상 유튜브로 돌아,
// 연습에서 한 일이 실제 기록에 섞이거나 실제 OBS·유튜브로 나가지 않는다.
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { findRef, type ButtonId } from '../../../packages/shared/api.ts'
import { joinFakes } from '../../../tools/fake-join.ts'
import { startFakeObs } from '../../../tools/fake-obs/obs.ts'
import GOOGLE_KEY from '../../../tools/fake-youtube/fake-client.json'
import { startFakeProPresenter } from '../../../tools/fake-propresenter/propresenter.ts'
import { startFakeProgram } from '../../../tools/fake-program/program.ts'
import { startFakeYoutube } from '../../../tools/fake-youtube/youtube.ts'
import { RULES } from './automation/automation.ts'
import { openDb, type Db } from './db/db.ts'
import { scoped } from './detail.ts'
import { NO_LOG, type Log } from './log.ts'
import { createBroadcast } from './modules/broadcast/broadcast.ts'
import { kst } from './modules/broadcast/runs.ts'
import { fakeGoogle } from './modules/broadcast/youtube.ts'
import { BITGIL, createLinked, SORIJIGI } from './modules/linked.ts'
import { createPc } from './modules/pc.ts'
import type { readPrograms } from './modules/programs.ts'
import { fakeSegment, type Images, type Segment } from './modules/broadcast/cutout.ts'
import { createSubtitle } from './modules/subtitle.ts'
import { NO_RECORD, type Recorder } from './record.ts'
import { createAccess } from './server/access.ts'
import { startServer, type Options } from './server/server.ts'
import { OBS_DEFAULT, openSettings, type Settings } from './settings.ts'

const LISTEN_TRIES = 20
const LISTEN_WAIT_MS = 100
const MIN = 60_000
/** 바꾸겠다는 답이 화면에 닿은 뒤에 서버를 닫는다 */
const REPLY_MS = 100
const LINK_TRIES = 100
const PASSWORD = 'demo'
const DEMO_FOLDER = 'ieumgil-demo-'
const OLD_MS = 1440 * MIN

type BroadcastOptions = Parameters<typeof createBroadcast>[0]

/** 서버를 닫으면 모듈도 닫히므로 서버를 열 때마다 새로 만든다 */
function makeModules(
  folder: string,
  {
    links,
    programs,
    ...options
  }: Omit<BroadcastOptions, 'pc' | 'folder'> & { links: string; programs?: typeof readPrograms },
) {
  // 사진의 폴더는 처음 저장할 때 생기므로 그 위 폴더를 본다
  const { log, record } = options
  const pc = createPc({ folders: [folder, dirname(options.shotFolder)], record, programs })
  const subtitle = createSubtitle({ settings: options.settings, log, record })
  const broadcast = createBroadcast({
    ...options,
    folder: join(folder, 'thumbnails'),
    subtitle: subtitle.showing,
    pc: () => pc.status().alerts,
  })
  const linked = [SORIJIGI, BITGIL].map((program) =>
    createLinked({ program, folder: links, log, record }),
  )
  const modules = [broadcast, subtitle, ...linked, pc]
  return { broadcast, modules }
}

/** 연습하다가 이음길이 갑자기 꺼지면 남는 폴더를 지운다. 지금 다른 이음길이 쓰는 것일 수 있어 하루 지난 것만 */
function sweep() {
  for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith(DEMO_FOLDER)))
    try {
      const old = join(tmpdir(), name)
      if (statSync(old).mtimeMs < Date.now() - OLD_MS) rmSync(old, { recursive: true, force: true })
    } catch {
      // 지우지 못해도 연습에는 지장이 없다
    }
}

/** 바로 연습할 수 있게 갖춘 가상 장비와 모듈: 연결, 로그인, 전용 키, 30분 뒤에 시작하는 오늘 예배 */
async function makeDemo(
  log: Log,
  images: Images,
  record: Recorder,
  programs?: typeof readPrograms,
) {
  const closers: (() => unknown)[] = []
  const close = () => {
    // 하나가 안 닫혀도(그림 폴더를 백신이 잡고 있을 때) 나머지를 닫고 실제로 돌아간다
    for (const f of closers.splice(0).toReversed())
      try {
        f()
      } catch (e) {
        log.add('demo-close-fail', { error: String(e) })
      }
  }
  try {
    const obs = await startFakeObs({ password: PASSWORD })
    closers.push(() => obs.close())
    const youtube = await startFakeYoutube()
    closers.push(() => youtube.close())
    youtube.wander = true
    joinFakes(obs, youtube)
    const propresenter = await startFakeProPresenter()
    closers.push(() => propresenter.close())
    propresenter.wander = true
    const db = openDb(':memory:')
    closers.push(() => db.close())
    sweep()
    const folder = mkdtempSync(join(tmpdir(), DEMO_FOLDER))
    closers.push(() => rmSync(folder, { recursive: true, force: true }))
    // 연습하다가 진짜 소리지기의 예배 모드나 빛길의 조명을 바꾸지 않게 가짜를 잇는다
    const links = join(folder, 'links')
    for (const id of ['sorijigi', 'bitgil'] as const) {
      const fake = await startFakeProgram({ folder: links, id })
      closers.push(() => fake.kill())
    }
    // 메모리에만 있고 모두 지어낸 값이라 잠그지 않는다
    const settings = openSettings(db, { seal: (t) => t, open: (t) => t })
    settings.saveObs({ ...OBS_DEFAULT, url: obs.url, password: PASSWORD })
    settings.saveSubtitle({ host: '127.0.0.1', port: propresenter.port })
    const made = makeModules(folder, {
      db,
      settings,
      log,
      record,
      programs,
      images,
      segment: fakeSegment,
      links,
      shotFolder: join(folder, 'shots'),
      youtube: { endpoints: fakeGoogle(youtube.url), openUrl: (url) => fetch(url) },
      // [OBS 켜기]를 눌러도 이 PC 의 진짜 OBS 를 켜지 않는다
      exists: () => true,
      running: async () => false,
      launch: async () => {},
    })
    closers.push(() => {
      for (const m of made.modules) m.close()
    })
    const { broadcast } = made
    let found = broadcast.choices()
    for (let n = 0; !found && n < LINK_TRIES; n++) {
      await sleep(50)
      found = broadcast.choices()
    }
    if (!found) throw new Error('가상 OBS 와 이어지지 않습니다.')
    const pick = (list: { name: string; uuid: string }[], name: string) =>
      findRef(list, { name, uuid: '' }) ?? null
    settings.saveObs({
      ...settings.obs(),
      waitingScene: pick(found.scenes, '대기 화면'),
      mainScene: pick(found.scenes, '본 화면'),
      audioInput: pick(found.inputs, '송출 소리'),
    })
    broadcast.youtube.saveKey(JSON.stringify(GOOGLE_KEY))
    await broadcast.youtube.login()
    broadcast.youtube.confirm(broadcast.youtube.view().found!.id)
    await broadcast.streamKey.make(false)
    await broadcast.streamKey.put()
    // 밤늦게 해도 오늘 안에 들게 한다
    const now = kst(Date.now())
    const upTo = (ms: number, last: string) => {
      const t = kst(Date.now() + ms)
      return t.slice(0, 10) === now.slice(0, 10) && t.slice(11, 16) < last ? t.slice(11, 16) : last
    }
    broadcast.prepare.saveService({
      ...broadcast.prepare.service(),
      weekday: new Date(`${now.slice(0, 10)}T00:00Z`).getUTCDay(),
      start: upTo(30 * MIN, '23:50'),
      end: upTo(120 * MIN, '23:59'),
      privacy: 'public',
    })
    // 시간표도 연습 예배의 시각에 맞춘다. 물음은 방송 시작, 예배 시작, 방송 종료 셋만 뜬다
    const { start, end } = broadcast.prepare.service()
    const early = kst(Date.parse(`${now.slice(0, 10)}T${start}:00+09:00`) - 10 * MIN)
    const at: Partial<Record<ButtonId, string>> = {
      start: early.slice(0, 10) === now.slice(0, 10) ? early.slice(11, 16) : start,
      worship: start,
      end,
    }
    broadcast.prepare.saveAutomation(broadcast.prepare.service().id, {
      rules: RULES.map((r) => ({
        ...r,
        at: at[r.button] ?? r.at,
        mode: at[r.button] ? 'ask' : 'off',
      })),
    })
    return { ...made, db, settings, close }
  } catch (e) {
    close()
    throw e
  }
}

export async function startApp(
  options: Pick<
    Options,
    | 'uiDir'
    | 'port'
    | 'version'
    | 'devOrigin'
    | 'updater'
    | 'openTunnel'
    | 'telegramUrl'
    | 'autoStart'
    | 'phone'
    | 'showProgram'
    | 'record'
    | 'shared'
    | 'collect'
  > & {
    db: Db
    settings: Settings
    log?: Log
    /** 저장하는 곳. 썸네일 그림과 저장 공간 확인에 쓴다 */
    folder: string
    /** 다른 프로그램이 연결 카드를 두는 폴더 */
    links: string
    /** 설교 사진을 두는 폴더 */
    shotFolder: string
    images: Images
    segment: Segment
    youtube: BroadcastOptions['youtube']
    /** 상세 기록에 프로그램마다 CPU 와 메모리도 적는다 */
    programs?: typeof readPrograms
    /** 연습 모드로만 켠다(npm run demo) */
    demoOnly?: boolean
    /** PIN 과 문, 설정 잠금을 처음으로 되돌리고 켠다 */
    resetPin?: boolean
  },
  /** 바꾸다가 실패했을 때 */
  onFail: (e: unknown) => void = () => {},
) {
  const { db, settings, log = NO_LOG, folder, youtube, demoOnly = false, ...more } = options
  const { shotFolder, images, segment, links, resetPin, programs, ...others } = more
  const { record = NO_RECORD, ...rest } = others
  // 연습 모드로 바꿔도 들어온 휴대폰이 PIN 을 다시 넣지 않게 서버 밖에 둔다
  const access = createAccess(db)
  if (resetPin) access.reset()
  const modelFolder = join(folder, 'models')
  const demoLog: Log = { ...log, add: (kind, data) => log.add(kind, { ...data, demo: true }) }
  // 연습에서 한 것이 실제 상태와 섞이지 않게 이름을 나눈다
  const realRecord = scoped(record, '')
  const demoRecord = scoped(record, 'demo/')
  const newDemo = () => makeDemo(demoLog, images, demoRecord, programs)
  let demo = demoOnly ? await newDemo() : undefined
  let closed = false
  let switching = false

  async function open(port: number) {
    const set = demo ?? {
      db,
      settings,
      ...makeModules(folder, {
        db,
        settings,
        log,
        record: realRecord,
        programs,
        youtube,
        shotFolder,
        images,
        segment,
        links,
        modelFolder,
      }),
    }
    const { broadcast, modules } = set
    try {
      const server = await startServer({
        ...rest,
        port,
        db: set.db,
        settings: set.settings,
        log: demo ? demoLog : log,
        record: demo ? demoRecord : realRecord,
        broadcast,
        modules,
        demo: !!demo,
        setDemo,
        access,
      })
      const doing = () => broadcast.youtube.busy()
      return { ...server, onAir: () => broadcast.air.onAir(), doing }
    } catch (e) {
      if (!demo) for (const m of modules) m.close()
      throw e
    }
  }
  /** 방금 닫은 포트가 풀릴 때까지 잠깐 기다린다 */
  async function reopen(port: number) {
    for (let n = 1; ; n++)
      try {
        return await open(port)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || n >= LISTEN_TRIES) throw e
        await sleep(LISTEN_WAIT_MS)
      }
  }
  /** 실제 방송이 나가고 있거나 아직 끝내지 않았는지 */
  const onAir = () => !demo && server.onAir()

  function setDemo(on: boolean): string {
    if (demoOnly) throw new Error('연습 모드로만 켠 이음길입니다. 창을 닫으면 끝납니다.')
    if (switching) throw new Error('연습 모드를 바꾸는 중입니다. 잠시 기다려 주세요.')
    if (on && onAir()) throw new Error('방송이 나가는 중에는 연습 모드를 켤 수 없습니다.')
    // 휴대폰에서도 켜므로, 방송실에서 하던 방송 준비를 중간에 끊지 않는다
    if (on && !demo && server.doing()) throw new Error(server.doing())
    if (on !== !!demo) void change(on)
    return on ? '연습 모드를 켜는 중입니다.' : '연습 모드를 끝내는 중입니다.'
  }
  async function change(on: boolean) {
    switching = true
    try {
      const next = on ? await newDemo() : undefined
      await sleep(REPLY_MS)
      // 가상 장비를 갖추는 사이에 방송을 준비하거나 시작했거나 이음길을 껐으면 바꾸지 않는다
      if (closed || (on && (onAir() || server.doing()))) return next?.close()
      const port = Number(new URL(server.url).port)
      server.close()
      demo?.close()
      // 닫은 쪽의 값은 이제 모른다
      ;(demo ? demoRecord : realRecord).clear()
      demo = next
      server = await reopen(port)
      log.add('demo', { on })
      if (closed) server.close()
    } catch (e) {
      log.add('demo-fail', { error: String(e) })
      onFail(e)
    } finally {
      switching = false
    }
  }
  let server = await open(options.port)

  return {
    url: server.url,
    onAir,
    /** 사람이 봐야 할 물음과 위험의 수 */
    popups: () => server.popups(),
    /** PC 가 잠들면 안 되는지. 자는 동안에는 시간표가 돌지 않는다 */
    awake: () => onAir() || (!demo && server.waiting()),
    /** 지금 새 버전을 받으면 안 되는 이유 */
    busy: () =>
      demo ? '연습 모드를 끝낸 뒤에 받아 주세요.' : onAir() ? '방송이 끝난 뒤에 받아 주세요.' : '',
    close() {
      closed = true
      server.close()
      demo?.close()
    },
  }
}
