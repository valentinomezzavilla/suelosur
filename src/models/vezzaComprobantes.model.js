'use strict'
const { query, transaction } = require('../config/db')
const Vezza = require('../services/vezza.service')
const { NUMERO_COMPROBANTE, leerComprobante, resumirComprobante, detallarComprobante } = require('../utils/vezza')

// Copia local de los comprobantes de pago que VEZZA le emite al negocio (tabla vezza_comprobantes). VEZZA es la fuente: el sistema
// le pide lo que cambió desde la última vez (con un cursor) y lo guarda por número. Repetir la copia no duplica nada, un anulado
// nunca vuelve a vigente y el contenido no cambia nunca. La lista sale de esta base, así que se ve aunque VEZZA no responda.

const CLAVE_CURSOR = 'comprobantes_cursor'
const PAGINAS_MAX = 50                         // 200 comprobantes por página: alcanza y sobra; si no, sigue en la próxima copia
const SINCRONIZAR_CADA_MS = 6 * 60 * 60_000
const ESPERA_AL_ABRIR_MS = 6_000               // al abrir el módulo se espera la copia como mucho esto; si tarda, se muestra lo guardado

let enCurso = null

/** Copia lo nuevo de VEZZA. Si ya hay una copia en curso, devuelve esa (nunca corren dos a la vez). Sin conexión configurada, no hace nada. */
function sincronizar() {
  if (!Vezza.configurado()) return Promise.resolve({ copiados: 0 })
  if (!enCurso) enCurso = copiar().finally(() => { enCurso = null })
  return enCurso
}

async function copiar() {
  let cursor = (await query(`SELECT valor FROM vezza_sincronizacion WHERE clave = ?`, [CLAVE_CURSOR])).rows[0]?.valor ?? ''
  let copiados = 0
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const r = await Vezza.pedirAVezza(`/api/sistema-comprobantes${cursor ? `?desde=${encodeURIComponent(cursor)}` : ''}`)
    const recibidos = (Array.isArray(r.comprobantes) ? r.comprobantes : []).map(leerComprobante).filter(Boolean)
    const siguiente = typeof r.siguiente === 'string' && r.siguiente !== '' ? r.siguiente : null
    const avanza = siguiente !== null && siguiente !== cursor

    // Cada página va en una transacción junto con su cursor: si algo falla, la próxima copia repite la página entera.
    await transaction(async (q) => {
      for (const c of recibidos) {
        // Si ya estaba, solo puede cambiar a anulado: el contenido (datos) queda como se copió la primera vez.
        await q(
          `INSERT INTO vezza_comprobantes (numero, emitido_en, anulado, anulado_en, motivo_anulacion, actualizado_en, datos)
           VALUES (?, ?, ?, ?, ?, ?, ?::jsonb)
           ON CONFLICT (numero) DO UPDATE SET
             anulado          = vezza_comprobantes.anulado OR EXCLUDED.anulado,
             anulado_en       = COALESCE(vezza_comprobantes.anulado_en, EXCLUDED.anulado_en),
             motivo_anulacion = COALESCE(vezza_comprobantes.motivo_anulacion, EXCLUDED.motivo_anulacion),
             actualizado_en   = EXCLUDED.actualizado_en,
             copiado_en       = ahora_local()`,
          [c.numero, c.emitido_en, c.anulado, c.anulado_en, c.motivo_anulacion, c.actualizado_en, JSON.stringify(c.datos)],
        )
        copiados++
      }
      if (avanza) {
        await q(
          `INSERT INTO vezza_sincronizacion (clave, valor, actualizado_en) VALUES (?, ?, ahora_local())
           ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = ahora_local()`,
          [CLAVE_CURSOR, siguiente],
        )
      }
    })

    if (avanza) cursor = siguiente
    // Sin cursor nuevo no hay a dónde seguir: se corta, aunque VEZZA diga que hay más (evita pedir 50 veces lo mismo).
    if (r.hay_mas !== true || !avanza) break
  }
  return { copiados }
}

/** Espera `promesa` hasta `ms`; si tarda más, falla (la promesa sigue por su lado). */
function conLimite(promesa, ms) {
  let temporizador
  const limite = new Promise((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error('La copia tardó más de lo esperado')), ms)
    temporizador.unref()
  })
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador))
}

/**
 * Lo que muestra la lista: copia primero (esperando poco) y siempre responde con lo que hay guardado.
 * `desactualizado` = no se pudo traer lo nuevo de VEZZA. `copiado_en` = cuándo llegó lo último que se copió.
 */
async function listar() {
  let desactualizado = false
  if (Vezza.configurado()) {
    try {
      await conLimite(sincronizar(), ESPERA_AL_ABRIR_MS)
    } catch (e) {
      desactualizado = true
      console.warn('[vezza] no se pudieron copiar los comprobantes:', e.message)
    }
  }
  const filas = (await query(`SELECT numero, anulado, anulado_en, motivo_anulacion, datos FROM vezza_comprobantes ORDER BY numero DESC`)).rows
  const ultima = (await query(`SELECT actualizado_en FROM vezza_sincronizacion WHERE clave = ?`, [CLAVE_CURSOR])).rows[0]
  return { comprobantes: filas.map(resumirComprobante), copiado_en: ultima?.actualizado_en ?? null, desactualizado }
}

/** Un comprobante completo, o null si el número no existe (o no tiene la forma de los de VEZZA). */
async function obtener(numero) {
  if (!NUMERO_COMPROBANTE.test(String(numero))) return null
  const fila = (await query(`SELECT numero, anulado, anulado_en, motivo_anulacion, datos FROM vezza_comprobantes WHERE numero = ?`, [numero])).rows[0]
  return fila ? detallarComprobante(fila) : null
}

/** Al arrancar el servidor: una copia enseguida y después cada 6 horas. Nunca tira abajo el servidor. */
function iniciarCopiaPeriodica() {
  if (!Vezza.configurado() || process.env.NODE_ENV === 'test') return null
  const copiarYa = () => sincronizar().then(
    (r) => { if (r.copiados) console.log(`🧾 VEZZA: comprobantes copiados: ${r.copiados}`) },
    (e) => console.warn('[vezza] no se pudieron copiar los comprobantes:', e.message),
  )
  copiarYa()
  return setInterval(copiarYa, SINCRONIZAR_CADA_MS).unref()
}

module.exports = { sincronizar, listar, obtener, iniciarCopiaPeriodica }
