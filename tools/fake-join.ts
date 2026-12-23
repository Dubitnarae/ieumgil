// 가상 OBS 가 보내는 영상을 가상 유튜브가 받는 것처럼 잇는다: OBS 에 든 스트림 키로 송출하면 그 키에 걸린 방송이 켜진다.
import type { FakeObs } from './fake-obs/obs.ts'
import type { FakeYoutube } from './fake-youtube/youtube.ts'

export function joinFakes(obs: FakeObs, youtube: FakeYoutube) {
  obs.onSend = youtube.receive
}
