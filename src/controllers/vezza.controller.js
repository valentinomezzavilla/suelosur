'use strict'
const Vezza = require('../services/vezza.service')
const Comprobantes = require('../models/vezzaComprobantes.model')
const { montoVezza, diaLargoVezza, diasVezza } = require('../utils/vezza')
const { fmtFecha, fmtFechaHora, ZONA_HORARIA } = require('../utils/fecha')

// "Acceder a VEZZA": la cuenta del negocio con VEZZA, el botón para pagar en su portal y sus comprobantes de pago.
// Solo el dueño (se exige en src/routes/vezza.routes.js). El sistema no cobra nada: el pago se hace en el portal de VEZZA.

const TITULO = 'Acceder a VEZZA'
// `instante` es un ISO con zona (cuándo se pidió la cuenta a VEZZA): se muestra en hora de Argentina, no en la del servidor,
// con el formato del sistema (DD/MM/AAAA HH:MM).
const PARTES_LOCALES = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONA_HORARIA, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
function instante(iso) {
  const fecha = new Date(iso)
  if (Number.isNaN(fecha.getTime())) return ''
  const p = {}
  for (const { type, value } of PARTES_LOCALES.formatToParts(fecha)) p[type] = value
  return fmtFechaHora(`${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`)
}
const formato = { monto: montoVezza, dia: (d) => fmtFecha(d) || '—', diaLargo: diaLargoVezza, dias: diasVezza, instante, fechaHora: fmtFechaHora }

// La lista de comprobantes sale de la base: si falla, la cuenta se sigue viendo (el módulo es solo informativo).
const comprobantesONulo = () => Comprobantes.listar().catch((e) => {
  console.error('[vezza] no se pudieron leer los comprobantes guardados:', e)
  return null
})

const VezzaController = {

  async index(req, res) {
    try {
      // La cuenta y la copia de comprobantes se piden a VEZZA a la vez; si la cuenta falla, los comprobantes guardados se ven igual.
      const [resultado, comprobantes] = await Promise.all([
        Vezza.obtenerCuenta({ actualizar: req.query.actualizar === '1' }).then(
          (cuenta) => ({ cuenta, error: null }),
          (e) => {
            if (!(e instanceof Vezza.ErrorVezza)) throw e
            return { cuenta: null, error: e.message }
          },
        ),
        comprobantesONulo(),
      ])
      res.status(resultado.error ? 502 : 200).render('pages/vezza/cuenta', { titulo: TITULO, ...resultado, comprobantes, formato })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar tu cuenta con VEZZA.')
      res.redirect('/inicio')
    }
  },

  // "Pagar en el portal de VEZZA": el formulario abre una pestaña nueva que sigue al portal con la sesión ya iniciada.
  async acceder(req, res) {
    try {
      res.redirect(303, await Vezza.urlDelPortal())
    } catch (err) {
      if (!(err instanceof Vezza.ErrorVezza)) console.error(err)
      req.flash('error', err instanceof Vezza.ErrorVezza ? err.message : 'No se pudo abrir el portal de VEZZA.')
      res.redirect(303, '/vezza')
    }
  },

  // Un comprobante en A4, para imprimirlo o guardarlo como PDF desde el navegador (sin menú: layout false).
  async comprobante(req, res) {
    try {
      const comprobante = await Comprobantes.obtener(req.params.numero)
      if (!comprobante) {
        return res.status(404).render('pages/error', { layout: 'layouts/main', titulo: 'No encontrado', mensaje: 'Comprobante no encontrado.' })
      }
      res.render('pages/vezza/comprobante', { layout: false, titulo: `Comprobante ${comprobante.numero}`, comprobante, formato })
    } catch (err) {
      console.error(err)
      req.flash('error', 'Error al cargar el comprobante.')
      res.redirect('/vezza')
    }
  },
}

module.exports = VezzaController
