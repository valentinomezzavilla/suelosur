'use strict'
// Compras "Pendiente de pago": se registran con el check, aparecen en Compras / Pagos marcadas
// como pendientes, se filtran por estado, no cuentan como dinero que salió y se pueden pagar.
const prueba = require('./helpers/db')
const datos = require('./helpers/datos')
const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { renderVista } = require('./helpers/vistas')
const ComprasController = require('../src/controllers/compras.controller')
const EgresosModel = require('../src/models/egresos.model')

function llamar(accion, { body = {}, params = {}, query = {}, user }) {
  return new Promise((resolve, reject) => {
    const flashes = []
    const req = { body, params, query, session: { user }, flash: (tipo, msg) => flashes.push({ tipo, msg }), get: () => null }
    const res = { locals: {}, redirect: (url) => resolve({ url, flashes }), render: (vista, data) => resolve({ vista, data, flashes }) }
    Promise.resolve(ComprasController[accion](req, res)).catch(reject)
  })
}

let user
before(async () => { await prueba.abrir(); user = { id: await datos.idAdministrativo(), rol: 'dueno' } })
after(() => prueba.cerrar())

describe('compras pendientes de pago', () => {
  let idMaterial, idPagado

  before(async () => {
    const producto = (await prueba.q(`INSERT INTO productos (nombre, unidad_medida, activo) VALUES ('Arena pendiente', 'tn', 1) RETURNING id`)).rows[0].id
    await prueba.q(`INSERT INTO stock (id_producto, cantidad_actual) VALUES (?, 0) ON CONFLICT DO NOTHING`, [producto])
    await llamar('crear', { user, body: { categoria: 'material', fecha: '2026-10-10', id_producto: String(producto),
      cantidad: '10', costo_unitario: '1000', costo_flete: '0', descripcion: 'Sin pagar', pendiente_pago: '1' } })
    idMaterial = (await prueba.q(`SELECT id FROM egresos WHERE descripcion = 'Sin pagar'`)).rows[0].id
    await llamar('crear', { user, body: { categoria: 'material', fecha: '2026-10-10', id_producto: String(producto),
      cantidad: '1', costo_unitario: '500', costo_flete: '0', descripcion: 'Ya pagada' } })
    idPagado = (await prueba.q(`SELECT id FROM egresos WHERE descripcion = 'Ya pagada'`)).rows[0].id
  })

  it('el check deja la compra pendiente (y el stock igual ingresa)', async () => {
    assert.equal(Number((await EgresosModel.obtener(idMaterial)).pendiente_pago), 1)
    assert.equal(Number((await EgresosModel.obtener(idPagado)).pendiente_pago), 0)
  })

  it('se filtra por estado y el total no cuenta lo pendiente', async () => {
    const f = { fechaDesde: '2026-10-10', fechaHasta: '2026-10-10' }
    const pend = await EgresosModel.listar({ ...f, estadoPago: 'pendiente' })
    assert.deepEqual(pend.map(e => e.id), [idMaterial])
    const r = await EgresosModel.resumen(f)
    assert.equal(r.pendiente, 10000)
    assert.equal(r.pendienteCount, 1)
    assert.equal(r.total, 500)
  })

  it('el listado muestra la distinción y el botón de pagar', async () => {
    const v = await llamar('index', { user, query: { estadoPago: 'pendiente', fechaDesde: '2026-10-10', fechaHasta: '2026-10-10' } })
    const html = await renderVista(v.vista, { ...v.data, scripts: [] })
    assert.match(html, /Pendiente de pago/)
    assert.match(html, /btn-pagar-compra/)
  })

  it('el formulario de alta ofrece el check', async () => {
    const v = await llamar('nueva', { user, query: {} })
    const html = await renderVista(v.vista, { ...v.data, scripts: [] })
    assert.match(html, /name="pendiente_pago"/)
  })

  it('marcar como pagada la saca de pendientes', async () => {
    const r = await llamar('marcarPagado', { user, params: { id: idMaterial }, body: { fecha: '2026-10-12', metodo_pago: 'efectivo' } })
    assert.equal(r.flashes[0].tipo, 'success')
    const e = await EgresosModel.obtener(idMaterial)
    assert.equal(Number(e.pendiente_pago), 0)
    assert.equal(e.fecha, '2026-10-12')
    assert.equal(e.metodo_pago, 'efectivo')
    const otra = await llamar('marcarPagado', { user, params: { id: idMaterial }, body: {} })
    assert.equal(otra.flashes[0].tipo, 'error')
  })
})
