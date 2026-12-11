'use strict'
// Filtro por MATERIAL en Ventas, Facturación y en el Libro de ventas / Reporte de cliente.
// Ventas y Facturación filtran por operación (como Liquidaciones); el Libro es por renglón:
// solo salen los renglones de los materiales marcados. Corre dentro de la transacción de
// prueba (ROLLBACK al final).
const prueba = require('./helpers/db')
const datos = require('./helpers/datos')
const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { PassThrough } = require('stream')
const VentasModel = require('../src/models/ventas.model')
const ClientesModel = require('../src/models/clientes.model')
const ReportesModel = require('../src/models/reportes.model')
const { renderVista } = require('./helpers/vistas')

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

const enlaces = (html, re) => new URLSearchParams(html.match(re)[1].replace(/&amp;/g, '&'))

describe('filtro por material: Ventas, Facturación y Libro de ventas', () => {
  let user, cliente, A, B, opA, opB, opAB, obraN

  before(async () => {
    await prueba.abrir()
    const admin = await datos.idAdministrativo()
    user = { id: admin, rol: 'dueno' }
    cliente = await datos.crearCliente({ cuentaCorriente: true })
    const producto = async (nombre) => String((await prueba.q(`INSERT INTO productos (nombre) VALUES (?) RETURNING id`, [nombre])).rows[0].id)
    A = await producto('Arena PRUEBA-PANT'); B = await producto('Piedra PRUEBA-PANT')
    obraN = 'Barrio Norte PRUEBA-PANT'
    const venta = async (obra, flete, detalles) => {
      const sub = detalles.reduce((s, d) => s + d.cantidad_pedida * d.precio_unitario, 0)
      const id = (await VentasModel.crear({ id_cliente: cliente, id_administrativo: admin, tipo_op: 'M', modalidad: 'flete',
        fecha_emision: '2026-10-05', fecha_entrega_planificada: '2026-10-05', domicilio: { calle: 'Colón', altura: '100' }, obra,
        metodo_pago: 'cuenta_corriente', precio_flete: flete, monto_total: sub + flete, detalles })).id
      await VentasModel.sincronizarCargoCC(id)
      return String(id)
    }
    opA = await venta(obraN, 100, [{ id_producto: A, cantidad_pedida: 1, precio_unitario: 1000 }])
    opB = await venta('Barrio Sur PRUEBA-PANT', 0, [{ id_producto: B, cantidad_pedida: 1, precio_unitario: 2000 }])
    opAB = await venta(obraN, 50, [{ id_producto: A, cantidad_pedida: 1, precio_unitario: 300 }, { id_producto: B, cantidad_pedida: 2, precio_unitario: 400 }])
    // Para Facturación: las tres marcadas "para facturar"
    await prueba.q(`UPDATE op_encabezado SET para_facturar = 1 WHERE id = ANY(?::bigint[])`, [[opA, opB, opAB].map(Number)])
  })
  after(() => prueba.cerrar())

  const rango = { preset: 'rango', fechaDesde: '2026-10-01', fechaHasta: '2026-10-31' }
  const idsDe = (ops) => ops.map(o => String(o.id)).sort()

  // ── ClientesModel.opIdsConMaterial ─────────────────────────────
  it('opIdsConMaterial: respeta la obra elegida y no cambia nada sin material', async () => {
    const sel = await ClientesModel.seleccionFiltro(String(cliente), [])
    assert.equal(await ClientesModel.opIdsConMaterial(sel, []), sel.opIds)
    assert.deepEqual((await ClientesModel.opIdsConMaterial(sel, [B])).map(String).sort(), [opB, opAB].sort())
    const clave = (await ClientesModel.obras(cliente)).find(o => o.nombre === obraN).clave
    const conObra = await ClientesModel.seleccionFiltro(String(cliente), [clave])
    assert.deepEqual((await ClientesModel.opIdsConMaterial(conObra, [B])).map(String), [opAB])
    // Sin cliente: el material filtra a todos
    const sinCliente = await ClientesModel.seleccionFiltro('', [])
    assert.ok((await ClientesModel.opIdsConMaterial(sinCliente, [A])).map(String).includes(opA))
  })

  // ── Ventas ─────────────────────────────────────────────────────
  it('Ventas: solo las ventas con el material; pestañas, orden y paginación lo conservan', async () => {
    const Ctrl = require('../src/controllers/ventas.controller')
    const r = await llamar(Ctrl, 'index', { user, query: { ...rango, clienteId: String(cliente), material: [B] } })
    assert.equal(r.vista, 'pages/ventas/index')
    assert.deepEqual(idsDe(r.data.ops), [opB, opAB].sort())
    assert.deepEqual(r.data.filtros.material, [B])
    // Las tarjetas por estado siguen el mismo filtro
    assert.equal(r.data.resumen.reduce((s, x) => s + Number(x.total), 0), 2)
    const html = await renderVista(r.vista, { ...r.data, user })
    assert.equal((html.match(/name="material" value="[^"]*" checked/g) || []).length, 1)
    assert.match(html, /<span class="filtro-obras__texto">Piedra PRUEBA-PANT<\/span>/)
    // Una pestaña por estado y un encabezado ordenable llevan el material
    const tab = enlaces(html, /href="(\/ventas\?estado=pendiente[^"]*)"/)
    assert.deepEqual(tab.getAll('material'), [B])
    const orden = enlaces(html, /href="(\/ventas\?[^"]*sort=[^"]*)"/)
    assert.deepEqual(orden.getAll('material'), [B])
    // El filtro de obra convive con el de material
    assert.match(html, /for="filtroObra">Obra</)
    assert.match(html, /for="filtroMaterial">Material</)
  })

  it('Ventas: dos materiales = las que llevan alguno; sin material, todas; material sin ventas, ninguna', async () => {
    const Ctrl = require('../src/controllers/ventas.controller')
    const dos = await llamar(Ctrl, 'index', { user, query: { ...rango, clienteId: String(cliente), material: [A, B] } })
    assert.deepEqual(idsDe(dos.data.ops), [opA, opB, opAB].sort())
    const todas = await llamar(Ctrl, 'index', { user, query: { ...rango, clienteId: String(cliente) } })
    assert.deepEqual(idsDe(todas.data.ops), [opA, opB, opAB].sort())
    const rara = await llamar(Ctrl, 'index', { user, query: { ...rango, clienteId: String(cliente), material: ['999999999'] } })
    assert.deepEqual(rara.data.ops, [])
  })

  // ── Facturación ────────────────────────────────────────────────
  it('Facturación: solo las operaciones con el material; las pestañas y el Excel lo conservan', async () => {
    const Ctrl = require('../src/controllers/facturacion.controller')
    const r = await llamar(Ctrl, 'index', { user, query: { clienteId: String(cliente), material: [A] } })
    assert.equal(r.vista, 'pages/facturacion/index')
    assert.deepEqual(idsDe(r.data.lista), [opA, opAB].sort())
    assert.deepEqual(r.data.filtros.material, [A])
    const html = await renderVista(r.vista, r.data)
    assert.equal((html.match(/name="material" value="[^"]*" checked/g) || []).length, 1)
    const tab = enlaces(html, /href="(\/facturacion\?tab=facturado[^"]*)"/)
    assert.deepEqual(tab.getAll('material'), [A])
    const excel = enlaces(html, /href="(\/facturacion\/exportar\/excel\?[^"]*)"/)
    assert.deepEqual(excel.getAll('material'), [A])
  })

  it('Facturación: material + obra, y sin material trae todas', async () => {
    const Ctrl = require('../src/controllers/facturacion.controller')
    const clave = (await ClientesModel.obras(cliente)).find(o => o.nombre === obraN).clave
    const r = await llamar(Ctrl, 'index', { user, query: { clienteId: String(cliente), obra: [clave], material: [B] } })
    assert.deepEqual(idsDe(r.data.lista), [opAB])
    const todas = await llamar(Ctrl, 'index', { user, query: { clienteId: String(cliente) } })
    assert.deepEqual(idsDe(todas.data.lista), [opA, opB, opAB].sort())
    // Sin cliente: el material también filtra
    const sinCli = await llamar(Ctrl, 'index', { user, query: { material: [B] } })
    assert.ok(idsDe(sinCli.data.lista).includes(opB) && !idsDe(sinCli.data.lista).includes(opA))
  })

  // ── Libro de ventas / Reporte de cliente (por renglón) ─────────
  it('Libro: solo los renglones del material, sin flete (el total es el de esos renglones)', async () => {
    const { filas, total } = await ReportesModel.libroVentas({ clienteId: cliente, desde: '2026-10-01', hasta: '2026-10-31', materialIds: [B] })
    assert.deepEqual(filas.map(f => f.material).sort(), ['Piedra PRUEBA-PANT', 'Piedra PRUEBA-PANT'])
    assert.equal(filas.length, 2)
    assert.equal(total, 2000 + 800, 'la venta con arena y piedra aporta solo su renglón de piedra')
    const dos = await ReportesModel.libroVentas({ clienteId: cliente, desde: '2026-10-01', hasta: '2026-10-31', materialIds: [A, B] })
    assert.equal(dos.filas.length, 4)
    assert.equal(dos.total, 1000 + 2000 + 300 + 800)
    assert.ok(!dos.filas.some(f => f.material === 'Flete'))
  })

  it('Libro sin material: igual que antes (con flete)', async () => {
    const { filas, total } = await ReportesModel.libroVentas({ clienteId: cliente, desde: '2026-10-01', hasta: '2026-10-31' })
    assert.ok(filas.some(f => f.material === 'Flete'))
    assert.equal(total, 1000 + 100 + 2000 + 300 + 800 + 50)
  })

  it('Libro: obra + material, y con material no se mezclan alquileres', async () => {
    const clave = (await ClientesModel.obras(cliente)).find(o => o.nombre === obraN).clave
    const obra = await ClientesModel.obrasElegidas(cliente, [clave])
    const r = await ReportesModel.libroVentas({ clienteId: cliente, opIds: obra.opIds, materialIds: [B] })
    assert.equal(r.filas.length, 1)
    assert.equal(r.total, 800)
  })

  it('Libro y Reporte (pantallas): casillas de material; el PDF y el Excel se generan con el filtro', async () => {
    const Ctrl = require('../src/controllers/ventas.controller')
    const libro = await llamar(Ctrl, 'libroForm', { user, query: { material: [A] } })
    const html = await renderVista(libro.vista, { ...libro.data, user })
    assert.match(html, /for="filtroMaterial">Material</)
    assert.equal((html.match(/name="material" value="[^"]*" checked/g) || []).length, 1)

    const Cli = require('../src/controllers/clientes.controller')
    const rep = await llamar(Cli, 'reporteForm', { user, params: { id: cliente } })
    assert.equal(rep.vista, 'pages/clientes/reporte')
    const htmlRep = await renderVista(rep.vista, { ...rep.data, user })
    assert.match(htmlRep, /<h3 class="form-section__title">Material<\/h3>/)
    assert.match(htmlRep, /name="material" value="/)
    assert.match(htmlRep, /id="filtroObra"/)
    assert.match(htmlRep, /id="filtroMaterial"/)

    const pdf = await new Promise((resolve, reject) => {
      const res = resFalso(resolve)
      Promise.resolve(Ctrl.libroPDF({ query: { clienteId: String(cliente), material: [B], desde: '2026-10-01', hasta: '2026-10-31' }, flash: () => {} }, res)).catch(reject)
    })
    assert.equal(pdf.pdf.slice(0, 4).toString(), '%PDF')

    const excel = await new Promise((resolve, reject) => {
      const res = new PassThrough(); const partes = []
      res.headers = {}; res.setHeader = (k, v) => { res.headers[k] = v }; res.redirect = (url) => resolve({ url })
      res.on('data', c => partes.push(c)); res.on('end', () => resolve({ buf: Buffer.concat(partes), headers: res.headers }))
      Promise.resolve(Ctrl.libroExcel({ query: { clienteId: String(cliente), material: [B], desde: '2026-10-01', hasta: '2026-10-31' }, flash: () => {} }, res)).catch(reject)
    })
    assert.ok(excel.buf && excel.buf.length > 500, 'el Excel se genera')
  })

  it('Facturación: el Excel exportado se genera con material', async () => {
    const Ctrl = require('../src/controllers/facturacion.controller')
    const r = await new Promise((resolve, reject) => {
      const res = new PassThrough(); const partes = []
      res.headers = {}; res.setHeader = (k, v) => { res.headers[k] = v }; res.redirect = (url) => resolve({ url }); res.status = () => res
      res.on('data', c => partes.push(c)); res.on('end', () => resolve({ buf: Buffer.concat(partes), headers: res.headers }))
      Promise.resolve(Ctrl.exportar({ params: { formato: 'excel' }, query: { tab: 'pendiente', clienteId: String(cliente), material: [A] }, flash: () => {} }, res)).catch(reject)
    })
    assert.ok(r.buf && r.buf.length > 500, 'el Excel se genera')
  })
})
