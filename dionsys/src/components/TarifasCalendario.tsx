import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Eraser, Pencil } from 'lucide-react'
import { expandirRango, fetchTarifarioPublicado, type TarifarioPublico } from '../lib/landing'
import {
  KEY_PROMO_ANTICIPADA, cotizarEstadia, diaSemana, estadiaMinimaDe, hoyBuenosAires, infoDia, leerPromoAnticipada,
  senaYResto, textoMinimo, validarPromoAnticipada, type PromoAnticipada,
} from '../lib/tarifaDiaria'
import {
  KEY_AJUSTES_TARIFA, KEY_ESTADIAS_MINIMAS, especialesConAjustes, leerAjustes, leerEstadiasMinimas,
  type AjustesTarifa, type EstadiaMinima,
} from '../lib/tarifasEspeciales'
import { useCloudSync } from '../lib/cloudStore'
import { KEY_PROMOS, leerPromosGuardadas, promosVigentes, validarPromos, type Promo } from '../lib/promos'
import { guardarTarifa, useEsDuenoTarifas, useEsDuenoTarifasEstado } from '../lib/permisosTarifa'
import {
  KEY_PROTECCIONES, avisosAlGuardarAjustes, avisosAlGuardarEstadias, leerProtecciones, validarProtecciones,
  type ProteccionesTarifa,
} from '../lib/proteccionesTarifa'
import { useAuth } from '../context/AuthContext'
import TarifasEditorDias from './TarifasEditorDias'
import CotizacionConAgregados from './CotizacionConAgregados'
import PropuestasConserje from './PropuestasConserje'
import { sumarDias } from '../lib/promosPantalla'
import EstadiasMinimasEditor from './EstadiasMinimasEditor'
import ProteccionesTarifaEditor from './ProteccionesTarifaEditor'
import TarifasHistorial from './TarifasHistorial'
import HistorialNoche from './HistorialNoche'
import { useAvisosAlGuardar } from './AvisosAlGuardar'

const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']

// Calendario de tarifas para el conserje: cada día muestra el precio de esa
// noche (mismas cuentas que el calculador de la landing) y marcando llegada y
// salida —tocando o arrastrando— aparece el total, el efectivo y la seña.
// Los precios salen del tarifario PUBLICADO (vista tarifario_publico), así el
// mostrador cotiza exactamente lo mismo que ve un huésped en la página, salvo
// las fechas con tarifa pactada aparte (src/lib/tarifasEspeciales.ts), que
// mandan sobre lo publicado.
//
// El DUEÑO (y nadie más: ver src/lib/permisosTarifa.ts), con "Modificar
// precios", marca noches (tocando o arrastrando) y les pone precio a mano. Esos
// ajustes se guardan en la nube y mandan sobre todo. Antes de guardar pasan por
// las protecciones (src/lib/proteccionesTarifa.ts) y cada cambio queda en el
// historial, desde donde se puede volver atrás.

const money = (n: number) => '$' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 })

// Precio compacto para la celda: 35000 → "35k", 52500 → "52,5k".
function precioCorto(n: number): string {
  const v = n / 1000
  return (Number.isInteger(v) ? String(v) : v.toLocaleString('es-AR')) + 'k'
}

function hoyIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Celdas del mes en semanas lunes→domingo (null = relleno).
function celdasDelMes(mes: string): (string | null)[] {
  const [y, m] = mes.split('-').map(Number)
  const cant = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const offset = (diaSemana(`${mes}-01`) + 6) % 7
  const celdas: (string | null)[] = Array(offset).fill(null)
  for (let d = 1; d <= cant; d++) celdas.push(`${mes}-${String(d).padStart(2, '0')}`)
  while (celdas.length % 7) celdas.push(null)
  return celdas
}

function sumarMes(mes: string, delta: number): string {
  const [y, m] = mes.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function nombreMes(mes: string): string {
  const [y, m] = mes.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

const fmtDia = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`

export default function TarifasCalendario({ onBack }: { onBack: () => void }) {
  const [tarifario, setTarifario] = useState<TarifarioPublico | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pax, setPax] = useState(2)
  const [mes, setMes] = useState(() => hoyIso().slice(0, 7))
  const [llegada, setLlegada] = useState<string | null>(null)
  const [salida, setSalida] = useState<string | null>(null)
  const [arrastrando, setArrastrando] = useState(false)
  const [hoverDia, setHoverDia] = useState<string | null>(null)
  // El último día tocado: debajo del calendario aparece el registro de sus cambios de precio.
  const [diaTocado, setDiaTocado] = useState<string | null>(null)
  const [guardados, setGuardados] = useState(0)

  const { employee } = useAuth()
  const esDueno = useEsDuenoTarifas(employee)
  const noEsDueno = useEsDuenoTarifasEstado(employee) === false
  const [protecciones, setProtecciones] = useState<ProteccionesTarifa>(leerProtecciones)
  useCloudSync<unknown>(KEY_PROTECCIONES, useCallback(v => setProtecciones(validarProtecciones(v)), []))
  const { confirmar, dialogo } = useAvisosAlGuardar()
  const [errorGuardado, setErrorGuardado] = useState<string | null>(null)
  const [ajustes, setAjustes] = useState<AjustesTarifa>(leerAjustes)
  useCloudSync<AjustesTarifa>(KEY_AJUSTES_TARIFA, useCallback(v => setAjustes(v && typeof v === 'object' ? v : {}), []))
  const especiales = useMemo(() => especialesConAjustes(ajustes), [ajustes])
  const [estadias, setEstadias] = useState<EstadiaMinima[]>(leerEstadiasMinimas)
  useCloudSync<EstadiaMinima[]>(KEY_ESTADIAS_MINIMAS, useCallback(v => setEstadias(Array.isArray(v) ? v : []), []))
  const [promoAnt, setPromoAnt] = useState<PromoAnticipada | null>(leerPromoAnticipada)
  useCloudSync<unknown>(KEY_PROMO_ANTICIPADA, useCallback(v => setPromoAnt(validarPromoAnticipada(v)), []))
  const [promosGuardadas, setPromosGuardadas] = useState<Promo[] | null>(leerPromosGuardadas)
  useCloudSync<unknown>(KEY_PROMOS, useCallback(v => setPromosGuardadas(validarPromos(v)), []))
  const promos = useMemo(() => promosVigentes(promosGuardadas, promoAnt), [promosGuardadas, promoAnt])

  // Modo edición (solo admin): noches marcadas para cambiarles el precio.
  const [editando, setEditando] = useState(false)
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set())
  const arrastreEdicion = useRef<{ desde: string; base: Set<string>; quitar: boolean } | null>(null)

  useEffect(() => {
    let activo = true
    void fetchTarifarioPublicado().then(({ tarifario: t, error: e }) => {
      if (!activo) return
      setTarifario(t)
      if (!t) setError(e ?? 'No hay tarifario publicado todavía.')
      // Si el mes actual quedó fuera de la vigencia, arrancamos en el primero vigente.
      if (t) {
        const min = t.config.vigencia.desde.slice(0, 7), max = t.config.vigencia.hasta.slice(0, 7)
        setMes(m => (m < min ? min : m > max ? max : m))
      }
    })
    return () => { activo = false }
  }, [])

  // Cierre del arrastre: donde soltó queda como salida (si es posterior a la llegada).
  useEffect(() => {
    if (!arrastrando) return
    const up = () => {
      setArrastrando(false)
      if (llegada && hoverDia && hoverDia > llegada) setSalida(hoverDia)
    }
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [arrastrando, llegada, hoverDia])

  const hoy = hoyIso()
  const celdas = useMemo(() => celdasDelMes(mes), [mes])

  const vigencia = tarifario?.config.vigencia
  const mesMin = vigencia?.desde.slice(0, 7) ?? mes
  const mesMax = vigencia?.hasta.slice(0, 7) ?? mes

  // Mientras arrastra, el día bajo el dedo hace de salida tentativa.
  const fin = salida ?? (arrastrando && llegada && hoverDia && hoverDia > llegada ? hoverDia : null)
  const cotizacion = tarifario && llegada && fin
    ? cotizarEstadia(llegada, fin, pax, tarifario, especiales, estadias, { promos, hoy: hoyBuenosAires() })
    : null
  const cortaParaMinimo = !!cotizacion && cotizacion.noches < cotizacion.minNoches
  const restoEfectivo = cotizacion && !cotizacion.promo ? senaYResto(cotizacion) : null

  function diaDeEvento(e: React.PointerEvent): string | null {
    const el = (e.target as Element).closest?.('[data-fecha]')
    return el?.getAttribute('data-fecha') ?? null
  }

  // En edición, tocar marca/desmarca y arrastrar marca (o desmarca) el tramo.
  function marcarTramo(hasta: string) {
    const a = arrastreEdicion.current
    if (!a) return
    const [d, h] = a.desde <= hasta ? [a.desde, hasta] : [hasta, a.desde]
    const nuevo = new Set(a.base)
    for (const f of expandirRango(d, h)) {
      if (a.quitar) nuevo.delete(f)
      else nuevo.add(f)
    }
    setMarcadas(nuevo)
  }

  function alPresionar(e: React.PointerEvent) {
    const f = diaDeEvento(e)
    if (!f || !tarifario) return
    setDiaTocado(f)
    if (editando) {
      arrastreEdicion.current = { desde: f, base: new Set(marcadas), quitar: marcadas.has(f) }
      marcarTramo(f)
      setArrastrando(true)
      return
    }
    if (infoDia(f, pax, tarifario, especiales).precio === null) return
    if (llegada && !salida && f > llegada) {
      setSalida(f)   // segundo toque: la salida
    } else {
      setLlegada(f)  // primer toque (o volver a empezar)
      setSalida(null)
    }
    setArrastrando(true)
    setHoverDia(f)
  }

  function alMover(e: React.PointerEvent) {
    if (!arrastrando) return
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-fecha]')
    const f = el?.getAttribute('data-fecha')
    if (editando) {
      if (f) marcarTramo(f)
      return
    }
    if (f && tarifario && infoDia(f, pax, tarifario, especiales).precio !== null) setHoverDia(f)
  }

  async function guardarAjustes(nuevos: AjustesTarifa) {
    if (!tarifario) return
    const avisos = avisosAlGuardarAjustes(ajustes, nuevos, { tarifario, estadias, promos, config: protecciones })
    if (!(await confirmar(avisos))) return
    const r = await guardarTarifa(employee, KEY_AJUSTES_TARIFA, nuevos, { motivo: avisos.length ? 'Guardado con avisos' : undefined })
    setErrorGuardado(r.error)
    if (r.error) return
    setAjustes(nuevos)
    setMarcadas(new Set())
    setGuardados(n => n + 1)
  }

  async function guardarEstadias(nuevas: EstadiaMinima[]): Promise<boolean> {
    if (!tarifario) return false
    if (!(await confirmar(avisosAlGuardarEstadias(nuevas, tarifario, especiales)))) return false
    const r = await guardarTarifa(employee, KEY_ESTADIAS_MINIMAS, nuevas)
    setErrorGuardado(r.error)
    if (r.error) return false
    setEstadias(nuevas)
    return true
  }

  function alternarEdicion() {
    setEditando(v => !v)
    setMarcadas(new Set())
    limpiar()
  }

  function marcarDelMes(soloFinde: boolean) {
    const dias = celdas.filter((f): f is string => !!f && (!soloFinde || diaSemana(f) >= 5))
    setMarcadas(new Set(dias))
  }

  function limpiar() {
    setLlegada(null)
    setSalida(null)
    setHoverDia(null)
    setDiaTocado(null)
  }

  return (
    <div>
      <button onClick={onBack} className="flex items-center gap-2 text-navy-600 hover:text-navy-800 mb-4 text-sm font-medium">
        <ChevronLeft size={18} /> Pedidos Recepcion
      </button>
      <div className="flex items-center justify-between gap-2 mb-1">
        <h2 className="text-xl font-bold text-navy-800">Tarifas</h2>
        {esDueno && tarifario && (
          <button
            onClick={alternarEdicion}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
              editando ? 'bg-navy-800 text-cream' : 'bg-white border border-navy-200 text-navy-600 hover:bg-navy-50'
            }`}
          >
            {editando ? <><Check size={15} /> Listo</> : <><Pencil size={15} /> Modificar precios</>}
          </button>
        )}
      </div>
      <p className="text-sm text-navy-500 mb-4">
        {editando
          ? 'Tocá las noches que querés cambiar (o arrastrá para marcar varias seguidas) y cargá el precio o el mínimo de noches abajo del calendario.'
          : 'El precio de cada noche, igual que en la página de reservas. Tocá la llegada y la salida (o arrastrá) para cotizar.'}
      </p>

      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 mb-4">{error}</div>}
      {editando && errorGuardado && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 mb-4">No se guardó: {errorGuardado}</div>
      )}
      {!tarifario && !error && <p className="text-sm text-navy-400 py-8 text-center">Cargando tarifario…</p>}

      {tarifario && (
        <>
          {/* Personas */}
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <span className="text-xs font-medium text-navy-500">Personas:</span>
            <div className="flex gap-1.5">
              {[1, 2, 3, 4, 5].map(n => (
                <button
                  key={n}
                  onClick={() => setPax(n)}
                  className={`w-9 h-9 rounded-lg text-sm font-bold transition-colors ${
                    n === pax ? 'bg-navy-800 text-cream' : 'bg-white border border-navy-200 text-navy-600 hover:bg-navy-50'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
            <span className="text-xs text-navy-400">
              {pax === 1 ? 'Single: precio por habitación por noche.' : 'Precio por persona por noche.'}
            </span>
          </div>

          {editando && (
            <div className="flex flex-wrap gap-2 mb-3">
              <button onClick={() => marcarDelMes(false)} className="px-3 py-1.5 rounded-lg bg-white border border-navy-200 text-xs font-medium text-navy-600 hover:bg-navy-50">
                Marcar todo el mes
              </button>
              <button onClick={() => marcarDelMes(true)} className="px-3 py-1.5 rounded-lg bg-white border border-navy-200 text-xs font-medium text-navy-600 hover:bg-navy-50">
                Marcar vie y sáb del mes
              </button>
              {marcadas.size > 0 && (
                <button onClick={() => setMarcadas(new Set())} className="flex items-center gap-1 px-3 py-1.5 text-xs text-navy-400 hover:text-navy-600">
                  <Eraser size={13} /> Desmarcar
                </button>
              )}
            </div>
          )}
          {/* Navegación de mes */}
          <div className="flex items-center justify-between mb-2">
            <button
              onClick={() => setMes(sumarMes(mes, -1))}
              disabled={mes <= mesMin}
              className="p-2 rounded-lg border border-navy-200 text-navy-600 hover:bg-navy-50 disabled:opacity-30"
            >
              <ChevronLeft size={18} />
            </button>
            <p className="font-bold text-navy-800 capitalize">{nombreMes(mes)}</p>
            <button
              onClick={() => setMes(sumarMes(mes, 1))}
              disabled={mes >= mesMax}
              className="p-2 rounded-lg border border-navy-200 text-navy-600 hover:bg-navy-50 disabled:opacity-30"
            >
              <ChevronRight size={18} />
            </button>
          </div>

          {/* Calendario */}
          <div
            className="bg-white rounded-xl border border-navy-100 p-2 select-none"
            style={{ touchAction: 'none' }}
            onPointerDown={alPresionar}
            onPointerMove={alMover}
          >
            <div className="grid grid-cols-7 text-center text-xs sm:text-sm font-medium text-navy-400 mb-1">
              {['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map(d => <div key={d} className="py-1">{d}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {celdas.map((fecha, i) => {
                if (!fecha) return <div key={i} />
                const info = infoDia(fecha, pax, tarifario, especiales)
                const sinPrecio = info.precio === null
                const enNoches = llegada && fecha >= llegada && (fin ? fecha < fin : fecha === llegada)
                const esSalida = fin === fecha
                const marcada = editando && marcadas.has(fecha)
                const minEspecial = estadiaMinimaDe(fecha, estadias)
                let cls = 'bg-white border-navy-100 text-navy-700'
                if (marcada) cls = 'bg-gold-400 border-gold-500 text-navy-900'
                else if (sinPrecio) cls = 'bg-navy-50/50 border-transparent text-navy-300'
                else if (enNoches) cls = 'bg-navy-800 border-navy-800 text-cream'
                else if (esSalida) cls = 'bg-navy-100 border-navy-300 text-navy-700'
                else if (info.bloqueada) cls = 'bg-red-50 border-red-200 text-red-400'
                else if (info.especial || info.findeLargo) cls = 'bg-gold-50 border-gold-300 text-navy-800'
                else if (info.caro) cls = 'bg-navy-50 border-navy-100 text-navy-700'
                return (
                  <div
                    key={fecha}
                    data-fecha={fecha}
                    className={`relative rounded-lg border px-0.5 py-2 sm:py-3.5 text-center transition-colors ${cls} ${sinPrecio && !editando ? '' : 'cursor-pointer'} ${fecha === hoy ? 'ring-2 ring-gold-400' : ''}`}
                  >
                    {/* Precio o mínimo cargado a mano por el admin: solo se marca en edición. */}
                    {editando && ajustes[fecha] && (
                      <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-navy-700" />
                    )}
                    {minEspecial && (
                      <span
                        className="absolute top-0.5 left-0.5 px-1 rounded text-[9px] sm:text-[10px] font-bold leading-tight bg-amber-100 text-amber-800 no-underline"
                        title={`Mínimo ${minEspecial.minNoches} noches por ${minEspecial.nombre}`}
                      >
                        {minEspecial.minNoches}+
                      </span>
                    )}
                    <p className={`text-sm sm:text-base font-bold leading-none ${info.bloqueada && !enNoches ? 'line-through' : ''}`}>
                      {Number(fecha.slice(8, 10))}
                    </p>
                    {/* En el celu entra la forma corta (50k); en escritorio, el precio completo. */}
                    <p className="text-[11px] leading-tight mt-1 font-medium sm:hidden">
                      {sinPrecio ? '—' : precioCorto(info.precio!)}
                    </p>
                    <p className="hidden sm:block text-sm leading-tight mt-1.5 font-medium">
                      {sinPrecio ? '—' : money(info.precio!)}
                    </p>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Debajo del calendario: si apareciera arriba, empujaría los días
              justo cuando se toca o se arrastra. */}
          {editando && (
            <TarifasEditorDias
              fechas={[...marcadas].sort()}
              tarifario={tarifario}
              especiales={especiales}
              ajustes={ajustes}
              onGuardar={n => void guardarAjustes(n)}
              onCerrar={() => setMarcadas(new Set())}
            />
          )}

          {/* Cotización */}
          {!editando && llegada && (
            <div className="mt-3 p-4 bg-white rounded-xl border border-navy-100">
              {!cotizacion ? (
                <p className="text-sm text-navy-500">
                  Llegada el <b>{fmtDia(llegada)}</b> — ahora tocá el día de salida.
                </p>
              ) : (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-navy-600">
                      Del <b>{fmtDia(llegada)}</b> al <b>{fmtDia(fin!)}</b> · {cotizacion.noches} {cotizacion.noches === 1 ? 'noche' : 'noches'} · {pax} {pax === 1 ? 'persona' : 'personas'}
                    </p>
                    <button onClick={limpiar} className="flex items-center gap-1 text-xs text-navy-400 hover:text-navy-600">
                      <Eraser size={13} /> Limpiar
                    </button>
                  </div>
                  {cortaParaMinimo && (
                    <p className="mt-2 text-sm font-medium text-amber-800 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
                      {textoMinimo({ minNoches: cotizacion.minNoches, regla: cotizacion.reglaMin })} No se puede tomar con {cotizacion.noches} {cotizacion.noches === 1 ? 'noche' : 'noches'}.
                    </p>
                  )}
                  <div className={`flex flex-wrap items-baseline gap-x-6 gap-y-1 mt-2 ${cortaParaMinimo ? 'opacity-40 line-through' : ''}`}>
                    <p className="text-2xl font-bold text-navy-800">{money(cotizacion.total)}</p>
                    {/* Descuento que vale con cualquier medio de pago: va antes
                        que el de efectivo para no hacerle creer al huésped que
                        tiene que pagar en efectivo para conseguirlo. */}
                    {cotizacion.conDescuento < cotizacion.total && (
                      <p className="text-sm text-emerald-700 font-medium">
                        {money(cotizacion.conDescuento)} con descuento (
                        {Math.round(cotizacion.descGeneral * 100)}% con cualquier medio de pago)
                      </p>
                    )}
                    {/* Sin promo y con seña: el efectivo vale solo sobre el resto (igual que el mensaje). */}
                    {restoEfectivo && (
                      <p className="text-sm text-emerald-700 font-medium">
                        Resto {money(restoEfectivo.resto)} → {money(restoEfectivo.restoEfectivo)} en efectivo
                        ({Math.round(restoEfectivo.descuento * 100)}% off sobre el resto)
                      </p>
                    )}
                    {!restoEfectivo && cotizacion.efectivo < cotizacion.conDescuento && (
                      <p className="text-sm text-emerald-700 font-medium">
                        {money(cotizacion.efectivo)} en efectivo
                        {cotizacion.n20 > 0 && cotizacion.n10 === 0 ? ' (20% off)' : cotizacion.n10 > 0 && cotizacion.n20 === 0 ? ' (10% off)' : ''}
                      </p>
                    )}
                    {/* Promo de temporada: no se suma al efectivo; la seña sale de su total, igual que en el mensaje. */}
                    {cotizacion.promo && (
                      <p className="text-sm text-emerald-700 font-medium">
                        🎁 {money(cotizacion.promo.total)} con la promo (transferencia o efectivo)
                      </p>
                    )}
                    {cotizacion.sena > 0 && (
                      <p className="text-sm text-navy-500">
                        Seña {Math.round(cotizacion.sena * 100)}%: <b>{money(Math.round((cotizacion.promo?.total ?? cotizacion.total) * cotizacion.sena))}</b>
                      </p>
                    )}
                  </div>
                  <div className="mt-2 space-y-1">
                    {cotizacion.bloqueadas.length > 0 && (
                      <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1 inline-block">
                        Sin disponibilidad el {cotizacion.bloqueadas.map(fmtDia).join(', ')}.
                      </p>
                    )}
                    {cotizacion.findes.length > 0 && (
                      <p className="text-xs text-gold-700 bg-gold-50 border border-gold-200 rounded px-2 py-1 inline-block">
                        Incluye finde largo de {cotizacion.findes.join(' y ')} (tarifa especial ya aplicada).
                      </p>
                    )}
                    {cotizacion.especiales.length > 0 && (
                      <p className="text-xs text-gold-700 bg-gold-50 border border-gold-200 rounded px-2 py-1 inline-block">
                        Incluye {cotizacion.especiales.join(' y ')}: tarifa pactada, precio fijo por noche.
                      </p>
                    )}
                  </div>

                  {/* Detalle noche por noche: para explicar en el mostrador por qué
                      una noche sale más cara que otra (vie/sáb o finde largo). */}
                  <div className="mt-3 border-t border-navy-100 pt-3">
                    <p className="text-xs font-medium text-navy-500 mb-1.5">Detalle por noche</p>
                    <div className="max-h-64 overflow-y-auto pr-1 space-y-1">
                      {(() => {
                        const noches = expandirRango(llegada, fin!).slice(0, -1).map(f => ({ f, info: infoDia(f, pax, tarifario, especiales) }))
                        const precios = noches.map(n => n.info.precio).filter((p): p is number => p !== null)
                        const masBarata = precios.length ? Math.min(...precios) : 0
                        return noches.map(({ f, info }) => {
                          const masCara = info.precio !== null && info.precio > masBarata
                          return (
                            <div
                              key={f}
                              className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm ${
                                masCara ? 'bg-amber-50 border border-amber-200' : 'bg-navy-50/60'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="font-medium text-navy-700 whitespace-nowrap">
                                  {DIAS_CORTOS[diaSemana(f)]} {fmtDia(f)}
                                </span>
                                {(info.especial || info.findeLargo) && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gold-100 text-gold-700 whitespace-nowrap">{info.especial ?? info.findeLargo}</span>
                                )}
                                {!info.especial && !info.findeLargo && info.caro && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-navy-100 text-navy-500 whitespace-nowrap">vie/sáb</span>
                                )}
                                {info.bloqueada && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-red-100 text-red-600 whitespace-nowrap">sin disponibilidad</span>
                                )}
                              </div>
                              <div className="text-right whitespace-nowrap">
                                {info.precio === null ? (
                                  <span className="text-navy-300">—</span>
                                ) : (
                                  <>
                                    <span className={`font-bold ${masCara ? 'text-amber-800' : 'text-navy-800'}`}>
                                      {pax === 1 ? money(info.precio) : `${money(info.precio)} × ${pax} = ${money(info.precio * pax)}`}
                                    </span>
                                    {info.descGeneral > 0 ? (
                                      <span className="text-[10px] text-emerald-700 ml-1.5">-{Math.round(info.descGeneral * 100)}% (todo medio)</span>
                                    ) : info.descEfectivo > 0 ? (
                                      <span className="text-[10px] text-emerald-700 ml-1.5">ef. -{Math.round(info.descEfectivo * 100)}%</span>
                                    ) : (
                                      <span className="text-[10px] text-navy-400 ml-1.5">sin descuento</span>
                                    )}
                                  </>
                                )}
                              </div>
                            </div>
                          )
                        })
                      })()}
                    </div>
                  </div>

                  {/* Sin mensaje si la estadía no se puede vender: falta precio,
                      sin disponibilidad o no llega al mínimo de noches. */}
                  {salida && !cotizacion.incompleta && cotizacion.bloqueadas.length === 0 && cotizacion.noches >= cotizacion.minNoches && (
                    <CotizacionConAgregados
                      llegada={llegada} salida={salida} pax={pax} cotizacion={cotizacion}
                      tarifario={tarifario} especiales={especiales} promos={promos} hoy={hoyBuenosAires()}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {diaTocado && <HistorialNoche fecha={diaTocado} vuelta={guardados} />}

          {/* Referencias */}
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-[11px] text-navy-500">
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-navy-50 border border-navy-200 inline-block" /> Vie/Sáb</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-gold-50 border border-gold-300 inline-block" /> Tarifa especial / finde largo (ya aplicada)</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded bg-red-50 border border-red-200 inline-block" /> Sin disponibilidad</span>
            <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded ring-2 ring-gold-400 inline-block" /> Hoy</span>
            {estadias.some(e => e.activo) && (
              <span className="flex items-center gap-1.5"><span className="px-1 rounded text-[9px] font-bold bg-amber-100 text-amber-800">3+</span> Estadía mínima especial</span>
            )}
            {editando && (
              <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-navy-700 inline-block" /> Cambiado a mano (precio o mínimo)</span>
            )}
          </div>
          <p className="text-[11px] text-navy-400 mt-1">
            Precios de lista por noche{pax === 1 ? ' (habitación single completa)' : ' por persona'}. Los descuentos aparecen al cotizar.
          </p>

          {editando && <EstadiasMinimasEditor guardadas={estadias} onGuardar={guardarEstadias} />}
          {editando && <ProteccionesTarifaEditor employee={employee} guardadas={protecciones} />}
          {editando && <TarifasHistorial employee={employee} />}
          {noEsDueno && (
            <PropuestasConserje
              employee={employee} hoy={hoyBuenosAires()}
              desdeSugerido={llegada} hastaSugerido={llegada && salida ? sumarDias(salida, -1) : llegada}
            />
          )}
        </>
      )}
      {dialogo}
    </div>
  )
}
