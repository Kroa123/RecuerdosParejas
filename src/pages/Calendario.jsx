import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { deleteItem, listByKind } from '../lib/api'
import { myName, sameName } from '../lib/chat'
import { cachedCouple, loadCouple } from '../lib/couple'
import {
  EVENT_TYPES, REPEATS, addDays, addMonths, anniversaryEvent, eventsByDay, formatDay, isDayKey, isTime,
  monthWeeks, occurrences, relativeDay, remindersOf, todayKey, upcoming,
} from '../lib/calendar'
import EventForm, { reminderLabel } from '../components/EventForm'
import Icon from '../components/Icon'
import Modal from '../components/Modal'
import { useConfirm } from '../components/Confirm'
import { useToast } from '../components/Toast'
import { usePush } from '../hooks/usePush'

const WEEKDAYS = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom']
const MAX_NOTES = 2 // títulos por día; el resto se resume en "+N"
const MAX_MARKS = 3
const NEXT_LIMIT = 6

const labelOf = (list, id) => list.find((x) => x.id === id)?.label || ''

/* Color por persona: by-m, by-d o by-us (el aniversario y los nombres que no reconocemos) */
function toneOf(event, couple) {
  if (event.auto || !event.author) return 'by-us'
  if (sameName(event.author, couple.names.M)) return 'by-m'
  if (sameName(event.author, couple.names.D)) return 'by-d'
  return 'by-us'
}

/* Mismo día del mes, n meses después (ajustado al último día si el mes es más corto) */
function shiftMonth(day, n) {
  const month = addMonths(day.slice(0, 7), n)
  const key = `${month}-${day.slice(8)}`
  return isDayKey(key) ? key : addDays(`${addMonths(month, 1)}-01`, -1)
}

/* Lo que lee un lector de pantalla en cada día */
function dayLabel(day, plans) {
  const date = formatDay(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  if (!plans.length) return `${date}, sin planes`
  const names = plans.map((p) => (isTime(p.time) ? `${p.title} a las ${p.time}` : p.title)).join('; ')
  return `${date}, ${plans.length === 1 ? '1 plan' : `${plans.length} planes`}: ${names}`
}

/* Un plan del día elegido, con todo su detalle */
function Plan({ event, day, tone, onEdit, onRemove }) {
  const reminders = remindersOf(event)
  const years = Number(day.slice(0, 4)) - Number(event.day.slice(0, 4))
  return (
    <li className={`cal-plan ${tone}`}>
      <div className="cal-plan-head">
        <div className="cal-plan-titles">
          <h3>{event.title}</h3>
          <p className="cal-plan-when">
            {isTime(event.time) ? <time dateTime={`${day}T${event.time}`}>{event.time}</time> : 'Sin hora'}
            {labelOf(EVENT_TYPES, event.type) && ` · ${labelOf(EVENT_TYPES, event.type)}`}
          </p>
        </div>
        {!event.auto && (
          <div className="cal-plan-tools">
            <button className="tool-btn" aria-label={`Editar ${event.title}`} title="Editar" onClick={onEdit}><Icon name="pencil" size={15} /></button>
            <button className="tool-btn danger" aria-label={`Borrar ${event.title}`} title="Borrar" onClick={onRemove}><Icon name="trash" size={15} /></button>
          </div>
        )}
      </div>
      {event.note && <p className="cal-plan-note">{event.note}</p>}
      <ul className="cal-plan-meta">
        {event.place && <li><Icon name="pin" size={14} /> {event.place}</li>}
        {event.repeat && event.repeat !== 'none' && <li><Icon name="refresh" size={14} /> {labelOf(REPEATS, event.repeat)}</li>}
        <li>
          <Icon name={reminders.length ? 'bell' : 'bellOff'} size={14} />{' '}
          {reminders.length ? `Avisa: ${reminders.map((min) => reminderLabel(min, event.time).toLowerCase()).join(', ')}` : 'Sin avisos'}
        </li>
      </ul>
      {event.auto ? (
        <p className="cal-plan-by">
          {years > 0 && `${years === 1 ? '1 año' : `${years} años`} juntos. `}
          Sale de la fecha que pusieron en <Link to="/">Inicio</Link>; si la cambian allí, se cambia aquí.
        </p>
      ) : (
        <p className="cal-plan-by">Lo anotó {event.author || 'alguien sin nombre'}</p>
      )}
    </li>
  )
}

/* Avisos en este dispositivo (el mismo interruptor que el del chat) */
function PushNote() {
  const { status, busy, enable, reason } = usePush()
  const toast = useToast()
  if (!status) return null

  if (status === 'on') {
    return (
      <div className="cal-push is-on">
        <p><Icon name="bell" size={14} /> Los avisos llegan a este dispositivo.</p>
        <details className="cal-push-help">
          <summary>¿No llegan los avisos?</summary>
          <p>En los ajustes de Android, abre Aplicaciones, busca el navegador (o esta página, si la instalaste), permite las notificaciones y pon la batería en «Sin restricciones». No uses «Forzar detención»: corta los avisos hasta que vuelvas a abrirla.</p>
        </details>
      </div>
    )
  }

  const activate = async () => {
    try {
      await enable()
      toast('Avisos activados en este dispositivo')
    } catch (e) {
      toast(e.message, 'error')
    }
  }

  let text
  let action = null
  if (status === 'unavailable') {
    text = {
      local: 'Ahora todo se guarda solo en este navegador, así que no se pueden enviar avisos.',
      browser: 'Este navegador no puede recibir avisos. Prueba con otro o desde el celular.',
      config: 'Los avisos no están configurados en esta versión de la página.',
    }[reason]
  } else if (status === 'denied') {
    text = 'Los avisos están bloqueados en este navegador. Permítelos en los ajustes del sitio, junto a la dirección, y vuelve aquí.'
  } else if (!myName()) {
    text = 'Para recibir avisos, primero elige tu nombre en el chat.'
    action = <Link className="btn ghost sm" to="/chat"><Icon name="message" size={14} /> Ir al chat</Link>
  } else {
    text = 'Actívalos para que este dispositivo les recuerde los planes, aunque la página esté cerrada. También avisa de los mensajes del chat.'
    action = <button className="btn sm" disabled={busy} onClick={activate}><Icon name="bell" size={14} /> {busy ? 'Activando…' : 'Activar avisos'}</button>
  }

  return (
    <section className={`cal-push is-${status}`} aria-labelledby="cal-push-title">
      <h2 id="cal-push-title"><Icon name="bellOff" size={16} /> Avisos</h2>
      <p>{text}</p>
      {action}
    </section>
  )
}

export default function Calendario() {
  const { state } = useLocation()
  const [events, setEvents] = useState(null)
  const [couple, setCouple] = useState(() => cachedCouple())
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const today = todayKey(now)
  // El mes visible es siempre el del día elegido
  const [selected, setSelected] = useState(() => (isDayKey(state?.day) ? state.day : todayKey()))
  const month = selected.slice(0, 7)
  const [modal, setModal] = useState(null) // { event } al editar, { day } al crear
  const toast = useToast()
  const confirm = useConfirm()

  const gridRef = useRef(null)
  const detailRef = useRef(null)
  const focusDay = useRef('') // '' | 'focus' | 'scroll': qué hacer con la celda tras elegir un día

  // Cada carga invalida la anterior. Si ya hay datos, un fallo al refrescar no los tapa.
  const reqRef = useRef(0)
  const loadedRef = useRef(false)
  const load = () => {
    const req = ++reqRef.current
    setError('')
    // La fecha de la pareja es aparte: si falla, se usa la guardada en este navegador
    loadCouple().then((c) => { if (req === reqRef.current) setCouple(c) }).catch(() => {})
    return listByKind('event')
      .then((l) => { if (req === reqRef.current) { loadedRef.current = true; setEvents(l) } })
      .catch((e) => { if (req === reqRef.current && !loadedRef.current) setError(e.message) })
  }
  const loadRef = useRef(load)
  loadRef.current = load

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadRef.current(); return () => { reqRef.current++ } }, [])

  // "Hoy" cambia al pasar la medianoche; al volver a la pestaña también se traen los planes nuevos
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60000)
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      setNow(Date.now())
      loadRef.current()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible) }
  }, [])

  // Si estaba elegido "hoy" y cambió el día, la selección lo sigue
  const prevToday = useRef(today)
  useEffect(() => {
    const prev = prevToday.current
    prevToday.current = today
    if (prev !== today) setSelected((s) => (s === prev ? today : s))
  }, [today])

  const all = useMemo(() => {
    const anniversary = anniversaryEvent(couple)
    return anniversary ? [...(events || []), anniversary] : events || []
  }, [events, couple])
  const weeks = useMemo(() => monthWeeks(month), [month])
  const byDay = useMemo(() => eventsByDay(all, weeks[0][0], weeks[weeks.length - 1][6]), [all, weeks])
  const next = useMemo(() => upcoming(all, now, NEXT_LIMIT), [all, now])
  const plans = byDay[selected] || []

  // Al cambiar de mes las celdas se vuelven a crear: el foco se pone después de pintar
  useLayoutEffect(() => {
    const mode = focusDay.current
    focusDay.current = ''
    if (!mode) return
    const cell = gridRef.current?.querySelector(`[data-day="${selected}"]`)
    cell?.focus({ preventScroll: mode === 'scroll' })
    if (mode === 'scroll') cell?.scrollIntoView({ block: 'center' })
    // En el celular el detalle queda debajo de la hoja: se acerca lo justo para verlo
    if (mode === 'tap' && window.matchMedia('(max-width: 1000px)').matches) {
      const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      detailRef.current?.parentElement.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' })
    }
  })

  const choose = (day, mode = 'focus') => {
    focusDay.current = mode
    setSelected(day)
    setNow(Date.now()) // fuerza el repintado aunque el día ya estuviera elegido
  }

  /* Flechas del encabezado: el mes de hoy se abre en hoy y los demás en su primer día */
  const goMonth = (n) => {
    const m = addMonths(month, n)
    setSelected(m === today.slice(0, 7) ? today : `${m}-01`)
  }

  const onGridKey = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const from = e.target.closest('[data-day]')?.dataset.day
    if (!from) return
    const week = weeks.find((w) => w.includes(from))
    const to = {
      ArrowLeft: () => addDays(from, -1),
      ArrowRight: () => addDays(from, 1),
      ArrowUp: () => addDays(from, -7),
      ArrowDown: () => addDays(from, 7),
      Home: () => week[0],
      End: () => week[6],
      PageUp: () => shiftMonth(from, -1),
      PageDown: () => shiftMonth(from, 1),
    }[e.key]
    if (!to) return
    e.preventDefault()
    choose(to())
  }

  const onSaved = (saved, opened) => {
    setModal((m) => (m === opened ? null : m)) // si mientras guardaba se abrió otro formulario, ese sigue abierto
    setEvents((l) => (l ? [...l.filter((x) => x.id !== saved.id), saved] : l))
    // Se muestra el plan guardado: si no cae en el día elegido, se va a su fecha
    if (!occurrences(saved, selected, selected).length) choose(saved.day)
    load() // descarta una carga anterior al guardado que siguiera en camino
  }

  const remove = async (event) => {
    const repeats = event.repeat && event.repeat !== 'none'
    const ok = await confirm({
      title: `Borrar "${event.title}"`,
      message: repeats
        ? `Este plan se repite (${labelOf(REPEATS, event.repeat).toLowerCase()}): se borrarán todas las repeticiones, también las pasadas. No se puede deshacer.`
        : 'Se borrará del calendario de los dos y no habrá más avisos. No se puede deshacer.',
      confirmText: repeats ? 'Borrar todas' : 'Borrar plan',
      danger: true,
    })
    if (!ok) return
    try {
      await deleteItem(event.id)
      setEvents((l) => (l || []).filter((x) => x.id !== event.id))
      detailRef.current?.focus({ preventScroll: true })
      toast('Plan borrado')
      load()
    } catch (e) {
      toast(e.message, 'error')
    }
  }

  return (
    <section className="cal">
      <header className="page-head">
        <h1 className="page-title">Nuestro calendario</h1>
        <p className="page-sub">Lo que vamos a hacer juntos y las fechas que no queremos olvidar.</p>
        <div className="page-actions">
          <button className="btn" onClick={() => setModal({ day: selected })}><Icon name="plus" /> Anotar un plan</button>
        </div>
      </header>

      {error && (
        <div className="empty-state" role="alert">
          <Icon name="cloud" size={28} />
          <h3>No se pudo cargar el calendario</h3>
          <p>{error}</p>
          <button className="btn ghost" onClick={load}><Icon name="refresh" /> Reintentar</button>
        </div>
      )}

      {!events && !error && (
        <div className="cal-layout" aria-busy="true">
          <div className="cal-sheet skeleton" />
          <div className="cal-side"><div className="cal-detail skeleton" /></div>
        </div>
      )}

      {events && (
        <div className="cal-layout">
          <div className="cal-sheet">
            <div className="cal-head">
              <button className="icon-btn cal-prev" aria-label="Mes anterior" onClick={() => goMonth(-1)}><Icon name="chevronLeft" /></button>
              <h2 id="cal-month" className="cal-month" aria-live="polite">
                {formatDay(`${month}-01`, { month: 'long' })} <span className="cal-year">{month.slice(0, 4)}</span>
              </h2>
              <button className="icon-btn cal-following" aria-label="Mes siguiente" onClick={() => goMonth(1)}><Icon name="chevronRight" /></button>
              <button className="btn ghost sm cal-today-btn" onClick={() => setSelected(today)}>Hoy</button>
            </div>

            <div className="cal-weekdays" aria-hidden="true">
              {WEEKDAYS.map((d) => <span key={d}>{d}</span>)}
            </div>

            <div ref={gridRef} className="cal-grid" role="group" aria-labelledby="cal-month" onKeyDown={onGridKey}>
              {weeks.map((week) => (
                <div key={week[0]} className="cal-week">
                  {week.map((day) => {
                    const list = byDay[day] || []
                    const cls = [
                      'cal-day',
                      day.slice(0, 7) !== month ? 'is-out' : '',
                      day === today ? 'is-today' : '',
                      day === selected ? 'is-selected' : '',
                      list.length ? 'has-plans' : '',
                    ].filter(Boolean).join(' ')
                    return (
                      <button
                        key={day}
                        type="button"
                        className={cls}
                        data-day={day}
                        tabIndex={day === selected ? 0 : -1}
                        aria-label={dayLabel(day, list)}
                        aria-current={day === today ? 'date' : undefined}
                        aria-pressed={day === selected}
                        onClick={(e) => choose(day, e.detail ? 'tap' : 'focus')} // detail 0 = teclado
                      >
                        <span className="cal-num">{Number(day.slice(8))}</span>
                        {list.length > 0 && (
                          <>
                            <span className="cal-notes" aria-hidden="true">
                              {list.slice(0, MAX_NOTES).map((p) => <span key={p.id} className={`cal-note ${toneOf(p, couple)}`}>{p.title}</span>)}
                              {list.length > MAX_NOTES && <span className="cal-more">+{list.length - MAX_NOTES}</span>}
                            </span>
                            <span className="cal-marks" aria-hidden="true">
                              {list.slice(0, MAX_MARKS).map((p) => <i key={p.id} className={`cal-mark ${toneOf(p, couple)}`} />)}
                            </span>
                          </>
                        )}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>

            <ul className="cal-legend" aria-label="Quién lo anotó">
              <li className="by-m"><i className="cal-mark by-m" aria-hidden="true" /> {couple.names.M}</li>
              <li className="by-d"><i className="cal-mark by-d" aria-hidden="true" /> {couple.names.D}</li>
              <li className="by-us"><i className="cal-mark by-us" aria-hidden="true" /> De los dos</li>
            </ul>
          </div>

          <div className="cal-side">
            <section className="cal-detail" aria-labelledby="cal-detail-title">
              <h2 id="cal-detail-title" ref={detailRef} tabIndex={-1} className="cal-detail-title">
                {formatDay(selected)} <small>{relativeDay(selected, today)}</small>
              </h2>
              {plans.length > 0 ? (
                <ul className="cal-plans">
                  {plans.map((p) => (
                    <Plan key={p.id} event={p} day={selected} tone={toneOf(p, couple)} onEdit={() => setModal({ event: p })} onRemove={() => remove(p)} />
                  ))}
                </ul>
              ) : (
                <p className="cal-none">No hay nada anotado.</p>
              )}
              <button className="btn ghost sm cal-add" onClick={() => setModal({ day: selected })}><Icon name="plus" size={14} /> Anotar algo este día</button>
            </section>

            <section className="cal-next" aria-labelledby="cal-next-title">
              <h2 id="cal-next-title">Lo que viene</h2>
              {next.length > 0 ? (
                <ol className="cal-next-list">
                  {next.map(({ event, day }) => (
                    <li key={event.id}>
                      <button type="button" className={`cal-next-item ${toneOf(event, couple)}`} onClick={() => choose(day, 'scroll')}>
                        <span className="cal-next-date">{formatDay(day, { day: 'numeric', month: 'short' })}</span>{' '}
                        <span className="cal-next-title">{event.title}</span>{' '}
                        <span className="cal-next-when">{relativeDay(day, today)}{isTime(event.time) && `, ${event.time}`}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="cal-none">{events.length ? 'No quedan planes por venir.' : 'Todavía no hay planes. Elige un día y anota el primero.'}</p>
              )}
            </section>

            <PushNote />
          </div>
        </div>
      )}

      {modal && (
        <Modal
          title={modal.event ? 'Editar plan' : 'Anotar un plan'}
          subtitle={modal.event?.repeat && modal.event.repeat !== 'none' ? 'Los cambios valen para todas las repeticiones.' : 'Lo verán los dos.'}
          onClose={() => { if (modal.event) load(); setModal(null) }} // por si la otra persona lo cambió o lo borró
        >
          <EventForm event={modal.event} day={modal.day} onSaved={(saved) => onSaved(saved, modal)} />
        </Modal>
      )}
    </section>
  )
}
