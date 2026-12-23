'use strict'
// Arnés de pruebas contra la base de datos.
//
// No hay base de desarrollo: el .env apunta a PRODUCCIÓN. Por eso cada archivo de prueba
// trabaja dentro de UNA transacción que se deshace al final (ROLLBACK): nada de lo que
// hacen las pruebas queda guardado. Cada sentencia corre en su propio SAVEPOINT, así un
// error esperado (ej. "contenedor ocupado") no aborta la transacción entera.
//
// IMPORTANTE: requerir este archivo ANTES que cualquier modelo: los modelos copian `query`
// y `transaction` de src/config/db en el momento en que se cargan.
const path = require('path')
process.env.TZ = process.env.TZ || 'America/Argentina/Cordoba'
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') })
const db = require('../../src/config/db')

let cliente = null
let contador = 0
let secuenciaInicial = null

const aPostgres = (sql) => { let i = 0; return String(sql).replace(/\?/g, () => `$${++i}`) }

async function enSavepoint(fn) {
  const sp = `sp_${++contador}`
  await cliente.query(`SAVEPOINT ${sp}`)
  try {
    const r = await fn()
    await cliente.query(`RELEASE SAVEPOINT ${sp}`)
    return r
  } catch (e) {
    await cliente.query(`ROLLBACK TO SAVEPOINT ${sp}`)
    throw e
  }
}

const correr = (sql, params = []) => enSavepoint(() => cliente.query(sql, params))

// Mientras dura la prueba, todo el código de la app pasa por la transacción de prueba.
db.query = (sql, params) => correr(aPostgres(sql), params)
db.pool.query = (sql, params) => correr(sql, params)
db.transaction = (fn) => enSavepoint(() => fn((sql, params) => correr(aPostgres(sql), params)))

async function abrir() {
  cliente = await db.pool.connect()
  // Cualquier otra conexión escribiría FUERA de la transacción de prueba (en producción).
  db.pool.connect = async () => { throw new Error('Prueba: el código intentó abrir otra conexión a la base') }
  await cliente.query('BEGIN')
  // nextval() no se deshace con ROLLBACK: se guarda la secuencia de N° de OP para
  // devolverla al final y no dejar huecos en la numeración real.
  secuenciaInicial = (await cliente.query(`SELECT last_value FROM op_nro_seq`)).rows[0]?.last_value ?? null
  // Si la migración de grupos todavía no está desplegada, se aplica dentro de la prueba
  // (y se deshace con el ROLLBACK). Mientras tanto bloquea op_encabezado en producción:
  // por eso la Tarea 1 se despliega antes de seguir con el resto.
  const hayGrupos = (await cliente.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'op_encabezado' AND column_name = 'id_grupo'`)).rowCount
  if (!hayGrupos && typeof db.migrarGruposAlquiler === 'function') await db.migrarGruposAlquiler()
  // Lo mismo con la marca de precio asignado: sin desplegar, se aplica dentro de la prueba.
  const hayPrecioAsignado = (await cliente.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'op_detalle_contenedor' AND column_name = 'precio_asignado_en'`)).rowCount
  if (!hayPrecioAsignado && typeof db.migrarAsignacionPrecio === 'function') await db.migrarAsignacionPrecio()
  // Detalle de las compras de material (cantidad, subtotal, flete): sin desplegar, se aplica
  // dentro de la prueba (y se deshace con el ROLLBACK).
  const hayDetalleCompras = (await cliente.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'egresos' AND column_name = 'cantidad'`)).rowCount
  if (!hayDetalleCompras && typeof db.migrarDetalleCompras === 'function') await db.migrarDetalleCompras()
  // IVA sumado al neto (para facturar): sin desplegar, la columna se agrega dentro de la prueba
  await cliente.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS iva_alicuota REAL`)
  // Factura, remito y hora de la carga de combustible: lo mismo
  for (const col of ['nro_factura', 'nro_remito', 'hora']) await cliente.query(`ALTER TABLE combustible ADD COLUMN IF NOT EXISTS ${col} TEXT`)
  // Los mismos datos en el pago de combustible de Compras / Pagos y la carga que crea: lo mismo
  for (const col of ['nro_factura', 'nro_remito', 'hora']) await cliente.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS ${col} TEXT`)
  await cliente.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS litros REAL`)
  // Día de carga de un movimiento de cuenta corriente (la fecha de pago puede ser anterior): lo mismo
  await cliente.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS registrado_en TEXT`)
  await cliente.query(`ALTER TABLE movimientos_cuenta ALTER COLUMN registrado_en SET DEFAULT ahora_local()`)
  await cliente.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_chofer BIGINT REFERENCES empleados(id)`)
  await cliente.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_combustible BIGINT REFERENCES combustible(id) ON DELETE SET NULL`)
  // El chofer de la carga es un empleado (la clave apuntaba a users): lo mismo
  if (typeof db.migrarChoferCombustible === 'function') await db.migrarChoferCombustible(cliente)
  // Marca de carga a un tercero ("Otro" en camión y chofer): lo mismo
  await cliente.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS carga_tercero INTEGER NOT NULL DEFAULT 0`)
  // Importes en DOUBLE PRECISION y el saldo de los clientes mantenido por la base (trigger):
  // sin desplegar, se aplican dentro de la prueba (y se deshacen con el ROLLBACK)
  if (typeof db.migrarImportesADoble === 'function') await db.migrarImportesADoble(cliente)
  if (typeof db.migrarImputacionesPago === 'function') await db.migrarImputacionesPago(cliente)
  if (typeof db.migrarDescuentos === 'function') await db.migrarDescuentos(cliente)
  const haySaldoCalculado = (await cliente.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'movimientos_cuenta_saldo'`)).rowCount
  if (!haySaldoCalculado && typeof db.instalarSaldoCalculado === 'function') await db.instalarSaldoCalculado(cliente)
}

async function cerrar() {
  if (!cliente) return
  try {
    if (secuenciaInicial != null) await cliente.query(`SELECT setval('op_nro_seq', $1)`, [secuenciaInicial])
  } finally {
    await cliente.query('ROLLBACK')
    cliente.release()
    cliente = null
    await db.pool.end()
  }
}

module.exports = { abrir, cerrar, q: (sql, params) => db.query(sql, params) }
