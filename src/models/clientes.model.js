'use strict'
const crypto = require('crypto')
const { query, transaction } = require('../config/db')
const { agruparObras, clavesObra, unirObras, movimientoDeObra } = require('../utils/obras')
const { idsMaterial } = require('../utils/liquidaciones')
const { hoyISO } = require('../utils/fecha')
const { fechaDeOperacion } = require('../utils/fechaOperacion')
const { imputar, porOperacion } = require('../utils/imputacion')

const redondear = (n) => Math.round((Number(n) || 0) * 100) / 100
const pesos = (n) => '$' + redondear(n).toLocaleString('es-AR')
// Métodos de pago que no se cobran en el momento sino contra la cuenta del cliente
const TIPO_CARGO_POR_METODO = { cuenta_corriente: 'deuda', saldo_a_favor: 'uso_saldo_favor' }
const MSG_PAGO_CON_CHEQUE = 'Este pago es de un cheque: anulalo desde Cheques (deshabilitando el cheque).'

// Operación a cuenta corriente, no anulada, que todavía no tiene su cargo (op = op_encabezado).
// En un alquiler agrupado con cobro "por alquiler" el cargo es UNO para todo el grupo
// (anclado a su OP principal): un cargo de cualquier OP del grupo cuenta para todas.
const SQL_OP_SIN_CARGO = `op.metodo_pago = 'cuenta_corriente' AND op.estado <> 'anulado'
  AND NOT EXISTS (SELECT 1 FROM movimientos_cuenta m WHERE m.tipo = 'deuda' AND (
    m.id_op_encabezado = op.id
    OR m.id_op_encabezado IN (
      SELECT g.id FROM op_encabezado g
      JOIN alquiler_grupos ag ON ag.id = g.id_grupo AND ag.cobro_modo = 'alquiler'
      WHERE g.id_grupo = op.id_grupo)))`
const SQL_PENDIENTES_CC = `SELECT COUNT(*) FROM op_encabezado op WHERE op.id_cliente = c.id AND ${SQL_OP_SIN_CARGO}`

const ClientesModel = {
  TIPO_CARGO_POR_METODO,

  async listar() {
    return (await query(`SELECT * FROM clientes WHERE activo = 1 ORDER BY numero ASC NULLS LAST, apellido, nombre`)).rows
  },

  async obtener(id) {
    return (await query(`SELECT * FROM clientes WHERE id = ?`, [id])).rows[0]
  },

  // Autocomplete: un único término busca en numero/dni/nombre/apellido/razón social.
  // Prioriza coincidencias exactas (N°, DNI, nombre/apellido) y luego orden alfabético.
  async buscarLive(q, limit = 8) {
    const s = String(q || '').trim()
    if (!s) return []
    // Quitar acentos del término para hacer la búsqueda accent-insensitive
    const sinAcentos = (str) => String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    const termPlain = sinAcentos(s)
    const term = `%${termPlain}%`
    const exact = termPlain.toLowerCase()

    // translate() reemplaza acentos en el campo para que matchee con el término sin acentos.
    // No depende de la extensión unaccent (que puede no estar disponible en planes free).
    const SIN_ACENTOS = `translate(COALESCE({col}, ''), 'áéíóúÁÉÍÓÚñÑüÜ', 'aeiouAEIOUnNuU')`
    const sa = (col) => SIN_ACENTOS.replace('{col}', col)

    return (await query(`
      SELECT * FROM clientes
      WHERE activo = 1 AND (
        ${sa('nombre')}   ILIKE ?
        OR ${sa('apellido')} ILIKE ?
        OR ${sa("nombre || ' ' || apellido")} ILIKE ?
        OR COALESCE(dni, '') ILIKE ?
        OR CAST(COALESCE(numero, 0) AS TEXT) ILIKE ?
      )
      ORDER BY
        CASE WHEN CAST(COALESCE(numero, 0) AS TEXT) = ?
                  OR lower(COALESCE(dni, '')) = ?
                  OR lower(${sa('nombre')}) = ?
                  OR lower(${sa('apellido')}) = ?
                  OR lower(${sa("nombre || ' ' || apellido")}) = ? THEN 0 ELSE 1 END,
        apellido, nombre
      LIMIT ?
    `, [term, term, term, term, term, exact, exact, exact, exact, exact, limit])).rows
  },

  // Búsqueda estricta: si vienen varios criterios, TODOS deben corresponder al mismo cliente (AND).
  async buscar({ id, dni, nombre, numero } = {}) {
    const wheres = []
    const params = []

    const sId = id != null ? String(id).trim() : ''
    const numId = (numero != null && numero !== '') ? numero
                : (sId && /^\d+$/.test(sId)) ? sId : null
    const uuid = (sId && !/^\d+$/.test(sId)) ? sId : null

    if (numId != null) { wheres.push('numero = ?'); params.push(Number(numId)) }
    if (uuid)          { wheres.push('id = ?');     params.push(uuid) }
    if (dni)           { wheres.push('dni = ?');    params.push(String(dni).trim()) }
    if (nombre)        { wheres.push('(nombre ILIKE ? OR apellido ILIKE ?)'); params.push(`%${nombre}%`, `%${nombre}%`) }

    if (!wheres.length) {
      return (await query(`SELECT * FROM clientes WHERE activo = 1 ORDER BY apellido, nombre`)).rows
    }
    return (await query(`SELECT * FROM clientes WHERE ${wheres.join(' AND ')} ORDER BY apellido, nombre`, params)).rows
  },

  async proximoNumero() {
    const r = (await query(`SELECT COALESCE(MAX(numero), 0) AS m FROM clientes`)).rows[0]
    return (r.m || 0) + 1
  },

  async crear({ nombre, apellido, domicilio_ppal, zona, tel_whatsapp, telefono, email, dni, tipo_cliente, cuenta_corriente, cuit, razon_social, condicion_iva }) {
    const numero = await this.proximoNumero()
    const { rows } = await query(`
      INSERT INTO clientes (numero, nombre, apellido, domicilio_ppal, zona, tel_whatsapp, telefono, email, dni, tipo_cliente, cuenta_corriente, cuit, razon_social, condicion_iva)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id
    `, [numero, nombre, apellido || '', domicilio_ppal || null, zona || null,
        tel_whatsapp || null, telefono || null, email || null, dni || null,
        tipo_cliente || null, cuenta_corriente ? 1 : 0,
        cuit || null, razon_social || null, condicion_iva || null])
    return rows[0].id
  },

  async actualizar(id, datos) {
    const fields = []
    const values = []
    const map = { nombre:1, apellido:1, domicilio_ppal:1, zona:1, tel_whatsapp:1, telefono:1, email:1, dni:1, tipo_cliente:1, cuit:1, razon_social:1, condicion_iva:1 }
    for (const [k, v] of Object.entries(datos)) {
      if (map[k]) { fields.push(`${k} = ?`); values.push(v ?? null) }
    }
    if (datos.cuenta_corriente !== undefined) {
      fields.push('cuenta_corriente = ?')
      values.push(datos.cuenta_corriente === true || datos.cuenta_corriente === 'true' ? 1 : 0)
    }
    if (!fields.length) return
    values.push(id)
    await query(`UPDATE clientes SET ${fields.join(', ')} WHERE id = ?`, values)
  },

  async toggleActivo(id) {
    await query(`UPDATE clientes SET activo = 1 - activo WHERE id = ?`, [id])
  },

  // ¿Se puede dar de baja? Revisa operaciones activas, alquileres vigentes y saldo CC.
  async puedeEliminar(id) {
    const cli = await this.obtener(id)
    if (!cli) return { ok: false, motivo: 'Cliente no encontrado.' }
    if (Math.abs(cli.saldo || 0) > 0.009) {
      return { ok: false, motivo: `Tiene saldo pendiente en cuenta corriente (${cli.saldo < 0 ? 'debe' : 'a favor'} $${Math.abs(cli.saldo).toLocaleString('es-AR')}).` }
    }
    const opsActivas = (await query(`
      SELECT COUNT(*) AS n FROM op_encabezado
      WHERE id_cliente = ? AND (estado IN ('pendiente','despachado')
            OR (tipo_op IN ('C','MA') AND estado = 'entregado'))
    `, [id])).rows[0]?.n || 0
    if (opsActivas > 0) {
      return { ok: false, motivo: `Tiene ${opsActivas} operación(es) activa(s) o alquiler(es) vigente(s).` }
    }
    return { ok: true }
  },

  async eliminar(id) {
    // Baja lógica: conserva historial transaccional
    await query(`UPDATE clientes SET activo = 0 WHERE id = ?`, [id])
  },

  // Una operación a cuenta corriente necesita un cliente real con la cuenta habilitada
  // (la UI solo ofrece la opción en ese caso, pero el servidor no puede confiar en eso).
  // Devuelve null si está todo bien, o el mensaje de error.
  async errorCuentaCorriente(clienteId) {
    if (!clienteId) return 'Para vender a cuenta corriente hay que elegir un cliente (no puede ser "particular").'
    const c = (await query(`SELECT nombre, apellido, cuenta_corriente, activo FROM clientes WHERE id = ?`, [clienteId])).rows[0]
    if (!c) return 'El cliente no existe.'
    if (!c.cuenta_corriente) return `${ClientesModel.nombreCompleto(c)} no tiene la cuenta corriente habilitada. Habilitala en Clientes → Cuentas corrientes o elegí otro método de pago.`
    return null
  },

  async habilitarCuenta(id) {
    await query(`UPDATE clientes SET cuenta_corriente = 1 WHERE id = ?`, [id])
  },

  // Devuelve null si el cliente puede pagar usando su saldo a favor, o el mensaje de error.
  // monto (opcional): lo que hay que pagar; si el saldo a favor no alcanza, no se puede (si
  // no, la operación figuraría pagada y la cuenta quedaría debiendo la diferencia).
  // opId (opcional): la operación que se está editando; lo que ya usó de saldo a favor vuelve
  // a estar disponible para ella.
  async errorSaldoFavor(clienteId, { monto = null, opId = null } = {}, q = query) {
    if (!clienteId) return 'Para usar saldo a favor hay que elegir un cliente (no puede ser "particular").'
    const c = (await q(`SELECT nombre, apellido, saldo, activo FROM clientes WHERE id = ?`, [clienteId])).rows[0]
    if (!c) return 'El cliente no existe.'
    const yaUsado = opId ? -Number((await q(
      `SELECT COALESCE(SUM(monto), 0) AS s FROM movimientos_cuenta WHERE id_op_encabezado = ? AND cliente_id = ? AND tipo = 'uso_saldo_favor'`,
      [opId, clienteId])).rows[0].s) || 0 : 0
    const disponible = redondear(Number(c.saldo) + yaUsado)
    if (!(disponible > 0)) return `${ClientesModel.nombreCompleto(c)} no tiene saldo a favor. Elegí otro método de pago.`
    if (monto != null && redondear(monto) - disponible > 0.005) {
      return `El saldo a favor de ${ClientesModel.nombreCompleto(c)} es ${pesos(disponible)} y no alcanza para pagar ${pesos(monto)}. Elegí otro método de pago.`
    }
    return null
  },

  // Fecha en que cae el cargo de una operación en la cuenta corriente: la de la operación
  // (la misma que usa la Liquidación), no la del día en que se cobró o se corrigió. Una
  // operación de septiembre cobrada en octubre sigue siendo de septiembre. Si la operación
  // es de hoy o futura, null: el cargo lleva la hora real de carga.
  async fechaCargoDeOperacion(idOp, q = query) {
    const op = (await q(`SELECT tipo_op, fecha_emision, fecha_entrega_planificada FROM op_encabezado WHERE id = ?`, [idOp])).rows[0]
    if (!op) return null
    // Regla única (utils/fechaOperacion): venta = fecha de compra; alquiler = inicio
    const fecha = fechaDeOperacion(op)
    return fecha && fecha < hoyISO() ? `${fecha} 12:00:00` : null
  },

  // `q` permite registrarlo dentro de una transacción (cobro de un alquiler agrupado).
  // Un cargo o ajuste de una operación va en la fecha de la operación; un pago, en su fecha
  // de pago (`fecha`, 'AAAA-MM-DD HH:MM:SS' de utils/fechaPago) o, sin ella, en el momento.
  // El momento real de carga queda en registrado_en (default de la columna).
  // clientes.saldo lo recalcula la base (trigger movimientos_cuenta_saldo, ver config/db).
  async agregarMovimiento(id, { tipo, descripcion, monto, metodo_pago, id_op_encabezado, fecha }, q = query) {
    const creadoEn = fecha || (id_op_encabezado && tipo !== 'pago' ? await this.fechaCargoDeOperacion(id_op_encabezado, q) : null)
    const { rows } = await q(`INSERT INTO movimientos_cuenta (cliente_id, tipo, descripcion, monto, metodo_pago, id_op_encabezado, created_at) VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, ahora_local())) RETURNING id`,
      [id, tipo, descripcion, redondear(monto), metodo_pago || null, id_op_encabezado || null, creadoEn])
    return rows[0].id
  },

  // Cargo de una operación cobrada a cuenta corriente o con saldo a favor (alquileres: se
  // conoce el importe al cobrar). Con otro método no hace nada. Devuelve el id o null.
  async cargarOperacion(clienteId, { metodo, monto, descripcion, idOp }, q = query) {
    const tipo = TIPO_CARGO_POR_METODO[metodo]
    if (!tipo || !clienteId) return null
    return this.agregarMovimiento(clienteId, {
      tipo, monto: -redondear(monto), id_op_encabezado: idOp,
      descripcion: tipo === 'uso_saldo_favor' ? `${descripcion} — pagado con saldo a favor` : descripcion,
    }, q)
  },

  // ¿El movimiento vinculado a una operación lo generó el sistema para ella? Los cargos
  // automáticos dicen de qué son (Venta…, Alquiler…, IVA…, o el N° de OP) y el uso de saldo a
  // favor y los ajustes vinculados solo los genera el sistema. Uno que no (un cargo cargado a
  // mano que quedó vinculado por error) las puestas en regla no lo borran nunca: lo desvinculan
  // y sigue en la cuenta como cargo a mano.
  esCargoDelSistema(m, nrosOp = []) {
    if (m.tipo === 'uso_saldo_favor' || m.tipo === 'ajuste') return true
    const d = String(m.descripcion || '').trim()
    if (/^(venta|alquiler|maquinaria|iva)\b/i.test(d)) return true
    return nrosOp.some(n => d.includes(`OP-${String(n).padStart(4, '0')}`))
  },

  // Elimina un movimiento (usado para deshacer el crédito de un cheque cuando se
  // deshabilita). El saldo lo recalcula la base.
  async eliminarMovimiento(movId) {
    await query(`DELETE FROM movimientos_cuenta WHERE id = ?`, [movId])
  },

  async movimientos(clienteId) {
    return (await query(`SELECT * FROM movimientos_cuenta WHERE cliente_id = ? AND COALESCE(anulado, 0) = 0 ORDER BY created_at DESC`, [clienteId])).rows
  },

  async movimientosFiltrados(clienteId, { fechaDesde, fechaHasta } = {}) {
    const wheres = ['cliente_id = ?', 'COALESCE(anulado, 0) = 0']
    const params = [clienteId]
    if (fechaDesde) { wheres.push('LEFT(created_at, 10) >= ?'); params.push(fechaDesde) }
    if (fechaHasta) { wheres.push('LEFT(created_at, 10) <= ?'); params.push(fechaHasta) }
    return (await query(`SELECT * FROM movimientos_cuenta WHERE ${wheres.join(' AND ')} ORDER BY created_at ASC, id ASC`, params)).rows
  },

  // Cargo en cuenta corriente de cada operación y cuánto se le imputó: { [id_op]: { total, pagado } }.
  // Pagos aplicados a lo que se eligió al registrarlos y el resto a las deudas más antiguas
  // (utils/imputacion), igual que el estado de cuenta. Solo trae las operaciones que tienen cargo.
  async pagadoPorOperacion(opIds) {
    const ids = [...new Set((opIds || []).filter(Boolean).map(String))]
    if (!ids.length) return {}
    const clientesIds = (await query(
      `SELECT DISTINCT cliente_id FROM movimientos_cuenta WHERE id_op_encabezado = ANY(?::bigint[])`, [ids.map(Number)]
    )).rows.map(r => r.cliente_id)
    if (!clientesIds.length) return {}

    const movs = await this.movimientosParaImputar(clientesIds)
    const asignaciones = await this.asignacionesDe(clientesIds)
    const porCliente = new Map()
    movs.forEach(m => { const k = String(m.cliente_id); if (!porCliente.has(k)) porCliente.set(k, []); porCliente.get(k).push(m) })
    const deudas = {}
    for (const [cli, lista] of porCliente) {
      Object.assign(deudas, porOperacion(imputar(lista, asignaciones.filter(a => String(a.cliente_id) === cli)).cargos))
    }

    const resultado = {}
    for (const id of ids) if (deudas[id]) resultado[id] = deudas[id]
    return resultado
  },

  // Movimientos vigentes (sin anulados) en el orden de la cuenta, para imputar pagos
  async movimientosParaImputar(clientesIds, q = query) {
    return (await q(
      `SELECT id, cliente_id, id_op_encabezado, monto, tipo, created_at, descripcion, metodo_pago FROM movimientos_cuenta
       WHERE cliente_id = ANY(?::bigint[]) AND COALESCE(anulado, 0) = 0
       ORDER BY cliente_id, created_at ASC, id ASC`,
      [clientesIds.map(Number)]
    )).rows
  },

  // A qué se eligió aplicar cada pago (imputaciones_pago) de los pagos vigentes de los clientes
  async asignacionesDe(clientesIds, q = query) {
    return (await q(`
      SELECT i.id_pago, i.id_op_encabezado, i.id_cargo, i.monto, m.cliente_id
      FROM imputaciones_pago i JOIN movimientos_cuenta m ON m.id = i.id_pago
      WHERE m.cliente_id = ANY(?::bigint[]) AND COALESCE(m.anulado, 0) = 0
      ORDER BY i.id
    `, [clientesIds.map(Number)])).rows
  },

  // Imputación completa de la cuenta de un cliente (utils/imputacion) con sus movimientos
  async imputacionDe(clienteId, q = query) {
    const movs = await this.movimientosParaImputar([clienteId], q)
    return { movs, ...imputar(movs, await this.asignacionesDe([clienteId], q)) }
  },

  // ¿El cliente ya saldó cada operación? { [id_op_encabezado]: boolean } (sin cargo = saldada).
  async saldadaPorOperacion(opIds) {
    const ids = [...new Set((opIds || []).filter(Boolean))]
    const pagos = await this.pagadoPorOperacion(ids)
    const resultado = {}
    for (const id of ids) {
      const d = pagos[id]
      resultado[id] = d ? d.pagado >= d.total - 1e-6 : true
    }
    return resultado
  },

  // Cuánto falta pagar de cada cargo del cliente: { [movimiento_id]: restante }.
  // Misma imputación que Liquidaciones y Transacciones (utils/imputacion).
  async pendientePorCargo(clienteId) {
    const { cargos } = await this.imputacionDe(clienteId)
    return Object.fromEntries(Object.entries(cargos).map(([id, c]) => [id, c.restante]))
  },

  // Lo que el cliente debe en su cuenta, operación por operación (los cargos de una misma OP
  // juntos, p. ej. con el IVA) y los cargos a mano: lo que se puede elegir al registrar un pago.
  // De la más vieja a la más nueva: [{ clave ('op:ID' | 'cargo:ID'), idOp, idCargo, nroOp,
  // nroRemito, fecha, descripcion, total, resta, cargoIds }]. `imp`: una imputacionDe ya hecha.
  async pendientesDeCobro(clienteId, q = query, imp = null) {
    const { movs, cargos } = imp || await this.imputacionDe(clienteId, q)
    const porMov = new Map(movs.map(m => [String(m.id), m]))
    const items = new Map()
    for (const [id, c] of Object.entries(cargos)) {
      const m = porMov.get(String(id))
      const clave = c.idOp ? `op:${c.idOp}` : `cargo:${id}`
      if (!items.has(clave)) {
        items.set(clave, {
          clave, idOp: c.idOp ? Number(c.idOp) : null, idCargo: c.idOp ? null : Number(id), nroOp: null, nroRemito: null,
          fecha: String(m.created_at || '').slice(0, 10), descripcion: m.descripcion || '', total: 0, resta: 0, cargoIds: [],
        })
      }
      const it = items.get(clave)
      it.total += c.total - (c.creditoPropio || 0)
      it.resta += c.restante
      it.cargoIds.push(Number(id))
    }
    const lista = [...items.values()].filter(it => it.resta > 0.005)
    const idsOp = lista.filter(it => it.idOp).map(it => it.idOp)
    if (idsOp.length) {
      const ops = Object.fromEntries((await q(
        `SELECT id, nro_op, nro_remito, tipo_op, fecha_emision, fecha_entrega_planificada FROM op_encabezado WHERE id = ANY(?::bigint[])`, [idsOp]
      )).rows.map(r => [String(r.id), r]))
      for (const it of lista) {
        const op = it.idOp ? ops[String(it.idOp)] : null
        if (!op) continue
        it.nroOp = op.nro_op
        it.nroRemito = op.nro_remito
        it.fecha = fechaDeOperacion(op) || it.fecha
      }
    }
    for (const it of lista) { it.total = redondear(it.total); it.resta = redondear(it.resta) }
    return lista.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.cargoIds[0] - b.cargoIds[0])
  },

  // Valida lo elegido para un pago ([{ clave, monto }], del formulario) contra lo que debe el
  // cliente ANTES de registrar el pago. Devuelve [{ idOp, idCargo, monto }] para guardarImputaciones.
  // Tira un Error con el mensaje para el usuario si algo no corresponde.
  async validarImputaciones(clienteId, pedidas, montoPago, q = query) {
    const lista = (Array.isArray(pedidas) ? pedidas : []).map(p => ({ clave: String((p && p.clave) || ''), monto: redondear(p && p.monto) }))
      .filter(p => p.monto > 0)
    if (!lista.length) return []
    const pendientes = new Map((await this.pendientesDeCobro(clienteId, q)).map(it => [it.clave, it]))
    const nombre = (it) => it.idOp ? `OP-${String(it.nroOp).padStart(4, '0')}` : `"${it.descripcion}"`
    let total = 0
    const vistas = new Set()
    const resultado = []
    for (const p of lista) {
      const it = pendientes.get(p.clave)
      if (!it) throw new Error('Una de las operaciones elegidas ya no tiene deuda. Volvé a abrir el pago para ver lo que debe ahora.')
      if (vistas.has(p.clave)) throw new Error(`${nombre(it)} está elegida dos veces.`)
      vistas.add(p.clave)
      if (p.monto - it.resta > 0.005) throw new Error(`A ${nombre(it)} le aplicaste ${pesos(p.monto)} y debe ${pesos(it.resta)}.`)
      total += p.monto
      resultado.push({ idOp: it.idOp, idCargo: it.idCargo, monto: p.monto })
    }
    if (redondear(total) - redondear(montoPago) > 0.005) {
      throw new Error(`Lo aplicado a las operaciones (${pesos(total)}) es más que el pago (${pesos(montoPago)}).`)
    }
    return resultado
  },

  // A qué se aplicó cada pago (de una imputacionDe), para mostrarlo en el estado de cuenta:
  // { [id del pago]: [{ etiqueta ('OP-0001' o el cargo a mano), monto, elegida }] }
  async aplicacionesPorPago(imp, q = query) {
    const idsOp = [...new Set(Object.values(imp.aplicaciones).flat().map(a => a.idOp).filter(Boolean).map(Number))]
    const nros = idsOp.length ? Object.fromEntries((await q(
      `SELECT id, nro_op FROM op_encabezado WHERE id = ANY(?::bigint[])`, [idsOp])).rows.map(r => [String(r.id), r.nro_op])) : {}
    const desc = new Map(imp.movs.map(m => [String(m.id), m.descripcion || 'Cargo a mano']))
    const resultado = {}
    for (const [idPago, lista] of Object.entries(imp.aplicaciones)) {
      const porEtiqueta = new Map()
      for (const a of lista) {
        const etiqueta = a.idOp ? `OP-${String(nros[String(a.idOp)] ?? '?').padStart(4, '0')}` : String(desc.get(String(a.idCargo)) || '').slice(0, 40)
        const previa = porEtiqueta.get(etiqueta)
        if (previa) { previa.monto = redondear(previa.monto + a.monto); previa.elegida = previa.elegida && a.elegida }
        else porEtiqueta.set(etiqueta, { etiqueta, monto: redondear(a.monto), elegida: a.elegida })
      }
      resultado[idPago] = [...porEtiqueta.values()]
    }
    return resultado
  },

  async guardarImputaciones(idPago, lista, q = query) {
    for (const a of lista || []) {
      await q(`INSERT INTO imputaciones_pago (id_pago, id_op_encabezado, id_cargo, monto) VALUES (?, ?, ?, ?)`,
        [idPago, a.idOp || null, a.idCargo || null, redondear(a.monto)])
    }
  },

  // ── Submódulo Cuenta Corriente ────────────────────────────────
  // Aparece en el módulo todo cliente que tenga la cuenta habilitada, O que tenga saldo,
  // O que tenga operaciones a cuenta corriente todavía sin cargo (alquileres en curso).
  // Así una deuda nunca queda escondida porque se deshabilitó la cuenta.
  async listarCuentas() {
    return (await query(`
      SELECT c.*,
             (SELECT COUNT(*) FROM movimientos_cuenta m WHERE m.cliente_id = c.id)::int AS cant_movimientos,
             (${SQL_PENDIENTES_CC})::int AS cant_pendientes
      FROM clientes c
      WHERE c.activo = 1
        AND (c.cuenta_corriente = 1 OR ABS(COALESCE(c.saldo, 0)) > 0.005 OR (${SQL_PENDIENTES_CC}) > 0)
      ORDER BY c.apellido, c.nombre
    `)).rows
  },

  async sinCuenta() {
    return (await query(`
      SELECT c.* FROM clientes c
      WHERE c.activo = 1 AND (c.cuenta_corriente = 0 OR c.cuenta_corriente IS NULL)
        AND ABS(COALESCE(c.saldo, 0)) <= 0.005 AND (${SQL_PENDIENTES_CC}) = 0
      ORDER BY c.apellido, c.nombre
    `)).rows
  },

  // Operaciones a cuenta corriente que todavía no generaron su cargo: alquileres de
  // contenedor en curso (el importe se conoce al cerrar) y de maquinaria antes de
  // iniciar el trabajo. Las ventas generan el cargo apenas se registran.
  async operacionesSinCargo(clienteId) {
    return (await query(`
      SELECT op.id, op.nro_op, op.tipo_op, op.estado, op.fecha_emision, op.fecha_entrega_planificada, op.obra, op.iva_alicuota,
             oc.precio_alquiler, dm.precio_total AS precio_maquinaria, maq.nombre AS maquinaria_nombre,
             cont.numero_contenedor
      FROM op_encabezado op
      LEFT JOIN op_detalle_contenedor oc ON oc.id_orden_pedido = op.id
      LEFT JOIN contenedores cont        ON cont.id = oc.id_contenedor
      LEFT JOIN op_detalle_maquinaria dm ON dm.id_orden_pedido = op.id
      LEFT JOIN maquinaria maq           ON maq.id = dm.id_maquinaria
      WHERE op.id_cliente = ? AND ${SQL_OP_SIN_CARGO}
      ORDER BY op.fecha_emision, op.id
    `, [clienteId])).rows
  },

  async deshabilitarCuenta(id) {
    await query(`UPDATE clientes SET cuenta_corriente = 0 WHERE id = ?`, [id])
  },

  // Obras del cliente (ver utils/obras): [{ clave, nombre, opIds }]. El listado para elegir
  // deja afuera las anuladas; para filtrar se incluyen, así sus movimientos no se pierden.
  async obras(clienteId, { incluirAnuladas = false } = {}) {
    const { rows } = await query(`
      SELECT op.id, op.obra, op.domicilio_calle, op.domicilio_altura,
             oc.domicilio_calle AS cont_calle, oc.domicilio_numero AS cont_numero, oc.domicilio_entrega AS cont_entrega,
             om.domicilio_calle AS maq_calle, om.domicilio_numero AS maq_numero, om.domicilio_entrega AS maq_entrega
      FROM op_encabezado op
      LEFT JOIN LATERAL (SELECT * FROM op_detalle_contenedor d WHERE d.id_orden_pedido = op.id ORDER BY d.id LIMIT 1) oc ON TRUE
      LEFT JOIN LATERAL (SELECT * FROM op_detalle_maquinaria d WHERE d.id_orden_pedido = op.id ORDER BY d.id LIMIT 1) om ON TRUE
      WHERE op.id_cliente = ? ${incluirAnuladas ? '' : `AND op.estado <> 'anulado'`}
      ORDER BY op.id DESC
    `, [clienteId])
    return agruparObras(rows)
  },

  // Obras elegidas en un filtro (una o varias claves; ver utils/obras.clavesObra) →
  // { claves, nombres, nombre, etiqueta, opIds } con las operaciones de todas, o null si no
  // se eligió ninguna. Una clave que ya no existe cuenta como una obra sin operaciones.
  async obrasElegidas(clienteId, claves) {
    const lista = clavesObra(claves)
    if (!lista.length) return null
    const todas = await this.obras(clienteId, { incluirAnuladas: true })
    return unirObras(lista.map(clave => todas.find(o => o.clave === clave) || { clave, nombre: clave, opIds: [] }))
  },

  // Operaciones del cliente con ese N° de remito (sin anuladas): ids. Remito vacío → null (sin filtro).
  async opIdsDeRemito(clienteId, remito) {
    const n = String(remito ?? '').replace(/\D/g, '')
    if (!n) return null
    return (await query(`SELECT id FROM op_encabezado WHERE id_cliente = ? AND nro_remito = ? AND estado <> 'anulado'`, [clienteId, Number(n)])).rows.map(r => r.id)
  },

  // Ventas que llevan alguno de los materiales (ids de producto) elegidos: ids de operación.
  // Con cliente, solo las suyas (anuladas incluidas, como en las obras: así no se pierden
  // movimientos de la cuenta al filtrar). Sin materiales → null (sin filtro). Un material que
  // no se vendió nunca da [] (ninguna operación), no "todas".
  async opIdsDeMaterial(clienteId, materiales) {
    const ids = idsMaterial(materiales)
    if (!ids.length) return null
    const params = [ids.map(Number)]
    let delCliente = ''
    if (clienteId) { delCliente = 'AND op.id_cliente = ?'; params.push(clienteId) }
    return (await query(`
      SELECT DISTINCT op.id
      FROM op_detalle_material d JOIN op_encabezado op ON op.id = d.id_orden_pedido
      WHERE d.id_producto = ANY(?::bigint[]) ${delCliente}
    `, params)).rows.map(r => r.id)
  },

  // Operaciones que dejan pasar, juntos, las obras elegidas, el remito y los materiales
  // (null = sin ningún filtro; [] = ninguna). Sin cliente solo valen los materiales.
  async opIdsFiltrados(clienteId, obra, remito, materiales = []) {
    const grupos = [
      clienteId ? await this.opIdsDeRemito(clienteId, remito) : null,
      obra ? obra.opIds : null,
      await this.opIdsDeMaterial(clienteId, materiales),
    ].filter(g => g !== null)
    if (!grupos.length) return null
    const [primero, ...resto] = grupos
    const pasan = resto.map(g => new Set(g.map(String)))
    return primero.filter(id => pasan.every(s => s.has(String(id))))
  },

  // Suma el filtro de material a lo que devolvió seleccionFiltro: las operaciones que cumplen
  // la obra elegida Y llevan alguno de los materiales (null = sin filtro; [] = ninguna).
  // Sin materiales devuelve el opIds de la selección tal cual.
  async opIdsConMaterial(sel, materiales) {
    const ids = idsMaterial(materiales)
    if (!ids.length) return sel.opIds
    return this.opIdsFiltrados(sel.clienteSel ? sel.clienteSel.id : null, sel.obra, '', ids)
  },

  // Cliente y obras que se eligieron en un filtro (componente filtro_cliente_obra), listos
  // para la pantalla y para filtrar: { clienteSel, obras, obra, opIds, claves }.
  //   clienteSel → { id, numero, nombreCompleto } (null si no hay cliente o no existe)
  //   obras      → todas las obras del cliente, anuladas incluidas, para armar el desplegable
  //   obra       → ver obrasElegidas (null si no se eligió ninguna)
  //   opIds      → operaciones de las obras elegidas (null = sin filtro de obra; [] = ninguna)
  //   claves     → claves de obra elegidas, normalizadas (vacío sin cliente)
  // Las obras son del cliente: sin cliente válido, nada de esto se aplica.
  async seleccionFiltro(clienteId, claves) {
    const vacio = { clienteSel: null, obras: [], obra: null, opIds: null, claves: [] }
    // Hasta 18 dígitos: más largo no entra en un BIGINT y Postgres lo rechazaría con "out of range"
    if (!/^\d{1,18}$/.test(String(clienteId ?? '').trim())) return vacio
    const c = await this.obtener(String(clienteId).trim())
    if (!c) return vacio
    const obra = await this.obrasElegidas(c.id, claves)
    return {
      clienteSel: { id: c.id, numero: c.numero, nombreCompleto: this.nombreCompleto(c) },
      obras: await this.obras(c.id, { incluirAnuladas: true }),
      obra,
      opIds: obra ? obra.opIds : null,
      claves: clavesObra(claves),
    }
  },

  // Estado de cuenta de un período: movimientos + saldo inicial/final + totales.
  // Convención de signo: monto < 0 = débito (deuda), monto > 0 = crédito (pago/ajuste a favor).
  // obra (de obrasElegidas): solo los cargos de esas obras y todos los pagos del cliente.
  // pagosIds (Set de ids, con obra): en vez de todos los pagos, solo esos (los aplicados a esas
  // operaciones: así un remito muestra lo suyo y nada más).
  async estadoCuenta(clienteId, { desde, hasta, obra, pagosIds = null } = {}) {
    const opIds = obra ? new Set(obra.opIds.map(String)) : null
    const wheres = ['cliente_id = ?']
    const params = [clienteId]
    // Con obra se traen también los anteriores al período: el saldo inicial se calcula acá
    if (desde && !opIds) { wheres.push('LEFT(created_at, 10) >= ?'); params.push(desde) }
    if (hasta) { wheres.push('LEFT(created_at, 10) <= ?'); params.push(hasta) }
    let movimientos = (await query(
      `SELECT * FROM movimientos_cuenta WHERE ${wheres.join(' AND ')} ORDER BY created_at ASC, id ASC`,
      params
    )).rows

    let saldoInicial = 0
    if (opIds) {
      movimientos = movimientos.filter(pagosIds
        ? (m => (m.id_op_encabezado != null && opIds.has(String(m.id_op_encabezado))) || pagosIds.has(String(m.id)))
        : (m => movimientoDeObra(m, opIds)))
      if (desde) {
        const antes = movimientos.filter(m => String(m.created_at).slice(0, 10) < desde && !Number(m.anulado))
        saldoInicial = antes.reduce((s, m) => s + Number(m.monto), 0)
        movimientos = movimientos.filter(m => String(m.created_at).slice(0, 10) >= desde)
      }
    } else if (desde) {
      saldoInicial = (await query(
        `SELECT COALESCE(SUM(monto),0) AS s FROM movimientos_cuenta WHERE cliente_id = ? AND LEFT(created_at, 10) < ? AND COALESCE(anulado, 0) = 0`,
        [clienteId, desde]
      )).rows[0]?.s || 0
    }

    let debitos = 0, creditos = 0
    let saldo = saldoInicial
    // Un pago anulado se sigue viendo en el historial, pero no suma
    const filas = movimientos.map(m => {
      if (Number(m.anulado)) return { ...m, saldo }
      if (m.monto < 0) debitos += -m.monto; else creditos += m.monto
      saldo += m.monto
      return { ...m, saldo }
    })
    return { movimientos: filas, saldoInicial, debitos, creditos, saldoFinal: saldo }
  },

  // Anula un pago de la cuenta corriente: queda en el historial marcado (quién, cuándo,
  // motivo), se descuenta del saldo del cliente y deja de imputarse a las operaciones.
  // Si era una transferencia a tercero, el egreso que generó se borra con él.
  async anularPago(movId, clienteId, { usuario, motivo }) {
    const { transaction } = require('../config/db')
    return await transaction(async (q) => {
      const m = (await q(`SELECT * FROM movimientos_cuenta WHERE id = ? AND cliente_id = ? FOR UPDATE`, [movId, clienteId])).rows[0]
      if (!m) throw new Error('El movimiento no existe.')
      if (m.tipo !== 'pago') throw new Error('Solo se pueden anular pagos.')
      if (Number(m.anulado)) throw new Error('Ese pago ya estaba anulado.')
      const cheque = (await q(`SELECT 1 FROM cheques WHERE id_mov_cuenta = ? LIMIT 1`, [movId])).rows[0]
      if (cheque) throw new Error(MSG_PAGO_CON_CHEQUE)
      // El saldo lo recalcula la base (los anulados no suman)
      await q(`UPDATE movimientos_cuenta SET anulado = 1, anulado_en = ahora_local(), anulado_por = ?, anulado_motivo = ? WHERE id = ?`,
        [usuario || null, motivo, movId])
      await require('../services/tercero.service').borrarDeMovimiento(movId, q)
      return m
    })
  },

  // Lo mismo que anularPago, dejando constancia en la auditoría (la usan Cuenta corriente y Transacciones).
  async anularPagoAuditado(movId, clienteId, { usuario, motivo }) {
    const m = await this.anularPago(movId, clienteId, { usuario, motivo })
    await require('../utils/auditoria').registrarAuditoria({
      entidad_tipo: 'movimiento_cuenta', entidad_id: m.id, accion: 'anular_pago', usuario,
      detalle: { cliente_id: m.cliente_id, monto: Number(m.monto), descripcion: m.descripcion, metodo_pago: m.metodo_pago, fecha: m.created_at, motivo },
    })
    return m
  },

  // Un movimiento de la cuenta corriente por su id (anulado o no), o undefined.
  async pagoPorId(movId, q = query) {
    return (await q(`SELECT * FROM movimientos_cuenta WHERE id = ?`, [movId])).rows[0]
  },

  // Qué pasaría al anular este pago (no escribe nada): las operaciones que vuelven a pendiente con
  // cuánto, el saldo a favor que se pierde y el saldo del cliente antes / después. Se compara la
  // cuenta entera con y sin el pago (misma imputación que todo el sistema), así incluye también lo
  // que se mueva por el orden en que se aplican los demás pagos, no solo las obras elegidas.
  async vistaPreviaAnularPago(movId) {
    const m = await this.pagoPorId(movId)
    const v = { idPago: m ? m.id : null, clienteId: m ? m.cliente_id : null, cliente: '', monto: 0, metodo_pago: null, fecha: null,
      descripcion: '', puede: false, bloqueos: [], operaciones: [], aFavorQuitado: 0, saldoAntes: null, saldoDespues: null }
    const no = (msg) => { v.bloqueos.push(msg); return v }
    if (!m) return no('El pago no existe.')
    const cli = await this.obtener(m.cliente_id)
    Object.assign(v, { cliente: this.nombreCompleto(cli), monto: redondear(m.monto), metodo_pago: m.metodo_pago || null,
      fecha: m.created_at, descripcion: m.descripcion || '' })
    if (m.tipo !== 'pago') return no('Solo se pueden anular pagos.')
    if (Number(m.anulado)) return no('Ese pago ya estaba anulado.')
    if ((await query(`SELECT 1 FROM cheques WHERE id_mov_cuenta = ? LIMIT 1`, [movId])).rows[0]) return no(MSG_PAGO_CON_CHEQUE)

    const antes = await this.imputacionDe(m.cliente_id)
    // Las asignaciones de pagos que ya no están entre los movimientos no cuentan (utils/imputacion)
    const despues = imputar(antes.movs.filter(x => String(x.id) !== String(movId)), await this.asignacionesDe([m.cliente_id]))
    const pagadoAntes = porOperacion(antes.cargos), pagadoDespues = porOperacion(despues.cargos)
    const bajas = Object.keys(pagadoAntes)
      .map(id => ({ id, quitado: redondear(pagadoAntes[id].pagado - (pagadoDespues[id] ? pagadoDespues[id].pagado : 0)) }))
      .filter(b => b.quitado > 0.005)
    const info = bajas.length ? Object.fromEntries((await query(
      `SELECT id, nro_op, nro_remito, obra, tipo_op, modalidad FROM op_encabezado WHERE id = ANY(?::bigint[])`, [bajas.map(b => Number(b.id))]
    )).rows.map(r => [String(r.id), r])) : {}
    const L = require('../utils/liquidaciones')
    v.operaciones = bajas.map(b => {
      const o = info[b.id] || {}
      return { id: Number(b.id), nro_op: o.nro_op, etiqueta: `OP-${String(o.nro_op ?? '?').padStart(4, '0')}`,
        tipo: L.TIPOS[L.tipoDeOperacion({ tipo_op: o.tipo_op, modalidad: o.modalidad })] || '',
        remito: o.nro_remito || null, obra: o.obra || '', quitado: b.quitado }
    }).sort((a, b) => (a.nro_op ?? 0) - (b.nro_op ?? 0)).map(({ nro_op, ...resto }) => resto)
    // Cargos cargados a mano (sin operación) que el pago cubría
    for (const [id, c] of Object.entries(antes.cargos)) {
      if (c.idOp) continue
      const quitado = redondear(despues.cargos[id].restante - c.restante)
      if (quitado > 0.005) v.operaciones.push({ id: null, etiqueta: String((antes.movs.find(x => String(x.id) === id) || {}).descripcion || 'Cargo a mano').slice(0, 60),
        tipo: '', remito: null, obra: '', quitado })
    }
    v.aFavorQuitado = Math.max(0, redondear(antes.aFavor - despues.aFavor))
    v.saldoAntes = redondear(cli ? cli.saldo : 0)
    v.saldoDespues = redondear(v.saldoAntes - v.monto)
    v.puede = true
    return v
  },

  nombreCompleto(c) {
    if (!c) return ''
    return `${c.nombre} ${c.apellido || ''}`.trim()
  },
}

module.exports = ClientesModel
