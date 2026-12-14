'use strict'
// "Acceder a VEZZA": las páginas se arman con lo que dan el servicio y el modelo (reemplazados acá), el botón lleva al portal y
// solo el dueño entra. No toca la base ni la red.
const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { renderVista } = require('./helpers/vistas')
const Vezza = require('../src/services/vezza.service')
const Comprobantes = require('../src/models/vezzaComprobantes.model')
const Ctrl = require('../src/controllers/vezza.controller')
const router = require('../src/routes/vezza.routes')

const CUENTA = {
  cliente: { nombre: 'Suelosur S.A.S.' },
  suscripciones: [
    { plan: 'Mantenimiento', descripcion: 'Soporte y hosting', monto: '25000.00', moneda: 'ARS', frecuencia: 'mensual', modalidad: 'transferencia', debito_activo: false, estado: 'activa', fecha_inicio: '2026-03-10', dia_vencimiento: 15, pago_hasta: '2026-12-15', cobro_estado: 'por_vencer', cobro_dias: 3 },
    { plan: 'Plan con débito', descripcion: null, monto: '9000.00', moneda: 'ARS', frecuencia: 'mensual', modalidad: 'debito', debito_activo: true, estado: 'activa', fecha_inicio: null, dia_vencimiento: null, pago_hasta: '2026-12-20', cobro_estado: 'al_dia', cobro_dias: 8 },
  ],
  pagos: [{ fecha: '2026-11-14', concepto: 'Noviembre', monto: '25000.00', moneda: 'ARS', metodo: 'Transferencia' }],
  pendientes: [{ concepto: 'Cambio de diseño', monto: '40000.00', moneda: 'ARS', vencimiento: '2026-12-20' }],
  portal_url: 'https://vezza.test/clientes',
  actualizado_en: '2026-12-03T13:00:00.000Z', // 10:00 en Argentina
  desactualizado: false,
}
const LISTA = {
  comprobantes: [
    { numero: '0001-00000002', fecha: '2026-12-03', concepto: 'Mantenimiento · diciembre 2026', monto: '25000.00', moneda: 'ARS', anulado: false, motivo_anulacion: null },
    { numero: '0001-00000001', fecha: '2026-11-03', concepto: 'Mantenimiento · noviembre 2026', monto: '25000.00', moneda: 'ARS', anulado: true, motivo_anulacion: 'Se borró el pago' },
  ],
  copiado_en: '2026-12-03 10:00:00',
  desactualizado: false,
}
const DETALLE = { ...LISTA.comprobantes[0], anulado_en: null, cliente: 'Suelosur S.A.S.', medio: 'Transferencia', periodo: { desde: '2026-12-15', hasta: '2027-01-14' }, emisor: { nombre: 'VEZZA', cuit: null, contacto: 'info@vezza.test' }, leyenda: 'Comprobante no válido como factura' }

// Ejecuta un handler con un req/res falsos y espera a que responda (render o redirect).
function llamar(handler, { query = {}, params = {}, rol = 'dueno', metodo = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const flashes = []
    const req = { query, params, method: metodo, originalUrl: '/vezza', xhr: false, session: { user: rol ? { rol, nombre: 'Prueba' } : null }, flash: (tipo, mensaje) => flashes.push([tipo, mensaje]) }
    const res = {
      locals: {}, estado: 200,
      status(c) { this.estado = c; return this },
      render(vista, data) { resolve({ vista, data, estado: this.estado, flashes }) },
      redirect(a, b) { resolve({ redirigio: b ?? a, estado: b === undefined ? 302 : a, flashes }) },
    }
    Promise.resolve(handler(req, res)).catch(reject)
  })
}

const original = { cuenta: Vezza.obtenerCuenta, portal: Vezza.urlDelPortal, listar: Comprobantes.listar, obtener: Comprobantes.obtener, error: console.error }
beforeEach(() => {
  Vezza.obtenerCuenta = async () => CUENTA
  Vezza.urlDelPortal = async () => 'https://vezza.test/clientes/entrar?t=abc'
  Comprobantes.listar = async () => LISTA
  Comprobantes.obtener = async () => DETALLE
  console.error = () => {}
})
afterEach(() => {
  Vezza.obtenerCuenta = original.cuenta
  Vezza.urlDelPortal = original.portal
  Comprobantes.listar = original.listar
  Comprobantes.obtener = original.obtener
  console.error = original.error
})

const pagina = async (opciones) => {
  const r = await llamar(Ctrl.index, opciones)
  return { ...r, html: await renderVista('pages/vezza/cuenta', r.data) }
}

describe('GET /vezza', () => {
  it('muestra la cuenta y el botón de pagar solo en lo que se paga a mano', async () => {
    const { estado, vista, html } = await pagina()
    assert.equal(estado, 200)
    assert.equal(vista, 'pages/vezza/cuenta')
    assert.match(html, /Suelosur S\.A\.S\./)
    assert.match(html, /Mantenimiento/)
    assert.match(html, /15\/12\/2026 · faltan 3 días/)
    assert.match(html, /El 15 de cada mes/)
    assert.match(html, /Cambio de diseño/)
    assert.match(html, /Noviembre/)
    assert.equal(html.match(/action="\/vezza\/acceder"/g).length, 1) // el plan con débito activo no tiene botón
    assert.match(html, /target="_blank"/)
  })

  it('la hora de la cuenta sale en hora de Argentina, no en la del servidor', async () => {
    const { html } = await pagina()
    assert.match(html, /Actualizado el 03\/12\/2026 10:00/)
  })

  it('sin plan, no hay botón', async () => {
    Vezza.obtenerCuenta = async () => ({ ...CUENTA, suscripciones: [] })
    const { html } = await pagina()
    assert.match(html, /Todavía no tenés un plan/)
    assert.doesNotMatch(html, /action="\/vezza\/acceder"/)
  })

  it('un portal_url que no es http(s) no ofrece el botón', async () => {
    Vezza.obtenerCuenta = async () => ({ ...CUENTA, portal_url: 'javascript:alert(1)' })
    const { html } = await pagina()
    assert.doesNotMatch(html, /action="\/vezza\/acceder"/)
  })

  it('si lo último que vio está desactualizado, lo avisa', async () => {
    Vezza.obtenerCuenta = async () => ({ ...CUENTA, desactualizado: true })
    const { html } = await pagina()
    assert.match(html, /No pudimos actualizar con VEZZA/)
  })

  it('si VEZZA falla, lo explica sin romper la página', async () => {
    Vezza.obtenerCuenta = async () => { throw new Vezza.ErrorVezza('SIN_CONEXION', 'No pudimos conectarnos con VEZZA. Probá de nuevo en unos minutos.') }
    const { estado, html } = await pagina()
    assert.equal(estado, 502)
    assert.match(html, /No pudimos conectarnos con VEZZA/)
  })

  it('"Actualizar" le pide a VEZZA que no use lo guardado', async () => {
    let recibido
    Vezza.obtenerCuenta = async (opciones) => { recibido = opciones; return CUENTA }
    await llamar(Ctrl.index, { query: { actualizar: '1' } })
    assert.deepEqual(recibido, { actualizar: true })
    await llamar(Ctrl.index)
    assert.deepEqual(recibido, { actualizar: false })
  })

  it('lista los comprobantes guardados, con el anulado marcado y un link para imprimir cada uno', async () => {
    const { html } = await pagina()
    assert.match(html, /Comprobantes de pago/)
    assert.match(html, /N° 0001-00000002/)
    assert.match(html, /Mantenimiento · diciembre 2026/)
    assert.match(html, /Anulado/)
    assert.match(html, /href="\/vezza\/comprobantes\/0001-00000002"/)
    assert.match(html, /href="\/vezza\/comprobantes\/0001-00000001"/)
    assert.match(html, /Copiados de VEZZA el 03\/12\/2026 10:00/)
  })

  it('si la cuenta falla, los comprobantes guardados se ven igual', async () => {
    Vezza.obtenerCuenta = async () => { throw new Vezza.ErrorVezza('TOKEN_INVALIDO', 'VEZZA no reconoce este sistema.') }
    const { estado, html } = await pagina()
    assert.equal(estado, 502)
    assert.match(html, /VEZZA no reconoce este sistema/)
    assert.match(html, /N° 0001-00000002/)
  })

  it('avisa cuando los comprobantes no están al día, y cuando todavía no hay', async () => {
    Comprobantes.listar = async () => ({ ...LISTA, desactualizado: true })
    assert.match((await pagina()).html, /No pudimos traer los nuevos de VEZZA/)
    Comprobantes.listar = async () => ({ comprobantes: [], copiado_en: null, desactualizado: false })
    assert.match((await pagina()).html, /Todavía no hay comprobantes/)
  })

  it('si no se puede leer la base de comprobantes, la cuenta se sigue viendo', async () => {
    Comprobantes.listar = async () => { throw new Error('tabla inexistente') }
    const { estado, html } = await pagina()
    assert.equal(estado, 200)
    assert.match(html, /Mantenimiento/)
    assert.match(html, /No pudimos leer los comprobantes guardados/)
  })

  it('un error inesperado no muestra detalles: avisa y vuelve al inicio', async () => {
    Vezza.obtenerCuenta = async () => { throw new Error('select * from secreto') }
    const r = await llamar(Ctrl.index)
    assert.equal(r.redirigio, '/inicio')
    assert.deepEqual(r.flashes, [['error', 'Error al cargar tu cuenta con VEZZA.']])
  })
})

describe('POST /vezza/acceder', () => {
  it('manda al link que dio VEZZA', async () => {
    const r = await llamar(Ctrl.acceder, { metodo: 'POST' })
    assert.equal(r.estado, 303)
    assert.equal(r.redirigio, 'https://vezza.test/clientes/entrar?t=abc')
  })

  it('sin configurar, vuelve a la página con el aviso', async () => {
    Vezza.urlDelPortal = async () => { throw new Vezza.ErrorVezza('NO_CONFIGURADO', 'La conexión con VEZZA todavía no está configurada.') }
    const r = await llamar(Ctrl.acceder, { metodo: 'POST' })
    assert.equal(r.estado, 303)
    assert.equal(r.redirigio, '/vezza')
    assert.deepEqual(r.flashes, [['error', 'La conexión con VEZZA todavía no está configurada.']])
  })
})

describe('GET /vezza/comprobantes/:numero', () => {
  const imprimible = async (cambios = {}) => {
    Comprobantes.obtener = async () => ({ ...DETALLE, ...cambios })
    const r = await llamar(Ctrl.comprobante, { params: { numero: '0001-00000002' } })
    return { ...r, html: await renderVista('pages/vezza/comprobante', r.data) }
  }

  it('arma el comprobante para imprimir, sin el menú del sistema (layout: false)', async () => {
    const { vista, data, html } = await imprimible()
    assert.equal(vista, 'pages/vezza/comprobante')
    assert.equal(data.layout, false)
    assert.match(html, /N° 0001-00000002/)
    assert.match(html, /Mantenimiento · diciembre 2026/)
    assert.match(html, /15\/12\/2026 al 14\/01\/2027/)
    assert.match(html, /Comprobante no válido como factura/)
    assert.match(html, /window\.print\(\)/)
    assert.doesNotMatch(html, /ANULADO/)
    assert.doesNotMatch(html, /appSidebar/)
  })

  it('lleva el logo de VEZZA, el monto en grande y el aviso de que no es una factura', async () => {
    const { html } = await imprimible()
    assert.match(html, /aria-label="VEZZA"/) // el logo, en SVG
    assert.match(html, /Pago recibido/)
    assert.doesNotMatch(html, /Pago anulado/)
    assert.match(html, /3 de diciembre de 2026/)
    assert.match(html, /Emitido el 03\/12\/2026/)
    assert.match(html, /Total pagado/)
    assert.match(html, /Este comprobante acredita el pago registrado en VEZZA\./)
    assert.match(html, /No es una factura ni tiene validez fiscal\./)
    assert.doesNotMatch(html, /class="cv-sello"/) // el sello es solo para los anulados
  })

  it('si faltan datos opcionales, no deja filas vacías', async () => {
    const { html } = await imprimible({ cliente: null, medio: null, periodo: null, emisor: { nombre: 'VEZZA', cuit: null, contacto: null } })
    assert.doesNotMatch(html, /Período cubierto/)
    assert.doesNotMatch(html, /Medio de pago/)
    assert.doesNotMatch(html, /Cliente<\/dt>/)
    assert.match(html, /Concepto/)
    assert.match(html, /Fecha de pago/)
  })

  it('uno anulado sale con la marca ANULADO y su motivo', async () => {
    const { html } = await imprimible({ anulado: true, anulado_en: '2026-12-04 09:00:00', motivo_anulacion: 'Se borró el pago' })
    assert.match(html, /ANULADO el 04\/12\/2026 · Se borró el pago/)
    assert.match(html, /Pago anulado/)
    assert.doesNotMatch(html, /Pago recibido/)
    assert.match(html, /class="cv-sello"/) // el sello ANULADO en diagonal
  })

  it('un número que no existe da 404', async () => {
    Comprobantes.obtener = async () => null
    const r = await llamar(Ctrl.comprobante, { params: { numero: '0001-00000999' } })
    assert.equal(r.estado, 404)
    assert.equal(r.vista, 'pages/error')
  })

  it('escapa lo que viene de VEZZA', async () => {
    const { html } = await imprimible({ concepto: '<script>alert(1)</script>', cliente: '<img src=x onerror=alert(1)>' })
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
    assert.doesNotMatch(html, /<img src=x/)
    assert.match(html, /&lt;script&gt;/)
  })
})

describe('quién entra: solo el dueño', () => {
  // Corre la cadena de handlers de una ruta (auth → roles → controlador) como lo haría Express.
  function correrRuta(ruta, metodo, rol) {
    const capa = router.stack.find((l) => l.route && l.route.path === ruta && l.route.methods[metodo.toLowerCase()])
    assert.ok(capa, `no existe ${metodo} ${ruta}`)
    return new Promise((resolve, reject) => {
      const flashes = []
      const req = { query: {}, params: { numero: '0001-00000002' }, method: metodo, originalUrl: ruta, xhr: false, session: { user: rol ? { rol, nombre: 'Prueba' } : null }, flash: (t, m) => flashes.push([t, m]) }
      const res = {
        locals: {}, estado: 200,
        status(c) { this.estado = c; return this },
        render(vista) { resolve({ vista, estado: this.estado, flashes }) },
        redirect(a, b) { resolve({ redirigio: b ?? a, flashes }) },
      }
      const pasos = capa.route.stack.map((l) => l.handle)
      let i = 0
      const siguiente = (err) => {
        if (err) return reject(err)
        const paso = pasos[i++]
        if (!paso) return reject(new Error('la cadena terminó sin responder'))
        Promise.resolve(paso(req, res, siguiente)).catch(reject)
      }
      siguiente()
    })
  }
  const RUTAS = [['/', 'GET'], ['/acceder', 'POST'], ['/comprobantes/:numero', 'GET']]

  for (const [ruta, metodo] of RUTAS) {
    it(`${metodo} /vezza${ruta === '/' ? '' : ruta}: el dueño llega al controlador`, async () => {
      const r = await correrRuta(ruta, metodo, 'dueno')
      assert.ok(r.vista?.startsWith('pages/vezza/') || r.redirigio, 'no llegó al controlador')
      assert.notEqual(r.vista, 'pages/error')
    })

    for (const rol of ['admin_ventas', 'admin_contable', 'chofer']) {
      it(`${metodo} /vezza${ruta === '/' ? '' : ruta}: ${rol} no entra`, async () => {
        const r = await correrRuta(ruta, metodo, rol)
        assert.ok(r.vista === 'pages/error' || r.redirigio, 'pasó sin permiso')
        assert.ok(!String(r.vista).startsWith('pages/vezza/'))
        assert.notEqual(r.redirigio, 'https://vezza.test/clientes/entrar?t=abc') // ni abrió el portal
      })
    }

    it(`${metodo} /vezza${ruta === '/' ? '' : ruta}: sin sesión va al login`, async () => {
      const r = await correrRuta(ruta, metodo, null)
      assert.equal(r.redirigio, '/auth/login')
    })
  }
})
