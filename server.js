require('dotenv').config()
// El servidor corre en UTC: sin esto, todo cálculo con fechas locales (setHours, getDate, etc.)
// cambia de día a las 21 hs de Argentina. Tiene que ir antes de cualquier uso de Date.
process.env.TZ = process.env.TZ || require('./src/utils/fecha').ZONA_HORARIA
const { initDB, limpiarRastreoViejo } = require('./src/config/db')
const app = require('./src/app')

const PORT = process.env.PORT || 3000
const DIA_MS = 24 * 60 * 60 * 1000

// Atrapar excepciones que escapan a try/catch — para no morir silencioso en producción
process.on('uncaughtException', (err) => {
  console.error('💥 uncaughtException:', err)
})
process.on('unhandledRejection', (reason) => {
  console.error('💥 unhandledRejection:', reason)
})

initDB()
  .then(async () => {
    // Facturación: las OP pendientes de facturar marcadas antes de sumar el IVA al neto pasan
    // al criterio nuevo (una sola vez). Antes de sincronizar los cargos de cuenta corriente.
    try {
      const nros = await require('./src/models/facturacion.model').sumarIvaAPendientesViejas()
      if (nros) console.log(!nros.length ? '🧾 IVA sobre el neto: no había operaciones pendientes de facturar viejas' : `🧾 IVA 21% sumado a ${nros.length} operación(es) pendientes de facturar: ${nros.map(n => 'OP-' + String(n).padStart(4, '0')).join(', ')}`)
    } catch (e) { console.error('Sumar IVA a las operaciones pendientes de facturar (se reintenta en el próximo arranque):', e.message) }
    // Cuenta corriente: cada venta a cta. cte. no anulada con exactamente un cargo por su
    // total (completa los que faltan, corrige importes, quita los de anuladas). Idempotente.
    try {
      const cambios = await require('./src/models/ventas.model').sincronizarTodosLosCargosCC()
      if (cambios.length) console.log(`💳 Cuenta corriente: ${cambios.length} cargo(s) corregido(s)\n   ` + cambios.join('\n   '))
    } catch (e) { console.error('Sincronizar cargos de cuenta corriente:', e.message) }
    // Lo mismo con los alquileres cobrados: en la cuenta del cliente, exactamente lo cobrado
    // (completa el uso del saldo a favor que no se descontaba, quita cargos que no corresponden)
    try {
      const { cambios, revisar } = await require('./src/models/alquileres.model').sincronizarTodosLosCargosCC()
      if (cambios.length) console.log(`💳 Cuenta corriente (alquileres): ${cambios.length} cargo(s) corregido(s)\n   ` + cambios.join('\n   '))
      if (revisar.length) console.log(`⚠️  Alquileres cuya cuenta no coincide con el cobro y no se corrigen solos (revisar con "npm run revisar:saldos"): ${revisar.join(', ')}`)
    } catch (e) { console.error('Sincronizar cargos de alquileres:', e.message) }

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`✅ Suelosur corriendo en puerto ${PORT}`)
      // "Acceder a VEZZA": copia de los comprobantes de pago (solo si VEZZA_URL y VEZZA_TOKEN están cargadas)
      require('./src/models/vezzaComprobantes.model').iniciarCopiaPeriodica()
    })
    // Limpieza del rastreo GPS: conserva la última semana. Corre al arrancar
    // (cubre los reinicios del contenedor) y luego cada 24 h mientras la app viva.
    limpiarRastreoViejo(7)
    setInterval(() => limpiarRastreoViejo(7), DIA_MS)
  })
  .catch(err => {
    console.error('❌ Error inicializando la base de datos:', err)
    process.exit(1)
  })
