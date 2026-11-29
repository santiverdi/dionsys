import { describe, it, expect } from 'vitest'
import { senaYResto } from '../../src/lib/tarifaDiaria'
import { anticipadaViejaAlGuardar, desdeAnticipadaVieja, PROMOS_INICIALES, type Promo } from '../../src/lib/promos'

// Seña por transferencia + resto en efectivo con el descuento SOLO sobre el resto.

describe('senaYResto', () => {
  it('doble 3 noches en enero a $68.000 por persona: seña $122.400, resto $285.600, en efectivo $257.040', () => {
    const r = senaYResto({ total: 408_000, conDescuento: 408_000, efectivo: 367_200, sena: 0.3 })
    expect(r).toEqual({
      porcentaje: 0.3, sena: 122_400, resto: 285_600, restoEfectivo: 257_040, descuento: expect.closeTo(0.1, 9),
      soloAlojamiento: false,
    })
  })

  it('sin seña o sin descuento por efectivo, no hay opción', () => {
    expect(senaYResto({ total: 408_000, conDescuento: 408_000, efectivo: 367_200, sena: 0 })).toBeNull()
    expect(senaYResto({ total: 408_000, conDescuento: 408_000, efectivo: 408_000, sena: 0.3 })).toBeNull()
  })

  it('con un agregado sin descuento: la seña incluye el agregado, el descuento solo el alojamiento', () => {
    const r = senaYResto({ total: 480_000, conDescuento: 480_000, efectivo: 432_000, sena: 0.3 }, { lista: 150_000, efectivo: 150_000 })
    expect(r?.sena).toBe(189_000)
    expect(r?.resto).toBe(441_000)
    expect(r?.restoEfectivo).toBe(441_000 - 33_600)
    expect(r?.soloAlojamiento).toBe(true)
  })
})

describe('anticipadaViejaAlGuardar', () => {
  const vieja = {
    activo: true, nombre: 'Reserva anticipada enero', porcentaje: 0.15, desde: '2027-01-04', hasta: '2027-01-31',
    diasAnticipacion: 20, texto: 'Reserva anticipada: {porcentaje}% de descuento ya aplicado en tu tarifa',
    validez: 'Válido reservando con seña hasta el {fecha}.',
  }
  const antes: Promo[] = [...PROMOS_INICIALES, desdeAnticipadaVieja(vieja)]

  it('al pausar la anticipada, el registro viejo pasa a activo: false con los mismos datos', () => {
    const despues = antes.map(p => (p.id === 'anticipada' ? { ...p, activa: false } : p))
    expect(anticipadaViejaAlGuardar(antes, despues, true)).toEqual({ ...vieja, activo: false })
  })

  it('al borrarla también', () => {
    expect(anticipadaViejaAlGuardar(antes, antes.filter(p => p.id !== 'anticipada'), true)).toEqual({ ...vieja, activo: false })
  })

  it('si no cambió, o se tocó otra promo, no hay nada que guardar', () => {
    expect(anticipadaViejaAlGuardar(antes, antes, true)).toBeNull()
    const otra = antes.map(p => (p.id === 'mitad-2026' ? { ...p, hasta: '2026-12-18' } : p))
    expect(anticipadaViejaAlGuardar(antes, otra, true)).toBeNull()
  })

  it('al volver a activarla, el registro viejo vuelve a activo: true', () => {
    const pausada = antes.map(p => (p.id === 'anticipada' ? { ...p, activa: false } : p))
    expect(anticipadaViejaAlGuardar(pausada, antes, false)).toEqual(vieja)
  })

  it('sin anticipada vieja en la lista, nada', () => {
    expect(anticipadaViejaAlGuardar([...PROMOS_INICIALES], [...PROMOS_INICIALES], false)).toBeNull()
  })
})
