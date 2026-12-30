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

// Compras de combustible que no entran en la cuenta de ninguna estación: sin proveedor, o a nombre
// de uno que no está marcado como estación (también si se llama igual que una: "YPF" repetido).
const SQL_COMPRAS_SIN_CUENTA = `
  SELECT e.id, e.fecha, e.monto, e.origen, e.descripcion, e.nro_factura, e.id_proveedor, p.nombre AS proveedor, ${VEHICULO} AS vehiculo,
         ${ES_CARGA} AS es_carga, gemela.id AS id_estacion
  FROM egresos e
  LEFT JOIN proveedores p ON p.id = e.id_proveedor
  LEFT JOIN flota_vehiculos v ON v.id = e.id_vehiculo
  LEFT JOIN LATERAL (SELECT g.id FROM proveedores g WHERE g.es_estacion = 1 AND g.id <> p.id
                     AND LOWER(TRIM(g.nombre)) = LOWER(TRIM(p.nombre)) ORDER BY g.activo DESC, g.id LIMIT 1) gemela ON TRUE
  WHERE COALESCE(p.es_estacion, 0) = 0 AND (e.categoria = 'combustible' OR ${ES_CARGA} OR gemela.id IS NOT NULL)
`

// Transferencias de clientes guardadas en una operación que todavía no tiene su cobro: el pago a
// la estación recién se crea con él. El alquiler agrupado "todo junto" se cobra una sola vez.
const SQL_TRANSFERENCIAS_SIN_COBRO = `
  SELECT op.id, op.nro_op, op.nro_remito, op.tipo_op, op.estado, op.fecha_emision AS fecha, op.tercero,
         TRIM(CONCAT_WS(' ', c.nombre, c.apellido)) AS cliente
  FROM op_encabezado op
  LEFT JOIN clientes c ON c.id = op.id_cliente
  LEFT JOIN alquiler_grupos ag ON ag.id = op.id_grupo
  WHERE op.tercero IS NOT NULL AND op.estado <> 'anulado'
    AND NOT EXISTS (SELECT 1 FROM transacciones t JOIN op_encabezado o ON o.id = t.id_op_encabezado
                    WHERE t.tipo <> 'Ajuste' AND (o.id = op.id OR (ag.cobro_modo = 'alquiler' AND o.id_grupo = op.id_grupo)))
`

const RUTA_OP = { M: '/ventas/', C: '/alquileres/contenedores/', MA: '/alquileres/maquinaria/' }

const EstacionesModel = {
  SQL_MOVIMIENTOS, ES_CARGA,   // también lo usa scripts/vincular-estacion.js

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

  // Lo de combustible que NO está en la cuenta de ninguna estación, con el motivo y dónde se
  // corrige: { tipo: 'carga' | 'pago' | 'transferencia', fecha, detalle, monto, motivo, link, id_estacion }.
  // monto null: alquiler sin cobrar (el importe se conoce al cobrarlo).
  async sinImpactar({ desde, hasta } = {}) {
    const compras = (await query(SQL_COMPRAS_SIN_CUENTA)).rows.map(e => {
      const deCliente = e.origen === 'tercero'
      return {
        tipo: deCliente ? 'transferencia' : (e.es_carga ? 'carga' : 'pago'), fecha: e.fecha, monto: Number(e.monto) || 0, id_estacion: e.id_estacion,
        detalle: [e.vehiculo, e.nro_factura && 'Fact. ' + e.nro_factura, e.descripcion].filter(Boolean).join(' · '),
        motivo: !e.id_proveedor ? 'No tiene estación elegida.'
          : `Está a nombre de «${e.proveedor}», un proveedor que no está marcado como estación` + (e.id_estacion ? ' (hay otro con el mismo nombre que sí).' : '.'),
        // La transferencia de un cliente no se edita desde Compras: se corrige desde su cobro
        link: deCliente ? `/transacciones?codigo=EGR-${e.id}&preset=rango&fechaDesde=${String(e.fecha).slice(0, 10)}` : `/compras/${e.id}/editar`,
      }
    })

    const deFlota = (await query(`
      SELECT c.id_vehiculo, c.fecha, c.costo_total, c.nro_factura, ${VEHICULO} AS vehiculo
      FROM combustible c LEFT JOIN flota_vehiculos v ON v.id = c.id_vehiculo
      WHERE c.id_proveedor IS NULL AND NOT EXISTS (SELECT 1 FROM egresos e WHERE e.id_combustible = c.id)
    `)).rows.map(c => ({
      tipo: 'carga', fecha: c.fecha, monto: Number(c.costo_total) || 0, id_estacion: null,
      detalle: [c.vehiculo, c.nro_factura && 'Fact. ' + c.nro_factura].filter(Boolean).join(' · '),
      motivo: 'Se cargó en Flota sin elegir la estación.', link: `/flota/${c.id_vehiculo}?tab=combustible`,
    }))

    const estaciones = new Set((await query(`SELECT id FROM proveedores WHERE es_estacion = 1`)).rows.map(e => String(e.id)))
    const { parsear } = require('../services/tercero.service')
    const transferencias = []
    for (const op of (await query(SQL_TRANSFERENCIAS_SIN_COBRO)).rows) {
      const t = parsear(op.tercero)
      const id = t && t.id_proveedor ? String(t.id_proveedor) : null
      if (!t || !(t.categoria === 'combustible' || estaciones.has(id))) continue
      const venta = op.tipo_op === 'M'
      const total = venta ? (await require('./ventas.model').estadoDeCobro(op.id)).total : null
      transferencias.push({
        tipo: 'transferencia', fecha: op.fecha, monto: total, id_estacion: estaciones.has(id) ? id : null,
        detalle: [`OP-${String(op.nro_op).padStart(4, '0')}`, op.nro_remito && 'Remito ' + op.nro_remito, op.cliente, t.concepto].filter(Boolean).join(' · '),
        motivo: (!venta ? 'El alquiler todavía no se cobró: impacta al registrar el cobro.'
          : ['pendiente', 'despachado'].includes(op.estado) ? 'La venta está sin entregar: impacta al confirmar la entrega.'
          : 'La venta no tiene el cobro registrado.')
          + (id ? '' : ' Además no tiene estación elegida: corregilo antes, o no va a bajar la deuda.'),
        link: RUTA_OP[op.tipo_op] + op.id,
      })
    }
    return [...compras, ...deFlota, ...transferencias].filter(m => enPeriodo(m, desde, hasta))
      .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')))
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
