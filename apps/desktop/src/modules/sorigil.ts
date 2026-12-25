// 소리길(점검·안내 웹앱)을 이음길 안에서 연다. 서버가 없는 웹앱이라 상태를 물을 수 없고,
// 이음길 창에 연 화면이 기록을 남길 때마다 알려 온다(preload.ts → server.ts report).
import type { Module } from '../../../../packages/shared/module.ts'
import type { Db } from '../db/db.ts'
import { dayOf, kst } from './broadcast/runs.ts'
import { bag, count, oneOf, text } from './linked.ts'

const UI = 'https://dubitnarae.github.io/sorigil/'
/** 오늘 마친 체크. 이음길을 껐다 켜도 남는다 */
const TODAY = 'sorigil.today'
const RESULTS = { solved: '해결', 'call-leader': '리더에게 연락' }

/** 사람이 적은 글. 이름이 있을 수 있어 「」로 싸 두면 이름을 가리고 내보낼 때 함께 가려진다 */
const words = (v: unknown, what: string) => {
  const said = text(v, 1000, what).replace(/\s+/g, ' ').trim()
  return said && `「${said}」`
}

/** 소리길의 recordSchema(src/engine/records.ts)와 같은 모양인지 보고 한 줄로 만든다. 어긋나면 던진다.
 *  sum 이 있으면 예배 요약에 넣고, 같은 sum 은 마지막 것만 남는다 */
export function readRecord(raw: unknown) {
  const r = bag(raw, 'record')
  const kind = oneOf(r.kind, ['check', 'trouble', 'memo'], 'kind')
  if (kind === 'trouble') {
    const result = RESULTS[oneOf(r.result, ['solved', 'call-leader'], 'result')]
    return { who: '소리길', text: `음향 문제: ${text(r.title, 60, 'title')} – ${result}` }
  }
  const who = text(r.who, 20, 'who').trim() || '소리길'
  if (kind === 'memo')
    return { who, text: `다음 사람에게: ${words(r.text, 'text')}`, sum: text(r.id, 60, 'id') }
  const title = text(r.title, 40, 'title')
  const check = `${title} ${count(r.done, 'done')}/${count(r.total, 'total')}`
  const note = words(r.note ?? '', 'note')
  const next = words(r.next ?? '', 'next')
  const more = [note && `특이사항 ${note}`, next && `다음 사람에게 ${next}`].filter(Boolean)
  return { who, text: [`점검: ${check}`, ...more].join(' · '), sum: title, check }
}

type Options = { db: Db; now?: () => number }

export function createSorigil({ db, now = Date.now }: Options): Module {
  let tell = () => {}
  let [at, check] = (db.getSetting(TODAY) ?? '').split('\n')
  return {
    info: { id: 'sorigil', name: '점검 · 소리길', ui: UI },
    status() {
      const did = !!at && dayOf(Number(at)) === dayOf(now())
      return {
        // 휴대폰의 소리길로 체크했을 수도 있어, 안 했다고 경고하지는 않는다
        level: did ? 'ok' : 'off',
        headline: did ? check : '오늘 체크 전',
        detail: did
          ? `오늘 ${kst(Number(at)).slice(11, 16)}에 마쳤습니다`
          : '이음길 창에서 열어 체크하면 예배 요약에 들어갑니다. 처음 열 때는 인터넷이 필요합니다',
        ...{ metrics: [], alerts: [], actions: [] },
      }
    },
    phone: async () => ({
      url: UI,
      note: '휴대폰에서 한 체크는 이음길의 예배 요약에 들어가지 않습니다.',
    }),
    onChange: (f) => void (tell = f),
    run: async () => ({ ok: false, need: 'no', text: '소리길에는 누를 동작이 없습니다.' }),
    report(raw) {
      const got = readRecord(raw)
      if (got.check) {
        ;[at, check] = [String(now()), got.check]
        db.setSetting(TODAY, `${at}\n${check}`)
        tell()
      }
      return got
    },
    close: () => {},
  }
}
