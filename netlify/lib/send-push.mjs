import { sendNotification, setVapidDetails } from 'web-push'
import { createStore, storeEnv } from './store.mjs'

/*
 * Ayudas compartidas para las funciones de Netlify que envían notificaciones push.
 * Las usan notify.mjs (mensajes del chat) y daily.mjs (cápsulas y pregunta del día).
 *
 * Variables de entorno:
 *   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY (las mismas que usa la página; ver netlify/lib/store.mjs)
 *   o, sin Supabase, VITE_MOCKAPI_URL, VITE_MOCKAPI_RESOURCE
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY       (par de claves VAPID)
 *   VAPID_SUBJECT (opcional)                  mailto: o https:; por defecto la URL del sitio
 */

/* Configuración de datos y de VAPID leída del entorno. `store` accede a los registros. */
export function pushEnv() {
  const store = createStore(storeEnv())
  return {
    store,
    publicKey: (process.env.VAPID_PUBLIC_KEY || process.env.VITE_VAPID_PUBLIC_KEY || '').trim(),
    privateKey: (process.env.VAPID_PRIVATE_KEY || '').trim(),
    subject: process.env.VAPID_SUBJECT || process.env.URL || 'mailto:avisos@example.com',
  }
}

/* Suscripciones válidas guardadas (sin repetir dispositivo) */
export async function listSubs({ store }) {
  return (await store.list('pushSub'))
    .filter((s) => s.endpoint && s.keys?.p256dh && s.keys?.auth)
    .filter((s, i, list) => list.findIndex((x) => x.endpoint === s.endpoint) === i)
}

let vapidReady = false
export function configureVapid({ subject, publicKey, privateKey }) {
  if (vapidReady) return
  setVapidDetails(subject, publicKey, privateKey)
  vapidReady = true
}

/*
 * Envía `payload` (objeto o cadena) a cada suscripción.
 * Las que responden 404/410 ya no existen (app desinstalada o permiso revocado) y se borran.
 * Devuelve { sent, removed }.
 */
export async function sendToSubs(subs, payload, { store, options = {} }) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  let sent = 0
  let removed = 0
  await Promise.allSettled((subs || []).map(async (s) => {
    try {
      await sendNotification({ endpoint: s.endpoint, keys: s.keys }, body, { TTL: 60 * 60 * 24, urgency: 'high', ...options })
      sent++
    } catch (e) {
      if (e?.statusCode === 404 || e?.statusCode === 410) {
        if (s.id) await Promise.resolve(store.remove(s.id)).catch(() => {})
        removed++
      }
    }
  }))
  return { sent, removed }
}
