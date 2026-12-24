// 다른 프로그램 켜기(OBS, 소리지기 …). 이음길이 꺼져도 그 프로그램은 남는다.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { statSync } from 'node:fs'

/** 이름이 .exe 로 끝나는 폴더도 있으므로 파일인지까지 본다 */
export const isFile = (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile() === true

/** Windows 작업 관리자에 그 이름의 프로그램이 떠 있는지 */
export const isRunning = (image: string) =>
  new Promise<boolean>((done) =>
    execFile(
      'tasklist',
      ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'],
      { windowsHide: true, timeout: 5000 },
      (e, out) => done(!e && out.toLowerCase().includes(`"${image.toLowerCase()}"`)),
    ),
  )

/** 설치 폴더를 작업 폴더로 해야 OBS 가 자기 파일(언어, 플러그인)을 찾는다.
 *  실행이 시작될 때까지 기다려, 못 켰는데(권한, 깨진 파일) 켰다고 답하지 않는다 */
export async function launchExe(exe: string, cwd: string) {
  const child = spawn(exe, [], { cwd, detached: true, stdio: 'ignore' })
  await once(child, 'spawn')
  child.unref()
}
