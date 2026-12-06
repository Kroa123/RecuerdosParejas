/*
 * Acceso a los datos desde Node (funciones de Netlify y scripts).
 * Mismo modelo que src/lib/api.js: registros { id, kind, date, ...campos }.
 *
 *  - Supabase si están SUPABASE_URL/VITE_SUPABASE_URL y SUPABASE_KEY/VITE_SUPABASE_ANON_KEY
 *    (tabla `items` { id, kind, date, data jsonb }; ver supabase/esquema.sql).
 *  - Si no, la Mock API de VITE_MOCKAPI_URL / VITE_MOCKAPI_RESOURCE.
 *
 * createStore(env) devuelve { provider, ok, get(id), list(kind), put(item), create(data), remove(id) }.
 *   get -> registro o null; list -> array; put reemplaza el registro completo y lanza
 *   "404" si ya no existe (no lo recrea). En Supabase también insert(item, { overwrite }) para la migración.
 */

const trimUrl = (u) => (u || '').trim().replace(/\/+$/, '')
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

export function storeEnv(env = process.env) {
  return {
    sbUrl: trimUrl(env.SUPABASE_URL || env.VITE_SUPABASE_URL),
    sbKey: (env.SUPABASE_KEY || env.VITE_SUPABASE_ANON_KEY || '').trim(),
    base: trimUrl(env.VITE_MOCKAPI_URL),
    resource: (env.VITE_MOCKAPI_RESOURCE || 'recuerdos').trim(),
  }
}

/* ---------- Supabase ---------- */

const fromRow = (r) => {
  const item = { ...(r.data || {}), id: r.id, kind: r.kind }
  if (r.date !== null && r.date !== undefined) item.date = Number(r.date)
  return item
}

const toRow = (id, item) => {
  const { id: _id, kind, date, ...data } = item
  const d = Number(date)
  const ok = date !== null && date !== undefined && date !== '' && Number.isFinite(d)
  if (!ok && date !== null && date !== undefined) data.date = date // se conserva en data
  return { id: String(id), kind, date: ok ? Math.round(d) : null, data }
}

const PAGE = 1000 // máximo de filas por respuesta de PostgREST

function supabaseStore({ sbUrl, sbKey }) {
  const headers = (extra = {}) => {
    const h = { apikey: sbKey, ...extra }
    if (sbKey.startsWith('eyJ')) h.Authorization = `Bearer ${sbKey}`
    return h
  }
  const call = async (path, opts = {}) => {
    const res = await fetch(`${sbUrl}/rest/v1/items${path}`, { ...opts, headers: headers(opts.headers) })
    if (!res.ok) throw new Error(`Supabase respondió ${res.status}: ${(await res.text()).slice(0, 200)}`)
    return res.status === 204 ? null : res.json().catch(() => null)
  }
  const sel = 'select=id,kind,date,data'
  const first = (rows) => {
    if (!Array.isArray(rows) || !rows[0]) throw new Error('Supabase respondió 404: el registro no existe')
    return fromRow(rows[0])
  }
  const json = { 'Content-Type': 'application/json' }
  /* overwrite=false: si el id ya existe no se toca (ignore-duplicates); devuelve null en ese caso */
  const insert = async (item, { overwrite = false } = {}) => {
    const rows = await call('?on_conflict=id', {
      method: 'POST',
      headers: { ...json, Prefer: `resolution=${overwrite ? 'merge' : 'ignore'}-duplicates,return=representation` },
      body: JSON.stringify(toRow(item.id, item)),
    })
    return Array.isArray(rows) && rows[0] ? fromRow(rows[0]) : null
  }
  return {
    provider: 'supabase',
    ok: true,
    get: async (id) => {
      const rows = await call(`?${sel}&id=eq.${encodeURIComponent(id)}`)
      return rows?.[0] ? fromRow(rows[0]) : null
    },
    list: async (kind) => {
      const out = []
      for (let offset = 0; ; offset += PAGE) {
        const rows = (await call(`?${sel}&kind=eq.${encodeURIComponent(kind)}&order=id&limit=${PAGE}&offset=${offset}`)) || []
        out.push(...rows.map(fromRow))
        if (rows.length < PAGE) return out
      }
    },
    put: async (item) => first(await call(`?id=eq.${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      headers: { ...json, Prefer: 'return=representation' },
      body: JSON.stringify(toRow(item.id, item)),
    })),
    create: async (data) => first(await call('', {
      method: 'POST',
      headers: { ...json, Prefer: 'return=representation' },
      body: JSON.stringify(toRow(uid(), { date: Date.now(), ...data })),
    })),
    insert,
    remove: (id) => call(`?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' }),
    headers,
    url: sbUrl,
  }
}

/* ---------- Mock API ---------- */

function mockStore({ base, resource }) {
  const root = `${base}/${resource}`
  const json = async (url, opts) => {
    const res = await fetch(url, opts)
    if (res.status === 404) return null // MockAPI responde 404 cuando un filtro no encuentra nada
    if (!res.ok) throw new Error(`Mock API respondió ${res.status}`)
    return res.json()
  }
  const send = (method, url, body) =>
    json(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => {
      if (r === null) throw new Error('Mock API respondió 404')
      return r
    })
  return {
    provider: 'mockapi',
    ok: !!base,
    get: (id) => json(`${root}/${encodeURIComponent(id)}`),
    list: async (kind) => {
      const list = await json(`${root}?kind=${encodeURIComponent(kind)}`)
      return (Array.isArray(list) ? list : []).filter((i) => i.kind === kind)
    },
    put: (item) => send('PUT', `${root}/${encodeURIComponent(item.id)}`, item),
    create: (data) => send('POST', root, { date: Date.now(), ...data }),
    remove: (id) => fetch(`${root}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  }
}

export function createStore(env = storeEnv()) {
  if (env.sbUrl && env.sbKey) return supabaseStore(env)
  return mockStore(env)
}
