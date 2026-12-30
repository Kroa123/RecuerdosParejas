/*
 * Calendario de la pareja.
 * JS puro (sin React, sin import.meta ni APIs del navegador): lo usan la página /calendario,
 * la portada y la función programada netlify/functions/reminders.mjs.
 *
 *   { kind: 'event', author, title, type, day: 'YYYY-MM-DD', time: 'HH:MM' | '', place, note,
 *     repeat: 'none' | 'weekly' | 'monthly' | 'yearly', remind: [minutos antes], remindSince, date }
 *
 * `day` y `time` son siempre hora de Lima (UTC-5 fijo), así ambos ven y reciben lo mismo.
 * `remindSince` (ms) es cuándo se fijó el horario: los avisos anteriores a ese momento no se envían.
 */
import { limaKey } from './questions.js'

const DAY_MS = 86400000
const MIN_MS = 60000
const LIMA_OFFSET_MS = 5 * 3600000

export const DEFAULT_TIME = '09:00' // hora de los avisos cuando el plan no tiene hora

export const EVENT_TYPES = [
  { id: 'cita', label: 'Cita' },
  { id: 'cumple', label: 'Cumpleaños' },
  { id: 'aniversario', label: 'Aniversario' },
  { id: 'viaje', label: 'Viaje' },
  { id: 'pendiente', label: 'Pendiente' },
]

export const REPEATS = [
  { id: 'none', label: 'No se repite' },
  { id: 'weekly', label: 'Cada semana' },
  { id: 'monthly', label: 'Cada mes' },
  { id: 'yearly', label: 'Cada año' },
]

export const REMINDERS = [
  { min: 0, label: 'A la hora' },
  { min: 60, label: '1 hora antes' },
  { min: 1440, label: '1 día antes' },
  { min: 10080, label: '1 semana antes' },
]

/* ---------- Claves de día 'YYYY-MM-DD' (se operan en UTC para no depender de la zona del equipo) ---------- */
const pad2 = (n) => String(n).padStart(2, '0')
const toUtc = (key) => Date.parse(`${key}T00:00:00Z`)
const fromUtc = (ms) => new Date(ms).toISOString().slice(0, 10)

export const isDayKey = (key) => /^\d{4}-\d{2}-\d{2}$/.test(key || '') && Number.isFinite(toUtc(key)) && fromUtc(toUtc(key)) === key
export const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '')
export const todayKey = (now = new Date()) => limaKey(now)
export const addDays = (key, n) => fromUtc(toUtc(key) + n * DAY_MS)
export const daysBetween = (from, to) => Math.round((toUtc(to) - toUtc(from)) / DAY_MS)

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate() // m: 1-12
const makeKey = (y, m, d) => `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(Math.min(d, daysInMonth(y, m)))}`

/* 'YYYY-MM' desplazado n meses */
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number)
  const i = y * 12 + (m - 1) + n
  return `${String(Math.floor(i / 12)).padStart(4, '0')}-${pad2((((i % 12) + 12) % 12) + 1)}`
}

/* Semanas completas (de lunes a domingo) que cubren el mes 'YYYY-MM': [[clave × 7], ...] */
export function monthWeeks(month) {
  const [y, m] = month.split('-').map(Number)
  const first = `${month}-01`
  const last = makeKey(y, m, 31)
  let day = addDays(first, -((new Date(toUtc(first)).getUTCDay() + 6) % 7))
  const weeks = []
  while (day <= last) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)))
    day = addDays(day, 7)
  }
  return weeks
}

/* Texto en español de una clave de día (opciones de Intl) */
export const formatDay = (key, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(toUtc(key)).toLocaleDateString('es', { ...opts, timeZone: 'UTC' })

/* "Hoy", "Mañana" o "En 5 días" */
export function relativeDay(key, today = todayKey()) {
  const n = daysBetween(today, key)
  if (n === 0) return 'Hoy'
  if (n === 1) return 'Mañana'
  if (n === -1) return 'Ayer'
  return n > 0 ? `En ${n} días` : `Hace ${-n} días`
}

/* ---------- Repeticiones ---------- */

/*
 * Días en que ocurre el plan entre `from` y `to` (inclusive).
 * El 29-31 se ajusta al último día en los meses más cortos (y el 29 de febrero, al 28).
 */
export function occurrences(ev, from, to) {
  if (!isDayKey(ev?.day) || from > to || ev.day > to) return []
  const start = from > ev.day ? from : ev.day
  const out = []
  if (ev.repeat === 'weekly') {
    const gap = daysBetween(ev.day, start) % 7
    for (let k = gap ? addDays(start, 7 - gap) : start; k <= to; k = addDays(k, 7)) out.push(k)
    return out
  }
  if (ev.repeat === 'monthly' || ev.repeat === 'yearly') {
    const [, month, dom] = ev.day.split('-').map(Number)
    for (let mk = start.slice(0, 7); mk <= to.slice(0, 7); mk = addMonths(mk, 1)) {
      const [y, m] = mk.split('-').map(Number)
      if (ev.repeat === 'yearly' && m !== month) continue
      const k = makeKey(y, m, dom)
      if (k >= start && k <= to) out.push(k)
    }
    return out
  }
  return ev.day >= from ? [ev.day] : []
}

/* Orden dentro de un día: primero los planes sin hora, luego por hora */
const byTime = (a, b) => (a.event.time || '').localeCompare(b.event.time || '') || (a.event.title || '').localeCompare(b.event.title || '')

/* { 'YYYY-MM-DD': [evento, ...] } entre dos días (inclusive) */
export function eventsByDay(events, from, to) {
  const map = {}
  for (const event of events) for (const day of occurrences(event, from, to)) (map[day] ||= []).push({ event, day })
  for (const day of Object.keys(map)) map[day] = map[day].sort(byTime).map((x) => x.event)
  return map
}

/*
 * Próximos planes: [{ event, day }] en orden, solo la siguiente vez de cada uno.
 * Un plan de hoy con hora deja de contar cuando ya pasó.
 * El aniversario tiene lugar asegurado si faltan 30 días o menos, aunque haya muchos planes antes.
 */
export function upcoming(events, now = new Date(), limit = 6) {
  const today = todayKey(now)
  const horizon = addDays(today, 366)
  const out = []
  for (const event of events) {
    const to = event.day > horizon ? event.day : horizon // un plan único puede estar a más de un año
    const day = occurrences(event, today, to).find((d) => !isTime(event.time) || occurrenceAt(event, d) >= new Date(now).getTime())
    if (day) out.push({ event, day })
  }
  out.sort((a, b) => a.day.localeCompare(b.day) || byTime(a, b))
  const shown = out.slice(0, limit)
  const anniversary = out.find((x) => x.event.auto && daysBetween(today, x.day) <= 30)
  if (anniversary && !shown.includes(anniversary)) shown[shown.length - 1] = anniversary
  return shown
}

/* ---------- Avisos ---------- */

/* Momento (ms) de una ocurrencia; sin hora se toma DEFAULT_TIME */
export const occurrenceAt = (ev, day) => Date.parse(`${day}T${isTime(ev.time) ? ev.time : DEFAULT_TIME}:00Z`) + LIMA_OFFSET_MS

/* Minutos de aviso válidos y sin repetir */
export const remindersOf = (ev) =>
  [...new Set((Array.isArray(ev?.remind) ? ev.remind : []).map(Number))].filter((m) => REMINDERS.some((r) => r.min === m))

/* Avisos que tocaba enviar en (now - graceMs, now]: [{ event, day, min, at }] */
export function dueReminders(events, now, graceMs) {
  const out = []
  for (const event of events) {
    const since = Math.max(now - graceMs, Number(event.remindSince) || 0)
    for (const min of remindersOf(event)) {
      const lead = min * MIN_MS
      const from = addDays(limaKey(since + lead), -1)
      const to = addDays(limaKey(now + lead), 1)
      for (const day of occurrences(event, from, to)) {
        const at = occurrenceAt(event, day) - lead
        if (at > since && at <= now) out.push({ event, day, min, at })
      }
    }
  }
  return out.sort((a, b) => a.at - b.at)
}

/* ¿Cambió algo que afecta a los avisos? (si no, se conserva remindSince al editar) */
export const scheduleChanged = (a, b) =>
  !a || ['day', 'time', 'repeat'].some((k) => (a[k] || '') !== (b[k] || '')) ||
  remindersOf(a).sort().join() !== remindersOf(b).sort().join()

/*
 * remindSince al editar un plan. Si solo cambió la lista de avisos se dejan 15 minutos de margen
 * (lo que tarda en pasar la función), para no perder uno que acaba de vencer y aún no se envió.
 */
export function nextRemindSince(prev, next, now) {
  if (!scheduleChanged(prev, next)) return prev.remindSince
  const sameTime = ['day', 'time', 'repeat'].every((k) => (prev[k] || '') === (next[k] || ''))
  return sameTime ? Math.max(Number(prev.remindSince) || 0, now - 15 * MIN_MS) : now
}

/* ---------- Aniversario automático ---------- */

/* Plan virtual (no se guarda) a partir de couple.since; null si no hay fecha */
export function anniversaryEvent(couple) {
  const since = Number(couple?.since)
  if (!since) return null
  return {
    id: 'aniversario',
    kind: 'event',
    auto: true,
    title: 'Nuestro aniversario',
    type: 'aniversario',
    day: limaKey(since),
    time: '',
    repeat: 'yearly',
    remind: [0, 1440, 10080],
  }
}
