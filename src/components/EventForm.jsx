import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { createItem, mutateItem } from '../lib/api'
import { myName } from '../lib/chat'
import { EVENT_TYPES, REMINDERS, REPEATS, isDayKey, isTime, nextRemindSince, occurrenceAt, remindersOf } from '../lib/calendar'
import Icon from './Icon'
import { useToast } from './Toast'

const YEARLY_TYPES = ['cumple', 'aniversario']
const DEFAULT_REMIND = [1440, 0]

/* Texto de un aviso; sin hora, "A la hora" pasa a ser "El mismo día" */
export function reminderLabel(min, time) {
  if (min === 0 && !isTime(time)) return 'El mismo día'
  return REMINDERS.find((r) => r.min === min)?.label || ''
}

/* Solo los campos que esta persona cambió: así no se pisa lo que la otra editó mientras tanto */
function changedFields(event, fields) {
  const before = {
    title: event.title || '',
    type: event.type || 'cita',
    day: event.day || '',
    time: isTime(event.time) ? event.time : '',
    place: event.place || '',
    note: event.note || '',
    repeat: event.repeat || 'none',
    remind: remindersOf(event),
  }
  const flat = (v) => (Array.isArray(v) ? [...v].sort().join() : v)
  return Object.fromEntries(Object.entries(fields).filter(([k, v]) => flat(v) !== flat(before[k])))
}

/*
 * Formulario de un plan del calendario (dentro de un Modal).
 *   event: plan que se edita (sin él, se crea uno nuevo)
 *   day:   día propuesto para un plan nuevo
 *   onSaved(plan guardado)
 */
export default function EventForm({ event, day: initialDay = '', onSaved }) {
  const [title, setTitle] = useState(event?.title || '')
  const [type, setType] = useState(event?.type || 'cita')
  const [day, setDay] = useState(event?.day || initialDay)
  const [time, setTime] = useState(isTime(event?.time) ? event.time : '')
  const [place, setPlace] = useState(event?.place || '')
  const [note, setNote] = useState(event?.note || '')
  const [repeat, setRepeat] = useState(event?.repeat || 'none')
  // 'auto' = la puso el tipo elegido; 'user' = la eligió la persona (ya no se cambia sola)
  const [repeatBy, setRepeatBy] = useState('')
  const [remind, setRemind] = useState(event ? remindersOf(event) : DEFAULT_REMIND)
  const [busy, setBusy] = useState(false)
  const typeId = useId()
  const toast = useToast()
  const author = myName()

  if (!author) {
    return (
      <div className="empty-state">
        <Icon name="user" size={28} />
        <h3>Primero dinos quién eres</h3>
        <p>Elige tu nombre en el chat para firmar lo que anotes.</p>
        <Link className="btn" to="/chat"><Icon name="message" /> Ir al chat</Link>
      </div>
    )
  }

  const hasTime = isTime(time)
  const options = REMINDERS.filter((r) => hasTime || r.min !== 60)
  const chosen = options.map((r) => r.min).filter((min) => remind.includes(min))
  // Avisos de un plan único cuya hora ya pasó
  const missed = repeat === 'none' && isDayKey(day)
    ? chosen.filter((min) => occurrenceAt({ time }, day) - min * 60000 <= Date.now())
    : []

  /* Cumpleaños y aniversarios proponen "Cada año"; al cambiar a otro tipo se deshace la propuesta */
  const pickType = (id) => {
    setType(id)
    if (YEARLY_TYPES.includes(id)) {
      if (repeat === 'none' && repeatBy !== 'user') { setRepeat('yearly'); setRepeatBy('auto') }
    } else if (repeatBy === 'auto') {
      setRepeat('none')
      setRepeatBy('')
    }
  }

  const toggleRemind = (min) => setRemind((r) => (r.includes(min) ? r.filter((m) => m !== min) : [...r, min]))

  const submit = async (e) => {
    e.preventDefault()
    if (busy) return
    if (!title.trim()) return toast('Escribe qué quieren hacer', 'error')
    if (!isDayKey(day)) return toast('Elige una fecha válida', 'error')
    const fields = { title: title.trim(), type, day, time: hasTime ? time : '', place: place.trim(), note: note.trim(), repeat, remind: chosen }
    const changes = event ? changedFields(event, fields) : fields
    const now = Date.now()
    setBusy(true)
    try {
      const saved = event
        ? await mutateItem(event.id, (x) => {
          const next = { ...x, ...changes }
          return { ...next, remindSince: nextRemindSince(x, next, now) }
        })
        : await createItem('event', { ...fields, author, remindSince: now })
      toast(event ? 'Cambios guardados' : 'Anotado en el calendario')
      onSaved(saved)
    } catch (err) {
      toast(err.message, 'error')
      setBusy(false)
    }
  }

  return (
    <form className="cal-form" onSubmit={submit}>
      <label className="field">
        <span>¿Qué van a hacer?</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ej: Cena en Barranco" maxLength={80} required autoFocus />
      </label>

      <div className="field" role="group" aria-labelledby={typeId}>
        <span id={typeId}>Tipo</span>
        <div className="cal-types">
          {EVENT_TYPES.map((t) => (
            <button type="button" key={t.id} className={`chip ${t.id === type ? 'on' : ''}`} aria-pressed={t.id === type} onClick={() => pickType(t.id)}>{t.label}</button>
          ))}
        </div>
      </div>

      <div className="grid-2">
        <label className="field">
          <span>Fecha</span>
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} required />
        </label>
        <label className="field">
          <span>Hora <em>opcional, hora de Perú</em></span>
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>

      <div className="grid-2">
        <label className="field">
          <span>Lugar <em>opcional</em></span>
          <input value={place} onChange={(e) => setPlace(e.target.value)} maxLength={120} />
        </label>
        <label className="field">
          <span>Repetición</span>
          <select value={repeat} onChange={(e) => { setRepeat(e.target.value); setRepeatBy('user') }}>
            {REPEATS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </label>
      </div>

      <label className="field">
        <span>Nota <em>opcional</em></span>
        <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Qué llevar, a qué hora salir…" maxLength={1000} />
      </label>

      <fieldset className="cal-remind">
        <legend>Avisarnos</legend>
        <div className="cal-checks">
          {options.map((r) => (
            <label key={r.min} className="cal-check">
              <input type="checkbox" checked={remind.includes(r.min)} onChange={() => toggleRemind(r.min)} />
              <span>{reminderLabel(r.min, time)}</span>
            </label>
          ))}
        </div>
        {chosen.length === 0
          ? <p className="hint">Quedará anotado, pero sin avisos.</p>
          : !hasTime && <p className="hint">Como no tiene hora, avisa a las 9:00 a. m. (hora de Perú).</p>}
        <div role="status">
          {missed.length > 0 && (
            <p className="cal-missed">
              <Icon name="bellOff" size={14} />{' '}
              {missed.length === 1 ? 'Este aviso no llegará porque su hora ya pasó: ' : 'Estos avisos no llegarán porque su hora ya pasó: '}
              {missed.map((min) => reminderLabel(min, time).toLowerCase()).join(', ')}.
            </p>
          )}
        </div>
      </fieldset>

      <button className="btn wide" disabled={busy}>{busy ? 'Guardando…' : event ? 'Guardar cambios' : 'Anotar'}</button>
    </form>
  )
}
