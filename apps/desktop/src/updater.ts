// 새 버전은 사람이 고른 때에만 받고, 이음길을 끌 때 설치한다. 켤 때마다 있는지만 확인한다.
// 방송 중에는 받지 않고, 받는 도중에 방송이 시작되면 그만둔다(절대 규칙 7).
import { CancellationToken } from 'builder-util-runtime'
import type { AppUpdater } from 'electron-updater'
import type { UpdateState } from '../../../packages/shared/api.ts'

/** GitHub 릴리스 설명(HTML)을 평범한 글로 바꾼다 */
export function notesText(notes: unknown): string {
  return (typeof notes === 'string' ? notes : '')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<br\s*\/?>|<\/(p|li|h\d|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

export type Updater = ReturnType<typeof createUpdater>

/** busy: 지금 받으면 안 되는 이유. 받아도 되면 빈 글 */
export function createUpdater(
  u: Pick<AppUpdater, 'autoDownload' | 'on' | 'checkForUpdates' | 'downloadUpdate'>,
  busy: () => string,
) {
  let state: UpdateState | null = null
  let token: CancellationToken | undefined
  const listeners = new Set<() => void>()
  const set = (next: UpdateState | null) => {
    state = next
    for (const f of listeners) f()
  }
  u.autoDownload = false
  // 받는 동안 계속 오므로, 방송이 시작됐는지도 여기서 본다
  u.on('download-progress', (p) => {
    if (busy()) token?.cancel()
    else if (state?.stage === 'loading') set({ ...state, percent: Math.round(p.percent) })
  })
  // 실패는 아래 함수들이 알린다. 듣는 곳이 없으면 앱이 죽는다
  u.on('error', () => {})

  return {
    state: () => state,
    /** 바뀔 때 부를 것. 그만 듣는 함수를 돌려준다 */
    onChange(f: () => void) {
      listeners.add(f)
      return () => void listeners.delete(f)
    },
    /** 새 버전이 있으면 true */
    async check(): Promise<boolean> {
      if (state && state.stage !== 'found') return true
      const r = await u.checkForUpdates().catch(() => {
        throw new Error('새 버전을 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.')
      })
      // 확인하는 사이에 받기 시작했으면 덮지 않는다
      if (state && state.stage !== 'found') return true
      set(
        r?.isUpdateAvailable
          ? {
              version: r.updateInfo.version,
              notes: notesText(r.updateInfo.releaseNotes),
              stage: 'found',
              percent: 0,
            }
          : null,
      )
      return !!state
    },
    async download() {
      if (state?.stage !== 'found') return
      const why = busy()
      if (why) throw new Error(why)
      const found = state
      set({ ...found, stage: 'loading' })
      token = new CancellationToken()
      try {
        await u.downloadUpdate(token)
        set({ ...found, stage: 'ready' })
      } catch {
        const stopped = token.cancelled
        set(found)
        throw new Error(
          stopped
            ? `받기를 멈췄습니다. ${busy() || '다시 눌러 주세요.'}`
            : '새 버전을 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.',
        )
      }
    },
  }
}
