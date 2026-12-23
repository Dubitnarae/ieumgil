// 앱 내부 서버: 화면 파일을 내주고, 상태판을 WebSocket 으로 보낸다.
// 방송실 PC 창은 이 PC 에서만 닿는 문(127.0.0.1)으로만 들어온다. 휴대폰용 문은 Phase 6 에서 따로 연다.
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import nodePath, { extname } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  PC_NAME,
  type Api,
  type Board,
  type ClientMessage,
  type JournalItem,
  type Me,
  type ObsInput,
  type ServerMessage,
} from '../../../../packages/shared/api.ts'
import type { Module, Params } from '../../../../packages/shared/module.ts'
import type { Db } from '../db/db.ts'
import { Hub } from '../hub/hub.ts'
import { overall } from '../hub/overall.ts'
import { NO_LOG, scrub, type Log } from '../log.ts'
import type { BroadcastModule } from '../modules/broadcast/broadcast.ts'
import type { Done } from '../modules/broadcast/youtube.ts'
import type { Settings } from '../settings.ts'
import type { Updater } from '../updater.ts'

const FLUSH_MS = 100 // 바뀐 상태를 모아서 보내는 간격
const JOURNAL_MAX = 500
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

const ADMIN_ONLY = '설정은 관리자만 바꿀 수 있습니다.'

type Peer = { ws: WebSocket; me: Me }

export type Options = {
  db: Db
  log?: Log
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
}

/** 밖에서 온 값은 글자만 남긴다 */
const cleanParams = (raw: unknown): Params =>
  Object.fromEntries(
    Object.entries(raw && typeof raw === 'object' ? raw : {})
      .slice(0, 20)
      .map(([k, v]) => [k, String(v ?? '').slice(0, 500)]),
  )

/** 주소가 가리키는 화면 파일. Windows 에서는 주소에 역슬래시를 섞어 화면 폴더 밖을 가리킬 수 있어 끝에서 한 번 더 확인한다 */
export function uiFile(uiDir: string, address: string, { join, sep } = nodePath) {
  const path = decodeURIComponent(new URL(address, 'http://x').pathname)
  const file = join(uiDir, path.endsWith('/') ? 'index.html' : path)
  return file.startsWith(join(uiDir, sep)) ? file : undefined
}

export async function startServer(o: Options) {
  const { db, log = NO_LOG, uiDir, version = '', devOrigin, settings, demo = false, updater } = o
  const peers = new Set<Peer>()
  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
  }
  const broadcast = (msg: ServerMessage) => {
    for (const p of peers) send(p.ws, msg)
  }
  const journal = (item: Omit<JournalItem, 'id'>) =>
    broadcast({ t: 'journal', item: db.addJournal(item) })

  /** 동작(Hub.run) 말고 사람이 바꾼 것의 기록. service 는 어느 회차의 일인지 */
  const addNote = (me: Me, text: string, service = '') =>
    journal({
      at: Date.now(),
      service,
      kind: 'note',
      module: 'broadcast',
      who: me.name,
      how: '',
      text,
      ok: true,
    })
  const noteSetting = (me: Me, text: string) => addNote(me, `설정: ${text}`)
  function adminOnly(me: Me) {
    if (me.role !== 'admin') throw new Error(ADMIN_ONLY)
  }
  function onAir() {
    if (!o.broadcast) throw new Error('방송 모듈이 없습니다.')
    return o.broadcast
  }
  /** 유튜브 연결과 스트림 키는 방송실 PC 의 관리자만 바꾼다. 휴대폰은 암호화되지 않은 Wi-Fi 로 붙고(Phase 6),
   *  로그인 창도 이 PC 의 브라우저에 뜬다 */
  async function setUp(me: Me, job: (b: BroadcastModule) => Done | Promise<Done>) {
    adminOnly(me)
    if (!me.local) throw new Error('유튜브와 스트림 키는 방송실 PC에서만 바꿀 수 있습니다.')
    const { text, note } = await job(onAir())
    if (note) noteSetting(me, note)
    return text
  }

  function updates(me: Me) {
    adminOnly(me)
    if (!me.local) throw new Error('업데이트는 방송실 PC에서만 할 수 있습니다.')
    if (!updater) throw new Error('설치한 이음길에서만 새 버전을 받을 수 있습니다.')
    return updater
  }

  let changed = false
  const hub = new Hub({
    journal,
    onChange: () => void (changed = true),
    service: () => o.broadcast?.prepare.runKey() ?? '',
  })
  for (const m of o.modules) hub.add(m)
  const deaf = updater?.onChange(() => void (changed = true))

  const board = (): Board => {
    const modules = hub.views()
    const newVersion = updater?.state()?.version ?? ''
    return { at: Date.now(), version, demo, newVersion, overall: overall(modules), modules }
  }

  const files = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const file = uiFile(uiDir, req.url!)
      if (!file) throw new Error('화면 폴더 밖')
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-security-policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'",
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  }
  const http = createServer(files)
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
        confirmed === true,
      ),
    journal: (_me, limit) => db.journal(Math.min(Math.max(Number(limit) || 50, 1), JOURNAL_MAX)),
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
    obsChoices: () => o.broadcast?.choices() ?? null,
    preview: (_me, id) => o.modules.find((m) => m.info.id === String(id))?.preview?.() ?? null,
    youtube: () => onAir().youtube.view(),
    streamKey: () => onAir().streamKey.view(),
    saveGoogleKey: (me, file) => setUp(me, (b) => b.youtube.saveKey(file)),
    youtubeLogin: (me) => setUp(me, (b) => b.youtube.login()),
    youtubeCancel: (me) => setUp(me, (b) => b.youtube.cancel()),
    youtubeConfirm: (me, id) => setUp(me, (b) => b.youtube.confirm(id)),
    youtubeDisconnect: (me) => setUp(me, (b) => b.youtube.disconnect()),
    makeStreamKey: (me, again) => setUp(me, (b) => b.streamKey.make(again === true)),
    putStreamKey: (me) => setUp(me, (b) => b.streamKey.put()),
    restoreStreamKey: (me) => setUp(me, (b) => b.streamKey.restore()),
    service(me) {
      adminOnly(me)
      return onAir().prepare.service()
    },
    saveService(me, input) {
      adminOnly(me)
      const { prepare } = onAir()
      const names = prepare.saveService(input)
      if (names.length) noteSetting(me, `예배 종류 ${names.join(', ')}을(를) 바꿨습니다`)
      return prepare.service()
    },
    lastBroadcast(me) {
      adminOnly(me)
      return onAir().prepare.lastBroadcast()
    },
    today: () => onAir().prepare.today(),
    checks: () => onAir().air.checks(),
    recheck(me) {
      if (me.role === 'viewer') throw new Error('보기만 할 수 있는 역할입니다.')
      return onAir().air.recheck()
    },
    setDemo(me, on) {
      if (!me.local || me.role === 'viewer')
        throw new Error('연습 모드는 방송실 PC에서만 켜고 끌 수 있습니다.')
      if (!o.setDemo) throw new Error('연습 모드가 없습니다.')
      return o.setDemo(on === true)
    },
    update: () => updater?.state() ?? null,
    checkUpdate: (me) => updates(me).check(),
    downloadUpdate: (me) => updates(me).download(),
    thumbnail: () => onAir().prepare.picture(),
    setThumbnail(me, image) {
      if (me.role === 'viewer') throw new Error('보기만 할 수 있는 역할입니다.')
      const done = image === '' ? '뺐습니다' : '넣었습니다'
      addNote(me, `썸네일 그림을 ${done}`, onAir().prepare.putPicture(image))
      return `썸네일 그림을 ${done}.`
    },
  }

  wss.on('connection', (ws) => {
    const peer: Peer = { ws, me: { name: PC_NAME, role: 'admin', local: true } }
    peers.add(peer)
    ws.on('close', () => peers.delete(peer))
    ws.on('error', () => {})
    ws.on('message', async (raw) => {
      let msg: ClientMessage
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      if (typeof msg?.id !== 'number') return
      try {
        if (!Array.isArray(msg.args) || !Object.hasOwn(api, msg.name))
          throw new Error('모르는 요청입니다.')
        const call = api[msg.name] as (me: Me, ...args: unknown[]) => unknown
        send(ws, { t: 'reply', id: msg.id, value: await call(peer.me, ...msg.args) })
      } catch (e) {
        const error = (e as Error).message
        log.add('error', { name: String(msg.name).slice(0, 40), error: scrub(error) })
        send(ws, { t: 'reply', id: msg.id, error })
      }
    })
    send(ws, { t: 'me', me: peer.me })
    send(ws, { t: 'board', board: board() })
  })

  const flush = setInterval(() => {
    if (!changed) return
    changed = false
    broadcast({ t: 'board', board: board() })
  }, FLUSH_MS)

  return {
    url,
    hub,
    /** 시험용: 휴대폰처럼 다른 사람으로 불러 볼 때 */
    api,
    close() {
      clearInterval(flush)
      deaf?.()
      hub.close()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      http.close()
      http.closeAllConnections()
    },
  }
}
