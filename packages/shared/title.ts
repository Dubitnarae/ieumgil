// 방송 제목 「설교제목｜2026.12.27 주일2부예배」. 서버와 화면이 같은 글을 만들고 같은 검사를 한다.

/** 유튜브의 한도는 글자 수다. 이모지를 둘로 세는 .length 로 재어 넘는 일이 없게 한다 */
export const TITLE_MAX = 100

/** day 는 '2026-12-27' */
export const makeTitle = (sermon: string, day: string, service: string) =>
  // 맥에서 복사한 글은 자모가 풀려(NFD) 있어 한 글자가 두세 글자로 세어진다
  `${sermon.trim().normalize('NFC')}｜${day.replaceAll('-', '.')} ${service}`

/** 제목으로 쓸 수 없는 이유. 쓸 수 있으면 빈 글 */
export function titleProblem(title: string) {
  if (title.length > TITLE_MAX)
    return `제목이 너무 깁니다(${title.length}자). 날짜와 예배 이름까지 ${TITLE_MAX}자 안이어야 합니다.`
  if (/[<>]/.test(title)) return '제목에는 < 와 > 를 쓸 수 없습니다.'
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(title))
    return '제목에 줄바꿈이나 보이지 않는 글자가 들어 있습니다. 지우고 다시 적어 주세요.'
  return ''
}
