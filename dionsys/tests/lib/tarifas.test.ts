import { describe, it, expect } from 'vitest'
import { getTarifaFlags, tarifaVigente, mesesSinTarifa, TARIFAS_PACTADAS } from '../../src/lib/tarifas'
import type { TarifarioPublico } from '../../src/lib/landing'
import { versionesDeAjustes } from '../../src/lib/historialTarifas'
import type { CajaParte, CajaMovimiento, ParteHabitaciones } from '../../src/types'

function mov(p: Partial<CajaMovimiento>): CajaMovimiento {
  return {
    fechaHora: '2026-07-05T12:00:00.000Z', usuario: 'X', comp: '', habitacion: '', observacion: '',
    efectivo: 0, tarjetas: 0, cheques: 0, transferencia: 0, otros: 0, total: 0, ...p,
  }
}

function mkCaja(p: Partial<CajaParte>): CajaParte {
  return {
    id: `c${p.nroCaja ?? 1}`, nroCaja: p.nroCaja ?? 1, puntoVenta: 'Recepcion', moneda: 'AR$',
    usuarioApertura: 'X', aperturaAt: '2026-07-05T07:00:00.000Z', cierreAt: '2026-07-05T15:00:00.000Z',
    aperturaMonto: 0, saldoFinal: 0, ingresos: [], egresos: [], retiros: [],
    importedBy: 'X', importedAt: '2026-07-05T15:30:00.000Z', ...p,
  }
}

// Parte con la reserva 500 en la hab 101 (plazas configurables).
// Ojo: en el maestro (src/data/hotel.ts) la 101 es una triple (3 plazas).
function mkParte(plazas: number, reserva = '500', habitacion = '101'): ParteHabitaciones {
  return {
    id: 'p1', nroCaja: 1, usuario: 'X', fechaCaja: '2026-07-05T07:00:00.000Z',
    ocupadas: [{ habitacion, reserva, plazas, canal: 'Booking.com' }],
    libres: [], totalOcupadas: 1, totalPlazas: plazas, totalLibres: 0,
    sucias: 0, limpias: 0, mantenimiento: 0, importedBy: 'X', importedAt: '2026-07-05T15:30:00.000Z',
  }
}

// getTarifaFlags devuelve dos familias: 'tarifa' (el precio) y 'ocupacion'
// (gente vs capacidad real). Los tests de precio miran solo las de tarifa.
const soloTarifa = (...args: Parameters<typeof getTarifaFlags>) =>
  getTarifaFlags(...args).filter(f => f.tipo === 'tarifa')
const soloOcupacion = (...args: Parameters<typeof getTarifaFlags>) =>
  getTarifaFlags(...args).filter(f => f.tipo === 'ocupacion')

// Tarifario publicado de la landing (diciembre): tarifas por día con vie/sáb
// caro, Navidad +50% y tope. Las TARIFAS_PACTADAS de la semilla solo cubren
// julio, así que estos cobros de diciembre no tienen período pactado.
const TARIFARIO_WEB: TarifarioPublico = {
  temporadas: [{
    nombre: 'Diciembre', desde: '2026-12-01', hasta: '2026-12-31',
    tarifas: { 1: 80000, 2: 40000, 3: 40000, 4: 40000, 5: 40000 },
    tarifasCaras: { 1: 100000, 2: 60000, 3: 60000, 4: 60000, 5: 60000 },
    diasCaros: [5, 6], efectivoCaro: 0.1, efectivoBarato: 0.1, minNoches: 3, sena: 0.3,
  }],
  findesLargos: [{ n: 'Navidad', desde: '2026-12-24', hasta: '2026-12-26', recargo: 0.5 }],
  bloqueadas: [],
  config: { tope_por_persona: 60000, cuotas: [3, 6], vigencia: { desde: '2026-12-01', hasta: '2026-12-31' } },
  promociones: [],
}

function movDic(p: Partial<CajaMovimiento>): CajaMovimiento {
  return mov({ fechaHora: '2026-12-27T10:00:00.000Z', ...p })
}
const cajaDic = (ingresos: CajaMovimiento[]): CajaParte =>
  mkCaja({ aperturaAt: '2026-12-27T07:00:00.000Z', cierreAt: '2026-12-27T15:00:00.000Z', ingresos })

describe('tarifaVigente', () => {
  it('elige el período por fecha (julio parte en dos)', () => {
    expect(tarifaVigente('2026-07-05T12:00:00.000Z')?.porPersona.lista).toBe(35_000)
    expect(tarifaVigente('2026-07-20T12:00:00.000Z')?.porPersona.lista).toBe(37_500)
    expect(tarifaVigente('2026-06-30T12:00:00.000Z')).toBeUndefined()
  })
})

describe('getTarifaFlags con el tarifario de la landing', () => {
  it('un cobro que es exactamente lo que cotizó la web no marca nada (sin pactadas para la fecha)', () => {
    // Las 3 noches de Navidad (24 al 27) para 2 personas: $360.000 de lista.
    const caja = cajaDic([movDic({ reserva: '500', habitacion: '101', tarjetas: 360_000, total: 360_000 })])
    expect(soloTarifa(caja, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)).toEqual([])
  })

  it('el precio de efectivo de la web solo vale pagado en efectivo', () => {
    const enEfectivo = cajaDic([movDic({ reserva: '500', habitacion: '101', efectivo: 324_000, total: 324_000 })])
    expect(soloTarifa(enEfectivo, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)).toEqual([])
    const conTarjeta = cajaDic([movDic({ reserva: '500', habitacion: '101', tarjetas: 324_000, total: 324_000 })])
    const flags = soloTarifa(conTarjeta, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)
    expect(flags).toHaveLength(1)
    expect(flags[0].mensaje).toContain('no se pagó en efectivo')
  })

  it('un cobro que no cuadra con ninguna estadía de la web se marca', () => {
    const caja = cajaDic([movDic({ reserva: '500', habitacion: '101', tarjetas: 999_000, total: 999_000 })])
    const flags = soloTarifa(caja, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)
    expect(flags).toHaveLength(1)
    expect(flags[0].mensaje).toContain('página de reservas')
  })

  it('si las pactadas no explican el cobro pero la web sí, no marca', () => {
    // Pactada plana de diciembre a $40.000/persona: $360.000 no es múltiplo
    // de $80.000/noche, pero sí es la cotización web (Navidad +50% con tope).
    const pactadas = [{
      desde: '2026-12-01', hasta: '2026-12-31',
      single: { lista: 80_000, efectivo: 72_000 },
      porPersona: { lista: 40_000, efectivo: 36_000 },
    }]
    const caja = cajaDic([movDic({ reserva: '500', habitacion: '101', tarjetas: 360_000, total: 360_000 })])
    expect(soloTarifa(caja, [mkParte(2)], pactadas, TARIFARIO_WEB)).toEqual([])
    // Sin el tarifario web, ese mismo cobro sí es una imperfección.
    expect(soloTarifa(caja, [mkParte(2)], pactadas)).toHaveLength(1)
  })

  it('fuera de la vigencia de la web y sin pactadas, el cobro no se controla (como siempre)', () => {
    const caja = mkCaja({ aperturaAt: '2027-06-10T07:00:00.000Z', ingresos: [
      mov({ fechaHora: '2027-06-10T10:00:00.000Z', reserva: '500', habitacion: '101', tarjetas: 999_000, total: 999_000 }),
    ] })
    expect(soloTarifa(caja, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)).toEqual([])
  })
})

describe('getTarifaFlags', () => {
  it('una single a precio de lista o de efectivo (pagando efectivo) no marca nada', () => {
    const caja = mkCaja({ ingresos: [
      mov({ reserva: '500', habitacion: '101', tarjetas: 60_000, total: 60_000 }),          // 1 noche lista
      mov({ reserva: '500', habitacion: '101', efectivo: 108_000, total: 108_000 }),        // 2 noches efectivo
    ] })
    expect(soloTarifa(caja, [mkParte(1)])).toEqual([])
  })

  it('una doble (2 pax) por noches enteras no marca nada', () => {
    const caja = mkCaja({ ingresos: [
      mov({ reserva: '500', habitacion: '101', tarjetas: 210_000, total: 210_000 }),        // 3 noches × 2 × 35.000
      mov({ reserva: '500', habitacion: '101', efectivo: 63_000, total: 63_000 }),          // 1 noche × 2 × 31.500
    ] })
    expect(soloTarifa(caja, [mkParte(2)])).toEqual([])
  })

  it('un cobro que no cuadra con ninguna cantidad de noches marca warn', () => {
    const caja = mkCaja({ ingresos: [mov({ reserva: '500', habitacion: '101', tarjetas: 50_000, total: 50_000 })] })
    const flags = soloTarifa(caja, [mkParte(2)])
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('warn')
    expect(flags[0].mensaje).toContain('no cuadra')
  })

  it('el precio de efectivo pagado con tarjeta marca warn (descuento sin efectivo)', () => {
    const caja = mkCaja({ ingresos: [mov({ reserva: '500', habitacion: '101', tarjetas: 54_000, total: 54_000 })] })
    const flags = soloTarifa(caja, [mkParte(1)])
    expect(flags).toHaveLength(1)
    expect(flags[0].mensaje).toContain('no se pagó en efectivo')
  })

  it('en el período con "mejores descuentos", cobrar de menos es info (a confirmar), no warn', () => {
    const caja = mkCaja({
      aperturaAt: '2026-07-20T07:00:00.000Z',
      ingresos: [mov({ fechaHora: '2026-07-20T12:00:00.000Z', reserva: '500', habitacion: '101', efectivo: 60_000, total: 60_000 })],
      // 2 pax período 2: pactado 75.000 lista / 67.500 efectivo → 60.000 es menor
    })
    const flags = soloTarifa(caja, [mkParte(2)])
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('info')
    expect(flags[0].mensaje).toContain('descuentos mejores')
  })

  it('sin match de reserva/habitación en los partes no controla (evita falsos positivos)', () => {
    const caja = mkCaja({ ingresos: [mov({ reserva: '999', habitacion: '905', tarjetas: 50_000, total: 50_000 })] })
    expect(soloTarifa(caja, [mkParte(2)])).toEqual([])
  })

  it('sin tarifa vigente para la fecha no controla', () => {
    const caja = mkCaja({
      aperturaAt: '2026-06-15T07:00:00.000Z',
      ingresos: [mov({ fechaHora: '2026-06-15T12:00:00.000Z', reserva: '500', tarjetas: 50_000, total: 50_000 })],
    })
    expect(soloTarifa(caja, [mkParte(2)])).toEqual([])
  })

  it('matchea por habitación (combinada "205/202") cuando la reserva no coincide', () => {
    const caja = mkCaja({ ingresos: [mov({ habitacion: '101/102', tarjetas: 50_000, total: 50_000 })] })
    const flags = soloTarifa(caja, [mkParte(2, '500', '101')])
    expect(flags).toHaveLength(1) // encontró las 2 plazas por la hab 101 y el monto no cuadra
  })

  it('avisa los meses recientes sin tarifa cargada (hoy y cajas de los últimos 15 días)', () => {
    // Hoy 5 de agosto sin tarifas de agosto: avisa, aunque haya una caja de julio cubierta.
    const cajas = [
      mkCaja({ nroCaja: 50, aperturaAt: '2026-08-03T07:00:00.000Z', importedAt: '2026-08-03T15:00:00.000Z' }),
      mkCaja({ nroCaja: 40, aperturaAt: '2026-07-16T07:00:00.000Z', importedAt: '2026-07-16T15:00:00.000Z' }),
    ]
    expect(mesesSinTarifa(cajas, TARIFAS_PACTADAS, new Date('2026-08-05T12:00:00'))).toEqual(['2026-08'])
    // En pleno julio (cubierto) no avisa nada, aunque exista historia vieja sin tarifas.
    const conVieja = [mkCaja({ nroCaja: 10, aperturaAt: '2026-06-10T07:00:00.000Z', importedAt: '2026-06-10T15:00:00.000Z' })]
    expect(mesesSinTarifa(conVieja, TARIFAS_PACTADAS, new Date('2026-07-10T12:00:00'))).toEqual([])
  })

  it('las tarifas pactadas de julio son las que pasó el dueño', () => {
    expect(TARIFAS_PACTADAS[0].single).toEqual({ lista: 60_000, efectivo: 54_000 })
    expect(TARIFAS_PACTADAS[0].porPersona).toEqual({ lista: 35_000, efectivo: 31_500 })
    expect(TARIFAS_PACTADAS[1].porPersona).toEqual({ lista: 37_500, efectivo: 33_750 })
    expect(TARIFAS_PACTADAS[1].puedeHaberMasDescuento).toBe(true)
  })
})

// Cruce contra el maestro de habitaciones: el parte solo dice cuántas personas
// durmieron; la capacidad sale de src/data/hotel.ts.
describe('getTarifaFlags · ocupación real vs capacidad', () => {
  const cobroOk = (habitacion: string) =>
    mkCaja({ ingresos: [mov({ reserva: '500', habitacion, tarjetas: 60_000, total: 60_000 })] })

  it('más gente que plazas marca warn de sobreocupación', () => {
    // 105 es una doble (2 plazas) y el parte declara 4 personas.
    const flags = soloOcupacion(cobroOk('105'), [mkParte(4, '500', '105')])
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('warn')
    expect(flags[0].mensaje).toContain('4 personas')
    expect(flags[0].mensaje).toContain('2 plazas')
  })

  it('menos gente que plazas es info de plazas sin vender', () => {
    // 102 es quíntuple (5 plazas) vendida a 2.
    const flags = soloOcupacion(cobroOk('102'), [mkParte(2, '500', '102')])
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('info')
    expect(flags[0].mensaje).toContain('quintuple')
    expect(flags[0].mensaje).toContain('3 plaza(s) sin vender')
  })

  it('la habitación llena no marca nada', () => {
    expect(soloOcupacion(cobroOk('105'), [mkParte(2, '500', '105')])).toEqual([])
  })

  it('no repite la misma habitación aunque tenga varios cobros en la caja', () => {
    const caja = mkCaja({ ingresos: [
      mov({ reserva: '500', habitacion: '105', tarjetas: 60_000, total: 60_000 }),
      mov({ reserva: '500', habitacion: '105', tarjetas: 60_000, total: 60_000 }),
    ] })
    expect(soloOcupacion(caja, [mkParte(4, '500', '105')])).toHaveLength(1)
  })

  it('una habitación que no existe en el hotel no se controla acá (la reporta la validación de partes)', () => {
    expect(soloOcupacion(cobroOk('106'), [mkParte(9, '500', '106')])).toEqual([])
  })

  it('la sobreocupación se avisa aunque no haya tarifa cargada para esa fecha', () => {
    const caja = mkCaja({
      aperturaAt: '2026-06-15T07:00:00.000Z',
      ingresos: [mov({ fechaHora: '2026-06-15T12:00:00.000Z', reserva: '500', habitacion: '105', tarjetas: 60_000, total: 60_000 })],
    })
    expect(soloOcupacion(caja, [mkParte(4, '500', '105')])).toHaveLength(1)
  })

  it('el mensaje de tarifa nombra el tipo real de la habitación', () => {
    const caja = mkCaja({ ingresos: [mov({ reserva: '500', habitacion: '105', tarjetas: 50_000, total: 50_000 })] })
    const flags = soloTarifa(caja, [mkParte(2, '500', '105')])
    expect(flags).toHaveLength(1)
    expect(flags[0].mensaje).toContain('(doble, 2 pax)')
  })
})

describe('getTarifaFlags · la tarifa que DionSys tenía marcada al cobrar', () => {
  // Precios por día del calendario (2 a 5 pax, por persona) del 8 al 10/12.
  const precio = (pp: number) => Object.fromEntries(
    ['2026-12-08', '2026-12-09', '2026-12-10'].map(f => [f, { porPersona: pp, single: pp * 2 }]),
  )
  // Estaba a 50.000; el 5/12 el dueño la baja a 45.000; el 9/12 la sube a 55.000.
  const versiones = versionesDeAjustes(precio(50_000), [
    { creado_en: '2026-12-05T12:00:00.000Z', valor_nuevo: precio(45_000) },
    { creado_en: '2026-12-09T12:00:00.000Z', valor_nuevo: precio(55_000) },
  ])
  // Cobro al llegar el 8/12: 3 noches (8, 9 y 10) para 2 personas.
  const cobro = (total: number) => mkCaja({
    aperturaAt: '2026-12-08T07:00:00.000Z',
    ingresos: [mov({ fechaHora: '2026-12-08T10:00:00.000Z', reserva: '500', habitacion: '101', tarjetas: total, total })],
  })

  it('la tarifa vigente al cobrar no marca nada, aunque hoy el precio sea otro', () => {
    expect(soloTarifa(cobro(270_000), [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB, versiones)).toEqual([])
  })

  it('una tarifa marcada ANTES del cambio es la excepción de una reserva cotizada antes: info, no imperfección', () => {
    const flags = soloTarifa(cobro(300_000), [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB, versiones)
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('info')
    expect(flags[0].mensaje).toContain('marcada ANTES')
    expect(flags[0].mensaje).toContain('vigente hasta el 5/12')
  })

  it('el precio que se marcó DESPUÉS del cobro no vale: no era una tarifa de DionSys todavía', () => {
    const flags = soloTarifa(cobro(330_000), [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB, versiones)
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('warn')
    expect(flags[0].mensaje).toContain('no es una tarifa de DionSys')
  })

  it('un precio que nunca estuvo marcado se marca', () => {
    const flags = soloTarifa(cobro(271_000), [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB, versiones)
    expect(flags.map(f => f.level)).toEqual(['warn'])
  })

  it('las fechas de la reserva salen del check-in del parte aunque se cobre otro día', () => {
    const parte = mkParte(2)
    parte.ocupadas[0].checkIn = '2026-12-08T03:00:00.000Z'
    const caja = mkCaja({
      aperturaAt: '2026-12-09T07:00:00.000Z',
      ingresos: [mov({ fechaHora: '2026-12-09T10:00:00.000Z', reserva: '500', habitacion: '101', tarjetas: 270_000, total: 270_000 })],
    })
    expect(soloTarifa(caja, [parte], TARIFAS_PACTADAS, TARIFARIO_WEB, versiones)).toEqual([])
    expect(soloTarifa(caja, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB, versiones)).toHaveLength(1)
  })
})

describe('getTarifaFlags: resto en efectivo después de la seña', () => {
  // Navidad 24 al 27/12, 2 personas: lista $360.000, seña 30% = $108.000.
  // Resto $252.000; con el 10% de efectivo solo sobre el resto: $226.800.
  it('el resto pagado en efectivo con el 10% sobre el resto es válido (queda como info)', () => {
    const caja = cajaDic([movDic({ reserva: '500', habitacion: '101', efectivo: 226_800, total: 226_800 })])
    const flags = getTarifaFlags(caja, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)
    expect(flags.filter(f => f.level !== 'info')).toEqual([])
    const info = flags.find(f => f.mensaje.includes('resto de la estadía'))
    expect(info?.mensaje).toMatch(/seña de \$\s?108\.000/)
  })

  it('el mismo monto cobrado con tarjeta no vale: se marca', () => {
    const caja = cajaDic([movDic({ reserva: '500', habitacion: '101', tarjetas: 226_800, total: 226_800 })])
    const flags = soloTarifa(caja, [mkParte(2)], TARIFAS_PACTADAS, TARIFARIO_WEB)
    expect(flags).toHaveLength(1)
    expect(flags[0].level).toBe('warn')
    expect(flags[0].mensaje).toContain('resto en efectivo')
  })
})
