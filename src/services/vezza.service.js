'use strict'
const { alertaDePago } = require('../utils/vezza')
// Cuenta del negocio con VEZZA (quien hizo y mantiene este sistema), leída del admin de VEZZA con el token de este sistema.
// El token nunca sale del servidor: el navegador solo habla con /vezza.
// Es solo informativo y el sistema NO cobra nada: el pago (Mercado Pago, transferencia o débito) se hace en el portal de VEZZA, a
// donde "Pagar en el portal" lleva al dueño. Si VEZZA no responde, el sistema sigue andando igual y se muestra lo último que se vio.

const CACHE_MS = 5 * 60_000        // la cuenta cambia poco: se pide a VEZZA como mucho cada 5 minutos
const ACTUALIZAR_MIN_MS = 30_000   // el botón "Actualizar" no puede pedir más seguido que esto
const TIMEOUT_MS = 8_000
const ACCESO_TIMEOUT_MS = 5_000    // el dueño espera en una pestaña en blanco: no más que esto
const ESPERA_ALERTA_MS = 2_500     // lo máximo que el inicio espera a VEZZA para armar la alerta
const FRESCURA_ALERTA_MS = 6 * 3_600_000 // una cuenta vieja (VEZZA caído) más que esto ya no sirve para avisar días de vencimiento
const VIGENCIA_PANEL_MS = 30_000   // la alerta que se mira en cada pantalla se recalcula como mucho cada tanto (también si VEZZA falló)

/** Un fallo con un mensaje que se le puede mostrar tal cual al dueño. */
class ErrorVezza extends Error {
  constructor(codigo, mensaje) {
    super(mensaje)
    this.name = 'ErrorVezza'
    this.codigo = codigo // NO_CONFIGURADO | TOKEN_INVALIDO | SIN_CONEXION
  }
}

let cache = null // { datos, en }
let alertaPanel = null // { alerta, hasta }
let alertaPanelEnCurso = null
let pedir = (url, opciones) => fetch(url, opciones)

/** Solo para tests: reemplaza fetch y vacía la caché. */
function _configurarParaTests({ fetchImpl } = {}) {
  if (fetchImpl) pedir = fetchImpl
  cache = null
  alertaPanel = null
  alertaPanelEnCurso = null
}

function configuracion() {
  const url = (process.env.VEZZA_URL || '').trim().replace(/\/+$/, '')
  const token = (process.env.VEZZA_TOKEN || '').trim()
  return { url, token }
}

/** ¿Están cargadas VEZZA_URL y VEZZA_TOKEN? Sin las dos, el módulo avisa que no está configurado. */
const configurado = () => { const { url, token } = configuracion(); return Boolean(url && token) }

const sinConfigurar = () => new ErrorVezza('NO_CONFIGURADO', 'La conexión con VEZZA todavía no está configurada. Avisale a VEZZA para que la active.')
const tokenInvalido = () => new ErrorVezza('TOKEN_INVALIDO', 'VEZZA no reconoce este sistema. Avisale a VEZZA para que revise la conexión.')
const sinConexion = () => new ErrorVezza('SIN_CONEXION', 'No pudimos conectarnos con VEZZA. Probá de nuevo en unos minutos.')

const opciones = (token, metodo, ms) => ({
  method: metodo,
  headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  signal: AbortSignal.timeout(ms),
})

/** GET a VEZZA con el token del sistema; devuelve `data`. Un 401 es TOKEN_INVALIDO; cualquier otra falla, SIN_CONEXION. */
async function pedirAVezza(ruta) {
  if (!configurado()) throw sinConfigurar()
  const { url, token } = configuracion()
  let res
  try {
    res = await pedir(`${url}${ruta}`, opciones(token, 'GET', TIMEOUT_MS))
  } catch (e) {
    console.warn('[vezza] no respondió:', e.message)
    throw sinConexion()
  }
  if (res.status === 401) throw tokenInvalido()
  const cuerpo = res.ok ? await res.json().catch(() => null) : null
  if (!cuerpo || !cuerpo.data) {
    console.warn('[vezza] respondió con un error:', res.status)
    throw sinConexion()
  }
  return cuerpo.data
}

const conEstado = (desactualizado) => ({ ...cache.datos, actualizado_en: new Date(cache.en).toISOString(), desactualizado })

/**
 * El estado de la cuenta. Se guarda 5 minutos; con `actualizar` se pide de nuevo (como mucho cada 30 segundos). Si VEZZA no
 * responde, devuelve lo último que se vio marcado `desactualizado`. Un token rechazado nunca muestra datos viejos.
 */
async function obtenerCuenta({ actualizar = false } = {}) {
  if (!configurado()) throw sinConfigurar()
  const edad = cache ? Date.now() - cache.en : Infinity
  if (edad < (actualizar ? ACTUALIZAR_MIN_MS : CACHE_MS)) return conEstado(false)
  try {
    cache = { datos: await pedirAVezza('/api/sistema-cuenta'), en: Date.now() }
    return conEstado(false)
  } catch (err) {
    if (err.codigo === 'TOKEN_INVALIDO') {
      // El token ya no vale (lo regeneraron o borraron el sistema): no se muestran datos viejos como si siguieran conectados.
      cache = null
      throw err
    }
    if (cache) return conEstado(true)
    throw err
  }
}

/**
 * A dónde mandar al dueño para pagar: un link de un solo uso (vale 10 minutos) que lo deja adentro del portal de VEZZA sin pedirle
 * la contraseña (VEZZA lo da a cambio del token de este sistema) o, si VEZZA no lo da, el portal común (`{VEZZA_URL}/clientes`),
 * donde ve el login. Un fallo de VEZZA nunca le impide llegar a pagar. Solo se sigue un link del propio dominio de VEZZA.
 */
async function urlDelPortal() {
  if (!configurado()) throw sinConfigurar()
  const { url, token } = configuracion()
  try {
    const res = await pedir(`${url}/api/sistema-acceso`, opciones(token, 'POST', ACCESO_TIMEOUT_MS))
    const cuerpo = res.ok ? await res.json().catch(() => null) : null
    const link = cuerpo && cuerpo.data ? cuerpo.data.url : null
    if (typeof link === 'string' && new URL(link).origin === new URL(url).origin) return new URL(link).href
    console.warn('[vezza] no dio el link de acceso al portal:', res.status)
  } catch (e) {
    console.warn('[vezza] no respondió al pedir el acceso al portal:', e.message)
  }
  return `${url}/clientes`
}

/**
 * La alerta de vencimiento para el inicio del dueño, o null si no hay nada que avisar (o no se pudo saber). Nunca lanza y nunca
 * demora el inicio más de `esperaMs`: si VEZZA tarda, el inicio sigue sin la alerta y la próxima visita ya la tiene (la consulta
 * continúa y queda en la caché). Se pide con `actualizar` (a VEZZA como mucho cada 30 segundos) para que, después de pagar, la
 * alerta se vaya enseguida. Los días del vencimiento vienen contados por VEZZA al pedirlos: no se usa una cuenta de hace horas.
 */
async function alertaDePagoVezza({ esperaMs = ESPERA_ALERTA_MS } = {}) {
  if (!configurado()) return null
  let temporizador
  try {
    const limite = new Promise((_, rechazar) => { temporizador = setTimeout(() => rechazar(new Error('VEZZA tardó más de lo esperado')), esperaMs) })
    const cuenta = await Promise.race([obtenerCuenta({ actualizar: true }), limite])
    if (cuenta.desactualizado && Date.now() - Date.parse(cuenta.actualizado_en) > FRESCURA_ALERTA_MS) return null
    return alertaDePago(cuenta)
  } catch (e) {
    console.warn('[vezza] no se pudo armar la alerta de vencimiento:', e.message)
    return null
  } finally {
    clearTimeout(temporizador)
  }
}

/**
 * La alerta de vencimiento para las demás pantallas del panel (el aviso del pago vencido se mira en todas, no solo en el inicio).
 * Como se pide en cada visita, el resultado se guarda `VIGENCIA_PANEL_MS` —también si VEZZA falló o tardó— y las visitas que llegan
 * mientras se consulta comparten una sola consulta: así un VEZZA caído no demora cada pantalla. Nunca lanza.
 */
async function alertaDelPanel() {
  if (!configurado()) return null
  if (alertaPanel && alertaPanel.hasta > Date.now()) return alertaPanel.alerta
  alertaPanelEnCurso ??= alertaDePagoVezza()
    .then((alerta) => { alertaPanel = { alerta, hasta: Date.now() + VIGENCIA_PANEL_MS }; return alerta })
    .finally(() => { alertaPanelEnCurso = null })
  return alertaPanelEnCurso
}

module.exports = { ErrorVezza, configurado, pedirAVezza, obtenerCuenta, urlDelPortal, alertaDePagoVezza, alertaDelPanel, _configurarParaTests }
