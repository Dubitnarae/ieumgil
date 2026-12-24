// 이음길 창에 얹은 소리길 화면에만 넣는 다리. 기록을 알리는 것 하나뿐이고, 받는 쪽(index.ts)이 주소와 모양을 검사한다.
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('ieum', {
  report: (record: unknown) => ipcRenderer.send('report', record),
})
