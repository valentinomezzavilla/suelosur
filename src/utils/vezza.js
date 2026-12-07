'use strict'
const { fmtFecha } = require('./fecha')
// "Acceder a VEZZA": reglas puras (sin base ni red) de los comprobantes de pago que VEZZA le emite al negocio
// y formatos para mostrarlos. El guardado vive en src/models/vezzaComprobantes.model.js.

// Todos los comprobantes de VEZZA llevan el punto de venta 0001. Un número con otra forma no se guarda.
const NUMERO_COMPROBANTE = /^0001-\d{8}$/
const LEYENDA_COMPROBANTE = 'Comprobante no válido como factura'

const texto = (v) => (typeof v === 'string' && v !== '' ? v : null)

/**
 * Valida un comprobante que llegó de VEZZA (`GET /api/sistema-comprobantes`). Devuelve null si no tiene el número
 * esperado o le falta su contenido: se descarta ese solo, el resto de la página se sigue guardando.
 */
function leerComprobante(crudo) {
  if (!crudo || typeof crudo !== 'object' || Array.isArray(crudo)) return null
  if (typeof crudo.numero !== 'string' || !NUMERO_COMPROBANTE.test(crudo.numero)) return null
  if (!crudo.datos || typeof crudo.datos !== 'object' || Array.isArray(crudo.datos)) return null
  return {
    numero: crudo.numero,
    emitido_en: String(crudo.emitido_en ?? ''),
    anulado: Boolean(crudo.anulado),
    anulado_en: texto(crudo.anulado_en),
    motivo_anulacion: texto(crudo.motivo_anulacion),
    actualizado_en: String(crudo.actualizado_en ?? ''),
    datos: crudo.datos,
  }
}

// Un dato de la foto del contenido: solo texto o número; cualquier otra cosa (objeto, lista) se ignora.
const dato = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const objeto = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})

/** Una línea de la lista de comprobantes. `fila` es una fila de vezza_comprobantes. */
function resumirComprobante(fila) {
  const d = objeto(fila.datos)
  return {
    numero: fila.numero,
    fecha: dato(d.fecha) || null,
    concepto: dato(d.concepto),
    monto: dato(d.monto),
    moneda: dato(d.moneda) || 'ARS',
    anulado: Boolean(fila.anulado),
    motivo_anulacion: fila.motivo_anulacion ?? null,
  }
}

/** El comprobante completo, para mostrarlo e imprimirlo. */
function detallarComprobante(fila) {
  const d = objeto(fila.datos)
  const emisor = objeto(d.emisor)
  const periodo = objeto(d.periodo)
  return {
    ...resumirComprobante(fila),
    anulado_en: fila.anulado_en ?? null,
    cliente: dato(objeto(d.cliente).nombre) || null,
    medio: dato(d.medio) || null,
    periodo: dato(periodo.desde) && dato(periodo.hasta) ? { desde: dato(periodo.desde), hasta: dato(periodo.hasta) } : null,
    emisor: { nombre: dato(emisor.nombre) || 'VEZZA', cuit: dato(emisor.cuit) || null, contacto: dato(emisor.contacto) || null },
    leyenda: dato(d.leyenda) || LEYENDA_COMPROBANTE,
  }
}

/** "25000.00" + "ARS" → "$ 25.000". */
function montoVezza(monto, moneda = 'ARS') {
  const n = Number(monto)
  if (monto === '' || monto === null || monto === undefined || !Number.isFinite(n)) return '—'
  try {
    return n.toLocaleString('es-AR', { style: 'currency', currency: moneda, maximumFractionDigits: 0 })
  } catch (_) {
    return `${n.toLocaleString('es-AR')} ${moneda}`
  }
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** "2026-12-05" → "5 de diciembre de 2026" (como en el comprobante de VEZZA). Vacío si no es un día válido. */
function diaLargoVezza(dia) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof dia === 'string' ? dia : '')
  const mes = m ? MESES[Number(m[2]) - 1] : undefined
  return m && mes ? `${Number(m[3])} de ${mes} de ${m[1]}` : ''
}

// Se avisa en el inicio cuando faltan este número de días o menos (y también si ya venció).
const DIAS_DE_AVISO = 3

const tituloDeAlerta = (dias) => (dias < 0 ? 'Tu pago a VEZZA está vencido' : dias === 0 ? 'Tu pago a VEZZA vence hoy' : `Tu pago a VEZZA vence en ${dias} ${dias === 1 ? 'día' : 'días'}`)

/**
 * El plan que hay que pagar primero, si alguno vence en `umbral` días o menos. Solo cuentan los planes activos que se pagan a mano:
 * el que tiene débito automático activo lo cobra VEZZA solo. Si hay varios, el más urgente. Devuelve null si no hay nada que avisar.
 */
function alertaDePago(cuenta, umbral = DIAS_DE_AVISO) {
  const planes = Array.isArray(cuenta && cuenta.suscripciones) ? cuenta.suscripciones : []
  const urgentes = planes
    .filter((s) => s && s.estado === 'activa' && !s.debito_activo && typeof s.cobro_dias === 'number' && Number.isFinite(s.cobro_dias) && s.cobro_dias <= umbral)
    .sort((a, b) => a.cobro_dias - b.cobro_dias)
  const s = urgentes[0]
  if (!s) return null
  return {
    titulo: tituloDeAlerta(s.cobro_dias),
    plan: s.plan,
    dias: s.cobro_dias,
    vencimiento: s.pago_hasta || null,
    monto: s.monto,
    moneda: s.moneda,
    // Si hay portal al que ir a pagar (el mismo criterio que el botón de la pantalla de cuenta).
    puedePagar: /^https?:\/\//.test(cuenta.portal_url || ''),
  }
}

/** "faltan 3 días" / "vence hoy" / "venció hace 2 días". */
function diasVezza(dias) {
  if (dias === null || dias === undefined) return ''
  if (dias === 0) return 'vence hoy'
  const n = Math.abs(dias)
  const unidad = n === 1 ? 'día' : 'días'
  return dias < 0 ? `venció hace ${n} ${unidad}` : `faltan ${n} ${unidad}`
}

/** Cómo se escriben el monto, el día y los días del aviso de vencimiento (inicio del dueño y ventana de pago vencido). */
const formatoVezza = { monto: montoVezza, dia: (d) => fmtFecha(d) || '—', dias: diasVezza }

module.exports = { formatoVezza, NUMERO_COMPROBANTE, LEYENDA_COMPROBANTE, DIAS_DE_AVISO, leerComprobante, resumirComprobante, detallarComprobante, montoVezza, diaLargoVezza, diasVezza, alertaDePago }
