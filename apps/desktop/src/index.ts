import { release } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron'
import { openDb } from './db/db.ts'
import { openLog, scrub } from './log.ts'
import { createBroadcast } from './modules/broadcast/broadcast.ts'
import { fakeGoogle } from './modules/broadcast/youtube.ts'
import { createPc } from './modules/pc.ts'
import { createWaiting, WAITING } from './modules/waiting.ts'
import { startServer } from './server/server.ts'
import { openSettings } from './settings.ts'

const PORT = 8940

app.setAppUserModelId('com.dubitnarae.ieumgil')
// 가상 유튜브(npm run fake-youtube)의 주소. 개발 모드에서만 보고, 설치한 앱에서는 무시한다
const fake = app.isPackaged ? undefined : process.env.IEUMGIL_FAKE_YOUTUBE
// 가상으로 시험한 열쇠·채널·기록이 진짜 자료에 섞이지 않게 저장하는 곳을 나눈다
if (fake) app.setPath('userData', `${app.getPath('userData')}-fake`)
// 두 번 켜면 같은 방송을 두 프로그램이 다루게 되므로 하나만 허용한다
if (!app.requestSingleInstanceLock()) app.quit()
else {
  let win: BrowserWindow | undefined
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  const log = openLog(join(app.getPath('userData'), 'logs'))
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
      const broadcast = createBroadcast({
        db,
        settings,
        folder: join(app.getPath('userData'), 'thumbnails'),
        log,
        // 가상 유튜브는 사람이 계정을 고른 것처럼 바로 돌려보내므로 브라우저를 열지 않는다
        youtube: fake
          ? { endpoints: fakeGoogle(fake), openUrl: (url) => fetch(url) }
          : { openUrl: (url) => shell.openExternal(url) },
      })
      const server = await startServer({
        db,
        log,
        settings,
        broadcast,
        uiDir: join(import.meta.dirname, '../renderer'),
        port: PORT,
        version: app.getVersion(),
        devOrigin: dev && new URL(dev).origin,
        modules: [
          broadcast,
          ...WAITING.map(createWaiting),
          createPc({ folder: app.getPath('userData') }),
        ],
      })
      app.on('will-quit', () => {
        log.add('quit')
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
      win.webContents.on('render-process-gone', (_e, d) => log.add('window-gone', { ...d }))
      win.on('unresponsive', () => log.add('window-stuck'))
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
