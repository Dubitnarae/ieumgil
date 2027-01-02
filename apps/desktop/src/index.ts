import { release } from 'node:os'
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  powerSaveBlocker,
  safeStorage,
  screen,
  shell,
  WebContentsView,
} from 'electron'
import electronUpdater from 'electron-updater'
import type { Box } from '../../../packages/shared/api.ts'
import { startApp } from './app.ts'
import { collectLogs } from './collect.ts'
import { openDb } from './db/db.ts'
import { logTo } from './detail.ts'
import { images, segmentWith } from './images.ts'
import { openLog, scrub } from './log.ts'
import { fakeGoogle } from './modules/broadcast/youtube.ts'
import { readPrograms } from './modules/programs.ts'
import { openRecord } from './record.ts'
import { localTunnel, tunnelWith } from './server/support.ts'
import { openSettings } from './settings.ts'
import { createUpdater } from './updater.ts'

const PORT = 8940
const PHONE_PORT = 8941
const AWAKE_MS = 5000
const RELOAD_MS = 1000
/** 크롬의 ERR_ABORTED: 열다가 스스로 그만둔 것이라 실패가 아니다 */
const ABORTED = -3
const RECHECK_MS = 5 * 60_000
const POPUP_MS = 500
/** 답한 결과를 읽을 만큼 두었다가 닫는다 */
const POPUP_LEFT_MS = 4000
const POPUP_WIDTH = 440
/** Windows 를 끄다가 취소했으면 다시 묻는다 */
const SHUTDOWN_MS = 30_000

/** 방송 중에 창을 닫으면 한 번 묻는다. Windows 를 끄거나 로그아웃할 때는 막지 않는다 */
function askBeforeClose(win: BrowserWindow, onAir: () => boolean) {
  let sure = false
  let asking = false
  win.on('query-session-end', () => {
    sure = true
    setTimeout(() => void (sure = false), SHUTDOWN_MS)
  })
  win.on('close', (e) => {
    if (sure || !onAir()) return
    e.preventDefault()
    if (asking) return
    asking = true
    void dialog
      .showMessageBox(win, {
        type: 'question',
        title: '이음길',
        message: '아직 방송을 끝내지 않았습니다. 이음길을 닫을까요?',
        detail:
          '닫아도 OBS가 보내는 방송은 계속 나갑니다. 방송을 끝내려면 [취소]를 누르고 [방송 종료]를 눌러 주세요.',
        buttons: ['닫기', '취소'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      .then(({ response }) => {
        asking = false
        if (response !== 0) return
        sure = true
        win.close()
      })
  })
}

/** 이음길 창이 다른 프로그램에 가려져 있으면 물음과 위험을 화면 구석의 작은 창으로 띄운다.
 *  쓰던 프로그램에서 글자를 치는 중일 수 있어 초점은 빼앗지 않는다 */
function popupWindow(main: BrowserWindow, home: string, count: () => number) {
  let small: BrowserWindow | undefined
  let emptyAt = 0
  function open() {
    const { workArea: area } = screen.getPrimaryDisplay()
    const made = new BrowserWindow({
      width: POPUP_WIDTH,
      height: 240,
      show: false,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      backgroundColor: '#111111',
      webPreferences: { sandbox: true, spellcheck: false, enablePreferredSizeMode: true },
    })
    small = made
    // 전체 화면으로 띄운 프로그램보다도 위에 둔다
    made.setAlwaysOnTop(true, 'screen-saver')
    made.on('closed', () => {
      if (small === made) small = undefined
    })
    made.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    made.webContents.on('will-navigate', (e) => e.preventDefault())
    // 화면이 죽으면 빈 창이 맨 위에 남는다. 닫으면 다음 차례에 새로 뜬다
    made.webContents.on('render-process-gone', () => made.destroy())
    // 글의 길이에 맞춰 높이를 바꾸고 오른쪽 아래에 붙인다
    made.webContents.on('preferred-size-changed', (_e, size) => {
      // 화면 배율이 100%가 아니면 1보다 작은 끝을 버린 값이 온다. 모자라면 스크롤 막대가 생겨 줄이 바뀌고 창이 떨린다
      const height = Math.min(Math.max(size.height + 1, 80), area.height - 40)
      const [x, y] = [area.x + area.width - POPUP_WIDTH - 20, area.y + area.height - height - 20]
      made.setBounds({ x, y, width: POPUP_WIDTH, height })
      if (!made.isVisible()) made.showInactive()
    })
    void made.loadURL(`${home}/?popup`).catch(() => made.destroy())
  }
  const timer = setInterval(() => {
    if (main.isDestroyed()) return
    if (count()) emptyAt = 0
    else emptyAt ||= Date.now()
    // 다른 프로그램 뒤에서 되살아난 창은 내린 뒤에도 초점이 있다고 나온다
    const front = main.isFocused() && !main.isMinimized()
    if (front || (emptyAt && Date.now() - emptyAt > POPUP_LEFT_MS)) small?.destroy()
    else if (!emptyAt && !small) open()
  }, POPUP_MS)
  // 작은 창만 남아 이음길이 꺼지지 않는 일이 없게 한다
  main.on('closed', () => {
    clearInterval(timer)
    small?.destroy()
  })
}

/** 이어진 프로그램의 화면을 이음길 창 안에 얹는다. 닫으면 화면을 없애 뒤에서 그려지지 않게 한다 */
function programView(main: () => BrowserWindow | undefined) {
  let now: { id: string; ui: string; view: WebContentsView } | undefined
  function close() {
    const old = now
    now = undefined
    if (!old) return
    const win = main()
    if (win && !win.isDestroyed()) win.contentView.removeChildView(old.view)
    old.view.webContents.close()
  }
  function open(win: BrowserWindow, id: string, ui: string, demo: boolean) {
    /** 채팅은 보기만 한다. 누가 올렸는지 모르는 링크나 [채팅하려면 로그인]을 눌러도 아무 데로도 가지 않고,
     *  OBS 가 PC 의 소리를 방송에 넣고 있을 수 있어 소리도 내지 않는다 */
    const chat = id === 'broadcast'
    const view = new WebContentsView({
      webPreferences: {
        ...{ sandbox: true, spellcheck: false },
        // 채팅 옆에는 설교 제목 칸이 있다. 치는 사이에 채팅이 떠도 글자를 가져가지 않게 한다
        focusOnNavigation: !chat,
        // 프로그램마다 저장하는 곳을 나눠 서로의 것을 읽지 못하게 한다. 연습에서 남긴 것은 이음길을 끄면 사라진다
        partition: demo ? `demo-program-${id}` : `persist:program-${id}`,
      },
    })
    const { webContents: page } = view
    const { origin } = new URL(ui)
    page.setAudioMuted(chat)
    // 소리지기와 빛길의 원격 지원 칸이 링크를 복사한다
    page.session.setPermissionRequestHandler((_w, what, answer) =>
      answer(what === 'clipboard-sanitized-write'),
    )
    page.on('will-navigate', (e) => {
      if (chat || URL.parse(e.url)?.origin !== origin) e.preventDefault()
    })
    page.setWindowOpenHandler(({ url }) => {
      if (!chat && (url.startsWith('https://') || URL.parse(url)?.origin === origin))
        void shell.openExternal(url)
      return { action: 'deny' }
    })
    const gone = () => {
      if (now?.view === view) close()
    }
    page.on('render-process-gone', gone)
    // 여는 사이에 그 프로그램이 꺼지면 흰 화면이 남는다. 치워서 뒤의 안내가 보이게 한다
    page.on('did-fail-load', (_e, code, _d, _u, main) => {
      if (main && code !== ABORTED) setImmediate(gone)
    })
    win.contentView.addChildView(view)
    void page.loadURL(ui).catch(() => {})
    now = { id, ui, view }
  }
  function show(id: string, ui: string, box: Box | null, shown: boolean, demo: boolean) {
    const win = main()
    if (!win || win.isDestroyed()) return
    if (!ui || !box) {
      if (now?.id === id) close()
      return
    }
    if (now?.id !== id || now.ui !== ui) {
      close()
      open(win, id, ui, demo)
    }
    // 화면의 px 는 확대 배율이 들어가기 전 값이다
    const zoom = win.webContents.getZoomFactor()
    const at = (n: number) => Math.round(n * zoom)
    const { x, y, width, height } = box
    now!.view.setBounds({ x: at(x), y: at(y), width: at(width), height: at(height) })
    now!.view.setVisible(shown)
  }
  return { show, close }
}

app.setAppUserModelId('com.dubitnarae.ieumgil')
// 가상 유튜브(npm run fake-youtube)의 주소. 개발 모드에서만 보고, 설치한 앱에서는 무시한다
const fake = app.isPackaged ? undefined : process.env.IEUMGIL_FAKE_YOUTUBE
// 가상으로 시험한 열쇠·채널·기록이 진짜 자료에 섞이지 않게 저장하는 곳을 나눈다
if (fake) app.setPath('userData', `${app.getPath('userData')}-fake`)
// npm run demo: 처음부터 연습 모드로만 켠다. 설치한 앱에서는 설정의 [연습 모드]로 켠다
const demoOnly = !app.isPackaged && process.argv.includes('--demo')
if (demoOnly) app.setPath('userData', `${app.getPath('userData')}-demo`)
// 두 번 켜면 같은 방송을 두 프로그램이 다루게 되므로 하나만 허용한다
if (!app.requestSingleInstanceLock()) app.quit()
else {
  let win: BrowserWindow | undefined
  let ieumgil: Awaited<ReturnType<typeof startApp>> | undefined
  const program = programView(() => win)
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  const logs = join(app.getPath('userData'), 'logs')
  const plain = openLog(logs)
  /** 세 프로그램이 함께 쓰는 폴더. 가상으로 시험할 때는 진짜 소리지기·빛길과 섞이지 않게 나눈다 */
  const shared = fake ? app.getPath('userData') : join(app.getPath('appData'), 'ieum')
  const record = openRecord({
    folder: join(logs, 'detail'),
    shared,
    app: '이음길',
    version: app.getVersion(),
    fail: (e) => plain.add('record-fail', { error: scrub((e as Error)?.message ?? e) }),
    switched: ({ on, by }) => plain.add('record', { on, by }),
  })
  // 다 닫은 뒤에 남은 것을 쓴다. 켜다가 실패해 꺼질 때도
  app.on('quit', () => record.close())
  const log = logTo(plain, record)
  const trouble = (kind: string, e: unknown) =>
    log.add(kind, { error: scrub((e as Error)?.stack ?? e) })
  // 적기만 하고, 죽을지 말지는 원래대로 둔다
  process.on('uncaughtExceptionMonitor', (e) => trouble('crash', e))
  process.on('unhandledRejection', (e) => trouble('crash', e))
  app.whenReady().then(async () => {
    log.add('start', { version: app.getVersion(), windows: release() })
    try {
      const dev = process.env.ELECTRON_RENDERER_URL
      const db = openDb(join(app.getPath('userData'), 'ieumgil.db'))
      // Windows 로그인 계정으로 잠그므로 DB 파일만 가져가서는 비밀값을 읽을 수 없다
      const settings = openSettings(db, {
        seal: (text) => safeStorage.encryptString(text).toString('base64'),
        open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
      })
      /** Windows 의 「사진」 폴더가 없으면(지웠거나 옮겨 둔 드라이브가 빠짐) 오류가 난다. 사진 때문에 방송을 못 하지 않게 자료 폴더를 쓴다 */
      const pictures = () => {
        try {
          return join(app.getPath('pictures'), '이음길')
        } catch (e) {
          trouble('pictures-fail', e)
          return join(app.getPath('userData'), 'shots')
        }
      }
      const downloads = () => {
        try {
          return app.getPath('downloads')
        } catch (e) {
          trouble('downloads-fail', e)
          return app.getPath('userData')
        }
      }
      const { autoUpdater } = electronUpdater
      const updater = app.isPackaged
        ? createUpdater(autoUpdater, () => ieumgil?.busy() ?? '')
        : undefined
      autoUpdater.on('error', (e) => trouble('update-fail', e))
      const server = await startApp(
        {
          db,
          log,
          record,
          shared,
          async collect(from, to, about) {
            // 가상으로 시험할 때는 진짜 프로그램의 기록을 읽지 않는다
            const base = fake ? app.getPath('userData') : app.getPath('appData')
            const made = await collectLogs({ base, out: downloads(), from, to, about })
            shell.showItemInFolder(made.file)
            return made.text
          },
          // Windows 에만 있는 도우미를 쓴다
          programs: process.platform === 'win32' ? readPrograms : undefined,
          settings,
          updater,
          demoOnly,
          // 관리자 PIN 을 잊었을 때(docs/SETUP.md)
          resetPin: process.argv.includes('--reset-pin'),
          // 가상 장비로 시험할 때는 이 PC 안에서만 연다. Windows 방화벽 창도 뜨지 않는다
          phone: { host: fake || demoOnly ? '127.0.0.1' : '0.0.0.0', port: PHONE_PORT },
          // 가상 장비로 시험할 때는 인터넷에 열지 않는다
          openTunnel: fake
            ? localTunnel
            : tunnelWith(
                join(app.isPackaged ? process.resourcesPath : 'vendor', 'cloudflared.exe'),
              ),
          folder: app.getPath('userData'),
          // 가상으로 시험할 때 진짜 소리지기에 붙지 않게 한다
          links: join(shared, 'links'),
          showProgram: program.show,
          // 가상으로 시험한 사진이 진짜 사진 폴더에 섞이지 않게 한다
          shotFolder: fake ? join(app.getPath('userData'), 'shots') : pictures(),
          images,
          segment: segmentWith(join(import.meta.dirname, 'cutter.js')),
          // 가상으로 시험할 때 진짜 텔레그램으로 나가지 않게 한다
          telegramUrl: fake && (process.env.IEUMGIL_FAKE_TELEGRAM ?? 'http://127.0.0.1:4490'),
          autoStart: app.isPackaged
            ? {
                // Windows 의 시작 앱에서 끈 것까지 본다
                get: () => app.getLoginItemSettings().executableWillLaunchAtLogin,
                set: (on) => app.setLoginItemSettings({ openAtLogin: on }),
              }
            : undefined,
          uiDir: join(import.meta.dirname, '../renderer'),
          port: PORT,
          version: app.getVersion(),
          devOrigin: dev && new URL(dev).origin,
          // 가상 유튜브는 사람이 계정을 고른 것처럼 바로 돌려보내므로 브라우저를 열지 않는다
          youtube: fake
            ? { endpoints: fakeGoogle(fake), openUrl: (url) => fetch(url) }
            : { openUrl: (url) => shell.openExternal(url) },
        },
        (e) =>
          // showErrorBox 는 누를 때까지 프로그램 전체가 멈춘다. 방송을 지켜보는 일이 끊기지 않게 기다리지 않는다
          void dialog.showMessageBox({
            type: 'error',
            title: '이음길',
            message: '연습 모드를 바꾸지 못했습니다',
            detail: `화면이 돌아오지 않으면 이음길을 끄고 다시 켜 주세요. (${String(e)})`,
          }),
      )
      ieumgil = server
      // 방송 중이거나 시간표가 곧 할 일이 있으면 PC 가 절전에 들어가거나 화면이 꺼지지 않게 한다. 창을 닫거나 이음길이 꺼지면 저절로 풀린다
      let awake: number | undefined
      const keepAwake = setInterval(() => {
        const on = server.awake()
        if (on) awake ??= powerSaveBlocker.start('prevent-display-sleep')
        else if (awake !== undefined) {
          powerSaveBlocker.stop(awake)
          awake = undefined
        }
      }, AWAKE_MS)
      // 방송 중에 껐다 켤 때 설치를 기다리게 하지 않는다
      app.on('before-quit', () => {
        autoUpdater.autoInstallOnAppQuit = !server.onAir()
      })
      app.on('will-quit', () => {
        log.add('quit')
        clearInterval(keepAwake)
        server.close()
        db.close()
      })
      win = new BrowserWindow({
        width: 1360,
        height: 860,
        title: '이음길',
        backgroundColor: '#111111',
        autoHideMenuBar: true,
        // 맞춤법 사전을 인터넷에서 받아 오지 않게 한다. 제목 칸에 빨간 줄도 생기지 않는다
        webPreferences: { sandbox: true, spellcheck: false },
      })
      // 이음길 화면이 새로 열리면 얹어 둔 화면의 자리를 아는 것이 없다
      win.webContents.on('did-start-navigation', (d) => {
        if (d.isMainFrame && !d.isSameDocument) program.close()
      })
      win.webContents.on('render-process-gone', (_e, d) => {
        program.close()
        log.add('window-gone', { ...d })
        // 화면만 꺼진 것이라 다시 연다. 바로 또 꺼지더라도 쉬지 않고 되풀이하지는 않게 조금 기다린다
        if (d.reason !== 'clean-exit')
          setTimeout(() => {
            if (win && !win.isDestroyed()) win.webContents.reload()
          }, RELOAD_MS)
      })
      win.on('unresponsive', () => log.add('window-stuck'))
      // 켜 둔 채 Windows 를 끄면 quit 가 오지 않는다
      win.on('session-end', () => record.close())
      askBeforeClose(win, server.onAir)
      win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) void shell.openExternal(url)
        return { action: 'deny' }
      })
      const home = dev ?? server.url
      // 창에 떨어뜨린 파일이나 다른 주소가 이음길 화면을 밀어내지 않게 한다
      win.webContents.on('will-navigate', (e) => {
        if (URL.parse(e.url)?.origin !== new URL(home).origin) e.preventDefault()
      })
      void win.loadURL(home)
      popupWindow(win, home, server.popups)
      // 인터넷이 없어도 쓰는 데 지장이 없으므로 조용히 넘어간다.
      // PC 와 함께 켜지면 인터넷이 아직 없을 수 있어 한 번 더 본다
      updater?.check().catch(() => {
        setTimeout(() => void updater.check().catch(() => {}), RECHECK_MS)
      })
    } catch (e) {
      trouble('start-fail', e)
      const busy = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
      dialog.showErrorBox(
        '이음길을 열지 못했습니다',
        busy ? `다른 프로그램이 ${PORT}번 포트를 쓰고 있습니다.` : String(e),
      )
      app.quit()
    }
  })
}
