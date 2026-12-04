'use strict'
const VentasModel = require('../models/ventas.model')
const TransaccionesModel = require('../models/transacciones.model')
const FlotaModel = require('../models/flota.model')
const EmpleadosModel = require('../models/empleados.model')
const AlertasModel = require('../models/alertas.model')
const { resolverPeriodo, etiquetaPeriodo } = require('../utils/periodos')
const Vezza = require('../services/vezza.service')
const { montoVezza } = require('../utils/vezza')
const { fmtFecha } = require('../utils/fecha')

const formatoVezza = { monto: montoVezza, dia: (d) => fmtFecha(d) || '—' }

const DashboardController = {
  async index(req, res) {
    // La alerta de vencimiento del pago a VEZZA (solo el dueño llega acá) se consulta a la vez que el resto y nunca lanza ni demora de más.
    const alertaPendiente = Vezza.alertaDePagoVezza()
    try {
      const periodo = resolverPeriodo({ preset: 'mes' })
      const filtros = { fechaDesde: periodo.desde, fechaHasta: periodo.hasta }
      const ventas = await VentasModel.resumen(filtros)
      const trans  = await TransaccionesModel.resumen(filtros)
      const flota  = await FlotaModel.resumenFlota()
      const choferes = (await EmpleadosModel.listarChoferes({ soloActivos: true })).length
      const alertas = await AlertasModel.resumen()
      const topAlertas = (await AlertasModel.listar({})).slice(0, 8)

      res.render('pages/dashboard', {
        titulo: 'Dashboard',
        periodoLabel: etiquetaPeriodo(periodo),
        ventas, trans, flota, choferes, alertas, topAlertas,
        alertaVezza: await alertaPendiente, formatoVezza,
      })
    } catch (err) {
      console.error(err); req.flash('error', 'Error al cargar el dashboard.')
      res.render('pages/dashboard', { titulo: 'Dashboard', periodoLabel: '', ventas: {count:0,total:0}, trans: {total:0,count:0,ventas:0,alquileres:0}, flota: {total:0,porEstado:{}}, choferes: 0, alertas: {total:0,vencido:0,critico:0}, topAlertas: [] })
    }
  },
}

module.exports = DashboardController
