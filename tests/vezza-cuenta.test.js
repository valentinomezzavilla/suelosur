'use strict'
// "Acceder a VEZZA": el cliente de la API de VEZZA (cuenta y link al portal) y las reglas puras de los comprobantes.
// No toca la base ni la red.
const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const Vezza = require('../src/services/vezza.service')
const { leerComprobante, resumirComprobante, detallarComprobante, montoVezza, diaLargoVezza, diasVezza } = require('../src/utils/vezza')

const LINK = `https://vezza.test/clientes/entrar?t=${'a'.repeat(64)}`
const CUENTA = { cliente: { nombre: 'Suelosur S.A.S.' }, suscripciones: [], pagos: [], pendientes: [], portal_url: 'https://vezza.test/clientes' }
const json = (status, cuerpo) => ({ status, ok: status >= 200 && status < 300, json: async () => cuerpo })

// Un fetch falso: cada pedido se guarda y la respuesta la decide `responder`.
function falso(responder) {
  const pedidos = []
  const fetchImpl = async (url, opciones) => {
    pedidos.push({ url, opciones })
    return responder(url, opciones)
  }
  return { fetchImpl, pedidos }
}

let avisos
const warnOriginal = console.warn
beforeEach(() => {
  process.env.VEZZA_URL = 'https://vezza.test/'
  process.env.VEZZA_TOKEN = 'vz_token-de-prueba'
  avisos = []
  console.warn = (...a) => avisos.push(a.join(' '))
})
afterEach(() => {
  delete process.env.VEZZA_URL
  delete process.env.VEZZA_TOKEN
  console.warn = warnOriginal
  Vezza._configurarParaTests({ fetchImpl: (url, opciones) => fetch(url, opciones) })
})

describe('urlDelPortal', () => {
  it('pide el link a VEZZA con el token del sistema y lo devuelve', async () => {
    const { fetchImpl, pedidos } = falso(() => json(200, { data: { url: LINK } }))
    Vezza._configurarParaTests({ fetchImpl })
    assert.equal(await Vezza.urlDelPortal(), LINK)
    assert.equal(pedidos[0].url, 'https://vezza.test/api/sistema-acceso')
    assert.equal(pedidos[0].opciones.method, 'POST')
    assert.equal(pedidos[0].opciones.headers.Authorization, 'Bearer vz_token-de-prueba')
  })

  it('si VEZZA no da el link, lleva al portal común: un fallo nunca deja al dueño sin camino para pagar', async () => {
    for (const falla of [() => json(500, { error: 'x' }), () => json(401, { error: 'Token inválido' }), () => json(429, {}), () => json(200, {}), () => { throw new Error('timeout') }]) {
      Vezza._configurarParaTests({ fetchImpl: falso(falla).fetchImpl })
      assert.equal(await Vezza.urlDelPortal(), 'https://vezza.test/clientes')
    }
  })

  it('no sigue un link que no sea del dominio de VEZZA', async () => {
    for (const ajeno of ['https://malo.test/clientes/entrar?t=1', 'https://vezza.test.malo.test/x', 'javascript:alert(1)', 'no es una url', 42, null]) {
      Vezza._configurarParaTests({ fetchImpl: falso(() => json(200, { data: { url: ajeno } })).fetchImpl })
      assert.equal(await Vezza.urlDelPortal(), 'https://vezza.test/clientes', `se siguió ${ajeno}`)
    }
  })

  it('sin configurar avisa y no llama a VEZZA', async () => {
    delete process.env.VEZZA_TOKEN
    const { fetchImpl, pedidos } = falso(() => json(200, {}))
    Vezza._configurarParaTests({ fetchImpl })
    await assert.rejects(Vezza.urlDelPortal(), (e) => e instanceof Vezza.ErrorVezza && e.codigo === 'NO_CONFIGURADO')
    assert.equal(pedidos.length, 0)
  })
})

describe('obtenerCuenta', () => {
  it('lee la cuenta con el token del sistema', async () => {
    const { fetchImpl, pedidos } = falso(() => json(200, { data: CUENTA }))
    Vezza._configurarParaTests({ fetchImpl })
    const c = await Vezza.obtenerCuenta()
    assert.equal(c.cliente.nombre, 'Suelosur S.A.S.')
    assert.equal(c.desactualizado, false)
    assert.equal(pedidos[0].url, 'https://vezza.test/api/sistema-cuenta')
    assert.equal(pedidos[0].opciones.headers.Authorization, 'Bearer vz_token-de-prueba')
  })

  it('distingue token rechazado, sin conexión y sin configurar', async () => {
    Vezza._configurarParaTests({ fetchImpl: falso(() => json(401, { error: 'Token inválido' })).fetchImpl })
    await assert.rejects(Vezza.obtenerCuenta(), { codigo: 'TOKEN_INVALIDO' })
    for (const falla of [() => json(500, { error: 'x' }), () => json(200, {}), () => { throw new Error('timeout') }]) {
      Vezza._configurarParaTests({ fetchImpl: falso(falla).fetchImpl })
      await assert.rejects(Vezza.obtenerCuenta(), { codigo: 'SIN_CONEXION' })
    }
    delete process.env.VEZZA_URL
    await assert.rejects(Vezza.obtenerCuenta(), { codigo: 'NO_CONFIGURADO' })
  })

  it('guarda la cuenta 5 minutos: no vuelve a pedir enseguida', async () => {
    const { fetchImpl, pedidos } = falso(() => json(200, { data: CUENTA }))
    Vezza._configurarParaTests({ fetchImpl })
    await Vezza.obtenerCuenta()
    await Vezza.obtenerCuenta()
    await Vezza.obtenerCuenta({ actualizar: true }) // "Actualizar" tampoco antes de 30 segundos
    assert.equal(pedidos.length, 1)
  })

  it('si VEZZA deja de responder, muestra lo último que vio marcado desactualizado', async () => {
    let cae = false
    const { fetchImpl } = falso(() => (cae ? json(500, {}) : json(200, { data: CUENTA })))
    Vezza._configurarParaTests({ fetchImpl })
    await Vezza.obtenerCuenta()
    cae = true
    const realNow = Date.now
    Date.now = () => realNow() + 6 * 60_000 // pasó la caché
    try {
      const c = await Vezza.obtenerCuenta()
      assert.equal(c.desactualizado, true)
      assert.equal(c.cliente.nombre, 'Suelosur S.A.S.')
    } finally {
      Date.now = realNow
    }
  })

  it('un token rechazado no muestra datos viejos como si siguieran conectados', async () => {
    let rechaza = false
    const { fetchImpl } = falso(() => (rechaza ? json(401, {}) : json(200, { data: CUENTA })))
    Vezza._configurarParaTests({ fetchImpl })
    await Vezza.obtenerCuenta()
    rechaza = true
    const realNow = Date.now
    Date.now = () => realNow() + 6 * 60_000
    try {
      await assert.rejects(Vezza.obtenerCuenta(), { codigo: 'TOKEN_INVALIDO' })
      await assert.rejects(Vezza.obtenerCuenta(), { codigo: 'TOKEN_INVALIDO' }) // y la caché quedó vacía
    } finally {
      Date.now = realNow
    }
  })
})

const recibido = (extra = {}) => ({
  numero: '0001-00000007', emitido_en: '2026-12-03 10:00:00', anulado: false, anulado_en: null, motivo_anulacion: null, actualizado_en: '2026-12-03 10:00:00',
  datos: { fecha: '2026-12-03', concepto: 'Mantenimiento · diciembre 2026', monto: '25000.00', moneda: 'ARS', medio: 'Transferencia', cliente: { nombre: 'Suelosur S.A.S.' }, emisor: { nombre: 'VEZZA' }, periodo: null, leyenda: 'Comprobante no válido como factura' },
  ...extra,
})

describe('leerComprobante', () => {
  it('acepta uno bien formado', () => {
    const c = leerComprobante(recibido())
    assert.equal(c.numero, '0001-00000007')
    assert.equal(c.anulado, false)
    assert.equal(c.anulado_en, null)
    assert.equal(c.datos.concepto, 'Mantenimiento · diciembre 2026')
  })

  it('descarta lo que no tiene el número de VEZZA o le falta el contenido', () => {
    for (const malo of [null, 'texto', 7, [], {}, recibido({ numero: '0002-00000001' }), recibido({ numero: '../../etc' }), recibido({ numero: 7 }), recibido({ datos: null }), recibido({ datos: [1] }), recibido({ datos: 'x' })]) {
      assert.equal(leerComprobante(malo), null)
    }
  })
})

describe('resumirComprobante y detallarComprobante', () => {
  const fila = { numero: '0001-00000007', anulado: false, anulado_en: null, motivo_anulacion: null, datos: recibido().datos }

  it('resume lo que va en la lista', () => {
    assert.deepEqual(resumirComprobante(fila), { numero: '0001-00000007', fecha: '2026-12-03', concepto: 'Mantenimiento · diciembre 2026', monto: '25000.00', moneda: 'ARS', anulado: false, motivo_anulacion: null })
  })

  it('el detalle trae el emisor, el medio y la leyenda', () => {
    const d = detallarComprobante(fila)
    assert.equal(d.cliente, 'Suelosur S.A.S.')
    assert.equal(d.medio, 'Transferencia')
    assert.equal(d.periodo, null)
    assert.deepEqual(d.emisor, { nombre: 'VEZZA', cuit: null, contacto: null })
    assert.equal(d.leyenda, 'Comprobante no válido como factura')
  })

  it('un contenido raro no rompe: se muestra lo que haya, con emisor y leyenda por defecto', () => {
    const d = detallarComprobante({ ...fila, datos: { monto: { raro: true }, concepto: ['x'], periodo: { desde: '2026-12-15' }, emisor: 'texto' } })
    assert.equal(d.concepto, '')
    assert.equal(d.monto, '')
    assert.equal(d.moneda, 'ARS')
    assert.equal(d.fecha, null)
    assert.equal(d.periodo, null)
    assert.equal(d.emisor.nombre, 'VEZZA')
    assert.equal(d.leyenda, 'Comprobante no válido como factura')
  })

  it('un contenido que no es un objeto tampoco rompe', () => {
    assert.equal(resumirComprobante({ ...fila, datos: null }).concepto, '')
    assert.equal(detallarComprobante({ ...fila, datos: 'texto' }).emisor.nombre, 'VEZZA')
  })
})

describe('formatos', () => {
  it('monto en la moneda de VEZZA', () => {
    assert.match(montoVezza('25000.00', 'ARS').replace(/\s/g, ' '), /25\.000/)
    assert.equal(montoVezza('x', 'ARS'), '—')
    assert.equal(montoVezza('', 'ARS'), '—')
    assert.equal(montoVezza(null, 'ARS'), '—')
    assert.match(montoVezza('10', 'NOPE'), /NOPE/)
  })

  it('diaLargoVezza escribe el día como en el comprobante de VEZZA', () => {
    assert.equal(diaLargoVezza('2026-12-05'), '5 de diciembre de 2026')
    assert.equal(diaLargoVezza('2026-01-31'), '31 de enero de 2026')
    assert.equal(diaLargoVezza('2026-03-09 10:00:00'), '9 de marzo de 2026') // acepta una hora detrás
    assert.equal(diaLargoVezza('2026-13-05'), '') // mes que no existe
    assert.equal(diaLargoVezza(null), '')
    assert.equal(diaLargoVezza('basura'), '')
  })

  it('días hasta el vencimiento', () => {
    assert.equal(diasVezza(0), 'vence hoy')
    assert.equal(diasVezza(1), 'faltan 1 día')
    assert.equal(diasVezza(19), 'faltan 19 días')
    assert.equal(diasVezza(-1), 'venció hace 1 día')
    assert.equal(diasVezza(-5), 'venció hace 5 días')
    assert.equal(diasVezza(null), '')
  })
})
