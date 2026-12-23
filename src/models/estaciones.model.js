'use strict'
// ═══════════════════════════════════════════════════════════════════
// Estaciones de servicio: proveedores con es_estacion = 1 y su cuenta (lo que se les debe).
//
//  · Cargas: UNA fila por carga, con su estado. Suma a la deuda y, si está pagada, la misma
//    fila la cancela. Salen de Compras / Pagos (impacten o no en un camión, y también las de
//    terceros) y de Flota (las cargadas directo en el camión, sin egreso: quedan pendientes).
//  · Cargos manuales (cc_proveedores 'debito'): suman deuda.
//  · Pagos a cuenta: los demás egresos a nombre de la estación (pagos sin datos de una carga
//    y transferencias de clientes, "Destinado a tercero") y los ajustes a favor
//    (cc_proveedores 'credito'). Bajan la deuda, sin cambiar el estado de ninguna carga.
//
// La cuenta no guarda saldos: se arma siempre desde esas tablas, así que borrar una carga,
// un pago o una transferencia corrige la deuda sola, sin nada que sincronizar.
// Saldo > 0: se le debe a la estación; < 0: quedó saldo a favor.
// ═══════════════════════════════════════════════════════════════════
const { query } = require('../config/db')

// Un egreso es una carga (y no un pago a cuenta) si tiene algún dato de la carga.
// COALESCE: con datos en NULL la condición daría NULL y el egreso no entraría en ningún lado.
const ES_CARGA = `COALESCE(e.origen <> 'tercero' AND (e.id_combustible IS NOT NULL OR e.carga_tercero = 1
  OR e.litros > 0 OR e.id_chofer IS NOT NULL
  OR (e.categoria = 'combustible' AND (e.pendiente_pago = 1 OR e.id_vehiculo IS NOT NULL
      OR NULLIF(e.nro_factura, '') IS NOT NULL OR NULLIF(e.nro_remito, '') IS NOT NULL))), FALSE)`

const VEHICULO = `NULLIF(CONCAT_WS(' ', '#' || v.numero_interno, v.patente), '')`

// Todos los movimientos de la cuenta, con la misma forma (fecha, debe, haber, origen).
// id_vehiculo: solo si la carga figura en la ficha de ese camión.
const SQL_MOVIMIENTOS = `
  SELECT 'carga' AS origen, e.id, e.id_proveedor, COALESCE(c.fecha, e.fecha) AS fecha, e.created_at,
         CONCAT_WS(' · ', CASE WHEN e.carga_tercero = 1 THEN 'Tercero' ELSE ${VEHICULO} END,
           'Fact. ' || NULLIF(e.nro_factura, ''), 'Rem. ' || NULLIF(e.nro_remito, ''), NULLIF(e.descripcion, '')) AS descripcion,
         COALESCE(e.monto, 0) AS debe, CASE WHEN e.pendiente_pago = 1 THEN 0 ELSE COALESCE(e.monto, 0) END AS haber,
         c.id_vehiculo, e.metodo_pago, COALESCE(e.litros, 0) AS litros, e.carga_tercero AS tercero,
         CASE WHEN e.pendiente_pago = 1 THEN 'pendiente' ELSE 'pagada' END AS estado, e.id AS id_egreso,
         e.nro_factura, e.nro_remito
  FROM egresos e LEFT JOIN combustible c ON c.id = e.id_combustible LEFT JOIN flota_vehiculos v ON v.id = e.id_vehiculo
  WHERE e.id_proveedor IS NOT NULL AND ${ES_CARGA}
  UNION ALL
  SELECT 'carga', c.id, c.id_proveedor, c.fecha, c.created_at,
         CONCAT_WS(' · ', ${VEHICULO}, 'Fact. ' || NULLIF(c.nro_factura, ''), 'Rem. ' || NULLIF(c.nro_remito, '')),
         COALESCE(c.costo_total, 0), 0, c.id_vehiculo, NULL, COALESCE(c.litros, 0), 0, 'pendiente', NULL, c.nro_factura, c.nro_remito
  FROM combustible c LEFT JOIN flota_vehiculos v ON v.id = c.id_vehiculo
  WHERE c.id_proveedor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM egresos e WHERE e.id_combustible = c.id)
  UNION ALL
  SELECT CASE WHEN m.tipo_movimiento = 'debito' THEN 'cargo' ELSE 'ajuste' END, m.id, m.id_proveedor, m.fecha, m.created_at,
         COALESCE(NULLIF(m.descripcion, ''), CASE WHEN m.tipo_movimiento = 'debito' THEN 'Cargo manual' ELSE 'Ajuste a favor' END),
         COALESCE(m.monto_debito, 0), COALESCE(m.monto_credito, 0), NULL, NULL, 0, 0, NULL, NULL, NULL, NULL
  FROM cc_proveedores m
  UNION ALL
  SELECT CASE WHEN e.origen = 'tercero' THEN 'transferencia' ELSE 'pago' END, e.id, e.id_proveedor, e.fecha, e.created_at,
         COALESCE(NULLIF(e.descripcion, ''), 'Pago'), 0, COALESCE(e.monto, 0), NULL, e.metodo_pago, 0, 0, NULL, e.id, NULL, NULL
  FROM egresos e
  WHERE e.id_proveedor IS NOT NULL AND e.pendiente_pago = 0 AND NOT ${ES_CARGA}
`

const numeros = (r) => ({ ...r, debe: Number(r.debe), haber: Number(r.haber), litros: Number(r.litros) })

const enPeriodo = (m, desde, hasta) => {
  const dia = String(m.fecha || '').slice(0, 10)
  return !(desde && dia < desde) && !(hasta && dia > hasta)
}

// Las cifras de las tarjetas. Deuda = pendientesMonto + cargos - pagosCuenta
function estadisticas(movimientos) {
  const t = { cargas: 0, cargasMonto: 0, pagadas: 0, pagadasMonto: 0, pendientes: 0, pendientesMonto: 0,
              terceros: 0, tercerosMonto: 0, litros: 0, montoConLitros: 0, sinLitros: 0, cargos: 0, pagosCuenta: 0 }
  for (const m of movimientos) {
    if (m.origen !== 'carga') { t.cargos += m.debe; t.pagosCuenta += m.haber; continue }
    t.cargas++; t.cargasMonto += m.debe
    if (m.estado === 'pagada') { t.pagadas++; t.pagadasMonto += m.debe } else { t.pendientes++; t.pendientesMonto += m.debe }
    if (Number(m.tercero)) { t.terceros++; t.tercerosMonto += m.debe }
    if (m.litros > 0) { t.litros += m.litros; t.montoConLitros += m.debe } else t.sinLitros++
  }
  return t
}

const EstacionesModel = {
  SQL_MOVIMIENTOS,   // también lo usa scripts/vincular-estacion.js

  // Activas, para los desplegables (carga de combustible, compras, transferencia a tercero)
  async listar() {
    return (await query(`SELECT * FROM proveedores WHERE activo = 1 AND es_estacion = 1 ORDER BY nombre`)).rows
  },

  async obtener(id) {
    return (await query(`SELECT * FROM proveedores WHERE id = ? AND es_estacion = 1`, [id])).rows[0]
  },

  // Las estaciones con su deuda (siempre la actual) y sus cifras (del período, si se pide uno)
  async resumen({ incluirInactivas = false, desde, hasta } = {}) {
    const estaciones = (await query(`
      SELECT id, nombre, cuit, telefono, activo FROM proveedores
      WHERE es_estacion = 1 ${incluirInactivas ? '' : 'AND activo = 1'} ORDER BY nombre
    `)).rows
    const porEstacion = new Map(estaciones.map(e => [String(e.id), []]))
    const movimientos = (await query(`SELECT * FROM (${SQL_MOVIMIENTOS}) m WHERE m.id_proveedor = ANY(?::bigint[]) ORDER BY m.fecha`,
      [estaciones.map(e => e.id)])).rows
    movimientos.forEach(m => porEstacion.get(String(m.id_proveedor)).push(numeros(m)))
    return estaciones.map(e => {
      const movs = porEstacion.get(String(e.id))
      return { ...e, ...estadisticas(movs.filter(m => enPeriodo(m, desde, hasta))), saldo: movs.reduce((a, m) => a + m.debe - m.haber, 0), ultimo_movimiento: movs.at(-1)?.fecha || null }
    })
  },

  // Movimientos del período con el saldo corrido, más el saldo anterior al período
  async cuenta(id, { desde, hasta } = {}) {
    const todos = (await query(`
      SELECT * FROM (${SQL_MOVIMIENTOS}) m WHERE m.id_proveedor = ?
      ORDER BY m.fecha, m.created_at, m.origen, m.id
    `, [id])).rows.map(numeros)
    let saldoAnterior = 0, saldo = 0
    const movimientos = []
    for (const m of todos) {
      const dia = String(m.fecha || '').slice(0, 10)
      if (hasta && dia > hasta) continue
      saldo += m.debe - m.haber
      if (desde && dia < desde) { saldoAnterior = saldo; continue }
      movimientos.push({ ...m, saldo })
    }
    const debe = movimientos.reduce((a, m) => a + m.debe, 0)
    const haber = movimientos.reduce((a, m) => a + m.haber, 0)
    return { movimientos, saldoAnterior, debe, haber, saldo, ...estadisticas(movimientos) }
  },

  // Las cargas cuyo N° de factura o remito contiene lo buscado (sin importar guiones, puntos ni
  // espacios). Un pago a cuenta no tiene esos campos: se busca en su detalle.
  buscarComprobante(movimientos, texto) {
    const limpio = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    const buscado = limpio(texto)
    if (!buscado) return movimientos
    return movimientos.filter(m => m.origen === 'carga'
      ? [m.nro_factura, m.nro_remito].some(n => limpio(n).includes(buscado))
      : String(m.descripcion || '').toLowerCase().includes(String(texto).trim().toLowerCase()))
  },

  // Cargo manual (suma deuda) o ajuste a favor (la baja)
  async agregarMovimiento(id, { tipo, monto, descripcion, fecha, id_usuario }) {
    const m = Math.round((Number(monto) || 0) * 100) / 100
    if (!(m > 0)) throw new Error('Ingresá un monto mayor a cero.')
    if (!['cargo', 'ajuste'].includes(tipo)) throw new Error('Elegí si es un cargo o un ajuste a favor.')
    const esCargo = tipo === 'cargo'
    const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(fecha || '')) ? fecha : null
    const { rows } = await query(`
      INSERT INTO cc_proveedores (id_proveedor, tipo_movimiento, monto_debito, monto_credito, descripcion, fecha, id_usuario)
      VALUES (?, ?, ?, ?, ?, COALESCE(?, to_char(CURRENT_DATE, 'YYYY-MM-DD')), ?) RETURNING id
    `, [id, esCargo ? 'debito' : 'credito', esCargo ? m : 0, esCargo ? 0 : m, String(descripcion || '').trim().slice(0, 300), dia, id_usuario || null])
    return rows[0].id
  },

  async eliminarMovimiento(id, idMovimiento) {
    const r = await query(`DELETE FROM cc_proveedores WHERE id = ? AND id_proveedor = ? RETURNING id`, [idMovimiento, id])
    if (!r.rows.length) throw new Error('El movimiento no existe.')
  },
}

module.exports = EstacionesModel
