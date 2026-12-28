import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/** "Tin này không còn": hiện 4 giây mỗi khi bộ đếm `n` tăng so với lúc mount (mount lại không hiện lại toast cũ). Shell giữ một cái cho mỗi luồng. */
export function MsgGoneToast({ n }: { n: number }) {
  const seen = useRef(n)
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (n <= seen.current) return
    seen.current = n
    setOn(true)
    const t = setTimeout(() => setOn(false), 4000)
    return () => clearTimeout(t)
  }, [n])
  return on ? createPortal(<div className="mm-toast" role="status">Tin này không còn</div>, document.body) : null
}
