import { useCallback, useEffect, useRef, useState } from 'react'
import { getConfig } from '../lib/api'
import { myName } from '../lib/chat'
import { enablePush, pushStatus, pushSupported } from '../lib/push'

/* Por qué no se pueden ofrecer: 'local' | 'browser' | 'config' */
function unavailableReason() {
  if (getConfig().mode !== 'remote') return 'local'
  return pushSupported() ? 'config' : 'browser'
}

/*
 * Estado de los avisos push en este dispositivo (los mismos que se activan en el chat).
 *   status: null (comprobando) | 'on' | 'off' | 'denied' | 'unavailable'
 *   enable(): pide permiso y suscribe; lanza Error con un texto para mostrar
 */
export function usePush() {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(false)
  const busyRef = useRef(false)

  const refresh = useCallback(async () => {
    const s = await pushStatus()
    if (alive.current) setStatus(s)
  }, [])

  useEffect(() => {
    alive.current = true
    refresh()
    // Al volver de los ajustes del navegador el permiso puede haber cambiado
    const onVisible = () => { if (document.visibilityState === 'visible' && !busyRef.current) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive.current = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refresh])

  const enable = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await enablePush(myName())
    } finally {
      await refresh()
      busyRef.current = false
      if (alive.current) setBusy(false)
    }
  }

  return { status, busy, enable, reason: status === 'unavailable' ? unavailableReason() : '' }
}
