import { describe, it, expect, beforeEach, vi } from 'vitest'

// Nube falsa: registra qué columnas y keys se piden, para verificar que solo
// viaje lo que cambió.
const h = vi.hoisted(() => ({
  nube: new Map<string, { value: unknown; updated_at: string }>(),
  pedidos: [] as { cols: string; keys: string[] }[],
  realtime: null as null | ((p: { new: unknown }) => void),
  alBajarValores: null as null | (() => void),
}))

vi.mock('../../src/lib/supabase', () => {
  const canal = {
    on: (_t: string, _f: unknown, cb: (p: { new: unknown }) => void) => { h.realtime = cb; return canal },
    subscribe: () => canal,
  }
  return {
    cloudEnabled: true,
    supabase: {
      from: () => ({
        select: (cols: string) => ({
          in: async (_c: string, keys: string[]) => {
            h.pedidos.push({ cols, keys })
            const data = keys.filter(k => h.nube.has(k)).map(k => ({ key: k, ...h.nube.get(k)! }))
            if (cols.includes('value')) h.alBajarValores?.()
            return { data, error: null }
          },
        }),
        upsert: async (r: { key: string; value: unknown; updated_at: string }) => {
          h.nube.set(r.key, { value: r.value, updated_at: r.updated_at })
          return { error: null }
        },
      }),
      channel: () => canal,
      removeChannel: () => {},
    },
  }
})

const mem = new Map<string, string>()
const eventos: { key: string; value: unknown }[] = []
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
  },
  window: { dispatchEvent: (e: CustomEvent) => { eventos.push(e.detail) } },
})

const PARTES = 'dionsys_partes'
const CAJAS = 'dionsys_cajas'
const T1 = '2026-12-01T10:00:00.123456+00:00'
const T2 = '2026-12-02T10:00:00+00:00'
const bajadas = () => h.pedidos.filter(p => p.cols.includes('value')).flatMap(p => p.keys)
const abrirApp = async () => { vi.resetModules(); return import('../../src/lib/cloudStore') }

describe('cloudStore — bajada incremental', () => {
  beforeEach(() => {
    vi.useRealTimers()
    mem.clear(); h.nube.clear(); h.pedidos.length = 0; eventos.length = 0; h.alBajarValores = null
    h.nube.set(PARTES, { value: [1], updated_at: T1 })
    h.nube.set(CAJAS, { value: [2], updated_at: T1 })
  })

  it('la primera vez baja todo; al reabrir sin cambios no baja ningún valor', async () => {
    await (await abrirApp()).pullAll()
    expect(mem.get(PARTES)).toBe('[1]')
    expect(bajadas().sort()).toEqual([CAJAS, PARTES].sort())
    h.pedidos.length = 0
    await (await abrirApp()).pullAll()
    expect(bajadas()).toEqual([])
  })

  it('al volver a la app baja solo lo que cambió y avisa', async () => {
    const c = await abrirApp()
    await c.pullAll()
    h.pedidos.length = 0; eventos.length = 0
    h.nube.set(CAJAS, { value: [3], updated_at: T2 })
    await c.refreshFromCloud()
    expect(bajadas()).toEqual([CAJAS])
    expect(eventos).toEqual([{ key: CAJAS, value: [3] }])
  })

  it('sin admin no pide los datos de sueldos', async () => {
    await (await abrirApp()).pullAll()
    expect(h.pedidos.flatMap(p => p.keys)).not.toContain('dionsys_nomina_empleados')
  })

  it('un cambio local que no llegó a subirse no queda dado por sincronizado', async () => {
    const c = await abrirApp()
    await c.pullAll()
    vi.useFakeTimers()
    c.persist(PARTES, [9]) // se cierra la app antes de que suba
    vi.clearAllTimers()
    vi.useRealTimers()
    await (await abrirApp()).pullAll()
    expect(mem.get(PARTES)).toBe('[1]') // manda la nube, igual que siempre
  })

  it('una bajada en camino no pisa lo que se cargó mientras tanto', async () => {
    const c = await abrirApp()
    h.alBajarValores = () => c.persist(PARTES, [7])
    await c.pullAll()
    expect(mem.get(PARTES)).toBe('[7]')
    expect(mem.get(CAJAS)).toBe('[2]')
  })

  it('Realtime sin value (registro de más de 1 MB): lo baja aparte en vez de guardar undefined', async () => {
    const c = await abrirApp()
    await c.pullAll()
    c.subscribeRealtime()
    h.nube.set(PARTES, { value: [1, 2], updated_at: T2 })
    h.realtime!({ new: { key: PARTES, updated_at: T2 } })
    await vi.waitFor(() => expect(mem.get(PARTES)).toBe('[1,2]'))
    expect(eventos.every(e => e.value !== undefined)).toBe(true)
  })

  it('el eco de un guardado propio no vuelve a bajar ni avisa', async () => {
    const c = await abrirApp()
    await c.pullAll()
    c.subscribeRealtime()
    c.persist(PARTES, [5])
    await vi.waitFor(() => expect(h.nube.get(PARTES)!.value).toEqual([5]), { timeout: 2000 })
    h.pedidos.length = 0; eventos.length = 0
    h.realtime!({ new: { key: PARTES, updated_at: h.nube.get(PARTES)!.updated_at } })
    await c.refreshFromCloud()
    expect(bajadas()).toEqual([])
    expect(eventos).toEqual([])
  })
})
