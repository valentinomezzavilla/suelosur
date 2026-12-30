'use strict'
// Estaciones de servicio: proveedores marcados como estación con su cuenta de deuda. Las
// cargas (una fila cada una, pendiente o pagada) y los cargos manuales suman; los pagos y las transferencias de
// clientes derivadas a la estación ("Destinado a tercero") restan, una sola vez cada una.
// Corre dentro de la transacción de prueba (ROLLBACK al final: nada queda guardado).
const prueba = require('./helpers/db')
const datos = require('./helpers/datos')
const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const ProveedoresController = require('../src/controllers/proveedores.controller')
const EstacionesController = require('../src/controllers/estaciones.controller')
const ComprasController = require('../src/controllers/compras.controller')
const ClientesController = require('../src/controllers/clientes.controller')
const EstacionesModel = require('../src/models/estaciones.model')
const CombustibleModel = require('../src/models/combustible.model')
const CategoriasEgresoModel = require('../src/models/categoriasEgreso.model')
const TerceroService = require('../src/services/tercero.service')
const EgresosModel = require('../src/models/egresos.model')
const { renderVista } = require('./helpers/vistas')

function llamar(ctrl, accion, { body = {}, params = {}, query = {}, user }) {
  return new Promise((resolve, reject) => {
    const flashes = []
    const req = { body, params, query, session: { user }, flash: (tipo, msg) => flashes.push({ tipo, msg }), get: () => null }
    const res = { locals: {}, redirect: (url) => resolve({ url, flashes }), render: (vista, data) => resolve({ vista, data, flashes }) }
    Promise.resolve(ctrl[accion](req, res)).catch(reject)
  })
}

describe('estaciones de servicio', () => {
  let user, ypf, shell, comun, camion
  const saldo = async (id) => (await EstacionesModel.cuenta(id)).saldo

  before(async () => {
    await prueba.abrir()
    user = { id: await datos.idAdministrativo(), rol: 'dueno' }
    await llamar(ProveedoresController, 'crear', { user, body: { nombre: 'YPF Prueba Ruta 9', es_estacion: '1' } })
    await llamar(ProveedoresController, 'crear', { user, body: { nombre: 'Shell Prueba Centro', es_estacion: '1' } })
    await llamar(ProveedoresController, 'crear', { user, body: { nombre: 'Corralón Prueba' } })
    const id = async (n) => (await prueba.q(`SELECT id FROM proveedores WHERE nombre = ?`, [n])).rows[0].id
    ypf = await id('YPF Prueba Ruta 9'); shell = await id('Shell Prueba Centro'); comun = await id('Corralón Prueba')
    camion = (await prueba.q(`INSERT INTO flota_vehiculos (nombre, patente, tipo_vehiculo) VALUES ('Camión prueba estaciones', 'ZZ999ZZ', 'camion') RETURNING id`)).rows[0].id
  })
  after(() => prueba.cerrar())

  it('solo los proveedores marcados son estaciones; la categoría Combustible pide la estación', async () => {
    const ids = (await EstacionesModel.listar()).map(e => Number(e.id))
    assert.ok(ids.includes(Number(ypf)) && ids.includes(Number(shell)))
    assert.ok(!ids.includes(Number(comun)))
    const comb = await CategoriasEgresoModel.obtenerPorClave('combustible')
    assert.ok(comb.campos.includes('estacion'))
    assert.ok(!comb.campos.includes('proveedor'))
  })

  it('una categoría no puede pedir proveedor y estación a la vez', async () => {
    const idCat = await CategoriasEgresoModel.crear({ etiqueta: 'Gasoil prueba', campos: ['proveedor', 'estacion', 'vehiculo'] })
    assert.deepEqual((await CategoriasEgresoModel.obtener(idCat)).campos, ['estacion', 'vehiculo'])
  })

  it('las cargas de combustible en la estación suman a la deuda', async () => {
    await CombustibleModel.crear({ id_vehiculo: camion, litros: '100', costo_total: '120000', id_proveedor: ypf, fecha: '2026-10-01' })
    await CombustibleModel.crear({ id_vehiculo: camion, litros: '50', costo_total: '60000', id_proveedor: ypf, fecha: '2026-10-05' })
    await CombustibleModel.crear({ id_vehiculo: camion, litros: '10', costo_total: '9999', estacion: 'Otra', fecha: '2026-10-05' })   // sin cuenta
    assert.equal(await saldo(ypf), 180000)
    const c = (await prueba.q(`SELECT estacion FROM combustible WHERE id_proveedor = ? LIMIT 1`, [ypf])).rows[0]
    assert.equal(c.estacion, 'YPF Prueba Ruta 9')
    await assert.rejects(CombustibleModel.crear({ id_vehiculo: camion, litros: '1', costo_total: '1', id_proveedor: comun }), /no existe/)
  })

  it('cargo manual y ajuste a favor; los manuales se pueden borrar', async () => {
    await llamar(EstacionesController, 'agregarMovimiento', { user, params: { id: ypf }, body: { tipo: 'cargo', monto: '20000', descripcion: 'Saldo inicial', fecha: '2026-09-30' } })
    await llamar(EstacionesController, 'agregarMovimiento', { user, params: { id: ypf }, body: { tipo: 'ajuste', monto: '5000', fecha: '2026-10-02' } })
    assert.equal(await saldo(ypf), 195000)
    const ajuste = (await prueba.q(`SELECT id FROM cc_proveedores WHERE id_proveedor = ? AND tipo_movimiento = 'credito'`, [ypf])).rows[0].id
    await llamar(EstacionesController, 'eliminarMovimiento', { user, params: { id: ypf, movId: ajuste } })
    assert.equal(await saldo(ypf), 200000)
  })

  it('transferencia de un cliente derivada a la estación baja la deuda, una sola vez', async () => {
    const t = await TerceroService.leer({ tercero: '1', tercero_categoria: 'combustible', tercero_id_proveedor: String(ypf) }, 'transferencia')
    assert.equal(String(t.id_proveedor), String(ypf))
    const tx = (await prueba.q(`INSERT INTO transacciones (tipo, numero, monto, metodo_pago, cliente) VALUES ('Ajuste', 999001, 50000, 'transferencia', 'Ramos') RETURNING id`)).rows[0].id
    const a = await TerceroService.crearEgreso(t, { monto: 50000, fecha: '2026-10-10', id_transaccion: tx, descripcion: 'Transferencia de Ramos a tercero' })
    const b = await TerceroService.crearEgreso(t, { monto: 50000, fecha: '2026-10-10', id_transaccion: tx, descripcion: 'Transferencia de Ramos a tercero' })
    assert.equal(a, b)
    assert.equal(Number((await prueba.q(`SELECT COUNT(*) AS n FROM egresos WHERE id_transaccion = ?`, [tx])).rows[0].n), 1)
    assert.equal(await saldo(ypf), 150000)
    const mov = (await EstacionesModel.cuenta(ypf)).movimientos.find(m => m.origen === 'transferencia')
    assert.equal(mov.haber, 50000)
  })

  it('pago de cuenta corriente de un cliente derivado a la estación', async () => {
    const cliente = await datos.crearCliente({ cuentaCorriente: true, saldo: -80000 })
    await llamar(ClientesController, 'abonar', { user, params: { id: cliente }, body: {
      monto: '30000', metodo_pago: 'transferencia', tercero: '1', tercero_categoria: 'combustible', tercero_id_proveedor: String(shell),
    } })
    assert.equal(await saldo(shell), -30000)   // sin cargas todavía: queda a favor
    const e = (await prueba.q(`SELECT * FROM egresos WHERE id_proveedor = ? AND origen = 'tercero'`, [shell])).rows
    assert.equal(e.length, 1)
    assert.ok(e[0].id_movimiento_cuenta)
  })

  it('la transferencia a Combustible exige una estación válida', async () => {
    await assert.rejects(TerceroService.leer({ tercero: '1', tercero_categoria: 'combustible' }, 'transferencia'), /estación de servicio/)
    await assert.rejects(TerceroService.leer({ tercero: '1', tercero_categoria: 'combustible', tercero_id_proveedor: String(comun) }, 'transferencia'), /no es válida/)
    const op = await TerceroService.opciones()
    assert.ok(op.estaciones.some(e => Number(e.id) === Number(ypf)))
    assert.ok(!op.estaciones.some(e => Number(e.id) === Number(comun)))
    assert.ok(op.categorias.find(c => c.clave === 'combustible').campos.includes('estacion'))
  })

  it('pago desde la cuenta de la estación y desde Compras / Pagos', async () => {
    const r = await llamar(EstacionesController, 'registrarPago', { user, params: { id: ypf }, body: { monto: '40000', metodo_pago: 'efectivo', fecha: '2026-10-12', descripcion: 'factura 123' } })
    assert.equal(r.url, `/proveedores/estaciones/${ypf}`)
    assert.equal(await saldo(ypf), 110000)
    const e = (await prueba.q(`SELECT * FROM egresos WHERE id_proveedor = ? AND origen = 'manual' ORDER BY id DESC LIMIT 1`, [ypf])).rows[0]
    assert.equal(e.categoria, 'combustible')
    assert.match(e.descripcion, /Pago a YPF Prueba Ruta 9 — factura 123/)

    // Una carga pagada en el momento: no cambia la deuda
    await llamar(ComprasController, 'crear', { user, body: { categoria: 'combustible', fecha: '2026-10-13', monto: '10000', litros: '5', metodo_pago: 'efectivo', id_proveedor: String(ypf), id_vehiculo: 'otro', id_chofer: 'otro' } })
    assert.equal(await saldo(ypf), 110000)
  })

  it('la cuenta filtrada por fechas arrastra el saldo anterior; el resumen lista la deuda', async () => {
    const c = await EstacionesModel.cuenta(ypf, { desde: '2026-10-05', hasta: '2026-10-10' })
    // Antes del 5/10: cargo 20.000 + carga 120.000 = 140.000
    assert.equal(c.saldoAnterior, 140000)
    assert.deepEqual(c.movimientos.map(m => m.origen), ['carga', 'transferencia'])
    assert.equal(c.movimientos.at(-1).saldo, 150000)
    const r = (await EstacionesModel.resumen()).find(e => Number(e.id) === Number(ypf))
    assert.equal(r.saldo, 110000)
    const v = await llamar(EstacionesController, 'cuenta', { user, params: { id: ypf }, query: { desde: '2026-10-05' } })
    assert.equal(v.vista, 'pages/proveedores/estacion_cuenta')
    assert.equal(v.data.total.saldo, 110000)
    const noEst = await llamar(EstacionesController, 'cuenta', { user, params: { id: comun } })
    assert.equal(noEst.url, '/proveedores/estaciones')
  })

  it('cada carga es una sola fila con su estado: pendiente suma a la deuda y al pagarla cambia de estado', async () => {
    const cargar = (extra) => llamar(ComprasController, 'crear', { user, body: { categoria: 'combustible', fecha: '2026-10-20', monto: '70000', litros: '35',
      metodo_pago: 'efectivo', id_proveedor: String(ypf), id_vehiculo: 'otro', id_chofer: 'otro', pendiente_pago: '1', nro_factura: 'F-UNICA', ...extra } })
    const antes = await EstacionesModel.cuenta(ypf)
    await cargar()
    const filas = async () => (await EstacionesModel.cuenta(ypf)).movimientos.filter(m => /F-UNICA/.test(m.descripcion))
    assert.deepEqual((await filas()).map(m => [m.origen, m.estado, m.debe, m.haber]), [['carga', 'pendiente', 70000, 0]])
    const con = await EstacionesModel.cuenta(ypf)
    assert.equal(con.saldo, antes.saldo + 70000)
    assert.equal(con.pendientes, antes.pendientes + 1)

    await EgresosModel.marcarPagado((await filas())[0].id_egreso, { fecha: '2026-10-25', metodo_pago: 'efectivo' })
    assert.deepEqual((await filas()).map(m => [m.origen, m.estado, m.debe, m.haber]), [['carga', 'pagada', 70000, 70000]])
    const pagada = await EstacionesModel.cuenta(ypf)
    assert.equal(pagada.saldo, antes.saldo)
    assert.equal(pagada.pagadas, antes.pagadas + 1)
    assert.equal(pagada.cargas, pagada.pagadas + pagada.pendientes)
    assert.equal(Math.round(pagada.pendientesMonto + pagada.cargos - pagada.pagosCuenta), pagada.saldo)
  })

  it('las tarjetas y las tablas se dibujan con las cifras de la estación', async () => {
    const idx = await llamar(EstacionesController, 'index', { user })
    const e = idx.data.estaciones.find(x => Number(x.id) === Number(ypf))
    const c = await EstacionesModel.cuenta(ypf)
    for (const k of ['cargas', 'pagadas', 'pendientes', 'litros', 'pagosCuenta', 'saldo']) assert.equal(e[k], c[k], k)
    const inicio = await renderVista(idx.vista, idx.data)
    for (const t of ['Deuda total', 'Cargas pagadas', 'Cargas pendientes', 'Litros cargados', 'Pagos a cuenta']) assert.match(inicio, new RegExp(t))
    const v = await llamar(EstacionesController, 'cuenta', { user, params: { id: ypf } })
    const html = await renderVista(v.vista, v.data)
    assert.equal(html.match(/F-UNICA/g).length, 1)
    assert.match(html, new RegExp(`Cargas de combustible \\(${c.cargas}\\)`))
  })

  it('busca por N° de factura o remito dentro de la estación, sin cambiar las cifras', async () => {
    await llamar(ComprasController, 'crear', { user, body: { categoria: 'combustible', fecha: '2026-11-03', monto: '1000', litros: '1', metodo_pago: 'efectivo',
      id_proveedor: String(ypf), id_vehiculo: 'otro', id_chofer: 'otro', pendiente_pago: '1', nro_factura: '0003-00076282', nro_remito: 'R-5566' } })
    const ver = async (query) => { const v = await llamar(EstacionesController, 'cuenta', { user, params: { id: ypf }, query }); return { ...v, html: await renderVista(v.vista, v.data) } }
    for (const buscar of ['76282', '0003 00076282', 'r5566']) {
      const v = await ver({ buscar })
      assert.deepEqual(v.data.encontrados.filter(m => m.origen === 'carga').map(m => m.nro_factura), ['0003-00076282'], buscar)
      assert.match(v.html, new RegExp(`Cargas de combustible \\(1 de ${v.data.cuenta.cargas}\\)`))
    }
    assert.deepEqual((await ver({ buscar: 'factura 123' })).data.encontrados.map(m => m.origen), ['pago'])
    assert.equal((await ver({ buscar: '76282', hasta: '2026-10-31' })).data.encontrados.length, 0)
    assert.match((await ver({ buscar: '<b>x' })).html, /con la factura o el remito «&lt;b&gt;x»/)
    const todo = await ver({})
    assert.equal(todo.data.encontrados.length, todo.data.cuenta.movimientos.length)
  })

  it('el inicio filtra las cifras por fecha; la deuda sigue siendo la actual', async () => {
    const ver = async (query) => { const v = await llamar(EstacionesController, 'index', { user, query }); return { ...v, e: v.data.estaciones.find(x => Number(x.id) === Number(ypf)) } }
    const todo = await ver({}), nov = await ver({ desde: '2026-11-01', hasta: '2026-11-30' })
    assert.equal(nov.e.cargas, 1)
    assert.equal(nov.e.pendientesMonto, 1000)
    assert.equal(nov.e.saldo, todo.e.saldo)
    assert.ok(todo.e.cargas > 1)
    const html = await renderVista(nov.vista, nov.data)
    assert.match(html, /name="desde"[^>]*value="2026-11-01"/)
    assert.match(html, new RegExp(`/proveedores/estaciones/${ypf}\\?desde=2026-11-01&amp;hasta=2026-11-30`))
    assert.equal((await ver({ desde: 'cualquiera' })).e.cargas, todo.e.cargas)
  })

  describe('lo que no impacta en la cuenta se ve con su motivo', () => {
    const FlotaController = require('../src/controllers/flota.controller')
    const TransaccionesController = require('../src/controllers/transacciones.controller')
    const VentasModel = require('../src/models/ventas.model')
    const TransaccionesModel = require('../src/models/transacciones.model')
    const buscar = async (texto) => (await EstacionesModel.sinImpactar()).filter(m => m.detalle.includes(texto))
    const carga = (extra) => EgresosModel.crear({ fecha: '2026-11-10', categoria: 'combustible', monto: 700, ...extra })

    it('carga sin estación y a nombre de un proveedor que no es estación', async () => {
      await carga({ descripcion: 'SIN-EST', id_vehiculo: camion })
      const [sin] = await buscar('SIN-EST')
      assert.equal(sin.tipo, 'carga'); assert.match(sin.motivo, /No tiene estación elegida/); assert.match(sin.link, /^\/compras\/\d+\/editar$/)
      const repetido = (await prueba.q(`INSERT INTO proveedores (nombre) VALUES (' ypf prueba ruta 9') RETURNING id`)).rows[0].id
      const antes = await saldo(ypf)
      await EgresosModel.crear({ fecha: '2026-11-11', categoria: 'proveedor', monto: 900, descripcion: 'REPETIDO', id_proveedor: repetido })
      const [rep] = await buscar('REPETIDO')
      assert.equal(rep.tipo, 'pago'); assert.equal(String(rep.id_estacion), String(ypf)); assert.match(rep.motivo, /mismo nombre/)
      assert.equal(await saldo(ypf), antes)
      // Lo que sí está en la cuenta, y lo que no es combustible, no aparece
      await carga({ descripcion: 'EN-CUENTA', id_vehiculo: camion, id_proveedor: ypf })
      await EgresosModel.crear({ fecha: '2026-11-11', categoria: 'proveedor', monto: 5, descripcion: 'AJENO', id_proveedor: comun })
      assert.equal((await buscar('EN-CUENTA')).length + (await buscar('AJENO')).length, 0)
    })

    it('transferencia a la estación en un viaje sin entregar: sale de la lista cuando se cobra', async () => {
      const id_cliente = await datos.crearCliente()
      const producto = (await prueba.q(`INSERT INTO productos (nombre) VALUES ('Arena prueba') RETURNING id`)).rows[0].id
      const op = (await prueba.q(`INSERT INTO op_encabezado (id_cliente, id_administrativo, tipo_op, nro_op, estado, modalidad, metodo_pago, fecha_emision, tercero)
        VALUES (?, ?, 'M', 987654, 'pendiente', 'flete', 'transferencia', '2026-11-12', ?) RETURNING id`,
        [id_cliente, user.id, JSON.stringify({ categoria: 'proveedor', id_proveedor: String(shell) })])).rows[0].id
      await prueba.q(`INSERT INTO op_detalle_material (id_orden_pedido, id_producto, cantidad_pedida, precio_unitario) VALUES (?, ?, 2, 80000)`, [op, producto])
      const [m] = await buscar('OP-987654')
      assert.equal(m.monto, 160000); assert.match(m.motivo, /sin entregar/); assert.equal(m.link, `/ventas/${op}`)
      const v = await llamar(EstacionesController, 'cuenta', { user, params: { id: shell } })
      assert.match(await renderVista(v.vista, v.data), /OP-987654/)
      const otra = await llamar(EstacionesController, 'cuenta', { user, params: { id: ypf } })
      assert.doesNotMatch(await renderVista(otra.vista, otra.data), /OP-987654/)

      await prueba.q(`UPDATE op_encabezado SET tercero = ? WHERE id = ?`, [JSON.stringify({ categoria: 'combustible', concepto: 'SHELL' }), op])
      assert.match((await buscar('OP-987654'))[0].motivo, /Además no tiene estación elegida/)

      await prueba.q(`UPDATE op_encabezado SET tercero = ? WHERE id = ?`, [JSON.stringify({ categoria: 'combustible', id_proveedor: String(shell) }), op])
      const antes = await saldo(shell)
      await VentasModel.entregar(op)
      assert.match((await buscar('OP-987654'))[0].motivo, /no tiene el cobro registrado/)
      await TransaccionesModel.crear({ tipo: 'Venta Viaje', id_op_encabezado: op, cliente_id: id_cliente, monto: 160000, metodo_pago: 'transferencia' })
      assert.equal((await buscar('OP-987654')).length, 0)
      assert.equal(await saldo(shell), antes - 160000)
    })

    it('la lista respeta el período y se dibuja en el inicio', async () => {
      assert.ok((await EstacionesModel.sinImpactar({ desde: '2026-11-11', hasta: '2026-11-11' })).every(m => String(m.fecha).startsWith('2026-11-11')))
      const v = await llamar(EstacionesController, 'index', { user })
      const html = await renderVista(v.vista, v.data)
      assert.match(html, /No impactan en la cuenta/); assert.match(html, /SIN-EST/)
    })

    it('la ficha del camión muestra también las cargas que están solo en Compras, sin sumarlas al consumo', async () => {
      const query = { tab: 'combustible', preset: 'rango', fechaDesde: '2026-11-01', fechaHasta: '2026-11-30' }
      const antes = (await CombustibleModel.resumen(camion, { desde: '2026-11-01', hasta: '2026-11-30' })).litros
      await carga({ id_vehiculo: camion, id_proveedor: ypf, nro_factura: 'SOLO-COMPRAS', litros: 100 })
      const v = await llamar(FlotaController, 'detalle', { user, params: { id: camion }, query })
      const html = await renderVista(v.vista, v.data)
      assert.equal(html.match(/SOLO-COMPRAS/g).length, 1); assert.match(html, /No suma al consumo/)
      assert.equal(v.data.resumenComb.litros, antes)
    })

    it('Transacciones avisa las cargas pendientes de pago del período', async () => {
      const query = { preset: 'rango', fechaDesde: '2026-11-20', fechaHasta: '2026-11-20' }
      const ver = async (extra) => { const v = await llamar(TransaccionesController, 'index', { user, query: { ...query, ...extra } }); return renderVista(v.vista, v.data) }
      assert.doesNotMatch(await ver(), /pendientes de pago/)
      await carga({ fecha: '2026-11-20', id_proveedor: ypf, pendiente_pago: true })
      assert.match(await ver(), /1 carga\(s\) de combustible por \$700/)
      assert.doesNotMatch(await ver({ categoria: 'ventas' }), /pendientes de pago/)
    })
  })
})
