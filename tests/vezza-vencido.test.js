'use strict'
// Pago a VEZZA vencido: la ventana para abonar el saldo vencido se abre en todas las pantallas del panel (solo el dueño).
// Cubre la alerta del panel (servicio), el middleware que la carga y el layout que la muestra. No toca la base ni la red:
// se arma una app mínima con el mismo motor de vistas y el layout real.
const { describe, it, before, after, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const express = require('express')
const expressLayouts = require('express-ejs-layouts')
const { icon } = require('../src/config/icons')
const { fmtFecha, fmtFechaHora, hoyISO } = require('../src/utils/fecha')
const Vezza = require('../src/services/vezza.service')
const { formatoVezza } = require('../src/utils/vezza')
const alertaVezza = require('../src/middlewares/alertaVezza')

const plan = (cambios = {}) => ({
  plan: 'Mantenimiento', descripcion: null, monto: '25000.00', moneda: 'ARS', frecuencia: 'mensual', modalidad: 'transferencia', debito_activo: false,
  estado: 'activa', fecha_inicio: '2026-03-10', dia_vencimiento: 15, pago_hasta: '2026-12-01', cobro_estado: 'vencido', cobro_dias: -4, ...cambios,
})
const cuenta = (...suscripciones) => ({ cliente: { nombre: 'Suelosur S.A.S.' }, suscripciones, pagos: [], pendientes: [], portal_url: 'https://vezza.test/clientes' })
const json = (status, cuerpo) => ({ status, ok: status >= 200 && status < 300, json: async () => cuerpo })
const VENCIDA = { titulo: 'Tu pago a VEZZA está vencido', plan: 'Mantenimiento', dias: -4, vencimiento: '2026-12-01', monto: '25000.00', moneda: 'ARS', puedePagar: true }

describe('alertaDelPanel (servicio)', () => {
  const dateNow = Date.now
  const warn = console.warn
  let pedidos
  const falso = (responder) => ({ fetchImpl: async (url, o) => { pedidos.push(url); return responder(url, o) } })

  beforeEach(() => {
    process.env.VEZZA_URL = 'https://vezza.test'
    process.env.VEZZA_TOKEN = 'vz_token-de-prueba'
    pedidos = []
    console.warn = () => {}
  })
  afterEach(() => {
    delete process.env.VEZZA_URL
    delete process.env.VEZZA_TOKEN
    Date.now = dateNow
    console.warn = warn
    Vezza._configurarParaTests({ fetchImpl: (url, o) => fetch(url, o) })
  })

  it('sin la conexión configurada no pide nada ni avisa', async () => {
    delete process.env.VEZZA_TOKEN
    Vezza._configurarParaTests(falso(() => json(200, { data: cuenta(plan()) })))
    assert.equal(await Vezza.alertaDelPanel(), null)
    assert.equal(pedidos.length, 0)
  })

  it('devuelve la alerta del pago vencido', async () => {
    Vezza._configurarParaTests(falso(() => json(200, { data: cuenta(plan()) })))
    assert.deepEqual(await Vezza.alertaDelPanel(), VENCIDA)
  })

  it('se mira en cada pantalla pero se consulta a VEZZA una sola vez; pasados 30 segundos, de nuevo', async () => {
    const t = dateNow()
    Date.now = () => t
    Vezza._configurarParaTests(falso(() => json(200, { data: cuenta(plan()) })))
    await Vezza.alertaDelPanel()
    Date.now = () => t + 10_000
    assert.equal((await Vezza.alertaDelPanel()).dias, -4)
    assert.equal(pedidos.length, 1)
    Date.now = () => t + 31_000
    await Vezza.alertaDelPanel()
    assert.equal(pedidos.length, 2)
  })

  it('después de pagar, la alerta se va apenas se vuelve a consultar', async () => {
    const t = dateNow()
    Date.now = () => t
    let pagado = false
    Vezza._configurarParaTests(falso(() => json(200, { data: cuenta(plan(pagado ? { cobro_dias: 25, cobro_estado: 'al_dia', pago_hasta: '2027-01-01' } : {})) })))
    assert.notEqual(await Vezza.alertaDelPanel(), null)
    pagado = true
    Date.now = () => t + 31_000
    assert.equal(await Vezza.alertaDelPanel(), null)
  })

  it('si VEZZA falla, no lanza, no avisa y no insiste en cada pantalla', async () => {
    Vezza._configurarParaTests(falso(() => { throw new Error('sin red') }))
    assert.equal(await Vezza.alertaDelPanel(), null)
    assert.equal(await Vezza.alertaDelPanel(), null)
    assert.equal(await Vezza.alertaDelPanel(), null)
    assert.equal(pedidos.length, 1)
  })

  it('pantallas que se abren a la vez comparten una sola consulta', async () => {
    Vezza._configurarParaTests(falso(() => json(200, { data: cuenta(plan()) })))
    const r = await Promise.all([Vezza.alertaDelPanel(), Vezza.alertaDelPanel(), Vezza.alertaDelPanel()])
    assert.ok(r.every((a) => a && a.dias === -4))
    assert.equal(pedidos.length, 1)
  })
})

describe('ventana de pago vencido en el layout del panel', () => {
  const originales = { alertaDelPanel: Vezza.alertaDelPanel }
  const warn = console.warn
  let servidor, base, llamadas

  before(async () => {
    const app = express()
    app.set('env', 'test') // Express no escribe en consola los errores (el test del error inesperado los provoca a propósito)
    app.set('view engine', 'ejs')
    app.set('views', path.join(__dirname, '..', 'views'))
    app.use(expressLayouts)
    app.set('layout', 'layouts/main')
    // Lo mínimo que pone src/app.js: el usuario (acá, por el encabezado x-rol) y los ayudantes de las vistas.
    app.use((req, res, next) => {
      const rol = req.get('x-rol')
      req.session = { user: rol ? { id: 1, rol, nombre: 'Prueba' } : undefined }
      Object.assign(res.locals, { user: req.session.user || null, icon, formatFecha: fmtFecha, formatFechaHora: fmtFechaHora, hoyISO, success: [], error: [], warning: [], alertasResumen: null })
      next()
    })
    app.use(alertaVezza)
    const pagina = (titulo) => (req, res) => res.render('pages/error', { titulo, mensaje: 'Contenido de la pantalla' })
    for (const ruta of ['/ventas', '/clientes', '/stock', '/transacciones', '/compras', '/alquileres', '/flota', '/usuarios']) app.get(ruta, pagina(ruta.slice(1)))
    app.get('/vezza', pagina('Acceder a VEZZA'))
    app.get('/vezza/comprobantes/0001-00000001', pagina('Comprobante'))
    app.post('/ventas', pagina('Ventas (con errores)'))
    app.get('/sin-layout', (req, res) => res.render('pages/error', { layout: false, titulo: 'Remito', mensaje: 'Sin layout' }))
    app.get('/ya-la-trae', (req, res) => res.render('pages/error', { titulo: 'Dashboard', mensaje: 'x', alertaVezza: { ...VENCIDA, plan: 'Plan propio' }, formatoVezza }))
    app.get('/datos', (req, res) => res.json({ ok: true }))
    app.get('/ir', (req, res) => res.redirect('/ventas'))
    app.get('/con-callback', (req, res) => res.render('pages/error', { titulo: 'x', mensaje: 'y' }, (err, html) => res.send(err ? `error: ${err.message}` : html)))
    app.get('/rompe', pagina('Rompe'))
    servidor = app.listen(0)
    await new Promise((ok) => servidor.once('listening', ok))
    base = `http://127.0.0.1:${servidor.address().port}`
  })
  after(() => servidor.close())

  beforeEach(() => {
    llamadas = 0
    Vezza.alertaDelPanel = async () => { llamadas++; return VENCIDA }
    console.warn = () => {}
  })
  afterEach(() => {
    Vezza.alertaDelPanel = originales.alertaDelPanel
    console.warn = warn
  })

  const pedir = async (ruta, { rol = 'dueno', metodo = 'GET' } = {}) => {
    const res = await fetch(`${base}${ruta}`, { method: metodo, redirect: 'manual', headers: rol ? { 'x-rol': rol } : {} })
    return { res, html: await res.text() }
  }

  for (const ruta of ['/ventas', '/clientes', '/stock', '/transacciones', '/compras', '/alquileres', '/flota', '/usuarios']) {
    it(`GET ${ruta}: el dueño ve la ventana para abonar el saldo vencido`, async () => {
      const { res, html } = await pedir(ruta)
      assert.equal(res.status, 200)
      assert.match(html, /id="modal-vezza-vencido"/)
      assert.match(html, /Tu pago a VEZZA está vencido/)
      assert.match(html, /Contenido de la pantalla/)
      assert.equal(llamadas, 1)
    })
  }

  it('es el mismo aviso del dashboard: plan, monto, vencimiento, pagar en el portal (pestaña nueva), ver la cuenta y cerrar', async () => {
    const { html } = await pedir('/clientes')
    assert.equal(html.match(/id="modal-vezza-vencido"/g).length, 1)
    assert.match(html, /role="alertdialog"/)
    assert.match(html, /Saldo vencido · Mantenimiento/)
    assert.match(html, /\$\s?25\.000/)
    assert.match(html, /Vencimiento: 01\/12\/2026 · venció hace 4 días/)
    assert.match(html, /<form method="post" action="\/vezza\/acceder" target="_blank" rel="noopener" data-vezza-pagar>/)
    assert.match(html, /Pagar en el portal de VEZZA/)
    assert.match(html, /<a href="\/vezza" class="btn btn-outline-secondary">Ver mi cuenta<\/a>/)
    assert.match(html, /data-vezza-cerrar[^>]*>Ahora no</)
    assert.match(html, /<script src="\/js\/vezzaVencido\.js"><\/script>/)
  })

  it('también en la pantalla de error del layout (el dueño nunca se queda sin camino para pagar)', async () => {
    const { html } = await pedir('/ventas')
    assert.match(html, /Contenido de la pantalla/)
    assert.match(html, /id="modal-vezza-vencido"/)
  })

  it('si todavía no venció (faltan días o vence hoy) o no hay nada que avisar, no hay ventana', async () => {
    for (const alerta of [{ ...VENCIDA, titulo: 'Tu pago a VEZZA vence en 3 días', dias: 3 }, { ...VENCIDA, titulo: 'Tu pago a VEZZA vence hoy', dias: 0 }, null]) {
      Vezza.alertaDelPanel = async () => alerta
      const { res, html } = await pedir('/clientes')
      assert.equal(res.status, 200)
      assert.doesNotMatch(html, /modal-vezza-vencido/)
      assert.doesNotMatch(html, /vezza\/acceder/)
    }
  })

  it('sin un portal al que ir, no ofrece pagar pero sí ver la cuenta y cerrar', async () => {
    Vezza.alertaDelPanel = async () => ({ ...VENCIDA, puedePagar: false })
    const { html } = await pedir('/clientes')
    assert.match(html, /id="modal-vezza-vencido"/)
    assert.doesNotMatch(html, /Pagar en el portal/)
    assert.doesNotMatch(html, /vezza\/acceder/)
    assert.match(html, /href="\/vezza"/)
    assert.match(html, /Ahora no/)
  })

  it('sin fecha de vencimiento, dice cuántos días pasaron', async () => {
    Vezza.alertaDelPanel = async () => ({ ...VENCIDA, vencimiento: null, dias: -1 })
    const { html } = await pedir('/clientes')
    assert.match(html, /Vencimiento: venció hace 1 día</)
    assert.doesNotMatch(html, /01\/12\/2026/)
  })

  it('escapa lo que viene de VEZZA', async () => {
    Vezza.alertaDelPanel = async () => ({ ...VENCIDA, plan: '<img src=x onerror=alert(1)>' })
    const { html } = await pedir('/clientes')
    assert.match(html, /id="modal-vezza-vencido"/)
    assert.doesNotMatch(html, /<img src=x/)
    assert.match(html, /&lt;img src=x/)
  })

  for (const rol of ['admin_ventas', 'admin_contable', 'chofer']) {
    it(`${rol} no la ve en ninguna pantalla y por él ni se consulta a VEZZA`, async () => {
      for (const ruta of ['/ventas', '/clientes', '/stock']) {
        const { res, html } = await pedir(ruta, { rol })
        assert.equal(res.status, 200)
        assert.doesNotMatch(html, /modal-vezza-vencido/)
      }
      assert.equal(llamadas, 0)
    })
  }

  it('sin sesión no consulta nada', async () => {
    const { html } = await pedir('/ventas', { rol: '' })
    assert.doesNotMatch(html, /modal-vezza-vencido/)
    assert.equal(llamadas, 0)
  })

  it('en "Acceder a VEZZA" no aparece: ahí ya están la cuenta y el botón de pagar', async () => {
    for (const ruta of ['/vezza', '/vezza/comprobantes/0001-00000001']) {
      const { res, html } = await pedir(ruta)
      assert.equal(res.status, 200)
      assert.doesNotMatch(html, /modal-vezza-vencido/)
    }
    assert.equal(llamadas, 0)
  })

  it('al enviar un formulario (POST) no tapa la pantalla que vuelve con errores ni consulta a VEZZA', async () => {
    const { res, html } = await pedir('/ventas', { metodo: 'POST' })
    assert.equal(res.status, 200)
    assert.match(html, /Ventas \(con errores\)/)
    assert.doesNotMatch(html, /modal-vezza-vencido/)
    assert.equal(llamadas, 0)
  })

  it('las vistas sin layout (remito, comprobante), el JSON y las redirecciones no esperan a VEZZA', async () => {
    const sinLayout = await pedir('/sin-layout')
    assert.doesNotMatch(sinLayout.html, /modal-vezza-vencido/)
    assert.match(sinLayout.html, /Sin layout/)
    assert.deepEqual(JSON.parse((await pedir('/datos')).html), { ok: true })
    assert.equal((await pedir('/ir')).res.status, 302)
    assert.equal(llamadas, 0)
  })

  it('si la vista ya trae su alerta (el dashboard la pide a la vez que el resto), no se pide de nuevo y la ventana la usa', async () => {
    const { html } = await pedir('/ya-la-trae')
    assert.equal(llamadas, 0)
    assert.match(html, /id="modal-vezza-vencido"/)
    assert.match(html, /Saldo vencido · Plan propio/)
  })

  it('un render con callback sigue funcionando', async () => {
    const { res, html } = await pedir('/con-callback')
    assert.equal(res.status, 200)
    assert.match(html, /id="modal-vezza-vencido"/)
  })

  it('si la consulta de la alerta fallara de forma inesperada, el error sigue el camino normal (no cuelga la pantalla)', async () => {
    Vezza.alertaDelPanel = async () => { throw new Error('inesperado') }
    const { res } = await pedir('/rompe')
    assert.equal(res.status, 500)
  })

  describe('con el servicio real y un VEZZA de mentira', () => {
    const dateNow = Date.now
    let pedidos
    beforeEach(() => {
      Vezza.alertaDelPanel = originales.alertaDelPanel
      process.env.VEZZA_URL = 'https://vezza.test'
      process.env.VEZZA_TOKEN = 'vz_token-de-prueba'
      pedidos = []
    })
    afterEach(() => {
      delete process.env.VEZZA_URL
      delete process.env.VEZZA_TOKEN
      Date.now = dateNow
      Vezza._configurarParaTests({ fetchImpl: (url, o) => fetch(url, o) })
    })
    const vezzaDe = (responder) => Vezza._configurarParaTests({ fetchImpl: async (url, o) => { pedidos.push(url); return responder(url, o) } })

    it('con el pago vencido abre la ventana en cada pantalla y consulta a VEZZA una sola vez', async () => {
      vezzaDe(() => json(200, { data: cuenta(plan()) }))
      for (const ruta of ['/ventas', '/clientes', '/stock']) assert.match((await pedir(ruta)).html, /Saldo vencido · Mantenimiento/)
      assert.equal(pedidos.length, 1)
    })

    it('con el pago al día, las pantallas quedan como siempre', async () => {
      vezzaDe(() => json(200, { data: cuenta(plan({ cobro_dias: 20, cobro_estado: 'al_dia', pago_hasta: '2026-12-27' })) }))
      assert.doesNotMatch((await pedir('/clientes')).html, /modal-vezza-vencido/)
    })

    it('si VEZZA no responde, la pantalla abre igual, sin la ventana', async () => {
      vezzaDe(() => { throw new Error('sin red') })
      const { res, html } = await pedir('/clientes')
      assert.equal(res.status, 200)
      assert.match(html, /Contenido de la pantalla/)
      assert.doesNotMatch(html, /modal-vezza-vencido/)
    })

    it('sin la conexión configurada no pide nada', async () => {
      delete process.env.VEZZA_TOKEN
      vezzaDe(() => json(200, { data: cuenta(plan()) }))
      assert.doesNotMatch((await pedir('/clientes')).html, /modal-vezza-vencido/)
      assert.equal(pedidos.length, 0)
    })
  })
})
