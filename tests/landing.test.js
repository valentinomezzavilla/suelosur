'use strict'
// Landing pública (/) e inicio del sistema (/inicio). No toca la base: solo pide pantallas sin sesión.
const { describe, it, before, after, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { inicioPorRol } = require('../src/utils/inicio')
const { datosEmpresa } = require('../src/config/empresa')

const VARS = ['EMPRESA_WHATSAPP', 'EMPRESA_TELEFONO', 'EMPRESA_EMAIL', 'EMPRESA_DIRECCION', 'EMPRESA_ZONA', 'EMPRESA_HORARIO']
const limpiarVars = () => VARS.forEach((v) => delete process.env[v])

describe('landing pública', () => {
  let server, base
  before(async () => {
    const app = require('../src/app')
    server = app.listen(0)
    await new Promise((r) => server.once('listening', r))
    base = `http://127.0.0.1:${server.address().port}`
  })
  after(() => server.close())
  afterEach(limpiarVars)

  it('/ muestra la landing sin sesión (no redirige al login ni al dashboard)', async () => {
    const res = await fetch(base + '/', { redirect: 'manual' })
    assert.equal(res.status, 200)
    const html = await res.text()
    assert.match(html, /Pedir presupuesto/)
    assert.match(html, /id="servicios"/)
    assert.match(html, /href="\/auth\/login"/)
    assert.match(html, /Desarrollado por/)
    assert.doesNotMatch(html.split('</header>')[0], /auth\/login/) // el acceso al sistema va solo en el pie
  })

  it('/inicio sin sesión lleva al login', async () => {
    const res = await fetch(base + '/inicio', { redirect: 'manual' })
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), '/auth/login')
  })

  it('muestra solo los datos de contacto cargados', async () => {
    let html = await (await fetch(base + '/')).text()
    assert.doesNotMatch(html, /wa\.me/)
    assert.doesNotMatch(html, /landing-contact-list/)

    process.env.EMPRESA_WHATSAPP = '+54 9 351 000-0000'
    process.env.EMPRESA_EMAIL = 'ventas@ejemplo.com'
    html = await (await fetch(base + '/')).text()
    assert.match(html, /https:\/\/wa\.me\/5493510000000\?text=/)
    assert.match(html, /mailto:ventas@ejemplo\.com/)
  })
})

describe('inicio por rol', () => {
  it('cada rol va a su pantalla', () => {
    assert.equal(inicioPorRol('dueno'), '/dashboard')
    assert.equal(inicioPorRol('admin_ventas'), '/ventas')
    assert.equal(inicioPorRol('admin_contable'), '/liquidaciones')
    assert.equal(inicioPorRol('chofer'), '/hoja-de-ruta')
    assert.equal(inicioPorRol('otro'), '/ventas')
  })

  it('datosEmpresa sin variables no inventa contactos', () => {
    limpiarVars()
    const e = datosEmpresa()
    assert.equal(e.whatsappUrl, null)
    assert.equal(e.email, null)
    assert.equal(e.telefono, null)
  })
})
