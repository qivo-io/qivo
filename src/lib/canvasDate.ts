export function canvasDate(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function watchCanvasDate(receive: (date: string) => void): () => void {
  let stopped = false
  let currentDate: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const check = () => {
    if (stopped) return
    clearTimeout(timer)

    const now = new Date()
    const date = canvasDate(now)
    if (date !== currentDate) {
      currentDate = date
      receive(date)
    }

    const midnight = new Date(now)
    midnight.setUTCHours(24, 0, 0, 0)
    if (!stopped) timer = setTimeout(check, midnight.getTime() - now.getTime())
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') check()
  }

  window.addEventListener('focus', check)
  window.addEventListener('pageshow', check)
  document.addEventListener('visibilitychange', onVisibilityChange)
  check()

  return () => {
    stopped = true
    clearTimeout(timer)
    window.removeEventListener('focus', check)
    window.removeEventListener('pageshow', check)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
