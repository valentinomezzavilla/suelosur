'use strict'
// Alerta de vencimiento del pago a VEZZA en el inicio del dueño: la regla, el servicio (caché, fallas, tope de espera), el aviso
// y el controlador del dashboard. No toca la base ni la red.
const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { renderVista } = require('./helpers/vistas')
const Vezza = require('../src/services/vezza.service')
const { alertaDePago, DIAS_DE_AVISO, montoVezza } = require('../src/utils/vezza')
const Dashboard = require('../src/controllers/dashboard.controller')
const VentasModel = require('../src/models/ventas.model')
const TransaccionesModel = require('../src/models/transacciones.model')
const FlotaModel = require('../src/models/flota.model')
const EmpleadosModel = require('../src/models/empleados.model')
const AlertasModel = require('../src/models/alertas.model')

const plan = (cambios = {}) => ({
  plan: 'Mantenimiento', descripcion: null, monto: '25000.00', moneda: 'ARS', frecuencia: 'mensual', modalidad: 'transferencia', debito_activo: false,
  estado: 'activa', fecha_inicio: '2026-03-10', dia_vencimiento: 15, pago_hasta: '2026-12-15', cobro_estado: 'por_vencer', cobro_dias: 3, ...cambios,
})
const cuenta = (...suscripciones) => ({ cliente: { nombre: 'Suelosur S.A.S.' }, suscripciones, pagos: [], pendientes: [], portal_url: 'https://vezza.test/clientes' })
const json = (status, cuerpo) => ({ status, ok: status >= 200 && status < 300, json: async () => cuerpo })

describe('alertaDePago (regla)', () => {
  it('avisa desde los 3 días y también cuando es hoy o ya venció', () => {
    assert.equal(DIAS_DE_AVISO, 3)
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: 3 }))).titulo, 'Tu pago a VEZZA vence en 3 días')
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: 1 }))).titulo, 'Tu pago a VEZZA vence en 1 día')
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: 0 }))).titulo, 'Tu pago a VEZZA vence hoy')
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: -2, cobro_estado: 'vencido' }))).titulo, 'Tu pago a VEZZA está vencido')
  })

  it('no avisa si faltan más de 3 días', () => {
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: 4, cobro_estado: 'al_dia' }))), null)
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: 30, cobro_estado: 'al_dia' }))), null)
  })

  it('devuelve el plan, el monto y el vencimiento para mostrarlos', () => {
    assert.deepEqual(alertaDePago(cuenta(plan())), { titulo: 'Tu pago a VEZZA vence en 3 días', plan: 'Mantenimiento', dias: 3, vencimiento: '2026-12-15', monto: '25000.00', moneda: 'ARS', puedePagar: true })
  })

  it('ignora lo que VEZZA cobra solo (débito activo) y lo que no está activo', () => {
    assert.equal(alertaDePago(cuenta(plan({ debito_activo: true, modalidad: 'debito' }))), null)
    assert.equal(alertaDePago(cuenta(plan({ estado: 'pausada' }))), null)
    assert.equal(alertaDePago(cuenta(plan({ estado: 'cancelada' }))), null)
  })

  it('un débito todavía sin autorizar se paga a mano: sí avisa', () => {
    assert.notEqual(alertaDePago(cuenta(plan({ modalidad: 'debito', debito_activo: false }))), null)
  })

  it('sin fecha de vencimiento (o con un dato que no es número) no avisa', () => {
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: null, cobro_estado: 'sin_fecha', pago_hasta: null }))), null)
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: NaN }))), null)
    assert.equal(alertaDePago(cuenta(plan({ cobro_dias: '3' }))), null)
  })

  it('con datos rotos no lanza', () => {
    assert.equal(alertaDePago(cuenta()), null)
    assert.equal(alertaDePago({}), null)
    assert.equal(alertaDePago(null), null)
    assert.equal(alertaDePago({ suscripciones: [null, 7] }), null)
  })

  it('con varios planes, avisa el más urgente; el de débito activo no tapa a otro', () => {
    const a = alertaDePago(cuenta(plan({ plan: 'Hosting', cobro_dias: 2 }), plan({ plan: 'Soporte', cobro_dias: -5, cobro_estado: 'vencido' }), plan({ plan: 'Dominio', cobro_dias: 1 })))
    assert.equal(a.plan, 'Soporte')
    assert.equal(a.dias, -5)
    assert.equal(alertaDePago(cuenta(plan({ plan: 'Débito', debito_activo: true, cobro_dias: -1 }), plan({ plan: 'Mantenimiento', cobro_dias: 3 }))).plan, 'Mantenimiento')
  })

  it('sin un portal válido, avisa pero no ofrece pagar', () => {
    assert.equal(alertaDePago({ ...cuenta(plan()), portal_url: '' }).puedePagar, false)
    assert.equal(alertaDePago({ ...cuenta(plan()), portal_url: 'javascript:alert(1)' }).puedePagar, false)
  })

  it('no cambia la cuenta que recibe', () => {
    const c = cuenta(plan({ plan: 'B', cobro_dias: 3 }), plan({ plan: 'A', cobro_dias: 1 }))
    alertaDePago(c)
    assert.deepEqual(c.suscripciones.map((s) => s.plan), ['B', 'A'])
  })
})

describe('alertaDePagoVezza (servicio)', () => {
  const dateNow = Date.now
  const warn = console.warn
  let pedidos
  const falso = (responder) => ({ fetchImpl: async (url, o) => { pedidos.push(url); return responder(url, o) } })
  const conCuenta = (...s) => falso(() => json(200, { data: cuenta(...s) }))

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
    Vezza._configurarParaTests(conCuenta(plan({ cobro_dias: 1 })))
    assert.equal(await Vezza.alertaDePagoVezza(), null)
    assert.equal(pedidos.length, 0)
  })

  it('avisa cuando faltan 3 días o menos y no cuando faltan más', async () => {
    Vezza._configurarParaTests(conCuenta(plan({ cobro_dias: 3 })))
    assert.equal((await Vezza.alertaDePagoVezza()).dias, 3)
    Vezza._configurarParaTests(conCuenta(plan({ cobro_dias: 4 })))
    assert.equal(await Vezza.alertaDePagoVezza(), null)
  })

  it('pide la cuenta a VEZZA con actualizar: dos visitas seguidas, una sola consulta (mínimo 30 segundos entre consultas)', async () => {
    Vezza._configurarParaTests(conCuenta(plan({ cobro_dias: 2 })))
    await Vezza.alertaDePagoVezza()
    await Vezza.alertaDePagoVezza()
    assert.equal(pedidos.length, 1)
  })

  it('si VEZZA falla no lanza y no avisa', async () => {
    for (const falla of [() => { throw new Error('sin red') }, () => json(500, {}), () => json(401, { error: 'Token inválido' })]) {
      Vezza._configurarParaTests(falso(falla))
      assert.equal(await Vezza.alertaDePagoVezza(), null)
    }
  })

  it('si VEZZA tarda, el inicio no espera: sigue sin alerta y la próxima visita ya la tiene', async () => {
    let responder
    Vezza._configurarParaTests({ fetchImpl: async (url) => { pedidos.push(url); return new Promise((ok) => { responder = () => ok(json(200, { data: cuenta(plan({ cobro_dias: 1 })) })) }) } })
    const t0 = process.hrtime.bigint()
    assert.equal(await Vezza.alertaDePagoVezza({ esperaMs: 20 }), null)
    assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 1000, 'esperó de más')
    responder()
    await new Promise((ok) => setTimeout(ok, 15))
    assert.equal((await Vezza.alertaDePagoVezza({ esperaMs: 20 })).dias, 1)
    assert.equal(pedidos.length, 1)
  })

  it('si VEZZA cae un rato, sigue avisando con lo último que vio; si lleva más de 6 horas caído, no', async () => {
    const t = dateNow()
    Date.now = () => t
    let cae = false
    Vezza._configurarParaTests(falso(() => (cae ? json(500, {}) : json(200, { data: cuenta(plan({ cobro_dias: 2 })) }))))
    assert.equal((await Vezza.alertaDePagoVezza()).dias, 2)
    cae = true
    Date.now = () => t + 10 * 60_000
    assert.equal((await Vezza.alertaDePagoVezza()).dias, 2) // 10 minutos: los días siguen valiendo
    Date.now = () => t + 7 * 3_600_000
    assert.equal(await Vezza.alertaDePagoVezza(), null) // 7 horas: los días ya no son confiables
  })
})

describe('aviso en el inicio (parcial) y dashboard', () => {
  const formatoVezza = { monto: montoVezza, dia: (d) => d.split('-').reverse().join('/') }
  const ALERTA = { titulo: 'Tu pago a VEZZA vence en 3 días', plan: 'Mantenimiento', dias: 3, vencimiento: '2026-12-15', monto: '25000.00', moneda: 'ARS', puedePagar: true }
  const aviso = (alertaVezza) => renderVista('partials/alerta-vezza', { alertaVezza, formatoVezza })

  it('muestra el plan, el monto, el vencimiento y el botón para pagar en el portal (pestaña nueva)', async () => {
    const html = await aviso(ALERTA)
    assert.match(html, /id="alerta-vezza"/)
    assert.match(html, /Tu pago a VEZZA vence en 3 días/)
    assert.match(html, /Mantenimiento · \$\s?25\.000 · vence el 15\/12\/2026/)
    assert.match(html, /<form method="post" action="\/vezza\/acceder" target="_blank"/)
    assert.match(html, /Pagar en el portal de VEZZA/)
    assert.match(html, /href="\/vezza"/)
    assert.match(html, /alert-warning/)
    assert.match(html, /role="status"/)
  })

  it('si ya venció, es de peligro y dice desde cuándo', async () => {
    const html = await aviso({ ...ALERTA, titulo: 'Tu pago a VEZZA está vencido', dias: -4, vencimiento: '2026-12-01' })
    assert.match(html, /alert-danger/)
    assert.match(html, /role="alert"/)
    assert.match(html, /venció el 01\/12\/2026/)
  })

  it('sin un portal al que ir, avisa pero no ofrece el botón de pagar', async () => {
    const html = await aviso({ ...ALERTA, puedePagar: false })
    assert.match(html, /id="alerta-vezza"/)
    assert.doesNotMatch(html, /Pagar en el portal/)
    assert.doesNotMatch(html, /vezza\/acceder/)
  })

  it('sin nada que avisar, no se muestra nada', async () => {
    assert.equal((await aviso(null)).trim(), '')
  })

  it('escapa lo que viene de VEZZA', async () => {
    const html = await aviso({ ...ALERTA, plan: '<img src=x onerror=alert(1)>' })
    assert.doesNotMatch(html, /<img src=x/)
    assert.match(html, /&lt;img src=x/)
  })

  describe('el controlador del dashboard', () => {
    const originales = { v: VentasModel.resumen, t: TransaccionesModel.resumen, f: FlotaModel.resumenFlota, c: EmpleadosModel.listarChoferes, ar: AlertasModel.resumen, al: AlertasModel.listar, alerta: Vezza.alertaDePagoVezza, error: console.error }
    beforeEach(() => {
      VentasModel.resumen = async () => ({ count: 0, total: 0 })
      TransaccionesModel.resumen = async () => ({ total: 0, count: 0, ventas: 0, alquileres: 0 })
      FlotaModel.resumenFlota = async () => ({ total: 0, porEstado: {} })
      EmpleadosModel.listarChoferes = async () => []
      AlertasModel.resumen = async () => ({ total: 0, vencido: 0, critico: 0 })
      AlertasModel.listar = async () => []
      console.error = () => {}
    })
    afterEach(() => {
      Object.assign(VentasModel, { resumen: originales.v }); TransaccionesModel.resumen = originales.t; FlotaModel.resumenFlota = originales.f
      EmpleadosModel.listarChoferes = originales.c; AlertasModel.resumen = originales.ar; AlertasModel.listar = originales.al
      Vezza.alertaDePagoVezza = originales.alerta; console.error = originales.error
    })
    const abrir = () => new Promise((resolve, reject) => {
      const res = { locals: {}, render: (vista, data) => resolve({ vista, data }), status() { return this }, redirect() {} }
      Promise.resolve(Dashboard.index({ session: { user: { rol: 'dueno', nombre: 'Prueba' } }, flash() {}, query: {} }, res)).catch(reject)
    })

    it('le pasa la alerta a la vista y el dashboard la muestra arriba', async () => {
      Vezza.alertaDePagoVezza = async () => ALERTA
      const { vista, data } = await abrir()
      assert.equal(vista, 'pages/dashboard')
      assert.deepEqual(data.alertaVezza, ALERTA)
      const html = await renderVista('pages/dashboard', data)
      assert.match(html, /id="alerta-vezza"/)
      assert.ok(html.indexOf('id="alerta-vezza"') < html.indexOf('Ventas del mes'), 'la alerta va antes de los indicadores')
    })

    it('sin alerta, el dashboard queda como siempre', async () => {
      Vezza.alertaDePagoVezza = async () => null
      const { data } = await abrir()
      const html = await renderVista('pages/dashboard', data)
      assert.doesNotMatch(html, /alerta-vezza/)
      assert.doesNotMatch(html, /vezza\/acceder/)
      assert.match(html, /Tablero de Control/)
    })

    it('si algo del dashboard falla, igual se muestra la página (sin la alerta)', async () => {
      Vezza.alertaDePagoVezza = async () => ALERTA
      VentasModel.resumen = async () => { throw new Error('base caída') }
      const { vista, data } = await abrir()
      assert.equal(vista, 'pages/dashboard')
      assert.equal(data.alertaVezza, undefined)
      assert.doesNotMatch(await renderVista('pages/dashboard', data), /alerta-vezza/)
    })
  })
})
