'use strict'
// Anular los pagos parciales de una operación de a uno: la operación vuelve a deber solo lo que
// cubría el pago anulado, y los otros pagos siguen. Cuenta corriente y cobros de contado.
// Corre dentro de la transacción de prueba (ROLLBACK al final).
const prueba = require('./helpers/db')
const datos = require('./helpers/datos')
const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const VentasModel = require('../src/models/ventas.model')
const ClientesModel = require('../src/models/clientes.model')
const TransaccionesModel = require('../src/models/transacciones.model')
const EstadoPago = require('../src/models/estadoPago.model')
const LiquidacionesModel = require('../src/models/liquidaciones.model')
const { normalizarFiltros } = require('../src/utils/liquidaciones')

describe('anular pagos parciales de una operación, de a uno', () => {
  let admin, producto
  before(async () => {
    await prueba.abrir()
    admin = await datos.idAdministrativo()
    producto = (await prueba.q(`SELECT id FROM productos WHERE COALESCE(es_contenedor,0)=0 ORDER BY id LIMIT 1`)).rows[0].id
  })
  after(() => prueba.cerrar())

  const venta = async (cliente, neto, metodo = 'cuenta_corriente') => {
    const id = (await VentasModel.crear({
      id_cliente: cliente, id_administrativo: admin, tipo_op: 'M', modalidad: 'deposito', metodo_pago: metodo,
      fecha_emision: '2026-10-10', monto_total: neto, detalles: [{ id_producto: producto, cantidad_pedida: 1, precio_unitario: neto }],
    })).id
    if (metodo === 'cuenta_corriente') await VentasModel.sincronizarCargoCC(id)
    else await prueba.q(`UPDATE op_encabezado SET estado = 'entregado' WHERE id = ?`, [id])
    return id
  }
  const pagar = async (cliente, opId, monto, fecha) => {
    const elegidas = await ClientesModel.validarImputaciones(cliente, [{ clave: `op:${opId}`, monto }], monto)
    const id = await ClientesModel.agregarMovimiento(cliente, { tipo: 'pago', descripcion: 'Pago', monto, metodo_pago: 'transferencia', fecha })
    await ClientesModel.guardarImputaciones(id, elegidas)
    return id
  }
  const op = async (cliente, id) => (await LiquidacionesModel.liquidacion(
    normalizarFiltros({ clienteId: String(cliente), desde: '2000-01-01', hasta: '2099-12-31' }, '2026-11-13'))).clientes[0].operaciones.find(o => String(o.id) === String(id))

  it('cuenta corriente: dos pagos parciales; anular el primero deja el segundo y lo que resta sube', async () => {
    const cli = await datos.crearCliente({ cuentaCorriente: true })
    const O = await venta(cli, 100000)
    const p1 = await pagar(cli, O, 30000, '2026-11-01 10:00:00')
    const p2 = await pagar(cli, O, 20000, '2026-11-05 10:00:00')
    assert.equal((await op(cli, O)).resta, 50000)

    const l = await EstadoPago.pagosDeOperacion(O)
    assert.deepEqual(l.pagos.map(p => [p.tipo, p.id, p.aplicado]), [['cuenta', p1, 30000], ['cuenta', p2, 20000]])

    await ClientesModel.anularPagoAuditado(p1, cli, { usuario: null, motivo: 'error de carga' })
    const o = await op(cli, O)
    assert.equal(o.estado, 'parcial')
    assert.equal(o.pagado, 20000)
    assert.equal(o.resta, 80000)
    assert.deepEqual((await EstadoPago.pagosDeOperacion(O)).pagos.map(p => p.id), [p2])

    await ClientesModel.anularPagoAuditado(p2, cli, { usuario: null, motivo: 'error de carga' })
    assert.equal((await op(cli, O)).estado, 'pendiente')
    assert.equal((await EstadoPago.pagosDeOperacion(O)).pagos.length, 0)
  })

  it('un pago que cubre dos operaciones aparece en ambas con lo que puso en cada una', async () => {
    const cli = await datos.crearCliente({ cuentaCorriente: true })
    const A = await venta(cli, 40000), B = await venta(cli, 60000)
    const elegidas = await ClientesModel.validarImputaciones(cli, [{ clave: `op:${A}`, monto: 40000 }, { clave: `op:${B}`, monto: 10000 }], 50000)
    const p = await ClientesModel.agregarMovimiento(cli, { tipo: 'pago', descripcion: 'Pago', monto: 50000, metodo_pago: 'transferencia', fecha: '2026-11-01 10:00:00' })
    await ClientesModel.guardarImputaciones(p, elegidas)
    const [pa] = (await EstadoPago.pagosDeOperacion(A)).pagos, [pb] = (await EstadoPago.pagosDeOperacion(B)).pagos
    assert.deepEqual([pa.aplicado, pa.monto, pb.aplicado, pb.monto], [40000, 50000, 10000, 50000])
  })

  it('contado: dos cobros parciales; anular uno borra solo ese cobro, la operación sigue y debe esa parte', async () => {
    const cli = await datos.crearCliente({ cuentaCorriente: true })
    const O = await venta(cli, 100000, 'efectivo')
    const cobro = (monto) => TransaccionesModel.crear({ tipo: 'Venta Cantera', id_op_encabezado: O, cliente_id: cli, monto, metodo_pago: 'efectivo' })
    const t1 = await cobro(60000), t2 = await cobro(40000)
    assert.equal((await op(cli, O)).estado, 'pagada')
    assert.deepEqual((await EstadoPago.pagosDeOperacion(O)).pagos.map(p => [p.tipo, p.id, p.aplicado]), [['contado', t1, 60000], ['contado', t2, 40000]])

    await assert.rejects(() => EstadoPago.anularCobro(t1, { motivo: '' }), /motivo/)
    await EstadoPago.anularCobro(t1, { motivo: 'no llegó la plata' })
    const o = await op(cli, O)
    assert.equal(o.estado, 'parcial')
    assert.equal(o.pagado, 40000)
    assert.equal(o.resta, 60000)
    assert.equal((await prueba.q(`SELECT estado FROM op_encabezado WHERE id = ?`, [O])).rows[0].estado, 'entregado')
  })

  it('un cobro con cheque o de cuenta corriente no se anula por acá', async () => {
    const cli = await datos.crearCliente({ cuentaCorriente: true })
    const O = await venta(cli, 10000, 'efectivo')
    const tc = await TransaccionesModel.crear({ tipo: 'Venta Cantera', id_op_encabezado: O, cliente_id: cli, monto: 10000, metodo_pago: 'cheque' })
    await assert.rejects(() => EstadoPago.anularCobro(tc, { motivo: 'prueba' }), /Cheques/)
    await prueba.q(`UPDATE transacciones SET metodo_pago = 'cuenta_corriente' WHERE id = ?`, [tc])
    await assert.rejects(() => EstadoPago.anularCobro(tc, { motivo: 'prueba' }), /cuenta corriente/)
  })
})
