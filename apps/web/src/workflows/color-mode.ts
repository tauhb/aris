import { useEffect, useState } from 'react'

/** Chủ đề sáng/tối của aris nằm ở data-theme trên <html> (mặc định tối). */
export function useColorMode(): 'light' | 'dark' {
  const read = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark')
  const [m, setM] = useState<'light' | 'dark'>(read)
  useEffect(() => {
    const mo = new MutationObserver(() => setM(read()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    // Chủ đề đổi giữa lúc vẽ lần đầu và lúc gắn bộ nghe thì bộ nghe lỡ: đọc lại một lần.
    setM(read())
    return () => mo.disconnect()
  }, [])
  return m
}
