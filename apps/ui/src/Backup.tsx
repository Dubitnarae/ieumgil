// 설정의 「설정 백업」 칸. 파일을 만들고 검사하고 되돌리는 것은 서버가 한다.
import { saveFile } from './parts.tsx'
import { api, leave, settle, toast, useStore } from './store.ts'

/** 서버가 한 번에 받는 글(1 MB)보다 크면 까닭을 알리지 못하고 끊긴다. 백업 파일은 예배 하나에 2 KB 쯤이다 */
const FILE_MAX = 900_000
const fail = (e: Error) => toast(e.message)

/** done: 되돌린 뒤에 다른 칸들이 새 설정을 읽게 한다 */
export function Backup({ done }: { done: () => void }) {
  const local = useStore((s) => s.me?.local)
  const demo = useStore((s) => s.board?.demo)
  if (!local) return null
  // 적던 칸은 파일에 들어가지 않고, 되돌리면 사라진다
  const save = async () => {
    if (await leave('계속')) await api.backup().then((text) => saveFile('이음길_설정', text), fail)
  }
  const restore = async (input: HTMLInputElement) => {
    const file = input.files?.[0]
    if (!file) return
    const big = file.size > FILE_MAX
    const text = big ? '' : await file.text()
    // 같은 파일을 다시 골라도 알아차리게 비운다
    input.value = ''
    if (big) return toast('이음길의 설정 백업 파일이 아닙니다.')
    if (!(await leave('계속'))) return
    if (await settle((confirmed) => api.restoreBackup(text, confirmed))) done()
  }
  return (
    <section className="card">
      <h2>설정 백업</h2>
      <p>
        방송실 PC가 고장 나거나 바뀔 때를 위해 설정을 파일 하나로 저장합니다. 예배 종류, 시간표, OBS
        장면과 주소, 자막 주소가 들어갑니다.
      </p>
      {demo ? (
        <p className="empty">연습 모드에서는 쓸 수 없습니다.</p>
      ) : (
        <div className="form">
          <div className="actions">
            <button onClick={() => void save()}>백업 파일 저장</button>
          </div>
          <label>
            <span>백업 파일로 되돌리기</span>
            <input type="file" accept=".json" onChange={(e) => void restore(e.currentTarget)} />
            <small>파일을 고르면 무엇이 바뀌는지 먼저 보여 주고 묻습니다.</small>
          </label>
          <small>
            비밀번호와 로그인은 파일에 없습니다. 새 PC에서는 OBS 비밀번호, 구글 열쇠와 로그인, 전용
            스트림 키, 텔레그램, 휴대폰 PIN을 다시 넣어 주세요. 파일에는 설교자와 교회 이름이 있으니
            공개된 곳에 올리지 마세요.
          </small>
        </div>
      )}
    </section>
  )
}
