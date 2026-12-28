import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { copyText } from '@/lib/clipboard'

async function copyPending(link: Promise<string>): Promise<boolean> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
    return copyText(await link)
  // Start the write during the click, before waiting for the server loses user activation.
  const data = link.then((url) => new Blob([url], { type: 'text/plain' }))
  try {
    const item = new ClipboardItem({ 'text/plain': data })
    await Promise.all([data, navigator.clipboard.write([item])])
    return true
  } catch {
    await data
    return false
  }
}

export function useLinkCopy(link: string | (() => Promise<string>)) {
  const [result, setResult] = useState<'copied' | 'failed'>()
  const attempt = useRef(0)
  useLayoutEffect(() => {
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
    const write =
      typeof link === 'string'
        ? copyText(link)
        : copyPending(
            link().then((url) => {
              if (current !== attempt.current) throw new Error('Invitation changed.')
              return url
            }),
          )
    const ok = await write.catch((error) => {
      if (current === attempt.current) throw error
      return false
    })
    if (current !== attempt.current) return
    setResult(ok ? 'copied' : 'failed')
    if (!ok) onFailure?.()
  }
  return { copy, copied: result === 'copied', failed: result === 'failed' }
}
