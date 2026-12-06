/*
 * Copia todos los datos de la Mock API a Supabase (una sola vez; se puede repetir sin duplicar).
 *
 *  1. Lee todo el recurso de la Mock API (solo lectura: no borra ni cambia nada allí).
 *  2. Guarda un respaldo completo en respaldo-mockapi-AAAA-MM-DD.json (no se sube a git).
 *  3. Sube a Storage (bucket `fotos`) las imágenes/videos en base64 y deja su URL.
 *  4. Inserta cada registro en la tabla `items` con el MISMO id. Los que ya existen en Supabase
 *     NO se tocan (repetirla no duplica ni pisa likes, comentarios o cambios hechos ya en Supabase).
 *  5. Compara cuántos registros de cada tipo hay en ambos lados.
 *
 * Uso (PowerShell):
 *   $env:MOCKAPI_URL="https://xxxx.mockapi.io/api/v1"; $env:MOCKAPI_RESOURCE="recuerdos"
 *   $env:SUPABASE_URL="https://xxxx.supabase.co"; $env:SUPABASE_KEY="clave anon o publishable"
 *   node scripts/migrar-a-supabase.mjs
 * Añade --dry para solo leer y guardar el respaldo, sin escribir en Supabase.
 * Añade --force para sobrescribir en Supabase los registros existentes con la versión de la Mock API.
 */
import { writeFileSync } from 'node:fs'
import { createStore, storeEnv } from '../netlify/lib/store.mjs'

const trimUrl = (u) => (u || '').trim().replace(/\/+$/, '')
const MOCK = trimUrl(process.env.MOCKAPI_URL || process.env.VITE_MOCKAPI_URL)
const RES = (process.env.MOCKAPI_RESOURCE || process.env.VITE_MOCKAPI_RESOURCE || 'recuerdos').trim()
const DRY = process.argv.includes('--dry')
const FORCE = process.argv.includes('--force')
const BUCKET = 'fotos'
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' }

function fail(msg) {
  console.error(`\n✖ ${msg}`)
  process.exit(1)
}

if (!MOCK) fail('Falta MOCKAPI_URL')
const env = storeEnv()
if (!DRY && (!env.sbUrl || !env.sbKey)) fail('Faltan SUPABASE_URL y SUPABASE_KEY')
const store = DRY ? null : createStore(env)
if (store && store.provider !== 'supabase') fail('No se pudo configurar Supabase')

const isDataUrl = (v) => typeof v === 'string' && v.startsWith('data:')

/* Sube un data: URL con una ruta fija por registro (repetir la migración reemplaza, no duplica) */
async function upload(dataUrl, path) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl)
  if (!m) throw new Error('data URL no válido')
  const type = m[1] || 'application/octet-stream'
  const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]))
  const full = `${path}.${EXT[type] || 'bin'}`
  const res = await fetch(`${env.sbUrl}/storage/v1/object/${BUCKET}/${full}`, {
    method: 'POST',
    headers: store.headers({ 'Content-Type': type, 'x-upsert': 'true', 'cache-control': 'max-age=31536000' }),
    body: buf,
  })
  if (!res.ok) throw new Error(`Storage respondió ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return `${env.sbUrl}/storage/v1/object/public/${BUCKET}/${full}`
}

async function withFiles(item) {
  const out = { ...item }
  const base = `${item.kind || 'otros'}/mock-${item.id}`
  if (isDataUrl(out.src)) out.src = await upload(out.src, `${base}-src`)
  if (isDataUrl(out.image)) out.image = await upload(out.image, `${base}-image`)
  if (Array.isArray(out.media)) {
    out.media = await Promise.all(out.media.map(async (m, i) =>
      m && isDataUrl(m.src) ? { ...m, src: await upload(m.src, `${base}-media${i}`) } : m))
  }
  return out
}

const countBy = (list) => list.reduce((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] || 0) + 1 }), {})

console.log(`Leyendo ${MOCK}/${RES} …`)
const res = await fetch(`${MOCK}/${RES}`)
if (!res.ok) fail(`La Mock API respondió ${res.status}`)
const items = await res.json()
if (!Array.isArray(items)) fail('La Mock API no devolvió una lista')

const file = `respaldo-mockapi-${new Date().toISOString().slice(0, 10)}.json`
writeFileSync(file, JSON.stringify(items))
console.log(`✔ ${items.length} registros leídos. Respaldo guardado en ${file}`)
const source = countBy(items)
console.log('  Por tipo:', source)

if (DRY) {
  console.log('\n(--dry) No se escribió nada en Supabase.')
  process.exit(0)
}

let ok = 0
let skipped = 0
const errors = []
// Ids que ya están en Supabase: se saltan (sin volver a subir sus fotos), salvo con --force
const existing = new Set()
if (!FORCE) for (const k of Object.keys(source)) (await store.list(k)).forEach((i) => existing.add(String(i.id)))
for (const item of items) {
  if (!item?.id || !item.kind) {
    errors.push(`registro sin id o kind: ${JSON.stringify(item).slice(0, 80)}`)
    continue
  }
  if (existing.has(String(item.id))) {
    skipped++
    continue
  }
  try {
    await store.insert(await withFiles(item), { overwrite: FORCE })
    ok++
    process.stdout.write(`\r  Copiados ${ok}/${items.length}`)
  } catch (e) {
    errors.push(`${item.kind} ${item.id}: ${e.message}`)
  }
}
console.log(`\n  ${ok} copiados, ${skipped} ya existían en Supabase (no se tocaron)`)

// Verificación: cada tipo debe tener al menos lo mismo que en la Mock API
const kinds = Object.keys(source)
const dest = {}
for (const k of kinds) dest[k] = (await store.list(k)).length
console.log('\nComparación (Mock API -> Supabase):')
let mismatch = false
for (const k of kinds) {
  const good = dest[k] >= source[k]
  if (!good) mismatch = true
  console.log(`  ${good ? '✔' : '✖'} ${k}: ${source[k]} -> ${dest[k]}`)
}
if (errors.length) {
  console.log(`\n${errors.length} error(es):`)
  errors.slice(0, 20).forEach((e) => console.log(`  - ${e}`))
}
console.log(mismatch || errors.length
  ? '\n✖ La migración no quedó completa. Revisa los errores y vuelve a ejecutarla (no duplica).'
  : '\n✔ Migración completa. La Mock API sigue intacta como respaldo.')
process.exit(mismatch || errors.length ? 1 : 0)
