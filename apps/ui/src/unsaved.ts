// 설정에 저장하지 않은 칸이 있는 채 다른 화면으로 가거나 방송을 준비·시작하지 않게, 고치던 것을 한곳에 적어 두고 묻는다.
// 공개 범위를 바꾸고 저장하지 않아 방송이 공개로 나간 일이 있었다.

/** 저장한 결과. again: 저장했지만 이미 준비한 방송에는 [다시 준비]를 눌러야 들어감. false: 저장하지 못함(까닭은 띄웠음) */
export type Saved = boolean | 'again'
export type Edit = {
  /** 물을 때 보일 이름 */
  name: string
  save: () => Promise<Saved>
  drop: () => void
}
export type Choice = 'save' | 'drop' | 'stay'

/** 고치는 중인 것. 열쇠는 '연습 모드인지 종류 이름' */
const edits = new Map<string, Edit>()
export function noteEdit(key: string, edit: Edit | null) {
  if (edit) edits.set(key, edit)
  else edits.delete(key)
}
export function forgetEdits(start: string) {
  for (const key of edits.keys()) if (key.startsWith(start)) edits.delete(key)
}

/** start 로 시작하는 것이 남아 있으면 묻고, 고른 대로 저장하거나 버린다. false 면 하려던 일을 하지 않는다 */
export async function settleEdits(
  start: string,
  ask: (names: string[]) => Promise<Choice>,
): Promise<Saved> {
  const left = [...edits].filter(([key]) => key.startsWith(start))
  if (!left.length) return true
  const choice = await ask(left.map(([, e]) => e.name))
  if (choice === 'stay') return false
  let result: Saved = true
  for (const [key, edit] of left) {
    if (choice === 'drop') edit.drop()
    else {
      const saved = await edit.save()
      if (!saved) return false
      if (saved === 'again') result = saved
    }
    // 화면이 곧바로 사라지면 스스로 지울 틈이 없다
    edits.delete(key)
  }
  return result
}
