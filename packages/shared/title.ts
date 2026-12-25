// 방송 제목 「설교제목｜2026.12.27 주일2부예배」. 서버와 화면이 같은 글을 만들고 같은 검사를 한다.

/** 유튜브의 한도는 글자 수다. 이모지를 둘로 세는 .length 로 재어 넘는 일이 없게 한다 */
export const TITLE_MAX = 100

/** day 는 '2026-12-27' */
export const makeTitle = (sermon: string, day: string, service: string) =>
  // 맥에서 복사한 글은 자모가 풀려(NFD) 있어 한 글자가 두세 글자로 세어진다
  `${sermon.trim().normalize('NFC')}｜${day.replaceAll('-', '.')} ${service}`

/** 설교 제목이 글의 맨 앞에 낱말째로 있는지. 「빛」이 「빛과 소금」의 앞부분으로 잡히지 않게 */
const leads = (title: string, sermon: string) =>
  !!sermon && title.startsWith(sermon) && !/^[\p{L}\p{N}]/u.test(title.slice(sermon.length))
/** 유튜브의 지금 제목에서 앞의 설교 제목만 바꾼다. 뒤의 날짜·예배 이름과 사람이 붙인 부제는 그대로다.
 *  이미 새 제목이면 그대로 돌려주고, 앞의 설교 제목을 찾을 수 없으면 빈 글 */
export function swapSermon(title: string, before: string, after: string) {
  const [now, was, next] = [title, before, after].map((s) => s.trim().normalize('NFC'))
  // 「빛」을 「빛 되신 주」로 바꾼 뒤에 또 누르면 둘 다 맨 앞에 있다. 더 긴 쪽이 지금 적힌 것이다
  if (leads(now, next) && !(was.length > next.length && leads(now, was))) return title
  return leads(now, was) ? next + now.slice(was.length) : ''
}

/** 제목으로 쓸 수 없는 이유. 쓸 수 있으면 빈 글 */
export function titleProblem(title: string) {
  if (title.length > TITLE_MAX)
    return `제목이 너무 깁니다(${title.length}자). 날짜와 예배 이름까지 ${TITLE_MAX}자 안이어야 합니다.`
  if (/[<>]/.test(title)) return '제목에는 < 와 > 를 쓸 수 없습니다.'
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title))
    return '제목에 줄바꿈이나 보이지 않는 글자가 들어 있습니다. 지우고 다시 적어 주세요.'
  return ''
}
