'use strict'
// "Acceder a VEZZA": la copia local de los comprobantes de pago que VEZZA le emite al negocio. Corre dentro de la
// transacción de prueba (ROLLBACK al final); VEZZA es un fetch falso, no se sale a la red.
const prueba = require('./helpers/db')
const { describe, it, before, after, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const db = require('../src/config/db')
const Vezza = require('../src/services/vezza.service')
const Comprobantes = require('../src/models/vezzaComprobantes.model')

const numero = (n) => `0001-${String(n).padStart(8, '0')}`
const recibido = (n, extra = {}) => ({
  numero: numero(n), emitido_en: '2026-12-03 10:00:00', anulado: false, anulado_en: null, motivo_anulacion: null, actualizado_en: `2026-12-03 10:00:0${n}`,
  datos: { numero: numero(n), fecha: '2026-12-03', concepto: `Mantenimiento · mes ${n}`, monto: '25000.00', moneda: 'ARS', medio: 'Transferencia', cliente: { nombre: 'Suelosur S.A.S.' }, emisor: { nombre: 'VEZZA' }, periodo: null, leyenda: 'Comprobante no válido como factura' },
  ...extra,
})
const json = (status, cuerpo) => ({ status, ok: status >= 200 && status < 300, json: async () => cuerpo })
const guardados = async () => (await prueba.q(`SELECT * FROM vezza_comprobantes ORDER BY numero`)).rows
const cursorGuardado = async () => (await prueba.q(`SELECT valor FROM vezza_sincronizacion WHERE clave = 'comprobantes_cursor'`)).rows[0]?.valor ?? null

before(async () => {
  await prueba.abrir()
  await db.migrarVezza() // sin desplegar todavía, se aplica dentro de la prueba (y se deshace con el ROLLBACK)
})
after(() => prueba.cerrar())

describe('copia de los comprobantes de VEZZA', () => {
  let pedidos
  let paginas   // cursor → `data` que responde VEZZA
  let falla     // si es una función, responde ella (VEZZA caído, token rechazado…)
  const avisoOriginal = console.warn

  beforeEach(async () => {
    await prueba.q(`DELETE FROM vezza_comprobantes`)
    await prueba.q(`DELETE FROM vezza_sincronizacion`)
    process.env.VEZZA_URL = 'https://vezza.test'
    process.env.VEZZA_TOKEN = 'vz_token-de-prueba'
    console.warn = () => {}
    pedidos = []
    paginas = {}
    falla = null
    Vezza._configurarParaTests({
      fetchImpl: async (url, opciones) => {
        pedidos.push({ url, opciones })
        if (falla) return falla(url)
        const desde = new URL(url).searchParams.get('desde') ?? ''
        return json(200, { data: paginas[desde] ?? { comprobantes: [], siguiente: desde || null, hay_mas: false } })
      },
    })
  })
  afterEach(() => {
    delete process.env.VEZZA_URL
    delete process.env.VEZZA_TOKEN
    console.warn = avisoOriginal
  })

  it('copia con el token del sistema, guarda el cursor y la próxima vez pide solo lo nuevo', async () => {
    paginas[''] = { comprobantes: [recibido(1), recibido(2)], siguiente: 'c2', hay_mas: false }
    assert.deepEqual(await Comprobantes.sincronizar(), { copiados: 2 })
    assert.equal(pedidos[0].url, 'https://vezza.test/api/sistema-comprobantes')
    assert.equal(pedidos[0].opciones.headers.Authorization, 'Bearer vz_token-de-prueba')
    assert.equal(await cursorGuardado(), 'c2')

    paginas.c2 = { comprobantes: [recibido(3)], siguiente: 'c3', hay_mas: false }
    await Comprobantes.sincronizar()
    assert.equal(pedidos[1].url, 'https://vezza.test/api/sistema-comprobantes?desde=c2')
    assert.deepEqual((await guardados()).map((f) => f.numero), [numero(1), numero(2), numero(3)])
  })

  it('guarda el contenido tal cual llegó (con tildes) y se lee de vuelta como objeto', async () => {
    paginas[''] = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: false }
    await Comprobantes.sincronizar()
    const [fila] = await guardados()
    assert.equal(fila.datos.concepto, 'Mantenimiento · mes 1')
    assert.equal(fila.datos.cliente.nombre, 'Suelosur S.A.S.')
    assert.equal(fila.anulado, false)
    assert.match(fila.copiado_en, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/) // hora local en el formato del sistema
  })

  it('sigue las páginas mientras VEZZA diga que hay más', async () => {
    paginas[''] = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: true }
    paginas.c1 = { comprobantes: [recibido(2)], siguiente: 'c2', hay_mas: false }
    assert.deepEqual(await Comprobantes.sincronizar(), { copiados: 2 })
    assert.equal(pedidos.length, 2)
    assert.equal((await guardados()).length, 2)
  })

  it('si dice que hay más pero el cursor no avanza, corta en vez de pedir lo mismo 50 veces', async () => {
    paginas[''] = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: true }
    paginas.c1 = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: true }
    await Comprobantes.sincronizar()
    assert.equal(pedidos.length, 2)
  })

  it('copiar dos veces lo mismo no duplica, y la anulación llega', async () => {
    paginas[''] = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: false }
    await Comprobantes.sincronizar()
    paginas.c1 = { comprobantes: [recibido(1, { anulado: true, anulado_en: '2026-12-04 09:00:00', motivo_anulacion: 'Se borró el pago', actualizado_en: '2026-12-04 09:00:00' })], siguiente: 'c1b', hay_mas: false }
    await Comprobantes.sincronizar()
    const filas = await guardados()
    assert.equal(filas.length, 1)
    assert.equal(filas[0].anulado, true)
    assert.equal(filas[0].anulado_en, '2026-12-04 09:00:00')
    assert.equal(filas[0].motivo_anulacion, 'Se borró el pago')
  })

  it('un anulado no vuelve a vigente aunque llegue un aviso viejo, y el contenido no cambia aunque VEZZA mande otra cosa', async () => {
    paginas[''] = { comprobantes: [recibido(1, { anulado: true, anulado_en: '2026-12-04 09:00:00', motivo_anulacion: 'Se borró el pago' })], siguiente: 'c1', hay_mas: false }
    await Comprobantes.sincronizar()
    const viejo = recibido(1) // un aviso anterior a la anulación: vigente y con otro concepto
    viejo.datos.concepto = 'Otro concepto'
    paginas.c1 = { comprobantes: [viejo], siguiente: 'c1b', hay_mas: false }
    await Comprobantes.sincronizar()
    const [fila] = await guardados()
    assert.equal(fila.anulado, true, 'volvió a vigente')
    assert.equal(fila.anulado_en, '2026-12-04 09:00:00')
    assert.equal(fila.motivo_anulacion, 'Se borró el pago')
    assert.equal(fila.datos.concepto, 'Mantenimiento · mes 1', 'el contenido cambió')
  })

  it('una segunda anulación no pisa la fecha ni el motivo de la primera', async () => {
    paginas[''] = { comprobantes: [recibido(1, { anulado: true, anulado_en: '2026-12-04 09:00:00', motivo_anulacion: 'Se borró el pago' })], siguiente: 'c1', hay_mas: false }
    await Comprobantes.sincronizar()
    paginas.c1 = { comprobantes: [recibido(1, { anulado: true, anulado_en: '2026-12-09 09:00:00', motivo_anulacion: 'Otro motivo' })], siguiente: 'c1b', hay_mas: false }
    await Comprobantes.sincronizar()
    const [fila] = await guardados()
    assert.equal(fila.anulado_en, '2026-12-04 09:00:00')
    assert.equal(fila.motivo_anulacion, 'Se borró el pago')
  })

  it('descarta los comprobantes mal formados y guarda el resto de la página', async () => {
    paginas[''] = { comprobantes: [recibido(1), { numero: '0009-00000001', datos: {} }, null, recibido(2, { datos: null })], siguiente: 'c', hay_mas: false }
    assert.deepEqual(await Comprobantes.sincronizar(), { copiados: 1 })
    assert.deepEqual((await guardados()).map((f) => f.numero), [numero(1)])
  })

  it('si la segunda página falla, la primera queda guardada con su cursor y la próxima copia sigue desde ahí', async () => {
    paginas[''] = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: true }
    falla = (url) => (new URL(url).searchParams.get('desde') === 'c1' ? json(500, { error: 'x' }) : json(200, { data: paginas[''] }))
    await assert.rejects(Comprobantes.sincronizar(), { codigo: 'SIN_CONEXION' })
    assert.equal((await guardados()).length, 1)
    assert.equal(await cursorGuardado(), 'c1')
    falla = null
    paginas.c1 = { comprobantes: [recibido(2)], siguiente: 'c2', hay_mas: false }
    await Comprobantes.sincronizar()
    assert.equal(pedidos.at(-1).url, 'https://vezza.test/api/sistema-comprobantes?desde=c1')
    assert.equal((await guardados()).length, 2)
  })

  it('nunca corren dos copias a la vez', async () => {
    paginas[''] = { comprobantes: [recibido(1)], siguiente: 'c1', hay_mas: false }
    const [a, b] = await Promise.all([Comprobantes.sincronizar(), Comprobantes.sincronizar()])
    assert.equal(a, b) // la segunda llamada recibe la misma copia en curso
    assert.equal(pedidos.length, 1)
  })

  it('sin la conexión configurada no pide nada', async () => {
    delete process.env.VEZZA_TOKEN
    assert.deepEqual(await Comprobantes.sincronizar(), { copiados: 0 })
    assert.equal(pedidos.length, 0)
  })
})

describe('lista y comprobante', () => {
  let respuesta
  const avisoOriginal = console.warn

  beforeEach(async () => {
    await prueba.q(`DELETE FROM vezza_comprobantes`)
    await prueba.q(`DELETE FROM vezza_sincronizacion`)
    process.env.VEZZA_URL = 'https://vezza.test'
    process.env.VEZZA_TOKEN = 'vz_token-de-prueba'
    console.warn = () => {}
    respuesta = () => json(200, { data: { comprobantes: [recibido(1), recibido(2, { anulado: true, anulado_en: '2026-12-04 09:00:00', motivo_anulacion: 'Se borró el pago' })], siguiente: 'c2', hay_mas: false } })
    Vezza._configurarParaTests({ fetchImpl: async () => respuesta() })
  })
  afterEach(() => {
    delete process.env.VEZZA_URL
    delete process.env.VEZZA_TOKEN
    console.warn = avisoOriginal
  })

  it('copia primero y lista del más nuevo al más viejo, con el anulado marcado', async () => {
    const lista = await Comprobantes.listar()
    assert.equal(lista.desactualizado, false)
    assert.deepEqual(lista.comprobantes.map((c) => c.numero), [numero(2), numero(1)])
    assert.equal(lista.comprobantes[0].anulado, true)
    assert.equal(lista.comprobantes[0].motivo_anulacion, 'Se borró el pago')
    assert.deepEqual(lista.comprobantes[1], { numero: numero(1), fecha: '2026-12-03', concepto: 'Mantenimiento · mes 1', monto: '25000.00', moneda: 'ARS', anulado: false, motivo_anulacion: null })
    assert.match(lista.copiado_en, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('si VEZZA no responde, igual muestra lo ya guardado y lo marca desactualizado', async () => {
    await Comprobantes.listar()
    respuesta = () => json(500, { error: 'x' })
    const lista = await Comprobantes.listar()
    assert.equal(lista.desactualizado, true)
    assert.equal(lista.comprobantes.length, 2)
  })

  it('un token rechazado no borra lo ya copiado', async () => {
    await Comprobantes.listar()
    respuesta = () => json(401, { error: 'Token inválido' })
    const lista = await Comprobantes.listar()
    assert.equal(lista.desactualizado, true)
    assert.equal(lista.comprobantes.length, 2)
    assert.equal((await guardados()).length, 2)
  })

  it('sin la conexión configurada lista lo guardado sin marcarlo como desactualizado', async () => {
    await Comprobantes.listar()
    delete process.env.VEZZA_URL
    const lista = await Comprobantes.listar()
    assert.equal(lista.desactualizado, false)
    assert.equal(lista.comprobantes.length, 2)
  })

  it('todavía sin comprobantes: lista vacía y sin fecha de copia', async () => {
    respuesta = () => json(200, { data: { comprobantes: [], siguiente: null, hay_mas: false } })
    const lista = await Comprobantes.listar()
    assert.deepEqual(lista, { comprobantes: [], copiado_en: null, desactualizado: false })
  })

  it('obtiene uno completo; un número raro o inexistente da null', async () => {
    await Comprobantes.listar()
    const c = await Comprobantes.obtener(numero(2))
    assert.equal(c.numero, numero(2))
    assert.equal(c.anulado, true)
    assert.equal(c.anulado_en, '2026-12-04 09:00:00')
    assert.equal(c.concepto, 'Mantenimiento · mes 2')
    assert.equal(c.emisor.nombre, 'VEZZA')
    assert.equal(await Comprobantes.obtener(numero(99)), null)
    for (const raro of ['../../etc/passwd', '0001-1', "0001-00000001' OR '1'='1", undefined]) assert.equal(await Comprobantes.obtener(raro), null)
  })
})
