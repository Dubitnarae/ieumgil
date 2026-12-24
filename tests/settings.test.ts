import { expect, test, vi } from 'vitest'
import { openDb } from '../apps/desktop/src/db/db.ts'
import { OBS_DEFAULT, openSettings } from '../apps/desktop/src/settings.ts'
import { FAKE_SECRET } from './fake-module.ts'

const PW = 'pw-가나다-1234'
const SCENE = { name: '본 화면', uuid: '0f6a9d3e-1111-4c4c-9a9a-123456789abc' }

function make() {
  const db = openDb(':memory:')
  return { db, settings: openSettings(db, FAKE_SECRET) }
}
const rows = (db: ReturnType<typeof openDb>) =>
  JSON.stringify(db.sql.prepare('SELECT * FROM settings').all())

test('처음에는 기본값이고 비밀번호는 넣지 않은 상태다', () => {
  const { settings } = make()
  expect(settings.view().obs).toEqual({ ...OBS_DEFAULT, passwordSet: false })
  expect(settings.obsPassword()).toBe('')
})

test('비밀번호는 잠가서 두고 화면으로는 넣어 두었는지만 보낸다', () => {
  const { db, settings } = make()
  const names = settings.saveObs({ ...OBS_DEFAULT, password: PW, mainScene: SCENE })
  expect(names).toEqual(['본 화면', '비밀번호'])
  expect(settings.view().obs).toEqual({ ...OBS_DEFAULT, mainScene: SCENE, passwordSet: true })
  expect(JSON.stringify(settings.view())).not.toContain(PW)
  expect(rows(db)).not.toContain(PW)
  expect(settings.obsPassword()).toBe(PW)
})

test('비밀번호를 적지 않으면 그대로 두고, 빈 글이면 지운다', () => {
  const { settings } = make()
  settings.saveObs({ ...OBS_DEFAULT, password: PW })
  expect(settings.saveObs({ ...OBS_DEFAULT, url: 'ws://127.0.0.1:4456' })).toEqual(['주소'])
  expect(settings.obsPassword()).toBe(PW)
  expect(settings.saveObs({ ...OBS_DEFAULT, url: 'ws://127.0.0.1:4456', password: '' })).toEqual([
    '비밀번호',
  ])
  expect(settings.view().obs.passwordSet).toBe(false)
})

test('바뀐 것이 있거나 비밀번호를 적어 저장했을 때만 알린다', () => {
  const { settings } = make()
  const tell = vi.fn()
  settings.onObs(tell)
  expect(settings.saveObs({ ...OBS_DEFAULT })).toEqual([])
  expect(tell).not.toHaveBeenCalled()
  settings.saveObs({ ...OBS_DEFAULT, audioInput: { name: '송출 소리', uuid: '' } })
  expect(tell).toHaveBeenCalledOnce()
  // 같은 비밀번호라도 적어 저장하면 알린다(틀린 뒤 OBS 쪽을 맞췄을 때 다시 붙어 보게). 바뀐 것은 없다
  expect(settings.saveObs({ ...settings.obs(), password: '' })).toEqual([])
  expect(tell).toHaveBeenCalledTimes(2)
})

test('주소나 위치를 비워 저장하면 그 칸만 기본값으로 돌아간다', () => {
  const { settings } = make()
  const mine = { ...OBS_DEFAULT, url: 'ws://192.168.0.50:4455', exe: 'D:\\obs\\obs64.exe' }
  settings.saveObs({ ...mine, mainScene: SCENE, password: PW })
  expect(settings.saveObs({ ...settings.obs(), exe: '' })).toEqual(['위치'])
  expect(settings.obs()).toEqual({ ...mine, exe: OBS_DEFAULT.exe, mainScene: SCENE })
  expect(settings.saveObs({ ...settings.obs(), url: '  ' })).toEqual(['주소'])
  expect(settings.obs()).toEqual({ ...OBS_DEFAULT, mainScene: SCENE })
  expect(settings.obsPassword()).toBe(PW)
})

test('틀린 값은 쉬운 말로 거절하고 아무것도 저장하지 않는다', () => {
  const { db, settings } = make()
  const bad: [Record<string, unknown>, string][] = [
    [{ url: 'http://127.0.0.1:4455' }, 'OBS 주소'],
    [{ url: `ws://127.0.0.1:4455/${'a'.repeat(200)}` }, 'OBS 주소'],
    [{ url: 'ws://나:비밀@127.0.0.1:4455' }, 'OBS 주소'],
    [{ url: 4455 }, 'OBS 주소'],
    [{ exe: 'obs64.exe' }, 'OBS 위치'],
    [{ exe: 'C:\\obs\\obs64.bat' }, 'OBS 위치'],
    [{ exe: '\\\\다른PC\\공유\\obs64.exe' }, 'OBS 위치'],
    [{ exe: `C:\\${'a'.repeat(260)}.exe` }, 'OBS 위치'],
    [{ exe: ['C:\\obs64.exe'] }, 'OBS 위치'],
    [{ mainScene: '본 화면' }, '다시 골라'],
    [{ mainScene: { name: '', uuid: '' } }, '다시 골라'],
    [{ audioInput: { name: '송출 소리', uuid: 3 } }, '다시 골라'],
    [{ password: 1234 }, '비밀번호'],
    [{ password: '줄\n바꿈' }, '비밀번호'],
  ]
  for (const [patch, why] of bad)
    expect(() => settings.saveObs({ ...OBS_DEFAULT, password: PW, ...patch }), why).toThrow(why)
  expect(() => settings.saveObs('이상한 값')).toThrow('OBS 주소')
  expect(rows(db)).toBe('[]')
})

test('비밀번호를 잠그지 못하면 아무것도 저장하지 않고 알리지도 않는다', () => {
  const db = openDb(':memory:')
  const settings = openSettings(db, {
    ...FAKE_SECRET,
    seal: () => {
      throw new Error('Encryption is not available.')
    },
  })
  const tell = vi.fn()
  settings.onObs(tell)
  expect(() =>
    settings.saveObs({ ...OBS_DEFAULT, url: 'ws://127.0.0.1:4456', password: PW }),
  ).toThrow('비밀번호를 잠그지 못했습니다. 이음길을 다시 켜 주세요.')
  expect(rows(db)).toBe('[]')
  expect(tell).not.toHaveBeenCalled()
})

test('다른 비밀값도 잠가서 두고, null 이면 지우며, 깨진 값은 없는 것으로 본다', () => {
  const { db, settings } = make()
  expect(settings.getSecret('secret.youtube')).toBeNull()
  settings.setSecret('secret.youtube', { refresh: 'fake-refresh-1' })
  expect(settings.getSecret('secret.youtube')).toEqual({ refresh: 'fake-refresh-1' })
  expect(rows(db)).not.toContain('fake-refresh-1')
  settings.setSecret('secret.youtube', null)
  expect(settings.getSecret('secret.youtube')).toBeNull()
  db.setSetting('secret.youtube', FAKE_SECRET.seal('{깨짐'))
  expect(settings.getSecret('secret.youtube')).toBeNull()
})

test('잠근 비밀번호를 풀 수 없으면 넣지 않은 것으로 본다', () => {
  const db = openDb(':memory:')
  openSettings(db, FAKE_SECRET).saveObs({ ...OBS_DEFAULT, password: PW })
  const other = openSettings(db, {
    ...FAKE_SECRET,
    open: () => {
      throw new Error('다른 Windows 계정')
    },
  })
  expect(other.obsPassword()).toBe('')
})
