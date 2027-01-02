// 이 PC 에서 도는 프로그램마다 CPU 와 메모리. 상세 기록에만 쓴다.
// Node 로는 다른 프로그램을 볼 수 없어 Windows PowerShell 하나를 켜 두고 물을 때마다 한 줄씩 받는다.
// 한 번 묻는 데 CPU 를 약 0.05초 쓴다(프로그램 350개일 때). 창 제목이나 명령줄은 읽지 않는다.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { availableParallelism, constants, setPriority } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const EVERY_MS = 10_000
/** 한 줄을 받으면 한 번 답한다. 이음길이 갑자기 꺼지면 받을 것이 끊겨 저절로 끝난다 */
const SCRIPT = `
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
while ($null -ne [Console]::In.ReadLine()) {
  $all = Get-Process | ForEach-Object {
    $cpu = if ($null -eq $_.CPU) { -1 } else { [long]($_.CPU * 1000) }
    '{0}|{1}|{2}|{3}' -f $_.ProcessName, $_.Id, $cpu, $_.WorkingSet64
    $_.Dispose()
  }
  [Console]::Out.WriteLine($all -join ';')
}`

/** 이름마다 [CPU %(PC 전체가 100, 볼 수 없으면 null), 메모리 MB, 개수] */
export type Programs = Record<string, [cpu: number | null, mb: number, count: number]>

/** 돌려준 것을 부르면 그만두고, 도우미가 끝나면 답한다 */
export function readPrograms(tell: (programs: Programs) => void, { everyMs = EVERY_MS } = {}) {
  const exe = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  )
  const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  // 켜지 못하면 이 칸만 빠진다
  child.on('error', () => {})
  // 끝난 도우미에 물으면 오류가 난다. 기록이 빠질 뿐이라 넘어간다
  child.stdin.on('error', () => {})
  const exited = once(child, 'exit').catch(() => {})
  try {
    if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL)
  } catch {
    // 낮추지 못해도 된다
  }
  let was = new Map<string, number>()
  let wasAt = 0
  let asked = false
  let stopped = false
  createInterface({ input: child.stdout }).on('line', (line) => {
    asked = false
    // 그만둔 뒤에 온 답. 연습 모드로 바꾼 뒤라면 실제의 값이 섞인다
    if (stopped) return
    const at = performance.now()
    const now = new Map<string, number>()
    const all: Programs = {}
    for (const one of line.split(';')) {
      const [name, pid, cpu, bytes] = one.split('|')
      if (!name || bytes === undefined) continue
      const mine = (all[name] ??= [null, 0, 0])
      mine[1] += Number(bytes) / 2 ** 20
      mine[2]++
      if (Number(cpu) < 0) continue
      const key = `${name} ${pid}`
      now.set(key, Number(cpu))
      const before = was.get(key)
      if (before !== undefined) mine[0] = (mine[0] ?? 0) + Number(cpu) - before
    }
    const full = (at - wasAt) * availableParallelism()
    for (const p of Object.values(all)) {
      if (p[0] !== null) p[0] = Math.min(100, Math.round((p[0] / full) * 1000) / 10)
      p[1] = Math.round(p[1])
    }
    was = now
    wasAt = at
    tell(all)
  })
  const ask = () => {
    // PC 가 바빠 답이 늦으면 쌓지 않는다
    if (asked || child.exitCode !== null) return
    asked = true
    child.stdin.write('\n')
  }
  ask()
  const timer = setInterval(ask, everyMs)
  return () => {
    stopped = true
    clearInterval(timer)
    child.stdin.end()
    return exited
  }
}
