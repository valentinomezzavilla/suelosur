'use strict'
// Filtro por MATERIAL (producto) en Liquidaciones y en la Cuenta corriente del cliente: se ven
// las ventas que llevan alguno de los materiales marcados (ninguno = todas), y se combina con
// obra y remito. Corre dentro de la transacción de prueba (ROLLBACK al final).
const prueba = require('./helpers/db')
const datos = require('./helpers/datos')
const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { PassThrough } = require('stream')
const VentasModel = require('../src/models/ventas.model')
const ClientesModel = require('../src/models/clientes.model')
const ProductosModel = require('../src/models/productos.model')
const LiquidacionesModel = require('../src/models/liquidaciones.model')
const { normalizarFiltros, idsMaterial } = require('../src/utils/liquidaciones')
const { renderVista } = require('./helpers/vistas')

const HOY = '2026-10-06'
const filtros = (extra = {}) => normalizarFiltros({ desde: '2026-10-01', hasta: '2026-10-31', ...extra }, HOY)

function llamar(ctrl, accion, { query = {}, params = {}, user }) {
  return new Promise((resolve, reject) => {
    const req = { query, params, body: {}, session: { user }, flash: () => {}, get: () => null }
    const res = { locals: {}, status() { return this }, redirect: (url) => resolve({ url }), render: (vista, data) => resolve({ vista, data }) }
    Promise.resolve(ctrl[accion](req, res)).catch(reject)
  })
}

function resFalso(alTerminar) {
  const s = new PassThrough()
  const partes = []
  s.headers = {}
  s.setHeader = (k, v) => { s.headers[k] = v }
  s.redirect = (url) => alTerminar({ url })
  s.on('data', (c) => partes.push(c))
  s.on('end', () => alTerminar({ pdf: Buffer.concat(partes), headers: s.headers }))
  return s
}

describe('normalizarFiltros: material', () => {
  it('acepta un id, una lista o el objeto del parser de la URL; descarta lo inválido y repetido', () => {
    assert.deepEqual(filtros({ material: '12' }).material, ['12'])
    assert.deepEqual(filtros({ material: ['12', '7', '12'] }).material, ['12', '7'])
    assert.deepEqual(filtros({ material: { 0: '3', 1: '4' } }).material, ['3', '4'])
    assert.deepEqual(filtros({ material: ['abc', '', ' 5 ', '1;DROP', '9'.repeat(19)] }).material, ['5'])
    assert.deepEqual(filtros({}).material, [])
    assert.deepEqual(idsMaterial(undefined), [])
  })

  it('vale también sin cliente (los materiales no son de un cliente)', () => {
    const f = filtros({ material: ['4'] })
    assert.equal(f.clienteId, null)
    assert.deepEqual(f.material, ['4'])
  })
})

describe('filtro por material', () => {
  let user, cliente, otro, A, B, C, opA, opB, opAB, opOtro, obraN

  before(async () => {
    await prueba.abrir()
    const admin = await datos.idAdministrativo()
    user = { id: admin, rol: 'dueno' }
    cliente = await datos.crearCliente({ cuentaCorriente: true })
    otro = await datos.crearCliente({ cuentaCorriente: true })
    const producto = async (nombre) => (await prueba.q(`INSERT INTO productos (nombre) VALUES (?) RETURNING id`, [nombre])).rows[0].id
    A = String(await producto('Arena PRUEBA-MAT')); B = String(await producto('Piedra PRUEBA-MAT')); C = String(await producto('Sin ventas PRUEBA-MAT'))
    const venta = async (id_cliente, obra, detalles) => {
      const total = detalles.reduce((s, d) => s + d.cantidad_pedida * d.precio_unitario, 0)
      const id = (await VentasModel.crear({ id_cliente, id_administrativo: admin, tipo_op: 'M', modalidad: 'flete',
        fecha_emision: '2026-10-05', fecha_entrega_planificada: '2026-10-05', domicilio: { calle: 'Colón', altura: '100' }, obra,
        metodo_pago: 'cuenta_corriente', precio_flete: 0, monto_total: total, detalles })).id
      await VentasModel.sincronizarCargoCC(id)
      return String(id)
    }
    obraN = 'Barrio Norte PRUEBA-MAT'
    opA = await venta(cliente, obraN, [{ id_producto: A, cantidad_pedida: 1, precio_unitario: 1000 }])
    opB = await venta(cliente, 'Barrio Sur PRUEBA-MAT', [{ id_producto: B, cantidad_pedida: 1, precio_unitario: 2000 }])
    // Una venta con los dos materiales: aparece con cualquiera de los dos, completa
    opAB = await venta(cliente, obraN, [{ id_producto: A, cantidad_pedida: 1, precio_unitario: 300 }, { id_producto: B, cantidad_pedida: 2, precio_unitario: 400 }])
    opOtro = await venta(otro, 'Obra de otro', [{ id_producto: A, cantidad_pedida: 1, precio_unitario: 500 }])
  })
  after(() => prueba.cerrar())

  const ids = (r) => r.clientes.flatMap(c => c.operaciones.map(o => String(o.id))).sort()

  it('opIdsDeMaterial: las ventas del cliente con alguno de los materiales (ninguno = sin filtro)', async () => {
    assert.deepEqual((await ClientesModel.opIdsDeMaterial(cliente, [A])).map(String).sort(), [opA, opAB].sort())
    assert.deepEqual((await ClientesModel.opIdsDeMaterial(cliente, [B])).map(String).sort(), [opB, opAB].sort())
    assert.deepEqual((await ClientesModel.opIdsDeMaterial(cliente, [A, B])).map(String).sort(), [opA, opB, opAB].sort())
    assert.deepEqual(await ClientesModel.opIdsDeMaterial(cliente, [C]), [])
    assert.equal(await ClientesModel.opIdsDeMaterial(cliente, []), null)
    // Sin cliente: de todos
    assert.deepEqual((await ClientesModel.opIdsDeMaterial(null, [A])).map(String).sort(), [opA, opAB, opOtro].sort())
  })

  it('opIdsFiltrados: material, obra y remito se cumplen juntos', async () => {
    const obra = await ClientesModel.obrasElegidas(cliente, [ (await ClientesModel.obras(cliente)).find(o => o.nombre === obraN).clave ])
    assert.deepEqual((await ClientesModel.opIdsFiltrados(cliente, obra, '', [])).map(String).sort(), [opA, opAB].sort())
    // Obra Norte (A y AB) + material B → solo la que lleva B
    assert.deepEqual((await ClientesModel.opIdsFiltrados(cliente, obra, '', [B])).map(String), [opAB])
    assert.equal(await ClientesModel.opIdsFiltrados(cliente, null, '', []), null)
  })

  it('Liquidación de un cliente: solo las ventas con el material, completas y sin pagos', async () => {
    const r = await LiquidacionesModel.liquidacion(filtros({ clienteId: String(cliente), material: [B] }))
    assert.deepEqual(ids(r), [opB, opAB].sort())
    const venta = r.clientes[0].operaciones.find(o => String(o.id) === opAB)
    assert.equal(venta.renglones.length, 2, 'la venta se ve entera: con todos sus materiales')
    assert.equal(venta.total, 1100)
    assert.equal(r.clientes[0].pagos, null)
    assert.equal(r.material, 'Piedra PRUEBA-MAT')
    assert.equal(r.materialEtiqueta, 'Material')
    const dos = await LiquidacionesModel.liquidacion(filtros({ clienteId: String(cliente), material: [A, B] }))
    assert.deepEqual(ids(dos), [opA, opB, opAB].sort())
    assert.equal(dos.materialEtiqueta, 'Materiales')
    assert.equal(dos.material, 'Arena PRUEBA-MAT, Piedra PRUEBA-MAT')
  })

  it('Liquidación general (sin cliente): el material filtra a todos los clientes', async () => {
    const r = await LiquidacionesModel.liquidacion(filtros({ material: [A] }))
    assert.deepEqual(ids(r).filter(i => [opA, opAB, opOtro].includes(i)), [opA, opAB, opOtro].sort())
    assert.ok(!ids(r).includes(opB), 'una venta solo de otro material no entra')
    assert.ok(r.clientes.length >= 2)
  })

  it('Liquidación: con un material sin ventas, nada (no cae a "todas")', async () => {
    const r = await LiquidacionesModel.liquidacion(filtros({ clienteId: String(cliente), material: [C] }))
    assert.deepEqual(ids(r), [])
    assert.equal(r.resumen.cantidad, 0)
  })

  it('Liquidación: material + obra', async () => {
    const clave = (await ClientesModel.obras(cliente)).find(o => o.nombre === obraN).clave
    const r = await LiquidacionesModel.liquidacion(filtros({ clienteId: String(cliente), obra: [clave], material: [B] }))
    assert.deepEqual(ids(r), [opAB])
  })

  it('Liquidación: sin material filtra igual que antes', async () => {
    const r = await LiquidacionesModel.liquidacion(filtros({ clienteId: String(cliente) }))
    assert.deepEqual(ids(r), [opA, opB, opAB].sort())
    assert.equal(r.material, null)
    assert.ok(r.clientes[0].pagos, 'sin filtros se siguen mostrando los pagos del período')
  })

  it('opcionesFiltro: materiales vendidos (más los ya elegidos), por nombre', async () => {
    const op = await ProductosModel.opcionesFiltro([])
    const nombres = op.map(o => o.nombre)
    assert.ok(nombres.includes('Arena PRUEBA-MAT') && nombres.includes('Piedra PRUEBA-MAT'))
    assert.ok(!nombres.includes('Sin ventas PRUEBA-MAT'), 'un material que nunca se vendió no se ofrece')
    assert.ok(nombres.indexOf('Arena PRUEBA-MAT') < nombres.indexOf('Piedra PRUEBA-MAT'), 'ordenados por nombre')
    const conElegido = await ProductosModel.opcionesFiltro([C])
    assert.ok(conElegido.some(o => o.clave === C && o.nombre === 'Sin ventas PRUEBA-MAT'))
  })

  it('Liquidaciones (pantalla): casillas marcadas, resumen en el botón y material en el PDF y en los enlaces', async () => {
    const Ctrl = require('../src/controllers/liquidaciones.controller')
    const r = await llamar(Ctrl, 'index', { user, query: { clienteId: String(cliente), material: [A, B], desde: '2026-10-01', hasta: '2026-10-31' } })
    assert.deepEqual(r.data.filtros.material, [A, B])
    assert.deepEqual(ids(r.data.liquidacion), [opA, opB, opAB].sort())
    const html = await renderVista('pages/liquidaciones/index', r.data)
    assert.equal((html.match(/<input type="checkbox" name="material" value="[^"]*" checked>/g) || []).length, 2)
    assert.match(html, /<span class="filtro-obras__texto">2 materiales: Arena PRUEBA-MAT, Piedra PRUEBA-MAT<\/span>/)
    assert.match(html, /<label class="form-label" for="filtroMaterial">Material<\/label>/)
    // El filtro de obra sigue andando al lado, con sus propios ids
    assert.match(html, /<label class="form-label" for="filtroObra">Obra<\/label>/)
    const pdf = html.match(/href="\/liquidaciones\/pdf\?([^"]*)"/)[1]
    assert.deepEqual(new URLSearchParams(pdf.replace(/&amp;/g, '&')).getAll('material'), [A, B])
  })

  it('Liquidaciones (pantalla) sin material: "Todos los materiales" y nada marcado', async () => {
    const Ctrl = require('../src/controllers/liquidaciones.controller')
    const r = await llamar(Ctrl, 'index', { user, query: { clienteId: String(cliente), desde: '2026-10-01', hasta: '2026-10-31' } })
    const html = await renderVista('pages/liquidaciones/index', r.data)
    assert.equal((html.match(/name="material" value="[^"]*" checked/g) || []).length, 0)
    assert.match(html, /name="material" value="/)
    assert.match(html, /<span class="filtro-obras__texto">Todos los materiales<\/span>/)
    assert.doesNotMatch(html, /name="material" value="[^"]*"[^>]*><span>Sin ventas PRUEBA-MAT/)
  })

  it('Cuenta corriente: cargos de las ventas con el material y todos los pagos; tarjetas y PDF con el material', async () => {
    const Ctrl = require('../src/controllers/clientes.controller')
    const r = await llamar(Ctrl, 'cuentaDetalle', { user, params: { id: cliente }, query: { material: [B], desde: '2026-10-01', hasta: '2026-10-31' } })
    assert.equal(r.vista, 'pages/clientes/cuenta_detalle')
    assert.deepEqual(r.data.filtros.material, [B])
    const cargos = r.data.estado.movimientos.filter(m => m.tipo === 'deuda').map(m => String(m.id_op_encabezado))
    assert.deepEqual([...new Set(cargos)].sort(), [opB, opAB].sort())
    assert.equal(r.data.resumenOps.cantidad, 2)
    const html = await renderVista('pages/clientes/cuenta_detalle', r.data)
    assert.equal((html.match(/name="material" value="[^"]*" checked/g) || []).length, 1)
    assert.match(html, /Con material se ven los cargos de las ventas que lo llevan/)
    const pdf = html.match(/href="\/clientes\/cuentas\/\d+\/pdf\?([^"]*)"/)[1]
    assert.deepEqual(new URLSearchParams(pdf.replace(/&amp;/g, '&')).getAll('material'), [B])
  })

  it('Cuenta corriente sin material: ve todo como antes', async () => {
    const Ctrl = require('../src/controllers/clientes.controller')
    const r = await llamar(Ctrl, 'cuentaDetalle', { user, params: { id: cliente }, query: { desde: '2026-10-01', hasta: '2026-10-31' } })
    const cargos = r.data.estado.movimientos.filter(m => m.tipo === 'deuda').map(m => String(m.id_op_encabezado))
    assert.deepEqual([...new Set(cargos)].sort(), [opA, opB, opAB].sort())
    const html = await renderVista('pages/clientes/cuenta_detalle', r.data)
    assert.doesNotMatch(html, /Con material se ven/)
  })

  it('PDF de la liquidación con material: se genera y la cuenta corriente también', async () => {
    const Liq = require('../src/controllers/liquidaciones.controller')
    const pdf = await new Promise((resolve, reject) => {
      const res = resFalso(resolve)
      Promise.resolve(Liq.pdf({ query: { clienteId: String(cliente), material: [A], desde: '2026-10-01', hasta: '2026-10-31' }, flash: () => {} }, res)).catch(reject)
    })
    assert.ok(pdf.pdf && pdf.pdf.slice(0, 4).toString() === '%PDF')
    const Cli = require('../src/controllers/clientes.controller')
    const cuenta = await new Promise((resolve, reject) => {
      const res = resFalso(resolve)
      Promise.resolve(Cli.cuentaPdf({ params: { id: cliente }, query: { material: [A], desde: '2026-10-01', hasta: '2026-10-31' }, flash: () => {} }, res)).catch(reject)
    })
    assert.ok(cuenta.pdf && cuenta.pdf.slice(0, 4).toString() === '%PDF')
  })
})

describe('partials/filtro_material', () => {
  const materiales = [{ clave: '3', nombre: 'Arena' }, { clave: '4', nombre: 'Piedra' }]
  it('con ids propios y el campo "material"; el de obra no se pisa', async () => {
    const html = await renderVista('partials/filtro_material', { materiales, elegidos: ['4'] })
    assert.match(html, /<button type="button" id="filtroMaterial"[^>]*aria-controls="filtroMaterialPanel"/)
    assert.match(html, /<input type="checkbox" name="material" value="4" checked>/)
    assert.match(html, /<input type="checkbox" name="material" value="3" ?>/)
    assert.match(html, /<span class="filtro-obras__texto">Piedra<\/span>/)
    assert.match(html, /data-todas="Todos los materiales" data-plural="materiales"/)
    assert.doesNotMatch(html, /name="obra"/)
  })
})
