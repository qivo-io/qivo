import { useEffect, useRef, useState } from 'react'
import { copyText } from '@/lib/clipboard'

export function useLinkCopy(link: string) {
  const [result, setResult] = useState<'copied' | 'failed'>()
  const attempt = useRef(0)
  useEffect(() => {
    setResult(undefined)
    return () => {
      attempt.current += 1
    }
  }, [link])
  useEffect(() => {
    if (result !== 'copied') return
    const timer = setTimeout(() => setResult(undefined), 2000)
    return () => clearTimeout(timer)
  }, [result])
  const copy = async (onFailure?: () => void) => {
    const current = ++attempt.current
    setResult(undefined)
    const ok = await copyText(link)
    if (current !== attempt.current) return
    setResult(ok ? 'copied' : 'failed')
    if (!ok) onFailure?.()
  }
  return { copy, copied: result === 'copied', failed: result === 'failed' }
}
