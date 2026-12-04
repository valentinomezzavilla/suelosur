'use strict'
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

/** "faltan 3 días" / "vence hoy" / "venció hace 2 días". */
function diasVezza(dias) {
  if (dias === null || dias === undefined) return ''
  if (dias === 0) return 'vence hoy'
  const n = Math.abs(dias)
  const unidad = n === 1 ? 'día' : 'días'
  return dias < 0 ? `venció hace ${n} ${unidad}` : `faltan ${n} ${unidad}`
}

module.exports = { NUMERO_COMPROBANTE, LEYENDA_COMPROBANTE, leerComprobante, resumirComprobante, detallarComprobante, montoVezza, diaLargoVezza, diasVezza }
