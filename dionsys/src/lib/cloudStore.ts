import { useEffect } from 'react'
import { supabase } from './supabase'

// ============================================================================
// Espejo en la nube (KV) para los almacenes de localStorage.
//
// Cada Context/componente ya guarda su estado como un JSON bajo una key de
// localStorage. Esta capa refleja esas mismas keys en una tabla única de
// Supabase `app_state(key text PK, value jsonb, updated_at)` y usa Realtime
// para que todos los dispositivos vean los cambios al instante.
//
// - pullAll()           → al abrir la app baja todos los almacenes a localStorage
// - persist(key, value) → guarda en localStorage y empuja a la nube (reemplaza setItem)
// - subscribeRealtime() → escucha cambios remotos y los aplica a localStorage + avisa a React
// - useCloudSync(...)    → hook que conecta un setState de un Context a los cambios remotos
//
// Conflicto: último-que-guarda-gana por almacén completo. Suficiente para el
// uso del hotel (pocos usuarios, escrituras espaciadas, Realtime refresca rápido).
// ============================================================================

// Almacenes COMPARTIDOS que se sincronizan entre dispositivos.
// (Quedan afuera a propósito: 'dionsys_employee' = sesión local de cada dispositivo,
//  'dionsys_occupancy_reminder_dismissed' = descarte de UI local.)
export const SYNCED_KEYS = [
  'dionsys_orders',
  'dionsys_deposito',
  'dionsys_stock_movements',
  'dionsys_pedidos_semanales',
  'dionsys_deposito_suppliers',
  'dionsys_facturas_manuales',
  'dionsys_turnos',
  'dionsys_impuestos_servicios',
  'dionsys_impuestos_pagos',
  'dionsys_nomina_empleados',
  'dionsys_sueldos_pagos',
  'dionsys_maintenance_tasks',
  'dionsys_basura',
  'dionsys_occupancy',
  'dionsys_lacteos_consumption',
  'dionsys_cajas',
  'dionsys_partes',
  'dionsys_checkout_docs',
  'dionsys_tarifas',
  'dionsys_tarifas_dia',
  'dionsys_estadias_minimas',
  'dionsys_promo_anticipada',
  'dionsys_tarifas_protecciones',
  'dionsys_promos',
  'dionsys_agregados',
  'dionsys_prisma_tarjetas',
  'dionsys_lavadero_movs',
  'dionsys_lavadero_liqs',
  'dionsys_lavadero_prendas_ocultas',
  'dionsys_lavadero_base',
  'dionsys_grupos',
  'dionsys_desayuno_proveedores',
  'dionsys_libro_caja',
  'dionsys_libro_caja_items',
  'dionsys_usuarios',
] as const

export type SyncedKey = (typeof SYNCED_KEYS)[number]

// Almacenes SENSIBLES que solo deben viajar a dispositivos con un admin logueado
// (datos de sueldos/nómina). Son un subconjunto de SYNCED_KEYS: por defecto NO se
// bajan en el pull inicial ni por Realtime, y no se suben, salvo que un admin haya
// activado el acceso vía setAdminAccess(true) (lo hace SueldosContext).
//
// ⚠️ LIMITACIÓN DE SEGURIDAD (a propósito, fuera de alcance de este cambio):
// esto es SOLO defensa del lado del navegador. La anon key de Supabase sigue
// permitiendo leer la tabla `app_state` directo contra la API REST, así que estas
// keys NO están protegidas a nivel servidor. La protección real requiere RLS +
// autenticación de Supabase (roles/JWT), que se hará en otra sesión. Acá solo
// evitamos que los datos queden cacheados en localStorage de equipos compartidos
// (ej: la PC de recepción) y que se muestren en pantalla a usuarios no-admin.
export const ADMIN_ONLY_KEYS: readonly SyncedKey[] = [
  'dionsys_nomina_empleados',
  'dionsys_sueldos_pagos',
  // El libro de caja de Administración trae los sueldos con nombre y apellido.
  'dionsys_libro_caja',
]

function isAdminOnlyKey(k: SyncedKey): boolean {
  return (ADMIN_ONLY_KEYS as readonly string[]).includes(k)
}

// Se enciende solo cuando hay un admin logueado (SueldosContext lo maneja). Mientras
// esté en false, las ADMIN_ONLY_KEYS se ignoran en pull/Realtime/push.
let adminAccess = false

/** Habilita/inhabilita el sync de las ADMIN_ONLY_KEYS (solo lo llama SueldosContext). */
export function setAdminAccess(value: boolean) {
  adminAccess = value
}

// Almacenes de TARIFAS: solo el dueño los cambia. La base rechaza la escritura
// directa con la anon key (supabase/etapa1_tarifas.sql); se guardan con la
// función guardar_tarifa() vía src/lib/permisosTarifa.ts, que verifica el PIN
// del dueño y deja el cambio en tarifas_historial. Tiene que coincidir con
// clave_tarifa_protegida() del SQL.
export const TARIFA_KEYS: readonly SyncedKey[] = [
  'dionsys_tarifas_dia',
  'dionsys_estadias_minimas',
  'dionsys_promo_anticipada',
  'dionsys_tarifas_protecciones',
  'dionsys_promos',
  'dionsys_agregados',
  'dionsys_tarifas',
]

export function isTarifaKey(k: string): boolean {
  return (TARIFA_KEYS as readonly string[]).includes(k)
}

const TABLE = 'app_state'
const SYNC_EVENT = 'dionsys-cloud-update'

// MODO CONSOLIDACIÓN: mientras unificamos los datos que cada dispositivo cargó
// por separado, NUNCA pisamos automáticamente lo local (ni al abrir la app ni por
// Realtime). Todo el sync pasa a ser MANUAL desde la pantalla /sync (Subir/Bajar).
// Esto evita que un dispositivo con datos buenos los pierda al bajar una versión
// equivocada de la nube. Poner en false (y redeployar) cuando todo esté unificado.
// 2026-06-09: unificación cerrada → sync automático normal (cloud manda al abrir,
// auto-push en cada cambio, Realtime). Sin cargas concurrentes en la misma sección.
export const CONSOLIDATION_MODE = false

// Recordamos el último JSON que escribimos por key para ignorar el "eco" de
// nuestro propio cambio cuando Realtime nos lo devuelve.
const lastSeen = new Map<string, string>()

function isSyncedKey(k: unknown): k is SyncedKey {
  return typeof k === 'string' && (SYNCED_KEYS as readonly string[]).includes(k)
}

// ── Bajada incremental ──────────────────────────────────────────────────────
// Los almacenes juntos pesan varios MB (partes y cajas crecen todos los días).
// Por eso primero se piden solo las fechas (updated_at) y después se baja
// únicamente lo que cambió respecto de lo que este equipo ya tiene.
// OJO: si se edita app_state a mano por SQL hay que actualizar también
// updated_at; si no, los equipos no se enteran del cambio.

const LS_VERSIONES = 'dionsys_cloud_versiones'

function versionesGuardadas(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(LS_VERSIONES) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

// Versión (updated_at en ms) que tiene ESTA pestaña de cada almacén. Va en
// memoria porque otra pestaña puede actualizar localStorage sin que esta se entere.
const versiones = new Map<string, number>()

/** Anota qué versión tenemos de un almacén; null = no coincide con la nube, hay que rebajarlo. */
function setVersion(key: string, ms: number | null) {
  const guardadas = versionesGuardadas()
  if (ms === null || Number.isNaN(ms)) {
    versiones.delete(key)
    delete guardadas[key]
  } else {
    versiones.set(key, ms)
    guardadas[key] = ms
  }
  localStorage.setItem(LS_VERSIONES, JSON.stringify(guardadas))
}

// Ediciones locales por almacén y subidas sin terminar: una bajada que venía en
// camino no puede pisar lo que se acaba de cargar en este equipo.
const ediciones = new Map<string, number>()
const porSubir = new Set<string>()
// Subidas hechas por esta pestaña, para reconocer su eco en Realtime.
const subidasPropias = new Set<string>()

/** Guarda en este equipo un valor bajado de la nube y avisa a los Context. */
function aplicarRemoto(key: SyncedKey, value: unknown, updatedAt: string) {
  const json = JSON.stringify(value)
  if (lastSeen.get(key) !== json) {
    localStorage.setItem(key, json)
    lastSeen.set(key, json)
    window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { key, value } }))
  }
  setVersion(key, Date.parse(updatedAt))
}

/** Baja solo los almacenes que cambiaron. Devuelve las keys que existen en la nube (null si falló). */
async function bajarCambios(keys: readonly SyncedKey[]): Promise<Set<string> | null> {
  if (!supabase) return null
  // Datos sensibles (sueldos): ni siquiera se piden salvo que haya un admin logueado.
  const pedidas = keys.filter(k => !isAdminOnlyKey(k) || adminAccess)
  const meta = await supabase.from(TABLE).select('key, updated_at').in('key', pedidas)
  if (meta.error || !meta.data) return null
  const filas = meta.data as { key: SyncedKey; updated_at: string }[]
  const enNube = new Set<string>(filas.map(f => f.key))
  const cambiadas = filas
    .filter(f => !porSubir.has(f.key))
    .filter(f => versiones.get(f.key) !== Date.parse(f.updated_at) || localStorage.getItem(f.key) === null)
    .map(f => f.key)
  if (cambiadas.length === 0) return enNube

  const antes = new Map(cambiadas.map(k => [k, ediciones.get(k)]))
  const { data, error } = await supabase.from(TABLE).select('key, value, updated_at').in('key', cambiadas)
  if (error || !data) return null
  for (const row of data as { key: SyncedKey; value: unknown; updated_at: string }[]) {
    if (isAdminOnlyKey(row.key) && !adminAccess) continue // cerró sesión mientras bajaba
    if (ediciones.get(row.key) !== antes.get(row.key)) continue // se editó mientras bajaba
    // En modo consolidación no pisamos un almacén que este dispositivo ya tiene.
    if (CONSOLIDATION_MODE && localStorage.getItem(row.key) !== null) continue
    aplicarRemoto(row.key, row.value, row.updated_at)
  }
  return enNube
}

/** Espera la tarea hasta ms. Si no llegó, sigue en segundo plano y se aplica al terminar. */
async function esperarHasta(tarea: Promise<unknown>, ms: number, nombre: string): Promise<void> {
  const segura = tarea.catch(err => { console.warn('[cloud]', nombre, 'falló:', err) })
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([segura, new Promise(resolve => { timer = setTimeout(resolve, ms) })])
  clearTimeout(timer)
}

/**
 * Pone al día localStorage con la nube. Se llama una vez al arrancar, ANTES de
 * montar los Context (que leen localStorage en su init). Si la nube tarda más de
 * timeoutMs, la app abre con lo local y los datos entran apenas lleguen.
 */
export async function pullAll(timeoutMs = 5000): Promise<void> {
  if (!supabase) return
  for (const [key, ms] of Object.entries(versionesGuardadas())) versiones.set(key, ms)
  await esperarHasta(
    bajarCambios(SYNCED_KEYS).then(enNube => (enNube ? subirFaltantes(enNube) : undefined)),
    timeoutMs, 'pullAll',
  )
}

// Auto-seed: si este dispositivo tiene un almacén que la nube TODAVÍA no tiene,
// lo sube solo al abrir (sin botones). Así un pedido/carga hecho en un equipo
// se publica automáticamente. No pisa nada en la nube: solo completa lo que falta.
async function subirFaltantes(enNube: Set<string>): Promise<void> {
  if (!supabase || CONSOLIDATION_MODE) return
  for (const key of SYNCED_KEYS) {
    if (enNube.has(key)) continue
    // No auto-subir datos sensibles desde un equipo sin admin logueado.
    if (isAdminOnlyKey(key) && !adminAccess) continue
    // Las tarifas solo las sube el dueño, con guardarTarifa().
    if (isTarifaKey(key)) continue
    const raw = localStorage.getItem(key)
    if (raw === null) continue
    try {
      const value = JSON.parse(raw)
      lastSeen.set(key, raw)
      await supabase.from(TABLE).upsert(
        { key, value, updated_at: new Date().toISOString() },
        { onConflict: 'key' },
      )
    } catch { /* ignore */ }
  }
}

// Empuje con debounce por key (evita ráfagas de upserts en ediciones rápidas).
const pushTimers = new Map<string, ReturnType<typeof setTimeout>>()

function pushKey(key: SyncedKey, value: unknown) {
  if (!supabase) return
  lastSeen.set(key, JSON.stringify(value))
  const edicion = (ediciones.get(key) ?? 0) + 1
  ediciones.set(key, edicion)
  porSubir.add(key)
  setVersion(key, null) // hasta que la nube confirme, lo local no coincide con ella
  const prev = pushTimers.get(key)
  if (prev) clearTimeout(prev)
  pushTimers.set(
    key,
    setTimeout(() => {
      pushTimers.delete(key)
      const ahora = new Date()
      subidasPropias.add(key + '|' + ahora.getTime())
      supabase!
        .from(TABLE)
        .upsert({ key, value, updated_at: ahora.toISOString() }, { onConflict: 'key' })
        .then(({ error }) => {
          if (error) console.error('[cloud] no se pudo subir', key, error.message)
          if (ediciones.get(key) !== edicion) return // hay otra edición más nueva en camino
          porSubir.delete(key)
          if (!error) setVersion(key, ahora.getTime())
        })
    }, 400),
  )
}

/**
 * Reemplazo directo de `localStorage.setItem(key, JSON.stringify(value))`:
 * guarda local y además sube a la nube (si está configurada).
 */
export function persist(key: SyncedKey, value: unknown) {
  // Datos sensibles (sueldos): solo se escriben/suben con un admin logueado. Sin
  // admin no tocamos ni localStorage ni la nube (defensa para equipos compartidos).
  if (isAdminOnlyKey(key) && !adminAccess) return
  localStorage.setItem(key, JSON.stringify(value))
  // Las tarifas no se suben por acá (la base lo rechazaría): ver guardarTarifa().
  if (isTarifaKey(key)) return
  // En modo consolidación NO subimos automáticamente: la nube solo se toca a mano
  // desde /sync, para que el uso normal no pise datos sin unificar todavía.
  if (CONSOLIDATION_MODE) return
  pushKey(key, value)
}

/**
 * Deja en este equipo un valor que YA quedó guardado en la nube por otra vía
 * (guardarTarifa) y avisa a los Context, como si hubiera llegado por Realtime.
 */
export function aplicarGuardadoEnNube(key: SyncedKey, value: unknown) {
  const json = JSON.stringify(value)
  lastSeen.set(key, json)
  localStorage.setItem(key, json)
  ediciones.set(key, (ediciones.get(key) ?? 0) + 1)
  setVersion(key, null)
  window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { key, value } }))
}

/**
 * Se suscribe a los cambios de la tabla. Cuando OTRO dispositivo cambia un
 * almacén, lo escribe en localStorage y dispara un evento para que el Context
 * correspondiente actualice su estado de React.
 * Devuelve una función para desuscribirse.
 */
export function subscribeRealtime(): () => void {
  if (!supabase) return () => {}
  const channel = supabase
    .channel('app_state_realtime')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: TABLE },
      payload => {
        const row = payload.new as { key?: string; value?: unknown; updated_at?: string } | null
        if (!row || !isSyncedKey(row.key)) return
        // Datos sensibles (sueldos): no aplicar cambios remotos salvo admin logueado.
        if (isAdminOnlyKey(row.key) && !adminAccess) return
        // En modo consolidación no aplicamos cambios remotos sobre almacenes que
        // este dispositivo ya tiene (se sincroniza a mano desde /sync).
        if (CONSOLIDATION_MODE && localStorage.getItem(row.key) !== null) return
        const updatedAt = row.updated_at ?? ''
        if (subidasPropias.has(row.key + '|' + Date.parse(updatedAt))) return // eco de nuestro propio cambio
        // Realtime recorta los registros de más de 1 MB y manda la fila SIN value
        // (pasa con los partes): en ese caso se baja aparte.
        if (row.value === undefined) {
          void bajarCambios([row.key]).catch(err => console.warn('[cloud] no se pudo bajar', row.key, err))
          return
        }
        aplicarRemoto(row.key, row.value, updatedAt)
      },
    )
    .subscribe()
  return () => {
    supabase!.removeChannel(channel)
  }
}

// Baja lo que haya cambiado en la nube y AVISA a los Context para que
// refresquen su estado de React. Se usa al volver a la app (foco/visibilidad)
// para no depender solo del Realtime en vivo, que puede no llegar (Realtime no
// habilitado en la tabla, o el dispositivo estuvo en segundo plano).
let lastRefresh = 0
export async function refreshFromCloud(timeoutMs = 5000): Promise<void> {
  if (!supabase || CONSOLIDATION_MODE) return
  const now = Date.now()
  if (now - lastRefresh < 3000) return // throttle: foco puede dispararse seguido
  lastRefresh = now
  await esperarHasta(bajarCambios(SYNCED_KEYS), timeoutMs, 'refreshFromCloud')
}

// ============================================================================
// Almacenes solo-admin (sueldos): carga bajo demanda y purga local.
// ============================================================================

/**
 * Baja de la nube SOLO las ADMIN_ONLY_KEYS y avisa a los Context (SueldosContext).
 * La llama SueldosContext cuando detecta un admin logueado. No pisa lo local si la
 * nube no tiene la key (así no borra datos locales del admin todavía sin subir).
 * Requiere adminAccess=true (setAdminAccess) para tener efecto.
 */
export async function pullAdminOnlyKeys(timeoutMs = 5000): Promise<void> {
  if (!supabase || !adminAccess) return
  await esperarHasta(bajarCambios(ADMIN_ONLY_KEYS), timeoutMs, 'pullAdminOnlyKeys')
}

/**
 * Borra de localStorage las ADMIN_ONLY_KEYS (datos de sueldos). Se llama al hacer
 * logout o al loguearse un rol no-admin, para no dejar residuos de sueldos en
 * equipos compartidos (ej: la PC de recepción).
 */
export function purgeAdminOnlyKeys() {
  for (const key of ADMIN_ONLY_KEYS) {
    localStorage.removeItem(key)
    lastSeen.delete(key)
    setVersion(key, null)
  }
}

// ============================================================================
// Herramientas de UNIFICACIÓN (consolidación one-time entre dispositivos).
// Usadas por la pantalla /sync. Operan a mano, nunca automáticamente.
// ============================================================================

export interface StoreMeta {
  key: SyncedKey
  localCount: number | null // null = no existe en este dispositivo
  cloudCount: number | null // null = no existe en la nube
  cloudUpdatedAt: string | null
}

function countOf(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.length
  if (typeof value === 'object') return Object.keys(value as object).length
  return 1
}

function localValue(key: SyncedKey): unknown {
  const raw = localStorage.getItem(key)
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** Lee el estado local + nube de cada almacén, para mostrarlo lado a lado. */
export async function fetchStoreMeta(): Promise<StoreMeta[]> {
  const cloud = new Map<string, { value: unknown; updated_at: string }>()
  if (supabase) {
    const { data, error } = await supabase.from(TABLE).select('key, value, updated_at')
    if (!error && data) {
      for (const row of data as { key: string; value: unknown; updated_at: string }[]) {
        cloud.set(row.key, { value: row.value, updated_at: row.updated_at })
      }
    }
  }
  return SYNCED_KEYS.map(key => {
    const local = localValue(key)
    const c = cloud.get(key)
    return {
      key,
      localCount: countOf(local),
      cloudCount: c ? countOf(c.value) : null,
      cloudUpdatedAt: c?.updated_at ?? null,
    }
  })
}

/** Sube AHORA (sin debounce) el valor local de este dispositivo a la nube. */
export async function pushNow(key: SyncedKey): Promise<{ error: string | null }> {
  if (!supabase) return { error: 'Nube no configurada' }
  const value = localValue(key)
  if (value === undefined) return { error: 'No hay nada local para subir' }
  lastSeen.set(key, JSON.stringify(value))
  setVersion(key, null)
  const { error } = await supabase
    .from(TABLE)
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  return { error: error?.message ?? null }
}

/** Baja AHORA el valor de la nube a este dispositivo (pisa lo local). */
export async function pullNow(key: SyncedKey): Promise<{ error: string | null }> {
  if (!supabase) return { error: 'Nube no configurada' }
  const { data, error } = await supabase.from(TABLE).select('value').eq('key', key).maybeSingle()
  if (error) return { error: error.message }
  if (!data) return { error: 'No hay nada en la nube para este almacén' }
  const json = JSON.stringify(data.value)
  lastSeen.set(key, json)
  localStorage.setItem(key, json)
  setVersion(key, null)
  window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { key, value: data.value } }))
  return { error: null }
}

/**
 * Hook: conecta el estado de un Context con los cambios remotos de su almacén.
 * `onRemote` se llama con el nuevo valor cada vez que otro dispositivo lo cambia.
 */
export function useCloudSync<T>(key: SyncedKey, onRemote: (value: T) => void) {
  useEffect(() => {
    function handler(e: Event) {
      const detail = (e as CustomEvent<{ key: string; value: T }>).detail
      if (detail.key === key) onRemote(detail.value)
    }
    window.addEventListener(SYNC_EVENT, handler)
    return () => window.removeEventListener(SYNC_EVENT, handler)
  }, [key, onRemote])
}
