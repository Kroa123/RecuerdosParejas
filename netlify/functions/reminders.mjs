import { configureVapid, listSubs, pushEnv, sendToSubs } from '../lib/send-push.mjs'
import { anniversaryEvent, dueReminders, formatDay, relativeDay, todayKey } from '../../src/lib/calendar.js'

/*
 * Función programada (cada 15 minutos): avisos de los planes del calendario.
 *  - Avisa a todos los dispositivos suscritos (los dos reciben los planes de ambos).
 *  - Cada envío se registra ANTES como { kind: 'eventLog' } con un id fijo por plan, día, aviso y
 *    dispositivo, así no se repite. Si el envío falla se borra el registro y se reintenta en la
 *    siguiente ejecución, hasta GRACE_MS después de la hora del aviso.
 *  - Los registros viejos se borran solos.
 *
 * Variables de entorno: ver netlify/lib/send-push.mjs
 */

export const config = { schedule: '*/15 * * * *' }

const GRACE_MS = 6 * 3600000
const LOG_TTL_MS = 3 * 86400000
const SEND_TIMEOUT_MS = 8000 // Netlify corta la función a los 30 s: un envío colgado debe fallar antes
const NEW_SUB_MARGIN_MS = 15 * 60000

const reply = (status, body) => Response.json(body, { status })

const short = (s, n = 140) => {
  const t = (s || '').trim()
  return t.length > n ? `${t.slice(0, n - 3)}…` : t
}

export function reminderPayload({ event, day, min }, now = new Date()) {
  // Lleva la fecha: si el celular estaba apagado, "Mañana" puede leerse cuando ya es hoy
  const date = `(${formatDay(day, { weekday: 'short', day: 'numeric', month: 'short' })})`
  const when = [relativeDay(day, todayKey(now)), date, event.time ? `a las ${event.time}` : ''].filter(Boolean).join(' ')
  return {
    title: short(event.title, 80) || 'Tienen un plan',
    body: short([when, event.place, event.note].map((s) => (s || '').trim()).filter(Boolean).join(' · ')),
    url: '/calendario',
    tag: `event-${event.id}-${day}-${min}`,
    always: true, // se muestra aunque el calendario esté abierto (ver public/sw.js)
  }
}

/* Reserva el envío; devuelve el registro o null si ya estaba hecho */
async function claim(store, key, logs) {
  if (logs.some((l) => l.id === key || l.key === key)) return null
  const data = { kind: 'eventLog', key, date: Date.now() }
  // En Supabase el id único impide que dos ejecuciones simultáneas avisen dos veces
  return store.insert ? store.insert({ id: key, ...data }) : store.create(data)
}

export async function runReminders(now = new Date(), env = pushEnv(), send = sendToSubs) {
  const { store } = env
  if (!store.ok || !env.publicKey || !env.privateKey) throw new Error('Faltan variables de entorno de push')
  const result = { due: 0, sent: 0, removed: 0, errors: 0 }

  const [events, couples] = await Promise.all([store.list('event'), store.list('couple')])
  const anniversary = anniversaryEvent(couples[0])
  const due = dueReminders(anniversary ? [...events, anniversary] : events, now.getTime(), GRACE_MS)
  result.due = due.length

  const logs = await store.list('eventLog')
  if (due.length) {
    const subs = await listSubs({ store })
    if (subs.length) configureVapid(env)
    await Promise.all(subs.map(async (sub) => {
      for (const item of due) {
        const { event, day, min } = item
        // Un dispositivo recién activado no recibe los avisos de horas anteriores
        if (item.at < Number(sub.date || 0) - NEW_SUB_MARGIN_MS) continue
        const key = `evlog-${event.id}-${day}-${(event.time || 'dia').replace(':', '')}-${min}-${sub.id}`
        let log = null
        try {
          log = await claim(store, key, logs)
          if (!log) continue
          const r = await send([sub], reminderPayload(item, now), { store, options: { timeout: SEND_TIMEOUT_MS } })
          result.sent += r.sent
          result.removed += r.removed
          if (r.removed) return // el dispositivo ya no existe
          if (!r.sent) throw new Error('No se pudo enviar')
        } catch {
          result.errors++
          // Se libera la reserva (con un segundo intento) para reintentar en la próxima ejecución
          if (log) await store.remove(log.id).catch(() => store.remove(log.id)).catch(() => {})
        }
      }
    }))
  }

  const old = logs.filter((l) => Number(l.date || 0) < now.getTime() - LOG_TTL_MS)
  await Promise.allSettled(old.map((l) => store.remove(l.id)))
  return result
}

export default async () => {
  try {
    return reply(200, await runReminders())
  } catch (e) {
    return reply(500, { error: e.message || 'Error al enviar los avisos del calendario' })
  }
}
