'use strict'
// Pago a VEZZA vencido: deja en `res.locals.alertaVezza` el aviso de vencimiento para que el layout (views/layouts/main.ejs) abra,
// en cada pantalla del panel, la ventana para abonar el saldo vencido. Es la misma alerta del dashboard.
//
// - Solo para el dueño, que es quien puede entrar a "Acceder a VEZZA" y pagar (a los demás ni se les consulta a VEZZA).
// - Solo al abrir una pantalla (GET): un formulario que vuelve con errores no queda tapado.
// - No dentro de "Acceder a VEZZA" (/vezza): ahí ya están la cuenta y el botón de pagar.
// - La consulta se hace recién cuando la pantalla se va a dibujar (se envuelve `res.render`): redirecciones, JSON, descargas (PDF,
//   Excel) y vistas sin layout (remito, comprobante) no esperan a VEZZA.
// - No frena el sistema: `alertaDelPanel` espera a VEZZA como mucho 2,5 s, guarda el resultado unos segundos y nunca lanza.
const Vezza = require('../services/vezza.service')
const { formatoVezza } = require('../utils/vezza')

const enVezza = (ruta) => ruta === '/vezza' || ruta.startsWith('/vezza/')

module.exports = function alertaVezza(req, res, next) {
  const usuario = req.session && req.session.user
  if (req.method !== 'GET' || !usuario || usuario.rol !== 'dueno' || enVezza(req.path)) return next()

  // `express-ejs-layouts` ya envolvió `res.render` (va antes en app.js): se lo envuelve otra vez para sumar la alerta.
  const dibujar = res.render
  res.render = function (vista, opciones, devolver) {
    const datos = typeof opciones === 'function' || opciones === undefined ? {} : opciones
    const alDibujar = typeof opciones === 'function' ? opciones : devolver
    // Sin layout no hay dónde mostrarla; y si la vista ya trae la suya (el dashboard la pide a la vez que el resto), no se pide de nuevo.
    if (datos.layout === false || datos.alertaVezza !== undefined) return dibujar.call(res, vista, datos, alDibujar)
    Vezza.alertaDelPanel()
      .then((alerta) => {
        res.locals.alertaVezza = alerta
        res.locals.formatoVezza = formatoVezza
        dibujar.call(res, vista, datos, alDibujar)
      })
      .catch(next)
  }
  next()
}
