import { createRoot } from 'react-dom/client'
import { App, PopupWindow } from './App.tsx'
import './style.css'

// 파일을 창에 떨어뜨리면 화면이 그 파일로 넘어가 버린다. 파일을 고르는 칸에 놓는 것만 그대로 둔다
const stay = (e: DragEvent) => {
  const picker = e.target instanceof HTMLInputElement && e.target.type === 'file'
  if (e.dataTransfer?.types.includes('Files') && !picker) e.preventDefault()
}
document.addEventListener('dragover', stay)
document.addEventListener('drop', stay)

const popup = new URLSearchParams(location.search).has('popup')
createRoot(document.getElementById('root')!).render(popup ? <PopupWindow /> : <App />)
