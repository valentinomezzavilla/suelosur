'use strict'
const VentasModel       = require('../models/ventas.model')
const TransaccionesModel = require('../models/transacciones.model')
const Tercero = require('../services/tercero.service')
const ClientesModel     = require('../models/clientes.model')
const OperacionesModel  = require('../models/operaciones.model')
const AsignacionesModel = require('../models/asignaciones.model')
const { query }         = require('../config/db')
const { resolverPeriodo, etiquetaPeriodo } = require('../utils/periodos')
const { idsMaterial } = require('../utils/liquidaciones')
const { textoDestino } = require('../utils/destino')
const { leerRemito, opConRemito } = require('../utils/remito')
const { hoyISO }        = require('../utils/fecha')
const { conIva, ALICUOTA_FACTURAR } = require('../utils/iva')
const { leerFechaPago, fechaHoraDePago } = require('../utils/fechaPago')

// Lo que se le cobra al cliente por una venta nueva: el total cargado más el IVA si se marcó
// "Operación para facturar" (mismo criterio que facturacion.marcarAlCrear)
const marcadaParaFacturar = (v) => v === true || v === 1 || ['1', 'on', 'true'].includes(String(v))
const totalConIva = (total, paraFacturar) => conIva(total, marcadaParaFacturar(paraFacturar) ? ALICUOTA_FACTURAR : 0)

// Líneas de una venta con varios productos (cantera): los campos cantidad_<id> y precio_<id>.
// undefined si el formulario no las trae (viaje: una sola línea, campos cantidad y precioProducto).
function lineasDeBody(body = {}) {
  const lineas = Object.keys(body).filter(k => /^cantidad_\d+$/.test(k))
    .map(k => { const id = k.slice('cantidad_'.length); return { id, cantidad: body[k], precio: body['precio_' + id] } })
  return lineas.length ? lineas : undefined
}

// Una venta cargada con fecha pasada tiene que impactar en ESA fecha, no en la de
// carga: se usa como fecha de emisión y como fecha de la transacción. Con fecha de
// hoy o futura (un viaje programado) la emisión sigue siendo hoy.
function fechaRetroactiva(fecha) {
  if (!fecha) return null
  const f = String(fecha).slice(0, 10)
  const hoy = hoyISO()
  return f < hoy ? f : null
}

// Fecha de compra de una venta con viaje (fecha_emision): el día del pedido, que define el
// mes de la venta en todo el sistema. Si el formulario no la manda (un formulario viejo
// abierto antes de la actualización), vale la regla anterior: la fecha del viaje si ya pasó.
// → { emision: 'AAAA-MM-DD' | null (= hoy), fecha: 'AAAA-MM-DD', error }
function leerFechaCompra(body) {
  const hoy = hoyISO()
  if (body.fechaCompra === undefined) {
    const retro = fechaRetroactiva(body.fecha)
    return { emision: retro, fecha: retro || hoy, error: null }
  }
  const { fecha, error } = leerFechaPago(body.fechaCompra, { hoy, etiqueta: 'La fecha de compra' })
  if (error) return { error }
  const envio = String(body.fecha || '').slice(0, 10)
  if (envio && envio < fecha) return { error: 'La fecha de envío no puede ser anterior a la fecha de compra.' }
  return { emision: fecha < hoy ? fecha : null, fecha, error: null }
}

// El precio de lista de una venta NUNCA sale de lo que mande el formulario: siempre se
// relee del catálogo según el canal (cantera / viaje), así no importa qué haya llegado
// en el POST (un precio viejo en caché, o alguien tocando el request a mano). Solo se
// aparta de la lista cuando el usuario tildó "Editar" (precio unitario o subtotal).
// El contenedor se cobra por unidad, como cualquier producto (no mueve stock).
const COLUMNA_PRECIO = { cantera: 'precio_cantera', viaje: 'precio_viaje' }
async function catalogo(canal, idsProducto) {
  const columna = COLUMNA_PRECIO[canal]
  const ids = [...new Set(idsProducto.map(String))].filter(Boolean)
  if (!ids.length) return {}
  const rows = (await query(`SELECT id, nombre, es_contenedor, ${columna} AS precio FROM productos WHERE id = ANY(?)`, [ids])).rows
  const map = {}
  rows.forEach(r => {
    map[String(r.id)] = {
      nombre: r.nombre,
      precio: Number(r.precio) || 0,
      esContenedor: !!r.es_contenedor,
    }
  })
  return map
}

// Cantidad válida para un renglón: los contenedores van por unidad entera.
function errorCantidad(prod, cantidad) {
  if (!(cantidad > 0)) return `Cantidad inválida para ${prod.nombre}.`
  if (prod.esContenedor && !Number.isInteger(cantidad)) return `${prod.nombre}: la cantidad de contenedores tiene que ser un número entero.`
  return null
}

const VentasController = {

  async index(req, res) {
    try {
      // id_cliente (enlaces viejos) se lee como clienteId; ver filtro_cliente_obra
      const { id_cliente, ...resto } = req.query
      const { estado, q, sort, dir, page, preset, fechaDesde, fechaHasta, mes } = req.query
      const periodo = resolverPeriodo({ preset, desde: fechaDesde, hasta: fechaHasta, mes })
      const sel = await ClientesModel.seleccionFiltro(req.query.clienteId || id_cliente, req.query.obra)

      // Material: las ventas que llevan alguno de los marcados, junto con la obra elegida
      const material = idsMaterial(req.query.material)
      const opIds = await ClientesModel.opIdsConMaterial(sel, material)

      const filtrosBase = { estado, id_cliente: sel.clienteSel ? sel.clienteSel.id : null, opIds, q, fechaDesde: periodo.desde, fechaHasta: periodo.hasta }
      const paginacion = await VentasModel.listar({ ...filtrosBase, sort, dir, page: parseInt(page) || 1, limit: 20 })
      const resumen    = await VentasModel.contarPorEstado(filtrosBase)
      const metricas   = await VentasModel.resumen(filtrosBase)

      res.render('pages/ventas/index', {
        titulo: 'Ventas',
        ...paginacion,
        estadosPago: await require('../models/liquidaciones.model').estadosPago(paginacion.ops.map(o => o.id)),
        scripts: ['/js/buscarCliente.js', '/js/filtroObra.js', '/js/estadoPago.js', '/js/nroFactura.js'],
        clienteSel: sel.clienteSel,
        obras: sel.obras,
        materiales: await require('../models/productos.model').opcionesFiltro(material),
        resumen,
        metricas,
        periodoLabel: etiquetaPeriodo(periodo),
        filtros: { ...resto, clienteId: sel.clienteSel ? String(sel.clienteSel.id) : '', obra: sel.claves, material,
          fechaDesde: periodo.desde || '', fechaHasta: periodo.hasta || '', preset: periodo.preset || '' },
      })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar las ventas.')
      res.redirect('back')
    }
  },

  // ── Venta en cantera ─────────────────────────────────────────
  async cantera(req, res) {
    try {
      const productos = await VentasModel.listarProductos()
      res.render('pages/ventas/cantera', {
        titulo: 'Venta en Cantera',
        productos,
        scripts: ['/js/buscarCliente.js', '/js/formValidation.js', '/js/remitoCheck.js', '/js/ventasCantera.js'],
      })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar productos.')
      res.redirect('/ventas')
    }
  },

  async finalizarCantera(req, res) {
    try {
      const { clienteId, clienteNombre, items, metodoPago, precioTotal, fecha } = req.body
      const fechaRetro = fechaRetroactiva(fecha)
      const clienteIdClean = (clienteId && clienteId.trim()) || null
      if (metodoPago === 'cuenta_corriente') {
        const errCC = await ClientesModel.errorCuentaCorriente(clienteIdClean)
        if (errCC) { req.flash('error', errCC); return res.redirect('/ventas/cantera') }
      }
      if (metodoPago === 'saldo_a_favor') {
        const errSaldo = await ClientesModel.errorSaldoFavor(clienteIdClean)
        if (errSaldo) { req.flash('error', errSaldo); return res.redirect('/ventas/cantera') }
      }
      const remito = await leerRemito(req.body.remito)
      if (remito.error) { req.flash('error', remito.error); return res.redirect('/ventas/cantera') }
      // Fecha de pago (solo cobros en el momento; sin ella vale la fecha de la venta)
      let fechaCobro = fechaRetro
      if (req.body.fechaPago !== undefined) {
        const pago = leerFechaPago(req.body.fechaPago)
        if (pago.error) { req.flash('error', pago.error); return res.redirect('/ventas/cantera') }
        fechaCobro = fechaHoraDePago(pago.fecha)
      }
      let tercero
      try { tercero = await Tercero.leer(req.body, metodoPago) } catch (e) { req.flash('error', e.message); return res.redirect('/ventas/cantera') }
      let carrito = []
      try { carrito = JSON.parse(items || '[]') } catch (_) {}
      if (!carrito.length) { req.flash('error', 'El carrito está vacío.'); return res.redirect('/ventas/cantera') }

      // Precio cantera siempre desde el catálogo, salvo que el renglón haya venido con
      // precioManual (el usuario editó el precio unitario de ese producto en el carrito) —
      // mismo criterio que en la venta por viaje: por defecto manda la lista, y se aparta
      // solo cuando hubo una edición explícita, no por lo que mande el formulario solo.
      const cat = await catalogo('cantera', carrito.map(p => p.id))
      if (carrito.some(p => !cat[String(p.id)])) {
        req.flash('error', 'Hay un producto del carrito que ya no existe.'); return res.redirect('/ventas/cantera')
      }
      // Contenedor: por unidad (cantidad entera × precio), como cualquier producto
      const detalles = []
      for (const p of carrito) {
        const prod = cat[String(p.id)]
        const cantidad = Number(p.cantidad)
        const errCant = errorCantidad(prod, cantidad)
        if (errCant) { req.flash('error', errCant); return res.redirect('/ventas/cantera') }
        const precioManual = p.precioManual === true && Number(p.precio) >= 0
        const precio_unitario = precioManual ? Number(p.precio) : prod.precio
        detalles.push({ id_producto: p.id, cantidad_pedida: cantidad, precio_unitario, nombre: prod.nombre })
      }

      const total  = precioTotal ? Number(precioTotal) : detalles.reduce((a, d) => a + d.precio_unitario * d.cantidad_pedida, 0)
      // Pagada con saldo a favor: el crédito tiene que alcanzar (si no, figuraría pagada y la
      // cuenta del cliente quedaría debiendo la diferencia)
      if (metodoPago === 'saldo_a_favor') {
        const errSaldo = await ClientesModel.errorSaldoFavor(clienteIdClean, { monto: totalConIva(total, req.body.paraFacturar) })
        if (errSaldo) { req.flash('error', errSaldo); return res.redirect('/ventas/cantera') }
      }
      const nombre = clienteNombre || 'Particular'
      const obsUser = (req.body.observaciones || '').trim()
      const detalleCarrito = detalles.map(d => `${d.nombre} x${d.cantidad_pedida}`).join(', ')
      const desc   = obsUser ? `${detalleCarrito} — ${obsUser}` : detalleCarrito

      const { id: id_op, nro_op, nro_remito } = await VentasModel.crear({
        id_cliente:          clienteIdClean,
        cliente_nombre_libre: !clienteIdClean ? nombre : null,
        id_administrativo:   req.session.user.id,
        tipo_op:             'M',
        modalidad:           'deposito',
        metodo_pago:         metodoPago || 'efectivo',
        observaciones:       desc,
        detalles,
        fecha_emision:       fechaRetro,
        monto_total:         total,
        nro_remito:          remito.nro,
      })
      // Para facturar: se cobra el neto + IVA
      const alicuota = await require('../models/facturacion.model').marcarAlCrear(id_op, req.body.paraFacturar, total, req.body.nroFactura)
      await Tercero.guardarEnOp(id_op, tercero)

      await VentasModel.entregar(id_op)

      await TransaccionesModel.crear({
        tipo:            'Venta Cantera',
        id_op_encabezado: id_op,
        nro_remito,
        cliente_id:      clienteIdClean,
        cliente:         nombre,
        monto:           conIva(total, alicuota),
        descripcion:     desc,
        metodo_pago:     metodoPago || 'efectivo',
        fecha:           fechaCobro,
      })

      // A cuenta corriente: el cargo en la cuenta del cliente
      await VentasModel.sincronizarCargoCC(id_op)

      res.redirect(`/ventas/cantera/confirmacion?tipo=cantera&cliente=${encodeURIComponent(nombre)}&total=${total}&remito=${nro_remito}`)
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al finalizar la venta.')
      res.redirect('/ventas/cantera')
    }
  },

  async confirmacionCantera(req, res) {
    const { tipo, cliente, total, remito } = req.query
    res.render('pages/ventas/confirmacion', {
      titulo: 'Venta confirmada',
      tipo: tipo || 'cantera',
      cliente: cliente || '',
      total: total || 0,
      remito: remito || null,
    })
  },

  // ── Venta con viaje (flete) ───────────────────────────────────
  async viaje(req, res) {
    try {
      const productos  = await VentasModel.listarProductos()
      const viajesHoy  = await VentasModel.listarViajesPendientesHoy()
      const viajesTodos = await VentasModel.listarViajesPendientes()
      const choferes = (await query(`
        SELECT e.id, e.nombre, e.apellido FROM empleados e
        WHERE e.es_chofer = 1 AND e.activo = 1
        ORDER BY e.apellido, e.nombre
      `)).rows
      const camiones = (await query(`
        SELECT v.id, v.numero_interno, v.patente, v.nombre, v.marca, v.modelo
        FROM flota_vehiculos v
        WHERE v.activo = 1
          AND COALESCE(v.estado_operativo, 'disponible') NOT IN ('en_mantenimiento','fuera_servicio','inactivo')
          AND (v.actividad IS NULL OR v.actividad = '' OR v.actividad = 'ventas')
        ORDER BY v.numero_interno, v.nombre
      `)).rows
      const zonas = await require('../models/zonas.model').listarActivas()
      res.render('pages/ventas/viaje', {
        titulo: 'Venta con Viaje',
        productos, viajesHoy, viajesTodos, choferes, camiones, zonas,
        scripts: ['/js/buscarCliente.js', '/js/formValidation.js', '/js/remitoCheck.js', '/js/ventasViaje.js'],
      })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar la página.')
      res.redirect('/ventas')
    }
  },

  // ── API: ¿ya existe ese remito? (aviso en vivo en los formularios de venta) ──
  async apiRemitoExiste(req, res) {
    try {
      const nro = Number(req.params.nro)
      if (!Number.isInteger(nro) || nro < 1) return res.json({ existe: false })
      const dup = await opConRemito(nro)
      res.json(dup ? { existe: true, op: `OP-${String(dup.nro_op).padStart(4, '0')}` } : { existe: false })
    } catch (err) { console.error(err); res.status(500).json({ error: 'Error' }) }
  },

  // ── API: asignación chofer ↔ camión ────────────────────────────
  // Dado un id de camión, devuelve el chofer que lo tiene asignado (si hay)
  async apiChoferDeCamion(req, res) {
    try {
      const chofer = await AsignacionesModel.choferDeRecurso('camion', req.params.idCamion)
      if (!chofer) return res.json(null)
      return res.json({
        id: chofer.id_empleado,
        nombre: `${chofer.nombre} ${chofer.apellido || ''}`.trim(),
        legajo: chofer.legajo,
      })
    } catch (err) { console.error(err); res.status(500).json({ error: 'Error' }) }
  },

  // Dado un id de empleado/chofer, devuelve el camión que tiene asignado (si hay)
  async apiCamionDeChofer(req, res) {
    try {
      const asig = await AsignacionesModel.recursoActivo(req.params.idChofer, 'camion')
      if (!asig) return res.json(null)
      const camion = (await query(`SELECT id, numero_interno, patente, nombre, marca, modelo FROM flota_vehiculos WHERE id = ?`, [asig.recurso_id])).rows[0]
      return res.json(camion || null)
    } catch (err) { console.error(err); res.status(500).json({ error: 'Error' }) }
  },

  async crearViaje(req, res) {
    try {
      const {
        clienteId, clienteNombre, telefono, fecha, hora, calle, numero,
        productoId, cantidad, precioFlete, precioTotal, editarSubtotal, subtotalManual,
        metodoPago, descripcion, finalizarAhora,
        idChofer, idCamion, zona, obra,
      } = req.body

      // Destino: se exige dirección (calle) u obra, al menos uno.
      if (!(calle || '').trim() && !(obra || '').trim()) {
        req.flash('error', 'Cargá la dirección (calle) o la obra. Al menos uno es obligatorio.')
        return res.redirect(req.get('Referrer') || '/ventas')
      }
      if (metodoPago === 'cuenta_corriente') {
        const errCC = await ClientesModel.errorCuentaCorriente(clienteId || null)
        if (errCC) { req.flash('error', errCC); return res.redirect('/ventas/viaje') }
      }
      if (metodoPago === 'saldo_a_favor') {
        const errSaldo = await ClientesModel.errorSaldoFavor(clienteId || null)
        if (errSaldo) { req.flash('error', errSaldo); return res.redirect('/ventas/viaje') }
      }
      const remito = await leerRemito(req.body.remito)
      if (remito.error) { req.flash('error', remito.error); return res.redirect('/ventas/viaje') }
      let tercero
      try { tercero = await Tercero.leer(req.body, metodoPago) } catch (e) { req.flash('error', e.message); return res.redirect('/ventas/viaje') }

      const esFinalizarAhora = finalizarAhora === 'true'
      // Fechas: compra (define el mes), envío (fecha) y pago (solo si se cobra ahora)
      const compra = leerFechaCompra(req.body)
      if (compra.error) { req.flash('error', compra.error); return res.redirect('/ventas/viaje') }
      let fechaCobro = compra.emision
      if (esFinalizarAhora && req.body.fechaPago !== undefined) {
        const pago = leerFechaPago(req.body.fechaPago)
        if (pago.error) { req.flash('error', pago.error); return res.redirect('/ventas/viaje') }
        fechaCobro = fechaHoraDePago(pago.fecha)
      }
      const destino   = textoDestino({ calle, numero, obra })
      const flete     = Math.max(0, Number(precioFlete) || 0)

      // Precio viaje siempre desde el catálogo, nunca el que mandó el formulario.
      const prod = (await catalogo('viaje', [productoId]))[String(productoId)]
      if (!prod) { req.flash('error', 'Elegí un producto.'); return res.redirect('/ventas/viaje') }
      const cantidadNum = Number(cantidad) || 1
      const errCant = errorCantidad(prod, cantidadNum)
      if (errCant) { req.flash('error', errCant); return res.redirect('/ventas/viaje') }
      const detalle = { id_producto: productoId, cantidad_pedida: cantidadNum, precio_unitario: prod.precio }
      // Salvo que se haya tildado "Editar" en el subtotal o en el precio unitario: ahí
      // manda lo que se cargó (se edita uno u otro; si llegaran los dos, gana el subtotal).
      const subtotalEditado = Number(subtotalManual)
      const precioEditado   = Number(req.body.precioUnitarioManual)
      if (editarSubtotal === '1' && String(subtotalManual ?? '').trim() !== '' && subtotalEditado >= 0) {
        detalle.precio_unitario = subtotalEditado / detalle.cantidad_pedida
      } else if (req.body.editarPrecio === '1' && String(req.body.precioUnitarioManual ?? '').trim() !== '' && precioEditado >= 0) {
        // Precio unitario editado: subtotal = precio × cantidad
        detalle.precio_unitario = precioEditado
      }
      // Total pactado: el que manda el formulario (puede estar editado a mano);
      // si no llegó, productos + flete.
      const total = String(precioTotal ?? '').trim() !== ''
        ? Math.max(0, Number(precioTotal) || 0)
        : detalle.precio_unitario * detalle.cantidad_pedida + flete
      if (metodoPago === 'saldo_a_favor') {
        const errSaldo = await ClientesModel.errorSaldoFavor(clienteId || null, { monto: totalConIva(total, req.body.paraFacturar) })
        if (errSaldo) { req.flash('error', errSaldo); return res.redirect('/ventas/viaje') }
      }

      // Crear OP tipo M con modalidad flete
      const { id: id_op, nro_op, nro_remito } = await VentasModel.crear({
        id_cliente:          clienteId || null,
        cliente_nombre_libre: !clienteId ? clienteNombre : null,
        id_administrativo:   req.session.user.id,
        tipo_op:             'M',
        modalidad:           'flete',
        metodo_pago:         metodoPago || 'efectivo',
        observaciones:       descripcion || '',
        fecha_entrega_planificada: fecha || null,
        fecha_emision:       compra.emision,
        hora_planificada:    hora || null,
        zona:                zona || null,
        obra:                obra || null,
        domicilio: { calle, altura: numero, sin_numero: !numero },
        precio_flete:        flete,
        monto_total:         total,
        nro_remito:          remito.nro,
        detalles: [detalle],
      })
      // Para facturar: se cobra el neto + IVA
      const alicuota = await require('../models/facturacion.model').marcarAlCrear(id_op, req.body.paraFacturar, total, req.body.nroFactura)
      await Tercero.guardarEnOp(id_op, tercero)
      // A cuenta corriente: el cargo aparece en la cuenta del cliente desde que se registra
      // la venta, aunque el viaje quede programado.
      await VentasModel.sincronizarCargoCC(id_op)

      // Asignar chofer y camión si se seleccionaron
      if (idChofer || idCamion) {
        try {
          const { advertencias } = await OperacionesModel.asignar(id_op, {
            id_chofer: idChofer || null,
            id_camion: idCamion || null,
            usuario: req.session.user.id,
          })
          ;(advertencias || []).forEach(a => req.flash('warning', a))
        } catch (e) {
          console.error('asignar chofer/camion:', e)
          req.flash('warning', e.message || 'No se pudo asignar el chofer/camión.')
        }
      }

      if (esFinalizarAhora) {
        await VentasModel.entregar(id_op)
        await TransaccionesModel.crear({
          tipo:            'Venta Viaje',
          id_op_encabezado: id_op,
          nro_remito,
          cliente_id:      clienteId || null,
          cliente:         clienteNombre || 'Sin nombre',
          monto:           conIva(total, alicuota),
          descripcion:     `Viaje a ${destino}`,
          metodo_pago:     metodoPago || 'efectivo',
          fecha:           fechaCobro,
        })
      }

      req.flash('success', `Viaje OP-${String(nro_op).padStart(4,'0')} ${esFinalizarAhora ? 'finalizado' : 'programado'} correctamente.`)
      res.redirect(`/ventas/${id_op}`)
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al crear el viaje.')
      res.redirect('/ventas/viaje')
    }
  },

  // ── Detalle ───────────────────────────────────────────────────
  async detalle(req, res) {
    try {
      const op = await VentasModel.obtener(req.params.id)
      if (!op) { req.flash('error', 'Orden no encontrada.'); return res.redirect('/ventas') }
      const recursos = await OperacionesModel.obtenerRecursos(op.id)
      const choferesDisp = await OperacionesModel.choferesDisponibles()
      if (recursos?.id_chofer && !choferesDisp.some(c => c.id === recursos.id_chofer)) {
        const extra = await OperacionesModel.obtenerChofer(recursos.id_chofer)
        if (extra) choferesDisp.push(extra)
      }
      const solapamiento = req.session.solapamiento?.opId === String(op.id) ? req.session.solapamiento : null
      if (solapamiento) delete req.session.solapamiento
      res.render('pages/ventas/detalle', {
        titulo: `OP-${String(op.nro_op).padStart(4,'0')}`, op,
        estadoPago: (await require('../models/liquidaciones.model').estadosPago([op.id]))[op.id] || null,
        scripts: ['/js/estadoPago.js'],
        facturacion: await require('../models/facturacion.model').estadoOp(op.id),
        recursos, choferesDisp, solapamiento,
        camionesDisp: await OperacionesModel.camionesDisponibles('ventas'),
        recursosEditable: op.estado !== 'anulado' && op.estado !== 'entregado',
      })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar la orden.')
      res.redirect('/ventas')
    }
  },

  // ── Edición de una venta (viaje o cantera), también ya entregada ──
  async editarViaje(req, res) {
    try {
      const viaje = await VentasModel.obtenerViaje(req.params.id)
      if (!viaje) { req.flash('error', 'Viaje no encontrado.'); return res.redirect('/ventas') }
      if (viaje.estado === 'anulado') {
        req.flash('error', 'No se puede editar una venta anulada.')
        return res.redirect(`/ventas/${req.params.id}`)
      }
      const clienteViaje = viaje.id_cliente ? await ClientesModel.obtener(viaje.id_cliente) : null
      res.render('pages/ventas/editar_viaje', {
        titulo: `Editar OP-${String(viaje.nro_op).padStart(4,'0')}`,
        viaje,
        calle: viaje.calle,
        numero: viaje.numero,
        zonas: await require('../models/zonas.model').listarActivas(),
        saldoFavorCliente: Math.max(0, Number(clienteViaje?.saldo) || 0),
      })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar el viaje para editar.')
      res.redirect('/ventas')
    }
  },

  async actualizarViaje(req, res) {
    try {
      const tercero = await Tercero.leer(req.body, req.body.metodoPago)
      const r = await VentasModel.actualizarVenta(req.params.id,
        { ...req.body, tercero, lineas: lineasDeBody(req.body) }, { usuario: req.session.user?.id })
      req.flash('success', !r.entregada ? 'Viaje actualizado.'
        : r.cobroCorregido ? 'Venta actualizada: se corrigieron el cobro, el stock y la cuenta del cliente.'
        : 'Venta actualizada.')
      res.redirect(`/ventas/${req.params.id}`)
    } catch (err) {
      console.error(err)
      req.flash('error', err.message || 'Error al actualizar.')
      res.redirect(`/ventas/${req.params.id}/editar`)
    }
  },

  async despachar(req, res) {
    try {
      await VentasModel.despachar(req.params.id)
      req.flash('success', 'Orden marcada como despachada.')
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al despachar.')
    }
    res.redirect(`/ventas/${req.params.id}`)
  },

  async entregar(req, res) {
    try {
      const op = await VentasModel.obtener(req.params.id)
      if (!op) { req.flash('error', 'Orden no encontrada.'); return res.redirect('/ventas') }
      // Un doble envío del formulario no puede generar otra transacción ni otro cargo
      if (!['pendiente', 'despachado'].includes(op.estado)) {
        req.flash('warning', 'La orden ya estaba entregada o anulada.')
        return res.redirect(`/ventas/${op.id}`)
      }
      // Fecha de pago del cobro de contado (por defecto hoy; no puede ser futura)
      const pago = leerFechaPago(req.body.fechaPago)
      if (pago.error) { req.flash('error', pago.error); return res.redirect(`/ventas/${op.id}`) }
      await VentasModel.entregar(op.id)
      const esViaje = op.modalidad === 'flete'
      const destino = esViaje ? textoDestino({ calle: op.domicilio_calle, numero: op.domicilio_altura, obra: op.obra }) : ''
      // Registrar transacción al entregar
      if (!await TransaccionesModel.existePorOperacion(op.id)) {
        await TransaccionesModel.crear({
          tipo:            esViaje ? 'Venta Viaje' : 'Venta Cantera',
          id_op_encabezado: op.id,
          nro_remito:      op.nro_remito,
          cliente_id:      op.id_cliente,
          cliente:         op.cliente_nombre,
          monto:           op.total,
          // En los viajes el destino va primero, para que la transacción diga adónde se llevó
          descripcion:     esViaje
            ? [destino ? `Viaje a ${destino}` : 'Venta con viaje', op.observaciones].filter(Boolean).join(' — ')
            : (op.observaciones || ''),
          metodo_pago:     op.metodo_pago || 'efectivo',
          fecha:           fechaHoraDePago(pago.fecha),
        })
      }
      // A cuenta corriente: el cargo ya existe desde el alta; esto lo confirma (no duplica)
      await VentasModel.sincronizarCargoCC(op.id)
      req.flash('success', 'Entrega confirmada.')
      res.redirect(`/ventas/${req.params.id}/remito`)
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al confirmar entrega.')
      res.redirect(`/ventas/${req.params.id}`)
    }
  },

  async anular(req, res) {
    try {
      await VentasModel.anular(req.params.id)
      req.flash('warning', 'Orden anulada. Stock pendiente liberado.')
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al anular la orden.')
    }
    res.redirect('/ventas')
  },

  async remito(req, res) {
    try {
      const op = await VentasModel.obtener(req.params.id)
      if (!op) { req.flash('error', 'Orden no encontrada.'); return res.redirect('back') }

      // Si es chofer, solo puede ver remitos de operaciones asignadas a él
      if (req.session.user?.rol === 'chofer') {
        const emp = (await query(
          `SELECT id FROM empleados WHERE id_usuario = ? AND activo = 1`,
          [req.session.user.id]
        )).rows[0]
        if (!emp || Number(op.id_chofer) !== Number(emp.id)) {
          req.flash('error', 'No tenés permiso para ver este remito.')
          return res.redirect('/hoja-de-ruta')
        }
      }

      res.render('pages/ventas/remito', { titulo: `Remito OP-${String(op.nro_op).padStart(4,'0')}`, layout: false, op })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al generar el remito.')
      res.redirect('back')
    }
  },

  // ── Libro de ventas (reporte a nivel de renglón) ─────────────
  async libroForm(req, res) {
    const materiales = await require('../models/productos.model').opcionesFiltro(idsMaterial(req.query.material))
    res.render('pages/ventas/libro', { titulo: 'Libro de ventas', filtros: req.query, materiales, scripts: ['/js/buscarCliente.js', '/js/filtroObra.js'] })
  },

  async libroPDF(req, res) {
    try {
      const ReportesModel = require('../models/reportes.model')
      const ClientesModel = require('../models/clientes.model')
      const { generarLibroVentasPDF } = require('../utils/pdfLibroVentas')
      const { fmtFecha, hoyISO } = require('../utils/fecha')
      const { desde, hasta, clienteId } = req.query
      // Las obras (una o varias) solo filtran si hay cliente: las obras se listan por cliente
      const obra = clienteId ? await ClientesModel.obrasElegidas(clienteId, req.query.obra) : null
      // Material: solo los renglones de esos materiales (ver ReportesModel.libroVentas)
      const material = idsMaterial(req.query.material)
      const materialNombres = await require('../models/productos.model').nombresDe(material)
      const { filas, total } = await ReportesModel.libroVentas({ desde: desde || null, hasta: hasta || null, clienteId: clienteId || null, opIds: obra ? obra.opIds : null, materialIds: material })
      let clienteLabel = null
      if (clienteId) {
        const cli = await ClientesModel.obtener(clienteId)
        clienteLabel = cli ? `${cli.nombre || ''} ${cli.apellido || ''}`.trim() : null
      }
      const periodoLabel = [desde && `desde ${fmtFecha(desde)}`, hasta && `hasta ${fmtFecha(hasta)}`].filter(Boolean).join(' ') || 'Histórico completo'
      return generarLibroVentasPDF(res, {
        filas, total, periodoLabel, clienteLabel, obraLabel: obra ? obra.nombre : null, obraEtiqueta: obra ? obra.etiqueta : null,
        materialLabel: materialNombres.length ? materialNombres.join(', ') : null, materialEtiqueta: materialNombres.length > 1 ? 'Materiales' : 'Material',
        nombreArchivo: clienteId ? `libro-ventas-cliente-${clienteId}` : 'libro-ventas',
      })
    } catch (err) { console.error(err); req.flash('error', 'Error al generar el libro de ventas.'); res.redirect('/ventas/libro') }
  },

  async libroExcel(req, res) {
    try {
      const ReportesModel = require('../models/reportes.model')
      const { generarExcel } = require('../utils/excel')
      const { fmtFecha, hoyISO } = require('../utils/fecha')
      const { desde, hasta, clienteId } = req.query
      const obra = clienteId ? await require('../models/clientes.model').obrasElegidas(clienteId, req.query.obra) : null
      const material = idsMaterial(req.query.material)
      const materialNombres = await require('../models/productos.model').nombresDe(material)
      const { filas, total } = await ReportesModel.libroVentas({ desde: desde || null, hasta: hasta || null, clienteId: clienteId || null, opIds: obra ? obra.opIds : null, materialIds: material })
      // La columna Cliente solo tiene sentido si el libro mezcla varios clientes — si ya
      // está filtrado a uno, se repite igual en las 28 filas y no aporta nada.
      const columnas = [
        { header: 'Fecha', key: 'fecha', width: 12 },
        { header: 'Remito', key: 'nro_remito', width: 10 },
        { header: 'Cant.', key: 'cantidad', width: 8 },
        { header: 'Cód', key: 'cod', width: 8 },
        { header: 'Material', key: 'material', width: 24 },
        ...(clienteId ? [] : [{ header: 'Cliente', key: 'cliente', width: 28 }]),
        { header: 'Obra', key: 'obra', width: 28 },
        { header: 'Precio unit.', key: 'precio_unit', width: 14, money: true },
        { header: 'Importe', key: 'importe', width: 14, money: true },
      ]
      const filasX = filas.map(f => ({ ...f, fecha: fmtFecha(f.fecha) }))
      filasX.push({ material: 'TOTAL', importe: total })
      return generarExcel(res, { titulo: ['Libro de ventas', obra && `${obra.etiqueta}: ${obra.nombre}`, materialNombres.length && `${materialNombres.length > 1 ? 'Materiales' : 'Material'}: ${materialNombres.join(', ')}`].filter(Boolean).join(' — '), columnas, filas: filasX, nombreArchivo: clienteId ? `libro-ventas-cliente-${clienteId}` : 'libro-ventas' })
    } catch (err) { console.error(err); req.flash('error', 'Error al generar el Excel.'); res.redirect('/ventas/libro') }
  },

  // ── API JSON para búsqueda de clientes desde el front ────────
  async buscarClientesApi(req, res) {
    try {
      const { id, dni, nombre } = req.query
      if (!id && !dni && !nombre) return res.json([])
      const resultados = await ClientesModel.buscar({ id, dni, nombre })
      res.json(resultados.map(c => ({
        id: c.id,
        numero: c.numero,
        nombre: c.nombre,
        apellido: c.apellido || '',
        nombreCompleto: ClientesModel.nombreCompleto(c),
        dni: c.dni,
        telefono: c.telefono || c.tel_whatsapp,
        email: c.email,
        zona: c.zona || '',
        domicilio: c.domicilio_ppal || '',
        cuentaCorriente: !!c.cuenta_corriente,
      })))
    } catch (err) {
      console.error(err)
      res.status(500).json({ error: 'Error al buscar clientes.' })
    }
  },

  async crearClienteApi(req, res) {
    try {
      const { nombre, apellido, dni, telefono, email } = req.body
      if (!nombre || !apellido || !telefono) {
        return res.status(400).json({ error: 'Nombre, apellido y teléfono son obligatorios.' })
      }
      const id = await ClientesModel.crear({ nombre, apellido, dni, telefono, email })
      const nuevo = await ClientesModel.obtener(id)
      res.json({
        id: nuevo.id,
        numero: nuevo.numero,
        nombre: nuevo.nombre,
        apellido: nuevo.apellido || '',
        nombreCompleto: ClientesModel.nombreCompleto(nuevo),
        dni: nuevo.dni,
        telefono: nuevo.telefono,
        email: nuevo.email,
        cuentaCorriente: !!nuevo.cuenta_corriente,
      })
    } catch (err) {
      console.error(err)
      res.status(500).json({ error: 'Error al crear el cliente.' })
    }
  },
}

module.exports = VentasController
