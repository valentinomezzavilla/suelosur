'use strict'
// ═══════════════════════════════════════════════════════════════════
// db.js — Base de datos · Suelosur S.A.S.
// pg (async) · PostgreSQL / Supabase
// ═══════════════════════════════════════════════════════════════════

const { Pool, Client, types } = require('pg')
const bcrypt  = require('bcryptjs')

// Parsear NUMERIC / BIGINT / INT8 como números JS (no como strings).
// Sin esto, sumas como "$1500" se ven como "1500" sin formato porque toLocaleString()
// sobre un string no aplica el separador de miles.
types.setTypeParser(1700, (v) => v == null ? null : parseFloat(v)) // NUMERIC
types.setTypeParser(20,   (v) => v == null ? null : parseInt(v, 10)) // BIGINT / int8

// Cada conexión trabaja en hora de Argentina: CURRENT_DATE, NOW()::date y los defaults
// con CURRENT_DATE dan la fecha local (Supabase corre en UTC y entre las 21 y las 24 hs
// ya era "mañana"). El pooler de Supabase ignora el parámetro de conexión `options`, así
// que el SET se hace al abrir cada conexión, antes de entregarla (modo sesión, puerto
// 5432: el SET vale para toda la conexión).
const ZONA_HORARIA = 'America/Argentina/Cordoba'
class ClienteHoraLocal extends Client {
  connect(callback) {
    const listo = super.connect().then(() => super.query(`SET TIME ZONE '${ZONA_HORARIA}'`)).then(() => undefined)
    if (callback) { listo.then(() => callback(null), callback); return undefined }
    return listo
  }
}

const pool = new Pool({
  Client: ClienteHoraLocal,
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,                       // máximo de conexiones simultáneas
  idleTimeoutMillis: 30000,      // cerrar conexiones idle a los 30s
  connectionTimeoutMillis: 10000,// timeout para conectar (10s)
  statement_timeout: 30000,      // matar queries que tarden +30s
})

// Evitar que un error suelto del pool tire el proceso
pool.on('error', (err) => {
  console.error('Pool PG error (idle client):', err.message)
})

// Convierte placeholders ? → $1, $2, ... para PostgreSQL
async function query(sql, params = []) {
  let i = 0
  const pgSql = sql.replace(/\?/g, () => `$${++i}`)
  return pool.query(pgSql, params)
}

// Ejecuta fn(q) dentro de una transacción; q es el mismo helper ? → $N
async function transaction(fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const q = (sql, params = []) => {
      let i = 0
      return client.query(sql.replace(/\?/g, () => `$${++i}`), params)
    }
    const result = await fn(q)
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

// ═══════════════════════════════════════════════════════════════════
// initDB — crea tablas, migraciones, seeds y backfills
// ═══════════════════════════════════════════════════════════════════
async function initDB() {

  // Fecha y hora actual en Argentina como texto 'YYYY-MM-DD HH24:MI:SS': es el formato de
  // todas las columnas de fecha/hora del sistema (created_at, fecha_movimiento, etc.).
  // Fija la zona explícitamente, así no depende de la sesión (ej. el SQL Editor de Supabase).
  await pool.query(`
    CREATE OR REPLACE FUNCTION ahora_local() RETURNS TEXT
    LANGUAGE sql STABLE AS $$
      SELECT to_char(NOW() AT TIME ZONE '${ZONA_HORARIA}', 'YYYY-MM-DD HH24:MI:SS')
    $$
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 1 — TABLAS CENTRALES
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      usuario       TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      nombre        TEXT NOT NULL,
      rol           TEXT NOT NULL CHECK (rol IN ('admin_ventas','admin_contable','chofer','dueno')),
      activo        INTEGER DEFAULT 1,
      created_at    TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS clientes (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre           TEXT NOT NULL,
      apellido         TEXT NOT NULL DEFAULT '',
      dni              TEXT,
      domicilio_ppal   TEXT,
      zona             TEXT,
      tel_whatsapp     TEXT,
      telefono         TEXT,
      email            TEXT,
      tipo_cliente     TEXT,
      cuenta_corriente INTEGER DEFAULT 0,
      saldo            REAL DEFAULT 0,
      activo           INTEGER DEFAULT 1,
      numero           INTEGER,
      created_at       TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_clientes_numero ON clientes(numero)`)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS movimientos_cuenta (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      cliente_id  BIGINT NOT NULL REFERENCES clientes(id),
      tipo        TEXT NOT NULL CHECK (tipo IN ('deuda','pago','ajuste','uso_saldo_favor')),
      descripcion TEXT NOT NULL DEFAULT '',
      monto       REAL NOT NULL,
      created_at  TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS productos (
      id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre            TEXT NOT NULL,
      unidad_medida     TEXT NOT NULL DEFAULT 'm³',
      precio_referencia REAL DEFAULT 0,
      precio_cantera    REAL DEFAULT 0,
      precio_viaje      REAL DEFAULT 0,
      activo            INTEGER DEFAULT 1,
      created_at        TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stock (
      id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_producto             BIGINT NOT NULL UNIQUE REFERENCES productos(id),
      cantidad_actual         REAL DEFAULT 0,
      cant_pendiente_entregar REAL DEFAULT 0,
      stock_minimo            REAL DEFAULT 0
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS flota_vehiculos (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tipo_vehiculo    TEXT NOT NULL CHECK (tipo_vehiculo IN ('camion','bobcat','utilitario','otro')),
      patente          TEXT NOT NULL,
      nombre           TEXT NOT NULL,
      kilometraje      INTEGER DEFAULT 0,
      activo           INTEGER DEFAULT 1,
      marca            TEXT,
      modelo           TEXT,
      anio             INTEGER,
      nro_chasis       TEXT,
      nro_motor        TEXT,
      tipo_unidad      TEXT,
      capacidad_carga  REAL,
      estado_operativo TEXT DEFAULT 'disponible',
      numero_interno   INTEGER,
      fecha_ultimo_mant  TEXT,
      fecha_proximo_mant TEXT,
      observaciones    TEXT DEFAULT '',
      dedicacion       TEXT DEFAULT 'ambos',
      created_at       TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 2 — OPERACIONES
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS op_encabezado (
      id                        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_cliente                BIGINT NOT NULL REFERENCES clientes(id),
      id_administrativo         BIGINT NOT NULL REFERENCES users(id),
      fecha_emision             TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      tipo_op                   TEXT NOT NULL DEFAULT 'M' CHECK (tipo_op IN ('M','C','MA')),
      nro_op                    INTEGER NOT NULL,
      nro_remito                INTEGER,
      estado                    TEXT NOT NULL DEFAULT 'pendiente'
                                  CHECK (estado IN ('pendiente','despachado','entregado','anulado')),
      modalidad                 TEXT CHECK (modalidad IN ('deposito','flete') OR modalidad IS NULL),
      metodo_pago               TEXT CHECK (metodo_pago IN ('efectivo','transferencia','cheque','echeq','cuenta_corriente') OR metodo_pago IS NULL),
      observaciones             TEXT DEFAULT '',
      fecha_entrega_planificada TEXT,
      domicilio_calle           TEXT,
      domicilio_altura          INTEGER,
      domicilio_sin_numero      INTEGER DEFAULT 0,
      domicilio_lat             REAL,
      domicilio_lng             REAL,
      estado_programacion       TEXT DEFAULT NULL,
      archivo_remito            TEXT,
      id_chofer                 BIGINT,
      id_camion                 BIGINT,
      asignacion_fecha          TEXT,
      asignacion_usuario        BIGINT,
      firma_cliente             TEXT,
      firma_aclaracion          TEXT,
      archivo_remito_pdf        TEXT,
      firma_retiro              TEXT,
      firma_retiro_aclaracion   TEXT,
      archivo_remito_retiro     TEXT,
      created_at                TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS op_detalle_material (
      id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_orden_pedido BIGINT NOT NULL REFERENCES op_encabezado(id),
      id_producto     BIGINT NOT NULL REFERENCES productos(id),
      cantidad_pedida REAL NOT NULL,
      precio_unitario REAL NOT NULL
    )
  `)

  // Catálogos referenciados por op_detalle_*: deben crearse ANTES
  await pool.query(`
    CREATE TABLE IF NOT EXISTS contenedores (
      id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      numero_contenedor    INTEGER NOT NULL UNIQUE,
      estado_general       TEXT NOT NULL DEFAULT 'operativo'
                             CHECK (estado_general IN ('operativo','en_reparacion','baja')),
      fecha_ultima_pintada TEXT,
      observaciones        TEXT DEFAULT '',
      activo               INTEGER DEFAULT 1,
      created_at           TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS maquinaria (
      id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre          TEXT NOT NULL,
      tipo            TEXT NOT NULL DEFAULT 'bobcat'
                        CHECK (tipo IN ('bobcat','minicargadora','retroexcavadora','otro')),
      patente         TEXT,
      modelo          TEXT,
      anio            INTEGER,
      estado_general  TEXT NOT NULL DEFAULT 'operativo'
                        CHECK (estado_general IN ('operativo','en_servicio','baja')),
      km_actuales     INTEGER DEFAULT 0,
      ultimo_service  TEXT,
      proximo_service TEXT,
      observaciones   TEXT DEFAULT '',
      activo          INTEGER DEFAULT 1,
      precio_por_hora REAL DEFAULT 0,
      precio_por_dia  REAL DEFAULT 0,
      modo_precio     TEXT DEFAULT 'hora',
      numero_interno  INTEGER,
      horas_uso       REAL DEFAULT 0,
      estado_operativo TEXT DEFAULT 'disponible',
      marca           TEXT,
      created_at      TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS op_detalle_contenedor (
      id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_orden_pedido      BIGINT NOT NULL REFERENCES op_encabezado(id),
      id_contenedor        BIGINT REFERENCES contenedores(id),
      domicilio_entrega    TEXT NOT NULL DEFAULT '',
      zona_entrega         TEXT NOT NULL DEFAULT '',
      plazo_alquiler       INTEGER NOT NULL DEFAULT 5,
      precio_alquiler      REAL DEFAULT 0,
      domicilio_calle      TEXT,
      domicilio_numero     TEXT,
      domicilio_lat        REAL,
      domicilio_lng        REAL,
      alquiler_siguiente_id BIGINT,
      metodo_pago          TEXT
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS op_detalle_maquinaria (
      id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_orden_pedido   BIGINT NOT NULL REFERENCES op_encabezado(id),
      id_maquinaria     BIGINT REFERENCES maquinaria(id),
      domicilio_entrega TEXT NOT NULL DEFAULT '',
      zona_entrega      TEXT NOT NULL DEFAULT '',
      plazo_alquiler    INTEGER NOT NULL DEFAULT 1,
      precio_por_hora   REAL DEFAULT 0,
      horas_pactadas    REAL DEFAULT 0,
      precio_total      REAL DEFAULT 0,
      id_chofer         BIGINT REFERENCES users(id),
      domicilio_calle   TEXT,
      domicilio_numero  TEXT,
      metodo_pago       TEXT
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 3 — CONTENEDORES (movimientos; tabla principal creada arriba)
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS movimiento_contenedor (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_contenedor    BIGINT NOT NULL REFERENCES contenedores(id),
      id_op_contenedor BIGINT REFERENCES op_detalle_contenedor(id),
      id_chofer        BIGINT REFERENCES users(id),
      id_camion        BIGINT REFERENCES flota_vehiculos(id),
      fecha_movimiento TEXT NOT NULL DEFAULT ahora_local(),
      estado_paso      TEXT NOT NULL
                         CHECK (estado_paso IN (
                           'disponible','pendiente_despacho','despachado',
                           'en_alquiler','pendiente_retiro'
                         )),
      observaciones    TEXT DEFAULT ''
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 4 — MAQUINARIA (movimientos; tabla principal creada arriba)
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS movimiento_maquinaria (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_maquinaria    BIGINT NOT NULL REFERENCES maquinaria(id),
      id_op_maquinaria BIGINT REFERENCES op_detalle_maquinaria(id),
      id_operario      BIGINT REFERENCES users(id),
      id_camion        BIGINT REFERENCES flota_vehiculos(id),
      fecha_movimiento TEXT NOT NULL DEFAULT ahora_local(),
      estado_paso      TEXT NOT NULL
                         CHECK (estado_paso IN (
                           'en_planta','despachada','en_uso','a_retirar','en_servicio'
                         )),
      horas_trabajadas REAL DEFAULT 0,
      km_registrados   INTEGER DEFAULT 0,
      observaciones    TEXT DEFAULT ''
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS mantenimiento_maquinaria (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_maquinaria BIGINT NOT NULL REFERENCES maquinaria(id),
      tipo_service  TEXT NOT NULL DEFAULT 'preventivo'
                      CHECK (tipo_service IN ('preventivo','correctivo','revision')),
      fecha         TEXT NOT NULL,
      costo         REAL DEFAULT 0,
      km_al_service INTEGER DEFAULT 0,
      proximo_fecha TEXT,
      taller        TEXT DEFAULT '',
      descripcion   TEXT DEFAULT '',
      created_at    TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 5 — TRANSACCIONES
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS transacciones (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tipo             TEXT NOT NULL
                         CHECK (tipo IN (
                           'Venta Cantera','Venta Viaje',
                           'Alquiler','Maquinaria','Ajuste'
                         )),
      id_op_encabezado BIGINT REFERENCES op_encabezado(id),
      nro_remito       INTEGER,
      cliente_id       BIGINT REFERENCES clientes(id),
      cliente          TEXT NOT NULL DEFAULT '',
      monto            REAL NOT NULL DEFAULT 0,
      descripcion      TEXT DEFAULT '',
      metodo_pago      TEXT NOT NULL DEFAULT 'efectivo'
                         CHECK (metodo_pago IN (
                           'efectivo','transferencia','cheque','echeq','cuenta_corriente'
                         )),
      fecha            TEXT DEFAULT ahora_local(),
      numero           INTEGER,
      created_at       TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 6 — CIRCUITOS LOGÍSTICOS
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS circuitos (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      fecha         TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      id_chofer     BIGINT REFERENCES users(id),
      id_camion     BIGINT REFERENCES flota_vehiculos(id),
      id_empleado   BIGINT,
      estado        TEXT NOT NULL DEFAULT 'borrador'
                      CHECK (estado IN ('borrador','confirmado','en_curso','finalizado')),
      observaciones TEXT DEFAULT '',
      created_at    TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS circuito_paradas (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_circuito      BIGINT NOT NULL REFERENCES circuitos(id),
      id_op_encabezado BIGINT REFERENCES op_encabezado(id),
      orden            INTEGER NOT NULL DEFAULT 1,
      tipo_parada      TEXT NOT NULL
                         CHECK (tipo_parada IN (
                           'entrega_material','entrega_contenedor',
                           'retiro_contenedor','entrega_maquinaria',
                           'retiro_maquinaria'
                         )),
      domicilio        TEXT DEFAULT '',
      zona             TEXT DEFAULT '',
      hora_estimada    TEXT,
      estado           TEXT NOT NULL DEFAULT 'pendiente'
                         CHECK (estado IN ('pendiente','completada','cancelada')),
      observaciones    TEXT DEFAULT '',
      created_at       TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 7 — COMPRAS Y PROVEEDORES
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS proveedores (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre     TEXT NOT NULL,
      cuit       TEXT,
      domicilio  TEXT,
      telefono   TEXT,
      email      TEXT,
      activo     INTEGER DEFAULT 1,
      created_at TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS compras_encabezado (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_proveedor  BIGINT NOT NULL REFERENCES proveedores(id),
      fecha         TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      estado        TEXT NOT NULL DEFAULT 'emitida'
                      CHECK (estado IN ('emitida','recibida','cancelada')),
      observaciones TEXT DEFAULT '',
      created_at    TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS compras_detalle (
      id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_compra       BIGINT NOT NULL REFERENCES compras_encabezado(id),
      id_producto     BIGINT NOT NULL REFERENCES productos(id),
      cantidad        REAL NOT NULL,
      precio_unitario REAL NOT NULL
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS cc_proveedores (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_proveedor     BIGINT NOT NULL REFERENCES proveedores(id),
      tipo_movimiento  TEXT NOT NULL CHECK (tipo_movimiento IN ('debito','credito')),
      nro_comprobante  TEXT,
      monto_debito     REAL DEFAULT 0,
      monto_credito    REAL DEFAULT 0,
      saldo_resultante REAL DEFAULT 0,
      descripcion      TEXT DEFAULT '',
      fecha            TEXT DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      created_at       TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 8 — FLOTA Y MANTENIMIENTO
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mantenimiento_vehiculo (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_vehiculo   BIGINT NOT NULL REFERENCES flota_vehiculos(id),
      tipo_service  TEXT NOT NULL DEFAULT 'preventivo'
                      CHECK (tipo_service IN ('preventivo','correctivo','revision')),
      fecha         TEXT NOT NULL,
      costo         REAL DEFAULT 0,
      km            INTEGER DEFAULT 0,
      proxima_fecha TEXT,
      taller        TEXT DEFAULT '',
      observaciones TEXT DEFAULT '',
      categoria     TEXT DEFAULT 'preventivo',
      descripcion   TEXT DEFAULT '',
      proximo_km    INTEGER,
      archivo       TEXT,
      created_at    TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS combustible (
      id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_vehiculo  BIGINT NOT NULL REFERENCES flota_vehiculos(id),
      id_chofer    BIGINT REFERENCES users(id),
      litros       REAL NOT NULL,
      costo_total  REAL NOT NULL,
      km_al_cargar INTEGER DEFAULT 0,
      fecha        TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      estacion     TEXT,
      created_at   TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 9 — FLOTA DE PERSONAL (RRHH)
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS empleados (
      id                        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      legajo                    INTEGER UNIQUE,
      nombre                    TEXT NOT NULL,
      apellido                  TEXT NOT NULL DEFAULT '',
      dni                       TEXT,
      fecha_nacimiento          TEXT,
      direccion                 TEXT,
      telefono                  TEXT,
      email                     TEXT,
      cargo                     TEXT,
      sector                    TEXT,
      fecha_ingreso             TEXT,
      estado_laboral            TEXT NOT NULL DEFAULT 'activo'
                                  CHECK (estado_laboral IN ('activo','licencia','suspendido','baja')),
      tipo_contratacion         TEXT,
      salario                   REAL DEFAULT 0,
      bonificaciones            REAL DEFAULT 0,
      descuentos                REAL DEFAULT 0,
      viaticos                  REAL DEFAULT 0,
      horas_extras              REAL DEFAULT 0,
      vehiculo_asignado         TEXT,
      licencia_categoria        TEXT,
      licencia_vencimiento      TEXT,
      certificaciones           TEXT,
      id_usuario                BIGINT REFERENCES users(id),
      activo                    INTEGER DEFAULT 1,
      cuil                      TEXT,
      contacto_emergencia       TEXT,
      contacto_emergencia_tel   TEXT,
      convenio                  TEXT,
      categoria_laboral         TEXT,
      sueldo_basico             REAL DEFAULT 0,
      supervisor_id             BIGINT,
      es_chofer                 INTEGER DEFAULT 0,
      licencia_numero           TEXT,
      licencia_fecha_emision    TEXT,
      licencia_organismo        TEXT,
      fecha_baja                TEXT,
      motivo_baja               TEXT,
      created_at                TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_empleados_legajo ON empleados(legajo)`)

  // ─────────────────────────────────────────────────────────────────
  // BLOQUE 10 — CHOFERES, FLOTA Y AUXILIARES
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS documentos (
      id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      entidad_tipo      TEXT NOT NULL CHECK (entidad_tipo IN ('empleado','vehiculo')),
      entidad_id        BIGINT NOT NULL,
      tipo              TEXT NOT NULL,
      descripcion       TEXT DEFAULT '',
      archivo           TEXT,
      fecha_emision     TEXT,
      fecha_vencimiento TEXT,
      created_at        TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_documentos_entidad ON documentos(entidad_tipo, entidad_id)`)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS control_horario (
      id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_empleado    BIGINT NOT NULL REFERENCES empleados(id),
      fecha          TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      hora_ingreso   TEXT,
      hora_egreso    TEXT,
      horas_normales REAL DEFAULT 0,
      horas_extra    REAL DEFAULT 0,
      motivo_extra   TEXT DEFAULT '',
      aprobado       INTEGER DEFAULT 0,
      aprobado_por   BIGINT,
      observaciones  TEXT DEFAULT '',
      created_at     TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pagos_empleado (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_empleado BIGINT NOT NULL REFERENCES empleados(id),
      tipo        TEXT NOT NULL CHECK (tipo IN ('sueldo','anticipo','viatico','horas_extra','bonificacion','descuento','liquidacion')),
      periodo     TEXT,
      monto       REAL NOT NULL DEFAULT 0,
      fecha       TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      descripcion TEXT DEFAULT '',
      created_at  TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS estado_vehiculo_hist (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_vehiculo   BIGINT NOT NULL REFERENCES flota_vehiculos(id),
      estado        TEXT NOT NULL,
      fecha         TEXT NOT NULL DEFAULT ahora_local(),
      id_usuario    BIGINT,
      observaciones TEXT DEFAULT ''
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS config_mantenimiento (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_vehiculo BIGINT REFERENCES flota_vehiculos(id),
      tipo        TEXT NOT NULL,
      cada_km     INTEGER,
      cada_meses  INTEGER,
      descripcion TEXT DEFAULT '',
      created_at  TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS gastos_vehiculo (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_vehiculo BIGINT NOT NULL REFERENCES flota_vehiculos(id),
      categoria   TEXT NOT NULL CHECK (categoria IN ('seguro','impuesto','peaje','estacionamiento','multa','otro')),
      descripcion TEXT DEFAULT '',
      monto       REAL NOT NULL DEFAULT 0,
      fecha       TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      vencimiento TEXT,
      estado      TEXT DEFAULT 'pagado',
      archivo     TEXT,
      created_at  TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS rastreo_chofer (
      id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_op               BIGINT REFERENCES op_encabezado(id),
      id_empleado         BIGINT NOT NULL REFERENCES empleados(id),
      lat                 REAL,
      lng                 REAL,
      velocidad           REAL DEFAULT 0,
      exactitud           REAL,
      fecha_registro      TEXT DEFAULT to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_rastreo_op ON rastreo_chofer(id_op)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_rastreo_empleado ON rastreo_chofer(id_empleado)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_rastreo_fecha ON rastreo_chofer(fecha_registro DESC)`)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS auditoria (
      id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      entidad_tipo TEXT NOT NULL,
      entidad_id   BIGINT NOT NULL,
      accion       TEXT NOT NULL,
      id_usuario   BIGINT,
      detalle      TEXT DEFAULT '',
      created_at   TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_auditoria_entidad ON auditoria(entidad_tipo, entidad_id)`)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS config_notificaciones (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      clave      TEXT NOT NULL UNIQUE,
      valor      TEXT NOT NULL DEFAULT '',
      created_at TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS asignaciones_recurso (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_empleado   BIGINT NOT NULL REFERENCES empleados(id),
      recurso_tipo  TEXT NOT NULL CHECK (recurso_tipo IN ('camion','maquina')),
      recurso_id    BIGINT NOT NULL,
      fecha_desde   TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      fecha_hasta   TEXT,
      activo        INTEGER DEFAULT 1,
      observaciones TEXT DEFAULT '',
      created_at    TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_asig_recurso  ON asignaciones_recurso(recurso_tipo, recurso_id, activo)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_asig_empleado ON asignaciones_recurso(id_empleado, activo)`)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS stock_ingresos (
      id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_producto    BIGINT NOT NULL REFERENCES productos(id),
      id_proveedor   BIGINT REFERENCES proveedores(id),
      cantidad       REAL NOT NULL,
      costo_unitario REAL DEFAULT 0,
      costo_flete    REAL DEFAULT 0,
      id_usuario     BIGINT,
      observaciones  TEXT DEFAULT '',
      fecha          TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      created_at     TEXT DEFAULT ahora_local()
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // TABLAS DE CONFIGURACIÓN
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS config_contenedores (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      clave       TEXT NOT NULL UNIQUE,
      valor       TEXT NOT NULL DEFAULT '',
      descripcion TEXT DEFAULT '',
      created_at  TEXT DEFAULT ahora_local()
    )
  `)

  await pool.query(`
    CREATE TABLE IF NOT EXISTS config_maquinaria (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_maquinaria BIGINT REFERENCES maquinaria(id),
      clave         TEXT NOT NULL,
      valor         TEXT NOT NULL DEFAULT '',
      created_at    TEXT DEFAULT ahora_local(),
      UNIQUE(id_maquinaria, clave)
    )
  `)

  // ─────────────────────────────────────────────────────────────────
  // MEJORAS FUNCIONALES — columnas nuevas + historial de kilometraje
  // ─────────────────────────────────────────────────────────────────
  // Empleados: vencimiento de pago, especialización y anticipación de licencia
  await pool.query(`ALTER TABLE empleados ADD COLUMN IF NOT EXISTS fecha_vencimiento_pago TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE empleados ADD COLUMN IF NOT EXISTS tipo_operacion TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE empleados ADD COLUMN IF NOT EXISTS licencia_dias_alerta INTEGER DEFAULT 30`).catch(() => {})
  // Flota y maquinaria: actividad para la que está destinada la unidad
  await pool.query(`ALTER TABLE flota_vehiculos ADD COLUMN IF NOT EXISTS actividad TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE maquinaria ADD COLUMN IF NOT EXISTS actividad TEXT`).catch(() => {})
  // Documentos: anticipación de la alerta configurable por documento
  await pool.query(`ALTER TABLE documentos ADD COLUMN IF NOT EXISTS dias_alerta INTEGER DEFAULT 30`).catch(() => {})
  // Zona del viaje (venta con flete) para tarifa y planificación logística
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS zona TEXT`).catch(() => {})
  // Hora planificada de la operación (para detectar solapamientos de camión/chofer)
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS hora_planificada TEXT`).catch(() => {})
  // Obra: nombre/referencia del destino cuando no hay una dirección de calle exacta
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS obra TEXT`).catch(() => {})
  // Ventas: flete y total pactado. El detalle solo guarda productos, así que sin estas
  // columnas un viaje programado perdía el flete (y cualquier total editado a mano)
  // hasta que se entregaba.
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS precio_flete REAL`).catch(() => {})
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS monto_total REAL`).catch(() => {})

  // Contenedor como producto: se vende de a UNO por operación, su unidad es "Días" y el
  // precio por día depende del rango en que cae el alquiler (producto_precios_dias).
  // No mueve stock: se alquila y vuelve.
  const tieneFlagContenedor = (await pool.query(`
    SELECT 1 FROM information_schema.columns WHERE table_name = 'productos' AND column_name = 'es_contenedor'
  `)).rowCount > 0
  await pool.query(`ALTER TABLE productos ADD COLUMN IF NOT EXISTS es_contenedor INTEGER NOT NULL DEFAULT 0`).catch(() => {})
  await pool.query(`
    CREATE TABLE IF NOT EXISTS producto_precios_dias (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_producto BIGINT NOT NULL REFERENCES productos(id) ON DELETE CASCADE,
      dias_desde  INTEGER NOT NULL,
      dias_hasta  INTEGER,
      precio_dia  REAL NOT NULL
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_producto_precios_dias_prod ON producto_precios_dias(id_producto)`)
  // Renglón de venta de un contenedor: cantidad 1, cuántos días y a qué precio por día.
  // dias IS NOT NULL es lo que marca al renglón como contenedor (no mueve stock).
  await pool.query(`ALTER TABLE op_detalle_material ADD COLUMN IF NOT EXISTS dias INTEGER`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_material ADD COLUMN IF NOT EXISTS precio_dia REAL`).catch(() => {})
  // Una sola vez (al crear la columna): los productos "contenedor" que ya estaban
  // cargados pasan a ser contenedor, con un único rango (1 día en adelante) a su precio.
  if (!tieneFlagContenedor) {
    await pool.query(`
      UPDATE productos SET es_contenedor = 1, unidad_medida = 'Días'
      WHERE nombre ILIKE '%contenedor%'
    `).catch(e => console.error('Backfill es_contenedor:', e.message))
    await pool.query(`
      INSERT INTO producto_precios_dias (id_producto, dias_desde, dias_hasta, precio_dia)
      SELECT p.id, 1, NULL, GREATEST(COALESCE(p.precio_viaje, 0), COALESCE(p.precio_cantera, 0))
      FROM productos p
      WHERE p.es_contenedor = 1
        AND NOT EXISTS (SELECT 1 FROM producto_precios_dias r WHERE r.id_producto = p.id)
    `).catch(e => console.error('Backfill producto_precios_dias:', e.message))
  }

  // Contenedor por unidad (2026-10): ya no se cobra por días según rangos sino cantidad ×
  // precio por unidad (precio cantera / viaje). Unidad fija y sin stock: se alquila y vuelve.
  // Los renglones viejos con días (op_detalle_material.dias) quedan como estaban.
  await pool.query(`
    UPDATE productos SET unidad_medida = 'unid.', depende_stock = 0
    WHERE es_contenedor = 1 AND (unidad_medida IS DISTINCT FROM 'unid.' OR depende_stock IS DISTINCT FROM 0)
  `).catch(e => console.error('Contenedor por unidad:', e.message))

  // Productos "servicio disfrazado de producto" (igual que el contenedor, pero genérico):
  // si depende_stock = 0, no llevan stock ni se controla disponibilidad al vender.
  await pool.query(`ALTER TABLE productos ADD COLUMN IF NOT EXISTS depende_stock INTEGER NOT NULL DEFAULT 1`).catch(() => {})

  // Número de operación (OP-0001…): secuencia que solo avanza. Antes era MAX(nro_op)+1,
  // y al borrar la última operación su número se volvía a usar (dos OP distintas con el
  // mismo número en el historial). Al arrancar se alinea con el máximo existente, sin
  // retroceder nunca.
  await pool.query(`CREATE SEQUENCE IF NOT EXISTS op_nro_seq`)
  await pool.query(`
    SELECT setval('op_nro_seq', x.m, true)
    FROM (SELECT GREATEST(COALESCE((SELECT MAX(nro_op) FROM op_encabezado), 0),
                          CASE WHEN s.is_called THEN s.last_value ELSE 0 END) AS m
          FROM op_nro_seq s) x
    WHERE x.m > 0
  `)

  // Backfill: las ventas ya entregadas tienen el total real en su transacción.
  await pool.query(`
    UPDATE op_encabezado op SET monto_total = t.monto
    FROM (SELECT DISTINCT ON (id_op_encabezado) id_op_encabezado, monto FROM transacciones
          WHERE tipo IN ('Venta Viaje', 'Venta Cantera') AND id_op_encabezado IS NOT NULL
          ORDER BY id_op_encabezado, id) t
    WHERE t.id_op_encabezado = op.id AND op.tipo_op = 'M' AND op.monto_total IS NULL
  `).catch(e => console.error('Backfill monto_total:', e.message))
  // En los viajes viejos lo que el total supera a los productos es el flete.
  await pool.query(`
    UPDATE op_encabezado op SET precio_flete = op.monto_total - s.subtotal
    FROM (SELECT id_orden_pedido, SUM(cantidad_pedida * precio_unitario) AS subtotal
          FROM op_detalle_material GROUP BY id_orden_pedido) s
    WHERE s.id_orden_pedido = op.id AND op.tipo_op = 'M' AND op.modalidad = 'flete'
      AND op.precio_flete IS NULL AND op.monto_total > s.subtotal + 0.5
  `).catch(e => console.error('Backfill precio_flete:', e.message))
  // Backfill: transacciones de "Venta Viaje" creadas antes de que el destino (obra o
  // calle/número) se sumara a la descripción quedaron como "Viaje a " sin nada después.
  // Se recomponen con los datos ya cargados de la operación.
  ;(async () => {
    const { textoDestino } = require('../utils/destino')
    const rotas = (await pool.query(`
      SELECT t.id, op.domicilio_calle, op.domicilio_altura, op.obra, op.observaciones
      FROM transacciones t JOIN op_encabezado op ON op.id = t.id_op_encabezado
      WHERE t.tipo = 'Venta Viaje' AND TRIM(t.descripcion) = 'Viaje a'
    `)).rows
    for (const r of rotas) {
      const destino = textoDestino({ calle: r.domicilio_calle, numero: r.domicilio_altura, obra: r.obra })
      const nueva = [destino ? `Viaje a ${destino}` : 'Venta con viaje', r.observaciones].filter(Boolean).join(' — ')
      await query(`UPDATE transacciones SET descripcion = ? WHERE id = ?`, [nueva, r.id])
    }
    if (rotas.length) console.log(`✅ Backfill: ${rotas.length} descripción(es) de "Venta Viaje" completadas con el destino.`)
  })().catch(e => console.error('Backfill descripción Venta Viaje:', e.message))
  // Cuenta corriente: método de pago del movimiento (para pagos / abonos)
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS metodo_pago TEXT`).catch(() => {})
  // Cuenta corriente: venta de origen del cargo (para saber, venta por venta, si ya fue saldada)
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS id_op_encabezado BIGINT REFERENCES op_encabezado(id)`).catch(() => {})
  // Backfill: las deudas de cta. corriente cargadas antes de que existiera esta columna
  // quedan sin vincular a su venta/alquiler de origen. Sin ese vínculo, corregir el
  // método de pago de esa transacción (pasarla a efectivo/transferencia) no puede
  // revertir el cargo correspondiente y el saldo del cliente queda mal. Se vincula por
  // mejor esfuerzo: mismo cliente, mismo monto (con signo invertido) y la transacción
  // más cercana en el tiempo — no hay una relación explícita en los datos viejos.
  // Sin await a propósito: es "mejor esfuerzo", no crítica para arrancar. Si se
  // queda esperando una conexión (ej. problema de red puntual), no puede trabar el
  // arranque del server ni el bind del puerto.
  // Solo se vinculan a operaciones que todavía no tienen su cargo, y nunca un "Cargo manual":
  // antes se podía vincular un cargo a mano a una venta que ya tenía el suyo (mismo cliente e
  // importe) y la puesta en regla de los cargos lo borraba como duplicado.
  ;(async () => {
    const sinVincular = (await pool.query(
      `SELECT id, cliente_id, monto, created_at FROM movimientos_cuenta
       WHERE tipo = 'deuda' AND id_op_encabezado IS NULL AND descripcion <> 'Cargo manual'`
    )).rows
    if (!sinVincular.length) return
    const candidatas = (await pool.query(
      `SELECT t.id_op_encabezado, t.cliente_id, t.monto, COALESCE(t.fecha, t.created_at) AS fecha FROM transacciones t
       WHERE t.metodo_pago = 'cuenta_corriente' AND t.id_op_encabezado IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM movimientos_cuenta m WHERE m.id_op_encabezado = t.id_op_encabezado
                         AND m.tipo IN ('deuda', 'uso_saldo_favor'))`
    )).rows
    const usadas = new Set()
    for (const d of sinVincular) {
      let mejor = null, mejorDif = Infinity
      for (const c of candidatas) {
        if (usadas.has(c.id_op_encabezado)) continue
        if (c.cliente_id !== d.cliente_id) continue
        if (Math.abs(Number(c.monto) + Number(d.monto)) > 0.01) continue
        const dif = Math.abs(new Date(c.fecha) - new Date(d.created_at))
        if (dif < mejorDif) { mejorDif = dif; mejor = c }
      }
      if (mejor) {
        usadas.add(mejor.id_op_encabezado)
        await pool.query(`UPDATE movimientos_cuenta SET id_op_encabezado = $1 WHERE id = $2`, [mejor.id_op_encabezado, d.id])
      }
    }
  })().catch(e => console.error('Backfill id_op_encabezado (movimientos_cuenta):', e.message))
  // Facturación: operaciones marcadas "para facturar" y su estado de facturación.
  // monto_facturar guarda el total cargado al crear (la venta con viaje no guarda el flete hasta entregarse).
  for (const col of [
    'para_facturar INTEGER DEFAULT 0',
    'monto_facturar REAL',
    'facturado INTEGER DEFAULT 0',
    'nro_factura TEXT',
    'fecha_factura TEXT',
    'facturado_por BIGINT',
    'facturado_en TEXT',
    // IVA sumado al neto cargado (21) o NULL: sin IVA sumado (ver utils/iva.js)
    'iva_alicuota REAL',
  ]) {
    await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS ${col}`).catch(() => {})
  }
  // Una factura puede cubrir varias OP del mismo cliente; la nota de crédito se registra por OP anulada.
  for (const col of ['factura_id BIGINT', 'nc_numero TEXT', 'nc_fecha TEXT', 'nc_cae TEXT']) {
    await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS ${col}`).catch(() => {})
  }
  // Datos fiscales del cliente (condicion_iva: RI / MT / EX / CF)
  for (const col of ['cuit TEXT', 'razon_social TEXT', 'condicion_iva TEXT']) {
    await pool.query(`ALTER TABLE clientes ADD COLUMN IF NOT EXISTS ${col}`).catch(() => {})
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS facturas (
      id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      cliente_id             BIGINT REFERENCES clientes(id),
      tipo_comprobante       TEXT NOT NULL CHECK (tipo_comprobante IN ('A','B','C')),
      punto_venta            INTEGER,
      nro_cbte               INTEGER,
      numero                 TEXT NOT NULL,
      fecha                  TEXT NOT NULL,
      receptor_nombre        TEXT,
      receptor_cuit          TEXT,
      receptor_condicion_iva TEXT,
      alicuota_iva           REAL DEFAULT 0,
      neto                   REAL DEFAULT 0,
      iva                    REAL DEFAULT 0,
      total                  REAL DEFAULT 0,
      origen                 TEXT NOT NULL DEFAULT 'manual' CHECK (origen IN ('manual','afip')),
      cae                    TEXT,
      cae_vto                TEXT,
      estado                 TEXT NOT NULL DEFAULT 'emitida' CHECK (estado IN ('emitida','revertida')),
      id_usuario             BIGINT REFERENCES users(id),
      created_at             TEXT DEFAULT ahora_local()
    )
  `)
  // Ticket de acceso de AFIP (WSAA): dura 12 h y AFIP rechaza pedir otro mientras siga vigente,
  // por eso se persiste (el filesystem del contenedor es efímero).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS afip_ta (
      servicio TEXT NOT NULL,
      entorno  TEXT NOT NULL,
      token    TEXT NOT NULL,
      sign     TEXT NOT NULL,
      expira   TEXT NOT NULL,
      PRIMARY KEY (servicio, entorno)
    )
  `)
  // Datos para facturar (se cargan desde Facturación › Configuración). Fila única.
  // La clave privada del certificado se guarda cifrada (ver utils/cifrado.js).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS config_facturacion (
      id            INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      cuit          TEXT,
      condicion_iva TEXT NOT NULL DEFAULT 'RI' CHECK (condicion_iva IN ('RI','MT')),
      pto_vta       INTEGER,
      entorno       TEXT NOT NULL DEFAULT 'homologacion' CHECK (entorno IN ('homologacion','produccion')),
      cert_pem      TEXT,
      cert_huella   TEXT,
      key_cifrada   TEXT,
      updated_by    BIGINT REFERENCES users(id),
      updated_at    TEXT
    )
  `)
  await pool.query(`INSERT INTO config_facturacion (id) VALUES (1) ON CONFLICT (id) DO NOTHING`)

  // Categorías de egreso: 'material' y 'sueldo' son categorías del sistema (mueven stock /
  // generan recibo de sueldo) y no se pueden editar ni borrar. El resto se administra
  // libremente desde Compras / Pagos → Administrar categorías: cada una declara qué campos
  // opcionales usa (proveedor, producto, vehiculo, empleado, fletero, periodo).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS categorias_egreso (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      clave      TEXT NOT NULL UNIQUE,
      etiqueta   TEXT NOT NULL,
      campos     TEXT NOT NULL DEFAULT '[]',
      campos_custom TEXT NOT NULL DEFAULT '[]',
      badge      TEXT NOT NULL DEFAULT 'badge-pendiente',
      sistema    INTEGER NOT NULL DEFAULT 0,
      activo     INTEGER NOT NULL DEFAULT 1,
      orden      INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT ahora_local()
    )
  `)
  const categoriasSemilla = [
    ['material',     'Material (ingresa a stock)', [],            'badge-en-transito', 1, 1],
    ['sueldo',       'Sueldo',                     [],            'badge-activo',      1, 2],
    ['proveedor',    'Pago a proveedor',           ['proveedor'], 'badge-pendiente',   0, 3],
    ['seguro',       'Seguro',                     ['vehiculo'],  'badge-alerta',      0, 4],
    ['mantenimiento','Mantenimiento / Service',    ['vehiculo'],  'badge-pendiente',   0, 5],
    ['combustible',  'Combustible',                ['vehiculo'],  'badge-en-transito', 0, 6],
    ['impuesto',     'Impuesto / Multa',           ['vehiculo'],  'badge-alerta',      0, 7],
    ['otro',         'Otro',                       [],            'badge-pendiente',   0, 8],
  ]
  for (const [clave, etiqueta, campos, badge, sistema, orden] of categoriasSemilla) {
    await pool.query(`
      INSERT INTO categorias_egreso (clave, etiqueta, campos, badge, sistema, orden)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (clave) DO NOTHING
    `, [clave, etiqueta, JSON.stringify(campos), badge, sistema, orden])
  }

  // Egresos: libro único de salidas de dinero (compras / pagos). Categoriza cada
  // salida (material, sueldo, seguro, proveedor, etc. — ver categorias_egreso) y la
  // vincula opcionalmente a proveedor / producto / empleado / vehículo. Alimentado a
  // mano o automático desde alertas.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS egresos (
      id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      fecha        TEXT NOT NULL DEFAULT to_char(CURRENT_DATE, 'YYYY-MM-DD'),
      categoria    TEXT NOT NULL,
      descripcion  TEXT NOT NULL DEFAULT '',
      monto        REAL NOT NULL DEFAULT 0,
      metodo_pago  TEXT,
      fletero      TEXT,
      periodo      TEXT,
      id_proveedor BIGINT REFERENCES proveedores(id),
      id_producto  BIGINT REFERENCES productos(id),
      id_empleado  BIGINT REFERENCES empleados(id),
      id_vehiculo  BIGINT REFERENCES flota_vehiculos(id),
      datos_extra  TEXT DEFAULT '{}',
      origen       TEXT DEFAULT 'manual',
      id_usuario   BIGINT,
      created_at   TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_egresos_fecha     ON egresos(fecha)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_egresos_categoria ON egresos(categoria)`)
  // Categorías ahora son dinámicas (tabla categorias_egreso): la restricción fija de
  // valores posibles se sacó de la definición de la tabla de arriba (nuevas instalaciones);
  // esto la saca también en bases ya existentes.
  await pool.query(`ALTER TABLE egresos DROP CONSTRAINT IF EXISTS egresos_categoria_check`).catch(() => {})
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS periodo TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS datos_extra TEXT DEFAULT '{}'`).catch(() => {})
  // Campos personalizados por categoría (tipo texto/número/fecha/lista + etiqueta propia),
  // además de los campos fijos (proveedor, producto, vehiculo, empleado, fletero, periodo).
  await pool.query(`ALTER TABLE categorias_egreso ADD COLUMN IF NOT EXISTS campos_custom TEXT NOT NULL DEFAULT '[]'`).catch(() => {})

  // Pagos a empleados: cada pago queda en DOS lugares (el libro de compras / pagos y la
  // pestaña de pagos del chofer) y se vinculan entre sí. `monto` es el NETO pagado;
  // sueldo_base / descuentos / adiciones guardan cómo se llegó a ese neto (recibo de sueldo).
  await pool.query(`ALTER TABLE pagos_empleado ADD COLUMN IF NOT EXISTS sueldo_base REAL`).catch(() => {})
  await pool.query(`ALTER TABLE pagos_empleado ADD COLUMN IF NOT EXISTS descuentos REAL DEFAULT 0`).catch(() => {})
  await pool.query(`ALTER TABLE pagos_empleado ADD COLUMN IF NOT EXISTS adiciones REAL DEFAULT 0`).catch(() => {})
  await pool.query(`ALTER TABLE pagos_empleado ADD COLUMN IF NOT EXISTS metodo_pago TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE pagos_empleado ADD COLUMN IF NOT EXISTS id_usuario BIGINT`).catch(() => {})
  await pool.query(`ALTER TABLE pagos_empleado ADD COLUMN IF NOT EXISTS id_egreso BIGINT`).catch(() => {})
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_pago_empleado BIGINT`).catch(() => {})
  // Backfill: los egresos de sueldo cargados antes de este vínculo no figuraban en la
  // pestaña de pagos del chofer. Se crea (o se reutiliza, si el alta por alerta ya había
  // creado el pago suelto) el pago correspondiente y se vinculan. Idempotente.
  ;(async () => {
    const sueltos = (await pool.query(`
      SELECT id, fecha, monto, descripcion, metodo_pago, id_empleado, id_usuario
      FROM egresos WHERE categoria = 'sueldo' AND id_empleado IS NOT NULL AND id_pago_empleado IS NULL
    `)).rows
    for (const e of sueltos) {
      const igual = (await query(`
        SELECT id FROM pagos_empleado
        WHERE id_egreso IS NULL AND id_empleado = ? AND ABS(monto - ?) < 0.01 AND fecha = ? LIMIT 1
      `, [e.id_empleado, e.monto, e.fecha])).rows[0]
      let idPago = igual && igual.id
      if (!idPago) {
        // Un "vale" o adelanto se anota como anticipo; el resto como sueldo
        const tipo = /vale|adelanto|anticipo/i.test(e.descripcion || '') ? 'anticipo' : 'sueldo'
        idPago = (await query(`
          INSERT INTO pagos_empleado (id_empleado, tipo, periodo, monto, sueldo_base, fecha, descripcion, metodo_pago, id_usuario)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
        `, [e.id_empleado, tipo, String(e.fecha).slice(0, 7), e.monto, e.monto, e.fecha, e.descripcion || '', e.metodo_pago, e.id_usuario])).rows[0].id
      }
      await query(`UPDATE pagos_empleado SET id_egreso = ? WHERE id = ?`, [e.id, idPago])
      await query(`UPDATE egresos SET id_pago_empleado = ? WHERE id = ?`, [idPago, e.id])
    }
    if (sueltos.length) console.log(`✅ Backfill: ${sueltos.length} pago(s) de sueldo vinculados a la pestaña de pagos del empleado.`)
  })().catch(e => console.error('Backfill pagos de sueldo:', e.message))

  // Cheques: cartera de cheques recibidos (de clientes) y emitidos (a proveedores /
  // empleados). Guarda todos los datos del cheque y su estado en la cartera.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cheques (
      id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      tipo_cartera   TEXT NOT NULL CHECK (tipo_cartera IN ('recibido','emitido')),
      numero         TEXT,
      monto          REAL NOT NULL DEFAULT 0,
      tipo           TEXT NOT NULL DEFAULT 'fisico' CHECK (tipo IN ('fisico','echeq')),
      banco          TEXT,
      a_nombre_de    TEXT,
      fecha_pago     TEXT,
      fecha_vencimiento TEXT,
      estado         TEXT NOT NULL DEFAULT 'en_espera' CHECK (estado IN ('habilitado','deshabilitado','en_espera')),
      id_cliente     BIGINT REFERENCES clientes(id),
      id_proveedor   BIGINT REFERENCES proveedores(id),
      id_empleado    BIGINT REFERENCES empleados(id),
      descripcion    TEXT DEFAULT '',
      id_usuario     BIGINT,
      created_at     TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cheques_estado ON cheques(estado)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_cheques_cartera ON cheques(tipo_cartera)`)
  // Movimiento de cuenta corriente que generó el cheque al habilitarse (para poder revertir).
  await pool.query(`ALTER TABLE cheques ADD COLUMN IF NOT EXISTS id_mov_cuenta BIGINT`).catch(() => {})
  // Unificación de actividades a 3 categorías: ventas / contenedores / maquinas
  const _mapAct = `CASE actividad
      WHEN 'camion_viajes' THEN 'ventas' WHEN 'camion_contenedores' THEN 'contenedores'
      WHEN 'maquina_deposito' THEN 'maquinas' WHEN 'maquina_alquiler' THEN 'maquinas'
      ELSE actividad END`
  await pool.query(`UPDATE flota_vehiculos SET actividad = ${_mapAct} WHERE actividad IN ('camion_viajes','camion_contenedores','maquina_deposito','maquina_alquiler')`).catch(() => {})
  await pool.query(`UPDATE maquinaria SET actividad = ${_mapAct} WHERE actividad IN ('camion_viajes','camion_contenedores','maquina_deposito','maquina_alquiler')`).catch(() => {})
  await pool.query(`UPDATE empleados SET tipo_operacion = CASE tipo_operacion
      WHEN 'camion_viajes' THEN 'ventas' WHEN 'camion_contenedores' THEN 'contenedores'
      WHEN 'maquina_deposito' THEN 'maquinas' WHEN 'maquina_alquiler' THEN 'maquinas'
      ELSE tipo_operacion END
    WHERE tipo_operacion IN ('camion_viajes','camion_contenedores','maquina_deposito','maquina_alquiler')`).catch(() => {})
  // Catálogo de zonas (con tarifa de flete configurable)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS zonas (
      id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre       TEXT NOT NULL UNIQUE,
      tarifa_flete REAL DEFAULT 0,
      orden        INTEGER DEFAULT 0,
      activo       INTEGER DEFAULT 1,
      created_at   TEXT DEFAULT ahora_local()
    )
  `)
  // Seed de zonas estándar SOLO si la tabla está vacía: las zonas se administran desde
  // /zonas, así que reinsertarlas en cada arranque revertiría borrados y renombrados.
  if (Number((await pool.query(`SELECT COUNT(*) AS n FROM zonas`)).rows[0].n) === 0) {
    for (const [nombre, orden] of [['Norte', 1], ['Sur', 2], ['Este', 3], ['Oeste', 4], ['Centro', 5]]) {
      await pool.query(`INSERT INTO zonas (nombre, orden) VALUES ($1, $2) ON CONFLICT (nombre) DO NOTHING`, [nombre, orden])
    }
  }
  // Historial de kilometraje (auditoría de incrementos automáticos)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS historial_kilometraje (
      id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_vehiculo   BIGINT NOT NULL REFERENCES flota_vehiculos(id),
      id_op         BIGINT REFERENCES op_encabezado(id),
      km_anterior   INTEGER NOT NULL DEFAULT 0,
      km_nuevo      INTEGER NOT NULL DEFAULT 0,
      distancia     REAL DEFAULT 0,
      motivo        TEXT DEFAULT '',
      fecha         TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_histkm_vehiculo ON historial_kilometraje(id_vehiculo)`)

  // ─────────────────────────────────────────────────────────────────
  // SEEDS DE CONFIGURACIÓN
  // ─────────────────────────────────────────────────────────────────
  for (const [k, v] of [
    ['email_activo', '0'], ['email_destinatarios', ''], ['umbral_dias', '90,60,30'],
    ['alertas_licencias', '1'], ['alertas_documentos', '1'], ['alertas_mantenimiento', '1'],
  ]) {
    await pool.query(
      `INSERT INTO config_notificaciones (clave, valor) VALUES ($1, $2) ON CONFLICT (clave) DO NOTHING`,
      [k, v]
    )
  }

  for (const [clave, valor, desc] of [
    ['precio_dia', '30000', 'Precio por día de alquiler'],
    ['precio_alquiler', '250000', 'Precio base alquiler (9+ días)'],
    ['plazo_minimo', '4', 'Plazo mínimo en días'],
    ['plazo_maximo', '9', 'Plazo máximo en días'],
    ['tiempo_entre_alquileres', '0', 'Horas mínimas entre alquileres'],
    ['costo_extra_dia', '30000', 'Costo extra por día adicional'],
  ]) {
    await pool.query(
      `INSERT INTO config_contenedores (clave, valor, descripcion) VALUES ($1, $2, $3) ON CONFLICT (clave) DO NOTHING`,
      [clave, valor, desc]
    )
  }

  for (const [clave, valor] of [
    ['precio_por_hora_default', '15000'],
    ['precio_por_dia_default', '80000'],
    ['modo_precio_default', 'hora'],
  ]) {
    // id_maquinaria NULL = config global. ON CONFLICT no sirve con NULL
    // (NULL ≠ NULL), por eso se usa un guard explícito para no duplicar.
    await pool.query(
      `INSERT INTO config_maquinaria (id_maquinaria, clave, valor)
       SELECT NULL, $1, $2
       WHERE NOT EXISTS (SELECT 1 FROM config_maquinaria WHERE id_maquinaria IS NULL AND clave = $1)`,
      [clave, valor]
    )
  }

  // ─────────────────────────────────────────────────────────────────
  // BACKFILLS — numeración de registros sin número interno
  // ─────────────────────────────────────────────────────────────────
  for (const tabla of ['flota_vehiculos', 'maquinaria']) {
    const { rows: pend } = await pool.query(`SELECT id FROM ${tabla} WHERE numero_interno IS NULL ORDER BY created_at, id`)
    if (pend.length) {
      const { rows: [mr] } = await pool.query(`SELECT COALESCE(MAX(numero_interno), 0) AS m FROM ${tabla}`)
      let next = (parseInt(mr.m) || 0) + 1
      await transaction(async (q) => {
        for (const r of pend) {
          await q(`UPDATE ${tabla} SET numero_interno = ? WHERE id = ?`, [next++, r.id])
        }
      })
    }
  }

  // Backfill transacciones sin número
  const { rows: pendTx } = await pool.query(`SELECT id, tipo FROM transacciones WHERE numero IS NULL ORDER BY created_at, id`)
  if (pendTx.length) {
    const { rows: maxRows } = await pool.query(`SELECT tipo, COALESCE(MAX(numero), 0) AS m FROM transacciones WHERE numero IS NOT NULL GROUP BY tipo`)
    const maxPorTipo = {}
    maxRows.forEach(r => { maxPorTipo[r.tipo] = parseInt(r.m) })
    await transaction(async (q) => {
      for (const t of pendTx) {
        const n = (maxPorTipo[t.tipo] || 0) + 1
        maxPorTipo[t.tipo] = n
        await q(`UPDATE transacciones SET numero = ? WHERE id = ?`, [n, t.id])
      }
    })
  }

  // Backfill clientes sin número
  const { rows: pendCli } = await pool.query(`SELECT id FROM clientes WHERE numero IS NULL ORDER BY created_at, id`)
  if (pendCli.length) {
    const { rows: [maxCli] } = await pool.query(`SELECT COALESCE(MAX(numero), 0) AS m FROM clientes`)
    let next = (parseInt(maxCli.m) || 0) + 1
    await transaction(async (q) => {
      for (const c of pendCli) {
        await q(`UPDATE clientes SET numero = ? WHERE id = ?`, [next++, c.id])
      }
    })
  }

  // ─────────────────────────────────────────────────────────────────
  // SEED DE DESARROLLO
  // ─────────────────────────────────────────────────────────────────
  const seedUsuarios = [
    { usuario: 'eduardomezzavilla', nombre: 'Eduardo Mezzavilla', rol: 'dueno' },
  ]
  for (const u of seedUsuarios) {
    await pool.query(
      `INSERT INTO users (usuario, password_hash, nombre, rol) VALUES ($1,$2,$3,$4) ON CONFLICT (usuario) DO NOTHING`,
      [u.usuario, bcrypt.hashSync('suelosur123', 10), u.nombre, u.rol]
    )
  }

  // Productos
  const { rows: [{ n: cantProd }] } = await pool.query(`SELECT COUNT(*) AS n FROM productos`)
  if (parseInt(cantProd) === 0) {
    for (const [nombre, um, precio] of [
      ['Arena Fina', 'm³', 8500], ['Arena Gruesa', 'm³', 7800],
      ['Piedra Partida', 'm³', 9200], ['Piedra Bola', 'm³', 8800],
      ['Canto Rodado', 'm³', 10500], ['Tosca', 'm³', 5500],
    ]) {
      await pool.query(
        `INSERT INTO productos (nombre, unidad_medida, precio_referencia) VALUES ($1,$2,$3)`,
        [nombre, um, precio]
      )
    }
  }

  // Stock inicial
  const { rows: sinStock } = await pool.query(`
    SELECT p.id FROM productos p
    WHERE p.activo = 1
      AND NOT EXISTS (SELECT 1 FROM stock s WHERE s.id_producto = p.id)
  `)
  for (const p of sinStock) {
    await pool.query(
      `INSERT INTO stock (id_producto, cantidad_actual, cant_pendiente_entregar, stock_minimo) VALUES ($1,0,0,0)`,
      [p.id]
    )
  }

  // Nota: el catálogo operativo (clientes, proveedores, flota, contenedores,
  // maquinaria) se carga desde la app. No se siembran datos de ejemplo para
  // que el arranque sea limpio.

  // ─────────────────────────────────────────────────────────────────
  // Backfill: todo usuario con rol chofer debe tener un empleado vinculado.
  // Necesario para que el chofer pueda ver remitos/tareas de sus ops asignadas.
  // ─────────────────────────────────────────────────────────────────
  const choferesSinEmpleado = (await pool.query(`
    SELECT u.id, u.usuario, u.nombre
    FROM users u
    WHERE u.rol = 'chofer' AND u.activo = 1
      AND NOT EXISTS (SELECT 1 FROM empleados e WHERE e.id_usuario = u.id)
  `)).rows
  for (const u of choferesSinEmpleado) {
    const partes = String(u.nombre || u.usuario).trim().split(/\s+/)
    const nombre = partes[0] || u.usuario
    const apellido = partes.slice(1).join(' ') || ''
    const proxLegajo = (await pool.query(`SELECT COALESCE(MAX(legajo), 0) + 1 AS n FROM empleados`)).rows[0].n
    await pool.query(`
      INSERT INTO empleados (legajo, nombre, apellido, es_chofer, cargo, sector, id_usuario, estado_laboral, activo)
      VALUES ($1, $2, $3, 1, 'Chofer', 'Operaciones', $4, 'activo', 1)
    `, [proxLegajo, nombre, apellido, u.id])
    console.log(`  ↳ Empleado-chofer creado para usuario "${u.usuario}"`)
  }

  // Importes en DOUBLE PRECISION (antes de crear las vistas, que dependen de algunas columnas)
  const importes = await migrarImportesADoble()
  if (importes.length) console.log(`💲 Importes pasados a DOUBLE PRECISION: ${importes.join(', ')}`)

  // ─────────────────────────────────────────────────────────────────
  // VISTAS LEGIBLES — para consultar en Supabase con nombres en vez de UUIDs.
  // No tocan los datos: son "tablas traducidas" de solo lectura.
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE OR REPLACE VIEW v_stock AS
    SELECT p.nombre AS producto, p.unidad_medida AS unidad,
           s.cantidad_actual, s.cant_pendiente_entregar, s.stock_minimo,
           p.precio_referencia, s.id
    FROM stock s JOIN productos p ON p.id = s.id_producto
  `)
  await pool.query(`
    CREATE OR REPLACE VIEW v_operaciones AS
    SELECT op.nro_op, op.fecha_emision, op.tipo_op, op.estado, op.modalidad, op.metodo_pago,
           COALESCE(NULLIF(TRIM(COALESCE(c.nombre, '') || ' ' || COALESCE(c.apellido, '')), ''), 'Particular') AS cliente, c.numero AS nro_cliente,
           NULLIF(TRIM(COALESCE(e.nombre, '') || ' ' || COALESCE(e.apellido, '')), '') AS chofer,
           fv.nombre AS camion, u.nombre AS administrativo, op.id
    FROM op_encabezado op
    LEFT JOIN clientes c        ON c.id  = op.id_cliente
    LEFT JOIN empleados e       ON e.id  = op.id_chofer
    LEFT JOIN flota_vehiculos fv ON fv.id = op.id_camion
    LEFT JOIN users u           ON u.id  = op.id_administrativo
  `)
  await pool.query(`
    CREATE OR REPLACE VIEW v_detalle_material AS
    SELECT op.nro_op, p.nombre AS producto, d.cantidad_pedida, p.unidad_medida AS unidad,
           d.precio_unitario, (d.cantidad_pedida * d.precio_unitario) AS subtotal, d.id
    FROM op_detalle_material d
    JOIN op_encabezado op ON op.id = d.id_orden_pedido
    JOIN productos p      ON p.id  = d.id_producto
  `)
  await pool.query(`
    CREATE OR REPLACE VIEW v_movimientos_contenedor AS
    SELECT m.fecha_movimiento, cont.numero_contenedor, m.estado_paso,
           u.nombre AS chofer, fv.nombre AS camion, m.observaciones, m.id
    FROM movimiento_contenedor m
    JOIN contenedores cont       ON cont.id = m.id_contenedor
    LEFT JOIN users u            ON u.id    = m.id_chofer
    LEFT JOIN flota_vehiculos fv ON fv.id   = m.id_camion
  `)
  await pool.query(`
    CREATE OR REPLACE VIEW v_movimientos_cuenta AS
    SELECT m.created_at AS fecha, cl.numero AS nro_cliente, TRIM(COALESCE(cl.nombre, '') || ' ' || COALESCE(cl.apellido, '')) AS cliente,
           m.tipo, m.descripcion, m.monto, m.id
    FROM movimientos_cuenta m JOIN clientes cl ON cl.id = m.cliente_id
  `)
  await pool.query(`
    CREATE OR REPLACE VIEW v_transacciones AS
    SELECT t.numero, t.tipo, t.fecha, COALESCE(NULLIF(TRIM(COALESCE(cl.nombre, '') || ' ' || COALESCE(cl.apellido, '')), ''), t.cliente) AS cliente,
           t.monto, t.metodo_pago, t.nro_remito, t.descripcion, t.id
    FROM transacciones t LEFT JOIN clientes cl ON cl.id = t.cliente_id
  `)

  // ─────────────────────────────────────────────────────────────────
  // MIGRACIÓN: nuevo workflow de estados de contenedor (2025-07)
  // Ampliar el CHECK constraint para incluir los estados nuevos Y los viejos
  // (así la migración no rompe si alguno queda en el medio).
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`ALTER TABLE movimiento_contenedor DROP CONSTRAINT IF EXISTS movimiento_contenedor_estado_paso_check`).catch(() => {})
  await pool.query(`ALTER TABLE movimiento_contenedor ADD CONSTRAINT movimiento_contenedor_estado_paso_check CHECK (estado_paso IN ('disponible','pendiente_despacho','despachado','en_alquiler','pendiente_retiro','vuelta_a_planta','en_planta','en_transito','entregado','a_retirar','vaciado'))`).catch(() => {})

  // Renombrar estados viejos a nuevos
  await pool.query(`UPDATE movimiento_contenedor SET estado_paso = 'disponible' WHERE estado_paso IN ('en_planta','vaciado')`).catch(() => {})
  await pool.query(`UPDATE movimiento_contenedor SET estado_paso = 'pendiente_retiro' WHERE estado_paso = 'a_retirar'`).catch(() => {})
  await pool.query(`UPDATE movimiento_contenedor SET estado_paso = 'en_alquiler' WHERE estado_paso = 'entregado'`).catch(() => {})
  // en_transito al retirar contenedor → vuelta_a_planta
  await pool.query(`
    UPDATE movimiento_contenedor mc SET estado_paso = 'vuelta_a_planta'
    FROM op_detalle_contenedor oc JOIN op_encabezado op ON op.id = oc.id_orden_pedido
    WHERE mc.id_op_contenedor = oc.id AND mc.estado_paso = 'en_transito' AND op.estado = 'entregado'
  `).catch(() => {})
  // en_transito al entregar contenedor → despachado
  await pool.query(`
    UPDATE movimiento_contenedor mc SET estado_paso = 'despachado'
    FROM op_detalle_contenedor oc JOIN op_encabezado op ON op.id = oc.id_orden_pedido
    WHERE mc.id_op_contenedor = oc.id AND mc.estado_paso = 'en_transito' AND op.estado IN ('pendiente','despachado')
  `).catch(() => {})
  // cualquier en_transito restante → disponible (borde)
  await pool.query(`UPDATE movimiento_contenedor SET estado_paso = 'disponible' WHERE estado_paso = 'en_transito'`).catch(() => {})

  // Insertar pendiente_despacho para contenedores asignados a órdenes pendientes que quedaron en disponible
  await pool.query(`
    WITH ultimo AS (
      SELECT DISTINCT ON (id_contenedor) id_contenedor, estado_paso, id AS id_mov
      FROM movimiento_contenedor ORDER BY id_contenedor, fecha_movimiento DESC, id DESC
    )
    INSERT INTO movimiento_contenedor (id_contenedor, id_op_contenedor, estado_paso, observaciones)
    SELECT oc.id_contenedor, oc.id, 'pendiente_despacho', 'Migración: reservado para despacho'
    FROM op_detalle_contenedor oc
    JOIN op_encabezado op ON op.id = oc.id_orden_pedido
    JOIN ultimo u ON u.id_contenedor = oc.id_contenedor
    WHERE op.estado = 'pendiente' AND oc.id_contenedor IS NOT NULL
      AND u.estado_paso = 'disponible' AND op.tipo_op = 'C'
      AND NOT EXISTS (
        SELECT 1 FROM movimiento_contenedor mc2
        WHERE mc2.id_contenedor = oc.id_contenedor AND mc2.id_op_contenedor = oc.id AND mc2.estado_paso = 'pendiente_despacho'
      )
  `).catch(() => {})

  // Ahora estrechar el CHECK a solo los nuevos estados
  await pool.query(`ALTER TABLE movimiento_contenedor DROP CONSTRAINT IF EXISTS movimiento_contenedor_estado_paso_check`).catch(() => {})
  await pool.query(`ALTER TABLE movimiento_contenedor ADD CONSTRAINT movimiento_contenedor_estado_paso_check CHECK (estado_paso IN ('disponible','pendiente_despacho','despachado','en_alquiler','pendiente_retiro','vuelta_a_planta'))`).catch(() => {})

  // MIGRACIÓN: remito de retiro (los alquileres de contenedor tienen 2 remitos:
  // el de entrega y el de retiro, cada uno con su firma y su foto).
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS firma_retiro TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS firma_retiro_aclaracion TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS archivo_remito_retiro TEXT`).catch(() => {})

  // ─────────────────────────────────────────────────────────────────
  // MIGRACIÓN: se elimina el estado 'vuelta_a_planta'. El contenedor queda en
  // 'pendiente_retiro' hasta que el retiro se completa, y ahí pasa directo a
  // 'disponible'. Que el chofer ya haya salido se marca en la operación.
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS retiro_iniciado_en TEXT`).catch(() => {})
  // Los retiros que estaban en curso conservan esa marca antes de perder el estado
  await pool.query(`
    UPDATE op_encabezado op
    SET retiro_iniciado_en = ahora_local()
    FROM op_detalle_contenedor oc
    JOIN (
      SELECT DISTINCT ON (id_contenedor) id_contenedor, estado_paso
      FROM movimiento_contenedor ORDER BY id_contenedor, fecha_movimiento DESC, id DESC
    ) u ON u.id_contenedor = oc.id_contenedor
    WHERE oc.id_orden_pedido = op.id AND u.estado_paso = 'vuelta_a_planta'
      AND op.retiro_iniciado_en IS NULL
  `).catch(() => {})
  await pool.query(`UPDATE movimiento_contenedor SET estado_paso = 'pendiente_retiro' WHERE estado_paso = 'vuelta_a_planta'`).catch(() => {})

  // ─────────────────────────────────────────────────────────────────
  // MIGRACIÓN: plazo_alquiler nulo = alquiler sin fecha de fin definida (sigue en
  // curso por tiempo indeterminado). Con NULL las cuentas de vencimiento dan NULL,
  // así que esos alquileres no se auto-vencen ni aparecen como "por finalizar".
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`ALTER TABLE op_detalle_contenedor ALTER COLUMN plazo_alquiler DROP NOT NULL`).catch(() => {})
  // Las cargas históricas sin fecha de fin se guardaban con plazo 0: pasan a NULL.
  await pool.query(`
    UPDATE op_detalle_contenedor oc SET plazo_alquiler = NULL
    FROM op_encabezado op
    WHERE op.id = oc.id_orden_pedido AND op.tipo_op = 'C'
      AND oc.plazo_alquiler = 0 AND oc.id_contenedor IS NULL
  `).catch(() => {})
  await pool.query(`ALTER TABLE movimiento_contenedor DROP CONSTRAINT IF EXISTS movimiento_contenedor_estado_paso_check`).catch(() => {})
  await pool.query(`ALTER TABLE movimiento_contenedor ADD CONSTRAINT movimiento_contenedor_estado_paso_check CHECK (estado_paso IN ('disponible','pendiente_despacho','despachado','en_alquiler','pendiente_retiro'))`).catch(() => {})

  // Costo de flete de una compra de material, aparte del costo unitario del producto
  await pool.query(`ALTER TABLE stock_ingresos ADD COLUMN IF NOT EXISTS costo_flete REAL DEFAULT 0`).catch(() => {})

  // Fletero (persona/empresa que hizo el transporte) de una compra de material
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS fletero TEXT`).catch(() => {})

  // Fleteros: ABM como el de proveedores. Las compras siguen guardando el nombre en
  // egresos.fletero (renombrar un fletero actualiza sus compras, ver FleterosModel).
  // Los nombres ya cargados en compras que no estén en la tabla se dan de alta solos.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fleteros (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      nombre     TEXT NOT NULL,
      cuit       TEXT,
      domicilio  TEXT,
      telefono   TEXT,
      email      TEXT,
      activo     INTEGER DEFAULT 1,
      created_at TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`
    INSERT INTO fleteros (nombre)
    SELECT DISTINCT ON (LOWER(TRIM(e.fletero))) TRIM(e.fletero) FROM egresos e
    WHERE e.fletero IS NOT NULL AND TRIM(e.fletero) <> ''
      AND NOT EXISTS (SELECT 1 FROM fleteros f WHERE LOWER(f.nombre) = LOWER(TRIM(e.fletero)))
    ORDER BY LOWER(TRIM(e.fletero)), TRIM(e.fletero)
  `)
  // Estaciones de servicio: proveedores marcados como tal. Su cuenta (EstacionesModel.cuenta)
  // suma las cargas de combustible hechas ahí (combustible.id_proveedor) y los cargos
  // manuales (cc_proveedores), y resta todo lo que se les pagó o se les derivó por
  // transferencia de un cliente (egresos.id_proveedor).
  await pool.query(`ALTER TABLE proveedores ADD COLUMN IF NOT EXISTS es_estacion INTEGER NOT NULL DEFAULT 0`)
  await pool.query(`ALTER TABLE combustible ADD COLUMN IF NOT EXISTS id_proveedor BIGINT REFERENCES proveedores(id)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_combustible_proveedor ON combustible(id_proveedor)`)
  // Carga de combustible: N° de factura y N° de remito de la estación y hora de la carga (HH:MM)
  await pool.query(`ALTER TABLE combustible ADD COLUMN IF NOT EXISTS nro_factura TEXT`)
  await pool.query(`ALTER TABLE combustible ADD COLUMN IF NOT EXISTS nro_remito TEXT`)
  await pool.query(`ALTER TABLE combustible ADD COLUMN IF NOT EXISTS hora TEXT`)
  // Pago de combustible en Compras / Pagos con los datos de la carga (hora, factura, remito,
  // litros y chofer). id_combustible: la carga que ese pago creó en Flota al marcar "Impacta
  // en autonomía del camión" (pago y carga se eliminan juntos, desde Compras / Pagos).
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS hora TEXT`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS nro_factura TEXT`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS nro_remito TEXT`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS litros REAL`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_chofer BIGINT REFERENCES empleados(id)`)
  await migrarChoferCombustible()
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_combustible BIGINT REFERENCES combustible(id) ON DELETE SET NULL`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_egresos_combustible ON egresos(id_combustible)`)
  // 1 = carga a un tercero, ajeno a la empresa ("Otro" en camión y chofer): el pago no va a
  // ningún camión ni chofer de la flota (id_vehiculo e id_chofer quedan en NULL)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS carga_tercero INTEGER NOT NULL DEFAULT 0`)
  // 1 = compra todavía sin pagar: figura en Compras / Pagos como pendiente, pero no es plata que salió
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS pendiente_pago INTEGER NOT NULL DEFAULT 0`)
  await pool.query(`ALTER TABLE cc_proveedores ADD COLUMN IF NOT EXISTS id_usuario BIGINT`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_egresos_proveedor ON egresos(id_proveedor)`)
  // Una sola vez: la categoría Combustible pasa a pedir la estación de servicio (en lugar
  // de un proveedor cualquiera) y los proveedores que ya recibieron pagos de combustible
  // quedan marcados como estación.
  {
    await pool.query(`CREATE TABLE IF NOT EXISTS migraciones_aplicadas (nombre TEXT PRIMARY KEY, aplicada_en TEXT DEFAULT ahora_local())`)
    const r = await pool.query(`INSERT INTO migraciones_aplicadas (nombre) VALUES ('combustible_estacion_v1') ON CONFLICT DO NOTHING RETURNING nombre`)
    if (r.rowCount) {
      const cat = (await pool.query(`SELECT campos FROM categorias_egreso WHERE clave = 'combustible'`)).rows[0]
      if (cat) {
        let campos = []
        try { campos = JSON.parse(cat.campos || '[]') } catch (_) { campos = [] }
        campos = [...campos.filter(c => c !== 'proveedor' && c !== 'estacion'), 'estacion']
        await pool.query(`UPDATE categorias_egreso SET campos = $1 WHERE clave = 'combustible'`, [JSON.stringify(campos)])
      }
      await pool.query(`UPDATE proveedores SET es_estacion = 1
        WHERE id IN (SELECT id_proveedor FROM egresos WHERE categoria = 'combustible' AND id_proveedor IS NOT NULL)`)
    }
  }
  // Una sola vez: la categoría Combustible suma los datos de la carga (campo 'carga': hora,
  // factura, remito, litros, chofer e "Impacta en autonomía del camión"), que usa el vehículo
  // y la estación de servicio.
  {
    const r = await pool.query(`INSERT INTO migraciones_aplicadas (nombre) VALUES ('combustible_carga_v1') ON CONFLICT DO NOTHING RETURNING nombre`)
    if (r.rowCount) {
      const cat = (await pool.query(`SELECT campos FROM categorias_egreso WHERE clave = 'combustible'`)).rows[0]
      if (cat) {
        let campos = []
        try { campos = JSON.parse(cat.campos || '[]') } catch (_) { campos = [] }
        campos = [...new Set([...campos.filter(c => c !== 'proveedor'), 'vehiculo', 'estacion', 'carga'])]
        await pool.query(`UPDATE categorias_egreso SET campos = $1 WHERE clave = 'combustible'`, [JSON.stringify(campos)])
      }
    }
  }
  // Mismo fletero escrito con otras mayúsculas / espacios: las compras toman el nombre guardado
  await pool.query(`
    UPDATE egresos e SET fletero = f.nombre FROM fleteros f
    WHERE LOWER(TRIM(e.fletero)) = LOWER(f.nombre) AND e.fletero <> f.nombre
  `)

  // Envío único de formularios (middlewares/envioUnico.js): el código de cada envío ya
  // registrado, para descartar el mismo formulario si llega dos veces. Se guardan unos días.
  await pool.query(`CREATE TABLE IF NOT EXISTS envios_formulario (token TEXT PRIMARY KEY, creado_en TIMESTAMPTZ NOT NULL DEFAULT now())`)
  await pool.query(`DELETE FROM envios_formulario WHERE creado_en < now() - interval '7 days'`)

  // Producto comprado (categoría material), para poder filtrar el libro de compras / pagos por producto
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_producto BIGINT REFERENCES productos(id)`).catch(() => {})
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_egresos_producto ON egresos(id_producto)`).catch(() => {})

  // ─────────────────────────────────────────────────────────────────
  // MIGRACIÓN: precio único → precio distinto por canal de venta (cantera / viaje).
  // Las columnas se agregan sin default para poder distinguir "recién creada, todavía
  // sin migrar" (NULL) de "el usuario la dejó en 0 a propósito" — el backfill solo
  // toca las que siguen en NULL, así no pisa ediciones posteriores en reinicios futuros.
  // ─────────────────────────────────────────────────────────────────
  await pool.query(`ALTER TABLE productos ADD COLUMN IF NOT EXISTS precio_cantera REAL`).catch(() => {})
  await pool.query(`ALTER TABLE productos ADD COLUMN IF NOT EXISTS precio_viaje REAL`).catch(() => {})
  await pool.query(`UPDATE productos SET precio_cantera = COALESCE(precio_referencia, 0) WHERE precio_cantera IS NULL`).catch(() => {})
  await pool.query(`UPDATE productos SET precio_viaje   = COALESCE(precio_referencia, 0) WHERE precio_viaje   IS NULL`).catch(() => {})
  await pool.query(`ALTER TABLE productos ALTER COLUMN precio_cantera SET DEFAULT 0`).catch(() => {})
  await pool.query(`ALTER TABLE productos ALTER COLUMN precio_viaje   SET DEFAULT 0`).catch(() => {})

  // ─────────────────────────────────────────────────────────────────
  // MIGRACIÓN: ciclo de vida de contenedores — "Para retirar" automático a los N
  // días HÁBILES de entregado (antes eran días corridos), y método de pago "a
  // convenir una vez finalizado" para poder cerrar el alquiler más tarde.
  // ─────────────────────────────────────────────────────────────────
  // Suma N días hábiles (lun-sáb) a una fecha. El día de inicio CUENTA como día 1 del
  // plazo (un alquiler de 4 días que arranca jueves cubre jueves-viernes-sábado-lunes),
  // así que para llegar al día N hay que avanzar N-1 días hábiles desde el inicio — por
  // eso "rn = dias - 1" más abajo. Usa generate_series en vez de una fórmula cerrada: es
  // más lento pero imposible de tener mal (fácil de auditar a ojo), y acá se llama sobre
  // pocas filas (contenedores/alquileres), no en bulk.
  await pool.query(`
    CREATE OR REPLACE FUNCTION sumar_dias_habiles(fecha_inicio DATE, dias INTEGER)
    RETURNS DATE AS $$
      SELECT CASE WHEN dias IS NULL THEN NULL WHEN dias <= 1 THEN fecha_inicio ELSE (
        SELECT d::date FROM (
          SELECT d, ROW_NUMBER() OVER (ORDER BY d) AS rn
          FROM generate_series(fecha_inicio + 1, fecha_inicio + dias * 2 + 14, '1 day') AS d
          WHERE EXTRACT(ISODOW FROM d) < 7
        ) x WHERE rn = dias - 1
      ) END
    $$ LANGUAGE sql IMMUTABLE
  `).catch(e => console.error('Función sumar_dias_habiles:', e.message))

  // "A convenir una vez finalizado": el método de pago del alquiler se resuelve
  // recién al retirar el contenedor (una tarifa real o "pendiente de cobro").
  // "saldo_a_favor": se paga con crédito que el cliente ya tiene acumulado en su cuenta.
  await pool.query(`ALTER TABLE op_encabezado DROP CONSTRAINT IF EXISTS op_encabezado_metodo_pago_check`).catch(() => {})
  await pool.query(`
    ALTER TABLE op_encabezado ADD CONSTRAINT op_encabezado_metodo_pago_check
    CHECK (metodo_pago IN ('efectivo','transferencia','cheque','echeq','cuenta_corriente','a_convenir','saldo_a_favor') OR metodo_pago IS NULL)
  `).catch(() => {})

  // Movimiento de cuenta por pagar con saldo a favor (consume crédito ya acumulado,
  // en vez de generar deuda nueva como 'deuda').
  await pool.query(`ALTER TABLE movimientos_cuenta DROP CONSTRAINT IF EXISTS movimientos_cuenta_tipo_check`).catch(() => {})
  await pool.query(`
    ALTER TABLE movimientos_cuenta ADD CONSTRAINT movimientos_cuenta_tipo_check
    CHECK (tipo IN ('deuda','pago','ajuste','uso_saldo_favor'))
  `).catch(() => {})

  // Las transacciones (ingresos) registran el método de pago ya resuelto — nunca
  // 'a_convenir' (se resuelve antes), pero sí puede quedar 'saldo_a_favor'.
  await pool.query(`ALTER TABLE transacciones DROP CONSTRAINT IF EXISTS transacciones_metodo_pago_check`).catch(() => {})
  await pool.query(`
    ALTER TABLE transacciones ADD CONSTRAINT transacciones_metodo_pago_check
    CHECK (metodo_pago IN ('efectivo','transferencia','cheque','echeq','cuenta_corriente','saldo_a_favor'))
  `).catch(() => {})

  // transacciones.cliente es una foto de texto del nombre tomada al crear la transacción, y
  // algunos caminos guardaban solo el nombre de pila ("FEHUSA" en vez de "FEHUSA FEHUSA").
  // Se recalcula con el nombre completo actual de la ficha para todas las que tienen cliente_id
  // (también deja al día las de clientes que después cambiaron de nombre). Idempotente.
  await pool.query(`
    UPDATE transacciones t SET cliente = TRIM(COALESCE(c.nombre,'') || ' ' || COALESCE(c.apellido,''))
    FROM clientes c
    WHERE c.id = t.cliente_id
      AND t.cliente IS DISTINCT FROM TRIM(COALESCE(c.nombre,'') || ' ' || COALESCE(c.apellido,''))
  `).catch(e => console.error('Normalizar nombre de cliente en transacciones:', e.message))

  // MIGRACIÓN: mapa de contenedores. La dirección de cada alquiler se geocodifica UNA
  // vez (al crear/editar) y las coordenadas quedan acá. geo_estado dice cómo salió:
  // ubicado: 'ok' (exacta) | 'cruce' | 'calle' / 'barrio' (aproximadas) | 'manual';
  // sin ubicar: 'sin_resultado' | 'ambigua' | 'sin_direccion' | 'error';
  // NULL = todavía no se intentó (lo levanta el backfill). geo_detalle = qué se encontró.
  // Ver migrations/.
  // DOUBLE PRECISION: con REAL (float4) las coordenadas vuelven redondeadas a ~10-15 m.
  await pool.query(`ALTER TABLE op_detalle_contenedor ADD COLUMN IF NOT EXISTS domicilio_lat DOUBLE PRECISION`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_contenedor ADD COLUMN IF NOT EXISTS domicilio_lng DOUBLE PRECISION`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_contenedor ALTER COLUMN domicilio_lat TYPE DOUBLE PRECISION`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_contenedor ALTER COLUMN domicilio_lng TYPE DOUBLE PRECISION`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_contenedor ADD COLUMN IF NOT EXISTS geo_estado TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_contenedor ADD COLUMN IF NOT EXISTS geo_actualizado_en TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE op_detalle_contenedor ADD COLUMN IF NOT EXISTS geo_detalle TEXT`).catch(() => {})

  await migrarGruposAlquiler()
  await migrarAsignacionPrecio()
  await migrarDetalleCompras()
  await migrarHorasALocal()

  // Transferencia destinada a tercero (ver services/tercero.service.js): los datos del
  // tercero viajan en la operación y el egreso que genera queda atado a su cobro.
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS tercero TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_op_encabezado BIGINT`).catch(() => {})
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_transaccion BIGINT`).catch(() => {})
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_movimiento_cuenta BIGINT`).catch(() => {})

  // Anulación de pagos de cuenta corriente: el pago queda en el historial marcado como
  // anulado (quién, cuándo y por qué) y deja de contar para saldo, imputación y liquidación.
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS anulado INTEGER NOT NULL DEFAULT 0`).catch(() => {})
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS anulado_en TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS anulado_por BIGINT`).catch(() => {})
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS anulado_motivo TEXT`).catch(() => {})

  // Fecha de pago ≠ día de carga: created_at es la fecha del movimiento (un pago se puede
  // cargar días después de hecho); registrado_en, el momento real en que se cargó. Se agrega
  // sin default y después se pone el default: las filas viejas quedan en NULL (no se sabe).
  await pool.query(`ALTER TABLE movimientos_cuenta ADD COLUMN IF NOT EXISTS registrado_en TEXT`).catch(() => {})
  await pool.query(`ALTER TABLE movimientos_cuenta ALTER COLUMN registrado_en SET DEFAULT ahora_local()`).catch(() => {})

  // A qué operaciones se aplica cada pago (lo que se eligió al registrarlo)
  await migrarImputacionesPago()

  // Descuentos a clientes (Liquidaciones / Cuenta corriente) y cuánto le tocó a cada operación
  await migrarDescuentos()

  // "Acceder a VEZZA": copia local de los comprobantes de pago que VEZZA le emite al negocio
  await migrarVezza()

  // Saldo de la cuenta corriente = suma de sus movimientos, mantenido por la base
  const corregidos = await instalarSaldoCalculado()
  if (corregidos.length) {
    console.log(`💳 Saldo de cuenta corriente puesto igual a sus movimientos en ${corregidos.length} cliente(s) (copia del anterior en bkp_saldo_clientes):\n   ` +
      corregidos.map(c => `cliente ${c.cliente_id}: ${c.saldo_guardado} → ${c.saldo_movimientos}`).join('\n   '))
  }

  console.log('✅ Base de datos PostgreSQL inicializada')
}

// ─────────────────────────────────────────────────────────────────
// IMPORTES EN DOUBLE PRECISION. Antes eran REAL (float4: unas 7 cifras): con montos de
// millones se perdían los centavos y hasta pesos, y el saldo del cliente, que se iba sumando
// en REAL, se corría de la suma de sus movimientos. DOUBLE PRECISION llega devuelto como
// número igual que REAL, así que el código no cambia.
// La conversión pasa por el texto con todas las cifras (extra_float_digits): cada valor queda
// como lo veía la app. Los importes se redondean a centavos; cantidades y precios unitarios
// (pueden tener más decimales, ej. un subtotal editado dividido la cantidad) no.
// Idempotente: solo convierte las columnas que siguen siendo REAL. Si falla, se reintenta en
// el próximo arranque (la app sigue funcionando con REAL).
// ─────────────────────────────────────────────────────────────────
const COLUMNAS_IMPORTE = [
  ['clientes', 'saldo', true], ['movimientos_cuenta', 'monto', true], ['transacciones', 'monto', true],
  ['op_encabezado', 'monto_total', true], ['op_encabezado', 'precio_flete', true], ['op_encabezado', 'monto_facturar', true],
  ['op_detalle_material', 'cantidad_pedida', false], ['op_detalle_material', 'precio_unitario', false], ['op_detalle_material', 'precio_dia', false],
  ['op_detalle_contenedor', 'precio_alquiler', true],
  ['op_detalle_maquinaria', 'precio_por_hora', false], ['op_detalle_maquinaria', 'horas_pactadas', false], ['op_detalle_maquinaria', 'precio_total', true],
  ['cheques', 'monto', true],
]

// `cliente` (opcional): una conexión con una transacción ya abierta (el arnés de pruebas la
// aplica dentro de la suya); sin él, abre la propia.
async function migrarImportesADoble(cliente = null) {
  const c = cliente || await pool.connect()
  try {
    const pendientes = []
    for (const [tabla, col, centavos] of COLUMNAS_IMPORTE) {
      const r = await c.query(
        `SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`, [tabla, col])
      if (r.rows[0] && r.rows[0].data_type === 'real') pendientes.push([tabla, col, centavos])
    }
    if (!pendientes.length) return []
    if (!cliente) await c.query('BEGIN')
    await c.query('SET LOCAL extra_float_digits = 3')
    // Las vistas legibles usan algunas de estas columnas: se borran acá y initDB las vuelve a crear
    await c.query('DROP VIEW IF EXISTS v_movimientos_cuenta, v_transacciones, v_detalle_material')
    for (const [tabla, col, centavos] of pendientes) {
      const valor = centavos ? `ROUND(${col}::text::numeric, 2)` : `${col}::text::numeric`
      await c.query(`ALTER TABLE ${tabla} ALTER COLUMN ${col} TYPE DOUBLE PRECISION USING (${valor})::double precision`)
    }
    if (!cliente) await c.query('COMMIT')
    return pendientes.map(([tabla, col]) => `${tabla}.${col}`)
  } catch (e) {
    if (cliente) throw e
    await c.query('ROLLBACK').catch(() => {})
    console.error('Importes a DOUBLE PRECISION (se reintenta en el próximo arranque):', e.message)
    return []
  } finally {
    if (!cliente) c.release()
  }
}

// ─────────────────────────────────────────────────────────────────
// SALDO DE LA CUENTA CORRIENTE = SUMA DE SUS MOVIMIENTOS. clientes.saldo es una copia de
// Σ movimientos_cuenta.monto (sin los pagos anulados) que mantiene la base con un trigger:
// cualquier alta, baja o cambio de un movimiento la recalcula. Ningún camino del código la
// suma o resta a mano, así que no puede quedar distinta de los movimientos que muestran la
// Cuenta corriente y la Liquidación. El recálculo bloquea la fila del cliente: dos
// movimientos simultáneos no se pisan.
// Al instalarlo pone en regla los saldos que se habían corrido (copia en bkp_saldo_clientes)
// y devuelve los corregidos.
// ─────────────────────────────────────────────────────────────────
const SQL_SALDO_MOVIMIENTOS = (cliente) => `COALESCE((SELECT ROUND(SUM(m.monto)::numeric, 2) FROM movimientos_cuenta m
  WHERE m.cliente_id = ${cliente} AND COALESCE(m.anulado, 0) = 0), 0)::double precision`

// ─────────────────────────────────────────────────────────────────
// IMPUTACIONES DE PAGOS: a qué operación (o cargo a mano) se aplica cada pago de la cuenta
// corriente, según lo que se eligió al registrarlo (utils/imputacion). Lo que no se eligió
// se aplica a las deudas más viejas. Se borran solas con el pago, el cargo o la operación.
// `cliente` (opcional): conexión con una transacción abierta (el arnés de pruebas).
// ─────────────────────────────────────────────────────────────────
async function migrarImputacionesPago(cliente = null) {
  const ejecutar = (sql) => (cliente ? cliente.query(sql) : pool.query(sql))
  await ejecutar(`
    CREATE TABLE IF NOT EXISTS imputaciones_pago (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_pago          BIGINT NOT NULL REFERENCES movimientos_cuenta(id) ON DELETE CASCADE,
      id_op_encabezado BIGINT REFERENCES op_encabezado(id) ON DELETE CASCADE,
      id_cargo         BIGINT REFERENCES movimientos_cuenta(id) ON DELETE CASCADE,
      monto            DOUBLE PRECISION NOT NULL CHECK (monto > 0),
      created_at       TEXT DEFAULT ahora_local(),
      CHECK (id_op_encabezado IS NOT NULL OR id_cargo IS NOT NULL)
    )`)
  await ejecutar(`CREATE INDEX IF NOT EXISTS idx_imputaciones_pago_pago ON imputaciones_pago(id_pago)`)
}

// ─────────────────────────────────────────────────────────────────
// Descuentos a clientes: cada descuento (tipo, valor, a qué se aplicó, quién) y cuánto le tocó a
// cada operación. En las operaciones a cuenta corriente (y en "sobre el saldo") el descuento es
// además un ajuste a favor en movimientos_cuenta (id_movimiento). Revertir lo marca revertido y
// anula esos ajustes. Ver docs/superpowers/specs/2026-11-19-descuentos-design.md
// `cliente` (opcional): conexión con una transacción abierta (el arnés de pruebas).
// ─────────────────────────────────────────────────────────────────
async function migrarDescuentos(cliente = null) {
  const ejecutar = (sql) => (cliente ? cliente.query(sql) : pool.query(sql))
  await ejecutar(`
    CREATE TABLE IF NOT EXISTS descuentos (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      cliente_id       BIGINT NOT NULL REFERENCES clientes(id),
      tipo             TEXT NOT NULL CHECK (tipo IN ('porcentaje','monto')),
      valor            DOUBLE PRECISION NOT NULL CHECK (valor > 0),
      alcance          TEXT NOT NULL CHECK (alcance IN ('todas','operacion','remito','factura','saldo')),
      referencia       TEXT,
      total            DOUBLE PRECISION NOT NULL,
      motivo           TEXT,
      id_usuario       BIGINT,
      created_at       TEXT DEFAULT ahora_local(),
      revertido        INTEGER NOT NULL DEFAULT 0,
      revertido_en     TEXT,
      revertido_por    BIGINT,
      revertido_motivo TEXT
    )`)
  await ejecutar(`CREATE INDEX IF NOT EXISTS idx_descuentos_cliente ON descuentos(cliente_id)`)
  await ejecutar(`
    CREATE TABLE IF NOT EXISTS descuento_operaciones (
      id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      id_descuento     BIGINT NOT NULL REFERENCES descuentos(id) ON DELETE CASCADE,
      id_op_encabezado BIGINT REFERENCES op_encabezado(id) ON DELETE CASCADE,
      monto            DOUBLE PRECISION NOT NULL CHECK (monto > 0),
      id_movimiento    BIGINT REFERENCES movimientos_cuenta(id) ON DELETE SET NULL,
      factura_emitida  INTEGER NOT NULL DEFAULT 0,
      nro_factura      TEXT
    )`)
  await ejecutar(`CREATE INDEX IF NOT EXISTS idx_descuento_operaciones_op ON descuento_operaciones(id_op_encabezado)`)
  await ejecutar(`CREATE INDEX IF NOT EXISTS idx_descuento_operaciones_desc ON descuento_operaciones(id_descuento)`)
}

// ─────────────────────────────────────────────────────────────────
// MIGRACIÓN: "Acceder a VEZZA". vezza_comprobantes es la copia de los comprobantes de pago que
// VEZZA (quien hizo y mantiene el sistema) le emite al negocio: se guarda cada uno por número,
// tal como llegó (solo puede cambiar a anulado) y se ve aunque VEZZA no responda.
// vezza_sincronizacion guarda hasta dónde se copió (el cursor del próximo pedido a VEZZA).
// Aditiva: solo crea dos tablas nuevas. Sin .catch(): si falla, initDB falla y el deploy no
// levanta la versión nueva, en vez de arrancar sin las tablas que el código necesita.
// `cliente` (opcional): conexión con una transacción abierta (el arnés de pruebas).
// ─────────────────────────────────────────────────────────────────
async function migrarVezza(cliente = null) {
  const ejecutar = (sql) => (cliente ? cliente.query(sql) : pool.query(sql))
  await ejecutar(`
    CREATE TABLE IF NOT EXISTS vezza_comprobantes (
      numero           TEXT PRIMARY KEY,
      emitido_en       TEXT NOT NULL,
      anulado          BOOLEAN NOT NULL DEFAULT FALSE,
      anulado_en       TEXT,
      motivo_anulacion TEXT,
      actualizado_en   TEXT NOT NULL,
      datos            JSONB NOT NULL,
      copiado_en       TEXT NOT NULL DEFAULT ahora_local()
    )`)
  await ejecutar(`
    CREATE TABLE IF NOT EXISTS vezza_sincronizacion (
      clave          TEXT PRIMARY KEY,
      valor          TEXT,
      actualizado_en TEXT NOT NULL DEFAULT ahora_local()
    )`)
}

// `cliente` (opcional): una conexión con una transacción ya abierta (el arnés de pruebas);
// sin él, abre la propia.
async function instalarSaldoCalculado(cliente = null) {
  const c = cliente || await pool.connect()
  try {
    if (!cliente) await c.query('BEGIN')
    await c.query(`
      CREATE OR REPLACE FUNCTION recalcular_saldo_cliente(p_cliente BIGINT) RETURNS VOID AS $$
      BEGIN
        IF p_cliente IS NULL THEN RETURN; END IF;
        PERFORM 1 FROM clientes WHERE id = p_cliente FOR UPDATE;
        UPDATE clientes SET saldo = ${SQL_SALDO_MOVIMIENTOS('p_cliente')} WHERE id = p_cliente;
      END $$ LANGUAGE plpgsql`)
    await c.query(`
      CREATE OR REPLACE FUNCTION trg_saldo_cliente() RETURNS trigger AS $$
      BEGIN
        IF TG_OP <> 'INSERT' THEN PERFORM recalcular_saldo_cliente(OLD.cliente_id); END IF;
        IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.cliente_id IS DISTINCT FROM OLD.cliente_id) THEN
          PERFORM recalcular_saldo_cliente(NEW.cliente_id);
        END IF;
        RETURN NULL;
      END $$ LANGUAGE plpgsql`)
    await c.query(`DROP TRIGGER IF EXISTS movimientos_cuenta_saldo ON movimientos_cuenta`)
    await c.query(`CREATE TRIGGER movimientos_cuenta_saldo AFTER INSERT OR DELETE OR UPDATE OF monto, anulado, cliente_id
                   ON movimientos_cuenta FOR EACH ROW EXECUTE PROCEDURE trg_saldo_cliente()`)
    await c.query(`CREATE TABLE IF NOT EXISTS bkp_saldo_clientes (cliente_id BIGINT, saldo_guardado DOUBLE PRECISION,
                   saldo_movimientos DOUBLE PRECISION, corregido_en TEXT DEFAULT ahora_local())`)
    const { rows } = await c.query(`
      WITH calc AS (SELECT c.id, c.saldo, ${SQL_SALDO_MOVIMIENTOS('c.id')} AS real FROM clientes c),
      distintos AS (SELECT * FROM calc WHERE ABS(COALESCE(saldo, 0) - real) > 0.004),
      copia AS (INSERT INTO bkp_saldo_clientes (cliente_id, saldo_guardado, saldo_movimientos)
                SELECT id, saldo, real FROM distintos)
      UPDATE clientes c SET saldo = d.real FROM distintos d WHERE c.id = d.id
      RETURNING c.id AS cliente_id, d.saldo AS saldo_guardado, d.real AS saldo_movimientos`)
    if (!cliente) await c.query('COMMIT')
    return rows
  } catch (e) {
    if (!cliente) await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    if (!cliente) c.release()
  }
}

// ─────────────────────────────────────────────────────────────────
// MIGRACIÓN: alquileres con varios contenedores. Un alquiler agrupado es un grupo de
// operaciones (una por contenedor) que comparten cliente, dirección, remito y modo de
// cobro. Un alquiler de un solo contenedor no tiene grupo (id_grupo NULL).
// Sin .catch(): si falla, initDB falla y el deploy no levanta la versión nueva (la vieja
// sigue andando), en vez de arrancar sin las columnas que el código necesita.
// ─────────────────────────────────────────────────────────────────
async function migrarGruposAlquiler() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS alquiler_grupos (
      id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      cobro_modo TEXT NOT NULL DEFAULT 'contenedor' CHECK (cobro_modo IN ('contenedor', 'alquiler')),
      created_at TEXT DEFAULT ahora_local()
    )
  `)
  await pool.query(`ALTER TABLE op_encabezado ADD COLUMN IF NOT EXISTS id_grupo BIGINT REFERENCES alquiler_grupos(id)`)
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_op_encabezado_id_grupo ON op_encabezado (id_grupo) WHERE id_grupo IS NOT NULL`)
}

// ─────────────────────────────────────────────────────────────────
// MIGRACIÓN: alquileres de contenedor sin precio. Los alquileres nuevos se cargan con
// precio_alquiler NULL (sin precio, que no es lo mismo que $0) y el precio y el método de
// pago se asignan después, en Cobranzas → Asignar precio. precio_asignado_en guarda cuándo
// se asignó: sirve para distinguir un precio asignado (es lo que se cobra al retirar) de
// uno cargado al dar de alta el alquiler (los viejos: al retirar se cobra por días).
// NULL = precio de alta. No toca datos existentes. Sin .catch(): igual que arriba.
// ─────────────────────────────────────────────────────────────────
async function migrarAsignacionPrecio() {
  await pool.query(`ALTER TABLE op_detalle_contenedor ADD COLUMN IF NOT EXISTS precio_asignado_en TEXT`)
}

// ─────────────────────────────────────────────────────────────────
// MIGRACIÓN: detalle de las compras de material en el libro de compras / pagos. Antes
// egresos guardaba solo el monto; la cantidad, el subtotal del material y el flete iban
// únicamente a stock_ingresos, sin vínculo con la compra. Ahora cada compra de material
// guarda su detalle y el id del ingreso de stock que generó.
// Las compras viejas se vinculan por coincidencia (ver vincularComprasConStock).
// Las columnas van sin .catch(), igual que arriba.
// ─────────────────────────────────────────────────────────────────
async function migrarDetalleCompras() {
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS cantidad REAL`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS subtotal_material REAL`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS costo_final_flete REAL`)
  await pool.query(`ALTER TABLE egresos ADD COLUMN IF NOT EXISTS id_stock_ingreso BIGINT`)
  // El backfill es un extra: si falla, no tiene que impedir que la app arranque.
  try {
    const n = await vincularComprasConStock()
    if (n) console.log(`✅ Backfill: ${n} compra(s) de material vinculadas a su ingreso de stock (cantidad y flete).`)
  } catch (e) { console.error('Backfill detalle de compras:', e.message) }
}

// El chofer de una carga es un empleado, pero la clave foránea apuntaba a users: solo se podían
// guardar cargas de choferes cuyo id coincidía con el de algún usuario. NOT VALID: no revisa las
// filas viejas, así una carga con un chofer viejo no frena el arranque.
async function migrarChoferCombustible(cliente = pool) {
  const vieja = await cliente.query(`SELECT 1 FROM pg_constraint WHERE conrelid = 'combustible'::regclass
    AND conname = 'combustible_id_chofer_fkey' AND confrelid = 'users'::regclass`)
  if (!vieja.rowCount) return
  await cliente.query(`ALTER TABLE combustible DROP CONSTRAINT combustible_id_chofer_fkey,
    ADD CONSTRAINT combustible_id_chofer_fkey FOREIGN KEY (id_chofer) REFERENCES empleados(id) NOT VALID`)
}

// Recupera el detalle de las compras de material cargadas antes de que el libro lo guardara.
// Cada una se empareja con el ingreso de stock que generó, que se registraba en la misma
// operación: mismo proveedor (y producto, si la compra lo tiene), cantidad × (costo
// unitario + flete) igual al monto y creado a los pocos minutos. Si hay más de un candidato
// se toma el más cercano en el tiempo; si no hay ninguno, la compra queda sin cantidad.
// Idempotente: solo toca compras sin cantidad e ingresos todavía no vinculados.
const VENTANA_VINCULO_MS = 10 * 60 * 1000
async function vincularComprasConStock() {
  const sueltas = (await query(`
    SELECT id, id_producto, id_proveedor, monto, created_at
    FROM egresos WHERE categoria = 'material' AND cantidad IS NULL AND id_stock_ingreso IS NULL
    ORDER BY id
  `)).rows
  if (!sueltas.length) return 0
  const usados = new Set((await query(`SELECT id_stock_ingreso FROM egresos WHERE id_stock_ingreso IS NOT NULL`)).rows.map(r => String(r.id_stock_ingreso)))
  const ingresos = (await query(`
    SELECT id, id_producto, id_proveedor, cantidad, costo_unitario, costo_flete, created_at FROM stock_ingresos ORDER BY id
  `)).rows.filter(i => !usados.has(String(i.id)))
  const instante = (t) => t ? Date.parse(String(t).replace(' ', 'T')) : NaN
  const redondear = (n) => Math.round(n * 100) / 100
  let vinculadas = 0
  for (const e of sueltas) {
    const te = instante(e.created_at)
    if (Number.isNaN(te)) continue
    const monto = Number(e.monto)
    let mejor = null, mejorDist = Infinity
    for (const i of ingresos) {
      if (i.usado) continue
      if (String(i.id_proveedor || '') !== String(e.id_proveedor || '')) continue
      if (e.id_producto && String(i.id_producto) !== String(e.id_producto)) continue
      const total = Number(i.cantidad) * (Number(i.costo_unitario) + Number(i.costo_flete))
      if (Math.abs(total - monto) > Math.max(1, monto * 0.001)) continue
      const dist = Math.abs(instante(i.created_at) - te)
      if (dist <= VENTANA_VINCULO_MS && dist < mejorDist) { mejor = i; mejorDist = dist }
    }
    if (!mejor) continue
    mejor.usado = true
    await query(`
      UPDATE egresos SET cantidad = ?, subtotal_material = ?, costo_final_flete = ?, id_stock_ingreso = ?,
                         id_producto = COALESCE(id_producto, ?)
      WHERE id = ?
    `, [mejor.cantidad, redondear(Number(mejor.cantidad) * Number(mejor.costo_unitario)),
        redondear(Number(mejor.cantidad) * Number(mejor.costo_flete)), mejor.id, mejor.id_producto, e.id])
    vinculadas++
  }
  return vinculadas
}

// ─────────────────────────────────────────────────────────────────
// MIGRACIÓN: fechas/horas en hora de Argentina (antes se guardaban en UTC y se mostraban
// tal cual, 3 h adelantadas; lo de la noche caía en el día siguiente).
// ─────────────────────────────────────────────────────────────────
// Columnas que escribe el sistema con la hora actual. Las que tienen default lo pasan a
// ahora_local(); el resto se escriben desde los modelos (ya con ahora_local()).
// rastreo_chofer.fecha_registro NO está: se guarda con 'Z' y se lee como instante UTC.
const COLUMNAS_CON_DEFAULT_HORA = [
  ...['users', 'clientes', 'movimientos_cuenta', 'productos', 'flota_vehiculos', 'op_encabezado',
    'contenedores', 'maquinaria', 'mantenimiento_maquinaria', 'transacciones', 'circuitos',
    'circuito_paradas', 'proveedores', 'compras_encabezado', 'cc_proveedores', 'mantenimiento_vehiculo',
    'combustible', 'empleados', 'documentos', 'control_horario', 'pagos_empleado', 'config_mantenimiento',
    'gastos_vehiculo', 'auditoria', 'config_notificaciones', 'asignaciones_recurso', 'stock_ingresos',
    'config_contenedores', 'config_maquinaria', 'facturas', 'categorias_egreso', 'egresos', 'cheques',
    'zonas'].map(t => [t, 'created_at']),
  ['movimiento_contenedor', 'fecha_movimiento'],
  ['movimiento_maquinaria', 'fecha_movimiento'],
  ['transacciones', 'fecha'],
  ['estado_vehiculo_hist', 'fecha'],
  ['historial_kilometraje', 'fecha'],
]
const COLUMNAS_HORA_SIN_DEFAULT = [
  ['op_encabezado', 'asignacion_fecha'],
  ['op_encabezado', 'retiro_iniciado_en'],
  ['op_encabezado', 'facturado_en'],
  ['op_detalle_contenedor', 'geo_actualizado_en'],
  ['config_facturacion', 'updated_at'],
]

async function migrarHorasALocal() {
  // Defaults: idempotente, corre en cada arranque (cubre bases creadas antes del cambio).
  for (const [tabla, col] of COLUMNAS_CON_DEFAULT_HORA) {
    await pool.query(`ALTER TABLE ${tabla} ALTER COLUMN ${col} SET DEFAULT ahora_local()`)
      .catch(e => console.error(`Default hora local ${tabla}.${col}:`, e.message))
  }

  // Datos históricos: se pasan de UTC a hora Argentina UNA sola vez (el registro en
  // migraciones_aplicadas lo garantiza, aunque arranquen dos instancias a la vez). Solo se
  // convierten los valores con el formato que escribe el sistema ('YYYY-MM-DD HH:MM:SS'):
  // los cargados a mano con datetime-local ('YYYY-MM-DDTHH:MM') ya estaban en hora local, y
  // los que son solo fecha no tienen hora que corregir. Antes de convertir se copia cada
  // valor original a bkp_hora_utc.
  await pool.query(`CREATE TABLE IF NOT EXISTS migraciones_aplicadas (nombre TEXT PRIMARY KEY, aplicada_en TEXT DEFAULT ahora_local())`)
  await pool.query(`CREATE TABLE IF NOT EXISTS bkp_hora_utc (tabla TEXT, columna TEXT, fila_id BIGINT, valor_utc TEXT)`)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // '_v2': una primera corrida (2026-10-01 22:40) quedó registrada sin convertir nada.
    const r = await client.query(`INSERT INTO migraciones_aplicadas (nombre) VALUES ('horas_utc_a_local_v2') ON CONFLICT DO NOTHING RETURNING nombre`)
    if (!r.rowCount) { await client.query('ROLLBACK'); return }
    const total = {}
    for (const [tabla, col] of [...COLUMNAS_CON_DEFAULT_HORA, ...COLUMNAS_HORA_SIN_DEFAULT]) {
      const existe = (await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, [tabla, col])).rowCount
      if (!existe) continue
      const filtro = `${col} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$'`
      await client.query(`INSERT INTO bkp_hora_utc (tabla, columna, fila_id, valor_utc) SELECT $1, $2, id, ${col} FROM ${tabla} WHERE ${filtro}`, [tabla, col])
      const u = await client.query(`
        UPDATE ${tabla}
        SET ${col} = to_char((${col}::timestamp AT TIME ZONE 'UTC') AT TIME ZONE '${ZONA_HORARIA}', 'YYYY-MM-DD HH24:MI:SS')
        WHERE ${filtro}`)
      if (u.rowCount) total[`${tabla}.${col}`] = u.rowCount
    }
    await client.query('COMMIT')
    console.log('🕒 Horas históricas pasadas de UTC a hora Argentina:', total)
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    console.error('Migración de horas a hora local falló (se reintenta en el próximo arranque):', e.message)
  } finally {
    client.release()
  }
}

// Borra el rastreo GPS de los choferes con más de N días (default 7).
// Conserva la última semana y evita que la tabla crezca indefinidamente.
// LEFT(fecha_registro, 10) toma 'YYYY-MM-DD' (funciona con ambos formatos guardados).
async function limpiarRastreoViejo(dias = 7) {
  try {
    const r = await pool.query(
      `DELETE FROM rastreo_chofer WHERE LEFT(fecha_registro, 10)::date < CURRENT_DATE - $1::int`,
      [dias]
    )
    if (r.rowCount > 0) console.log(`🧹 Rastreo GPS: ${r.rowCount} registro(s) de más de ${dias} días eliminados`)
    return r.rowCount
  } catch (e) {
    console.error('Error al limpiar el rastreo GPS:', e.message)
    return 0
  }
}

module.exports = { pool, query, transaction, initDB, limpiarRastreoViejo, migrarHorasALocal, migrarGruposAlquiler, migrarAsignacionPrecio, migrarDetalleCompras, migrarChoferCombustible, vincularComprasConStock, migrarImportesADoble, instalarSaldoCalculado, migrarImputacionesPago, migrarDescuentos, migrarVezza }
