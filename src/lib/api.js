/*
 * Capa de datos.
 *  - Si están VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY se usa Supabase (tabla `items`, fotos en
 *    Storage). Es la opción principal; ver la sección Supabase más abajo y supabase/esquema.sql.
 *  - Si hay una URL de Mock API (variable VITE_MOCKAPI_URL o configurada desde el
 *    engranaje ⚙ de la página), se usa esa API REST (MockAPI.io o json-server).
 *  - Si no, todo se guarda en este navegador (IndexedDB), para que funcione al instante.
 *  - Si en Ajustes se guarda la URL vacía, se fuerza el modo local aunque exista
 *    VITE_MOCKAPI_URL ("Usar valor por defecto" vuelve a lo que diga la variable).
 *
 * Todo vive en UN solo recurso (por defecto "recuerdos") con un campo `kind`:
 *   post  -> publicación de la vista Recuerdos  { text, media:[{type,src}], comments:[], likes, date }
 *   photo -> foto de una categoría (lugar)      { category, title, src, date }
 *   video -> video de una categoría (lugar)     { category, title, src, date }
 *   info  -> texto de la vista Información      { title, message, signature }
 *   category -> categoría / lugar               { scope: 'photo' | 'video' | 'post', name, description, lat?, lng?, date }
 *   message -> mensaje del chat                  { topic, author, text, image?, hearts?: [], reactions?: { emoji: [nombres] },
 *                                                  type?: 'nudge' ("Pensando en ti"), notified?, date } (antiguos: from 'M' | 'D')
 *   typing  -> "escribiendo…" (uno por autor)    { author, at } (at = ms o 0; ver hooks/useTyping.js)
 *   capsule -> cápsula del tiempo                { author, title, text, image?, openAt, date, notified? }
 *   answer  -> respuesta a la pregunta del día    { key: 'YYYY-MM-DD' (día en Lima), author, text, date, edited? }
 *   dailyLog -> avisos diarios ya enviados       { key: 'YYYY-MM-DD', date } (lo crea netlify/functions/daily.mjs)
 *   event   -> plan del calendario               { author, title, type, day, time, place, note, repeat, remind: [min],
 *                                                  remindSince, date } (ver lib/calendar.js)
 *   eventLog -> avisos del calendario enviados    { key, date } (lo crea netlify/functions/reminders.mjs)
 *   chatTopic -> tema del chat                   { name, date }
 *   couple  -> datos de la pareja                { names: { M, D }, since }
 *   pushSub -> suscripción a notificaciones      { author, endpoint, keys: { p256dh, auth }, date } (ver lib/push.js)
 * Así basta con crear un único recurso en MockAPI (el plan gratis limita recursos).
 *
 * API pública:
 *   listItems(kind?)          -> todos (o de un tipo), ordenados por fecha descendente
 *   listByKind(kind)          -> solo un tipo (filtrado en la API), sin ordenar
 *   createItem(kind, data)    -> crea (añade kind y date)
 *   updateItem(item)          -> reemplaza el registro completo (PUT)
 *   deleteItem(id)
 *   mutateItem(id, mutator)   -> lee la versión MÁS RECIENTE del registro, aplica
 *                                `next = mutator(copia)` (debe devolver el objeto completo),
 *                                lo guarda y devuelve lo guardado. Si no existe, lanza Error.
 *                                Úsalo para cambios concurrentes (likes, comentarios, corazones).
 *                                Las mutaciones del mismo id se ejecutan en cola.
 *   runAll(list, fn, limit=4) -> fn sobre cada elemento con concurrencia limitada (resultados allSettled)
 *   testConnection(url, resource) -> prueba una Mock API sin guardar la configuración
 *   exportAll() / importAll(items) -> respaldo (ver detalles en importAll)
 */

const LS_URL = 'recuerdos.apiUrl'
const LS_RES = 'recuerdos.apiResource'

function safeGet(k) {
  try { return localStorage.getItem(k) } catch { return null }
}
function safeSet(k, v) {
  try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k) } catch { /* sin storage */ }
}

const trimUrl = (u) => (u || '').trim().replace(/\/+$/, '')
const SB_URL = trimUrl(import.meta.env.VITE_SUPABASE_URL)
const SB_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim()
const SB_TABLE = 'items'
const SB_BUCKET = 'fotos'

/* ¿Hay Supabase configurado en el despliegue? */
export const supabaseConfigured = () => !!(SB_URL && SB_KEY)

/*
 * mode: 'remote' (datos compartidos) | 'local' (este navegador)
 * provider: 'supabase' | 'mockapi' | 'local'
 * Si hay Supabase en las variables de entorno se usa siempre, salvo que en Ajustes se haya elegido
 * "solo este navegador" (URL guardada vacía). Cualquier URL de Mock API guardada antes de migrar
 * se ignora, para que todos los navegadores pasen solos a Supabase.
 */
export function getConfig() {
  const saved = safeGet(LS_URL)
  if (supabaseConfigured() && saved !== '')
    return { url: SB_URL, resource: SB_TABLE, mode: 'remote', provider: 'supabase' }
  // Una cadena vacía guardada significa "modo local forzado" (no cae en la variable de entorno)
  const url = trimUrl(saved ?? import.meta.env.VITE_MOCKAPI_URL ?? '')
  const resource = (safeGet(LS_RES) || import.meta.env.VITE_MOCKAPI_RESOURCE || 'recuerdos').trim()
  return { url, resource, mode: url ? 'remote' : 'local', provider: url ? 'mockapi' : 'local' }
}

export function setConfig({ url, resource }) {
  if (url === undefined) safeSet(LS_URL, null)
  else {
    // Se guarda aunque esté vacía: así vaciar la URL en Ajustes fuerza el modo local
    try { localStorage.setItem(LS_URL, url.trim()) } catch { /* sin storage */ }
  }
  safeSet(LS_RES, resource ? resource.trim() : null)
}

export function resetConfig() {
  safeSet(LS_URL, null)
  safeSet(LS_RES, null)
}

/* ---------------- Remoto (MockAPI / json-server) ---------------- */

async function http(path, opts = {}) {
  const { url, resource } = getConfig()
  let res
  try {
    res = await fetch(`${url}/${resource}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...opts,
    })
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    // fetch lanza TypeError ("Failed to fetch") cuando no hay red, la URL no existe o CORS falla
    throw new Error('Sin conexión con la Mock API. Revisa tu internet o la URL en Ajustes (⚙).')
  }
  if (!res.ok) {
    let hint = ''
    if (res.status === 413 || res.status === 400 || res.status === 500)
      hint = ' (posiblemente el archivo es demasiado grande para la Mock API; usa un enlace o una imagen más liviana)'
    if (res.status === 404 && path === '') hint = ` (¿creaste el recurso "${resource}" en MockAPI?)`
    throw new Error(`Error ${res.status} de la API${hint}`)
  }
  return res.status === 204 ? null : res.json()
}

const remote = {
  list: () => http(''),
  get: async (id) => {
    try {
      return await http(`/${encodeURIComponent(id)}`)
    } catch (e) {
      if (/Error 404/.test(e.message)) return null
      throw e
    }
  },
  create: (data) => http('', { method: 'POST', body: JSON.stringify(data) }),
  update: (id, data) => http(`/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (id) => http(`/${id}`, { method: 'DELETE' }),
}

/* ---------------- Supabase (tabla `items` + Storage `fotos`) ----------------
 * Cada registro es una fila { id, kind, date, data } donde `data` (jsonb) guarda el resto de campos,
 * así la app sigue viendo los mismos objetos que con la Mock API.
 * Las imágenes/videos en base64 (data:...) se suben a Storage antes de guardar y se reemplazan
 * por su URL pública. Al borrar un registro se borran también sus archivos.
 * Ver supabase/esquema.sql.
 */

function sbHeaders(extra = {}) {
  const h = { apikey: SB_KEY, ...extra }
  // Las claves antiguas (JWT "eyJ...") van también como Bearer; las nuevas sb_publishable_ solo en apikey
  if (SB_KEY.startsWith('eyJ')) h.Authorization = `Bearer ${SB_KEY}`
  return h
}

async function sbFetch(path, opts = {}) {
  let res
  try {
    res = await fetch(`${SB_URL}${path}`, { ...opts, headers: sbHeaders(opts.headers) })
  } catch (e) {
    if (e?.name === 'AbortError') throw e
    throw new Error('Sin conexión con la base de datos. Revisa tu internet.')
  }
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json())?.message || '' } catch { /* sin cuerpo */ }
    throw new Error(`Error ${res.status} de Supabase${detail ? `: ${detail}` : ''}`)
  }
  return res.status === 204 ? null : res.json().catch(() => null)
}

const fromRow = (r) => {
  const item = { ...(r.data || {}), id: r.id, kind: r.kind }
  if (r.date !== null && r.date !== undefined) item.date = Number(r.date)
  return item
}

/* Una fecha no numérica (rara) se conserva dentro de data en vez de perderse */
const toRow = (id, item) => {
  const { id: _id, kind, date, ...data } = item
  const d = Number(date)
  const ok = date !== null && date !== undefined && date !== '' && Number.isFinite(d)
  if (!ok && date !== null && date !== undefined) data.date = date
  return { id: String(id), kind, date: ok ? Math.round(d) : null, data }
}

const firstRow = (rows) => {
  if (!Array.isArray(rows) || !rows[0]) throw new Error('Supabase no devolvió el registro guardado.')
  return fromRow(rows[0])
}

const PUBLIC_PREFIX = () => `${SB_URL}/storage/v1/object/public/${SB_BUCKET}/`
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }

async function uploadDataUrl(dataUrl, kind) {
  const blob = await (await fetch(dataUrl)).blob()
  const type = blob.type || 'application/octet-stream'
  const path = `${kind || 'otros'}/${uid()}.${EXT[type] || 'bin'}`
  await sbFetch(`/storage/v1/object/${SB_BUCKET}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'max-age=31536000' },
    body: blob,
  })
  return PUBLIC_PREFIX() + path
}

const isDataUrl = (v) => typeof v === 'string' && v.startsWith('data:')

/*
 * Sube a Storage los campos en base64 (src, image y media[].src).
 * Devuelve { item, uploaded }: el registro con URLs y las rutas subidas (para borrarlas si falla el guardado).
 * Si una subida falla, se borran las que ya habían subido.
 */
async function uploadInlineMedia(data) {
  const item = { ...data }
  const uploaded = []
  const up = async (v) => {
    const url = await uploadDataUrl(v, item.kind)
    uploaded.push(url.slice(PUBLIC_PREFIX().length))
    return url
  }
  try {
    if (isDataUrl(item.src)) item.src = await up(item.src)
    if (isDataUrl(item.image)) item.image = await up(item.image)
    if (Array.isArray(item.media)) {
      const media = []
      for (const m of item.media) media.push(m && isDataUrl(m.src) ? { ...m, src: await up(m.src) } : m)
      item.media = media
    }
  } catch (e) {
    await removeFiles(uploaded)
    throw e
  }
  return { item, uploaded }
}

/* Guarda con fn(item); si falla, borra lo que se acaba de subir */
async function saveWithMedia(data, fn) {
  const { item, uploaded } = await uploadInlineMedia(data)
  try {
    return await fn(item)
  } catch (e) {
    await removeFiles(uploaded)
    throw e
  }
}

const hasMediaFields = (i) => !!i && ('src' in i || 'image' in i || 'media' in i)

/* Rutas (dentro del bucket) de los archivos propios que usa un registro */
function storagePaths(item) {
  if (!item) return []
  const prefix = PUBLIC_PREFIX()
  const urls = [item.src, item.image, ...(Array.isArray(item.media) ? item.media.map((m) => m?.src) : [])]
  return urls.filter((u) => typeof u === 'string' && u.startsWith(prefix)).map((u) => u.slice(prefix.length))
}

async function removeFiles(paths) {
  if (!paths.length) return
  await sbFetch(`/storage/v1/object/${SB_BUCKET}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: paths }),
  }).catch(() => { /* un archivo huérfano no impide el borrado */ })
}

const SB_SELECT = 'select=id,kind,date,data'
const PAGE = 1000 // PostgREST devuelve como mucho 1000 filas por petición: se pide por páginas

async function sbList(filter = '') {
  const out = []
  for (let offset = 0; ; offset += PAGE) {
    const rows = await sbFetch(`/rest/v1/${SB_TABLE}?${SB_SELECT}${filter}&order=id&limit=${PAGE}&offset=${offset}`)
    const list = Array.isArray(rows) ? rows : []
    out.push(...list.map(fromRow))
    if (list.length < PAGE) return out
  }
}

const supabase = {
  list: () => sbList(),
  listKind: (kind) => sbList(`&kind=eq.${encodeURIComponent(kind)}`),
  get: async (id) => {
    const rows = await sbFetch(`/rest/v1/${SB_TABLE}?${SB_SELECT}&id=eq.${encodeURIComponent(id)}`)
    return rows?.[0] ? fromRow(rows[0]) : null
  },
  create: (data) => saveWithMedia(data, async (item) => firstRow(await sbFetch(`/rest/v1/${SB_TABLE}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: JSON.stringify(toRow(uid(), item)),
  }))),
  /*
   * Reemplaza el registro completo (como el PUT de la Mock API). Si ya no existe (lo borró la otra
   * persona) lanza "Error 404" en vez de recrearlo. Las fotos que el registro deja de usar se borran.
   */
  update: async (id, data) => {
    const before = hasMediaFields(data) ? await supabase.get(id) : null
    const saved = await saveWithMedia(data, async (item) => {
      const rows = await sbFetch(`/rest/v1/${SB_TABLE}?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(toRow(id, item)),
      })
      if (!Array.isArray(rows) || !rows.length) throw new Error('Error 404 de Supabase: el registro ya no existe.')
      return fromRow(rows[0])
    })
    if (before) {
      const keep = new Set(storagePaths(saved))
      await removeFiles(storagePaths(before).filter((p) => !keep.has(p)))
    }
    return saved
  },
  remove: async (id) => {
    const rows = await sbFetch(`/rest/v1/${SB_TABLE}?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Prefer: 'return=representation' },
    })
    await removeFiles((rows || []).flatMap((r) => storagePaths(fromRow(r))))
    return null
  },
}

/* ---------------- Local (IndexedDB) ---------------- */

const DB_NAME = 'recuerdos-amor'
const STORE = 'items'
let dbPromise

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => { dbPromise = null; reject(req.error || new Error('No se pudo abrir el almacenamiento local')) }
    })
  }
  return dbPromise
}

async function tx(mode, fn) {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    let t
    try {
      t = db.transaction(STORE, mode)
    } catch (e) {
      reject(e)
      return
    }
    const store = t.objectStore(STORE)
    const out = fn(store)
    t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out)
    t.onerror = () => reject(t.error || new Error('Error del almacenamiento local'))
    // onabort salta, por ejemplo, cuando se llena la cuota del navegador
    t.onabort = () =>
      reject(t.error || new Error('No se pudo guardar en este navegador (¿espacio lleno?). Libera espacio o usa la Mock API.'))
  })
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

const local = {
  list: () => tx('readonly', (s) => s.getAll()),
  get: async (id) => (await tx('readonly', (s) => s.get(id))) ?? null,
  create: async (data) => {
    const item = { ...data, id: uid() }
    await tx('readwrite', (s) => s.put(item))
    return item
  },
  update: async (id, data) => {
    const item = { ...data, id }
    await tx('readwrite', (s) => s.put(item))
    return item
  },
  remove: (id) => tx('readwrite', (s) => s.delete(id)),
}

const backend = () => {
  const { provider } = getConfig()
  return provider === 'supabase' ? supabase : provider === 'mockapi' ? remote : local
}

/* ---------------- API pública ---------------- */

/* Orden por fecha descendente (lo más reciente primero) */
export const byDateDesc = (a, b) => (b.date || 0) - (a.date || 0)

export async function listItems(kind) {
  const all = (await backend().list()) || []
  return all
    .filter((i) => !kind || i.kind === kind)
    .sort(byDateDesc)
}
export const createItem = (kind, data) => backend().create({ kind, date: Date.now(), ...data })
export const updateItem = (item) => backend().update(item.id, item)
export const deleteItem = (id) => backend().remove(id)

/*
 * Lee la versión más reciente del registro, aplica el cambio y lo guarda.
 * mutator recibe una COPIA del registro actual y debe devolver el objeto completo.
 * Las mutaciones del mismo id se encolan: la segunda lee lo que guardó la primera,
 * así dos likes o corazones rápidos no se pisan entre sí.
 */
const mutationQueue = new Map() // id -> promesa de la última mutación encolada

async function runMutation(id, mutator) {
  const b = backend()
  const current = await b.get(id)
  if (!current) throw new Error('Este elemento ya no existe (puede que lo hayan eliminado).')
  const copy = JSON.parse(JSON.stringify(current))
  const next = await mutator(copy)
  if (!next || typeof next !== 'object') throw new Error('No se pudo aplicar el cambio.')
  return b.update(id, { ...next, id })
}

export function mutateItem(id, mutator) {
  const key = String(id)
  const prev = mutationQueue.get(key) || Promise.resolve()
  // Un fallo anterior no bloquea la cola
  const run = prev.catch(() => {}).then(() => runMutation(id, mutator))
  mutationQueue.set(key, run)
  const cleanup = () => { if (mutationQueue.get(key) === run) mutationQueue.delete(key) }
  run.then(cleanup, cleanup)
  return run
}

/*
 * Ejecuta fn sobre cada elemento con un límite de peticiones simultáneas; no se detiene ante fallos.
 * Devuelve los resultados al estilo Promise.allSettled, en el mismo orden que list.
 */
export async function runAll(list, fn, limit = 4) {
  const results = new Array(list.length)
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const i = next++
      results[i] = await Promise.allSettled([fn(list[i])]).then(([r]) => r)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker))
  return results
}

/* Prueba una URL/recurso de Mock API sin guardarlos. Lanza Error en español si falla. */
export async function testConnection(url, resource) {
  const base = (url || '').trim().replace(/\/+$/, '')
  const res0 = (resource || '').trim()
  if (!base) throw new Error('falta la URL de la Mock API')
  if (!res0) throw new Error('falta el nombre del recurso')
  let res
  try {
    res = await fetch(`${base}/${encodeURIComponent(res0)}`)
  } catch {
    throw new Error('sin respuesta (revisa la URL o tu conexión)')
  }
  if (res.status === 404) throw new Error(`no existe el recurso "${res0}" en esa URL (error 404)`)
  if (!res.ok) throw new Error(`la API respondió con error ${res.status}`)
  try {
    await res.json()
  } catch {
    throw new Error('la respuesta no es JSON (¿es la URL correcta de la Mock API?)')
  }
  return true
}

/* Solo los elementos de un tipo (pide a la API filtrado, así el chat no descarga las fotos) */
export async function listByKind(kind) {
  let list
  const { provider } = getConfig()
  if (provider === 'supabase') {
    list = await supabase.listKind(kind)
  } else if (provider === 'mockapi') {
    try {
      list = await http(`?kind=${encodeURIComponent(kind)}`)
    } catch (e) {
      // MockAPI responde 404 cuando el filtro no encuentra nada
      if (/Error 404/.test(e.message)) list = []
      else throw e
    }
  } else {
    list = await local.list()
  }
  return (Array.isArray(list) ? list : []).filter((i) => i.kind === kind)
}

/* Exporta / importa todo (útil para pasar de local a la Mock API) */
/* Las suscripciones push (pushSub) son de cada dispositivo: no van en el respaldo */
const NO_BACKUP_KINDS = ['pushSub', 'typing', 'dailyLog', 'eventLog']

export async function exportAll() {
  const all = (await backend().list()) || []
  return all.filter((i) => !NO_BACKUP_KINDS.includes(i.kind))
}

/* Tipos de los que solo debe existir un registro */
const SINGLE_KINDS = ['couple', 'info']

/*
 * Huella para detectar duplicados: mismo kind + fecha + contenido principal
 * (título, texto, nombre, categoría y el final del src).
 */
const fingerprint = (i) =>
  [
    i.kind,
    i.date || 0,
    i.title || '',
    i.text || '',
    i.name || '',
    i.category || '',
    typeof i.src === 'string' ? `${i.src.length}:${i.src.slice(-32)}` : '',
  ].join('|')

/*
 * Importa un respaldo en la fuente actual. No aborta si un elemento falla.
 * Se omiten (cuentan como "saltados"):
 *   - elementos cuyo `id` ya existe en el destino,
 *   - elementos con la misma huella (kind + fecha + contenido) que uno existente,
 *   - `couple` e `info` si el destino ya tiene uno (solo puede haber uno).
 * Devuelve { imported, skipped, failed, errors: string[] }.
 */
export async function importAll(items) {
  if (!Array.isArray(items))
    throw new Error('El archivo no es un respaldo válido: debe contener una lista de elementos.')
  const bad = items.findIndex((i) => !i || typeof i !== 'object' || Array.isArray(i) || typeof i.kind !== 'string' || !i.kind)
  if (bad !== -1)
    throw new Error(`El archivo no es un respaldo válido: el elemento ${bad + 1} no tiene el campo "kind".`)

  const b = backend()
  const existing = (await b.list()) || []
  const ids = new Set(existing.map((i) => String(i.id)))
  const prints = new Set(existing.map(fingerprint))
  const singles = new Set(existing.filter((i) => SINGLE_KINDS.includes(i.kind)).map((i) => i.kind))

  const result = { imported: 0, skipped: 0, failed: 0, errors: [] }
  for (const item of items) {
    const { id, ...rest } = item
    const fp = fingerprint(rest)
    if (NO_BACKUP_KINDS.includes(rest.kind) || (id !== undefined && ids.has(String(id))) || prints.has(fp) || singles.has(rest.kind)) {
      result.skipped++
      continue
    }
    try {
      await b.create(rest)
      result.imported++
      prints.add(fp)
      if (SINGLE_KINDS.includes(rest.kind)) singles.add(rest.kind)
    } catch (e) {
      result.failed++
      if (result.errors.length < 3) result.errors.push(e.message)
    }
  }
  return result
}
