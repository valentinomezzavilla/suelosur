// ═══════════════════════════════════════════════════════════════════
// Modal "Pagos de la operación" (views/partials/modal_pagos_operacion.ejs).
// Lo abre cualquier botón .btn-pagos-op: data-id (operación), data-nombre.
// Lista los pagos de la operación y deja anular cada uno por separado:
//  · cuenta corriente → abre el modal "Anular pago" (anularPago.js), con su vista previa;
//  · cobro de contado → pide el motivo acá y lo anula con POST /estado-pago/cobros/:id/anular.
// ═══════════════════════════════════════════════════════════════════
(function () {
    'use strict';
    const modal = document.getElementById('modal-pagos-op');
    if (!modal) return;
    const $ = (id) => document.getElementById(id);
    const lista = $('pagosOpLista');
    const form = $('pagosOpForm');
    const motivo = $('pagosOpMotivo');
    const METODOS = { efectivo: 'Efectivo', transferencia: 'Transferencia', cheque: 'Cheque', echeq: 'Echeq' };
    let actual = null;

    const pesos = (n) => '$' + (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fecha = (f) => String(f || '').slice(0, 10).split('-').reverse().join('/');

    function cerrar() { modal.style.display = 'none'; actual = null; }

    function fila(p, nombre) {
        const li = document.createElement('li');
        li.className = 'd-flex justify-content-between align-items-center gap-2 py-2 border-bottom';
        const t = document.createElement('div');
        const l1 = document.createElement('div');
        l1.className = 'fw-semibold';
        l1.textContent = fecha(p.fecha) + ' · ' + (METODOS[p.metodo] || p.metodo || 'Pago') + ' · ' + pesos(p.aplicado) + ' a esta operación';
        t.appendChild(l1);
        if (p.aplicado < p.monto - 0.005) {
            const l2 = document.createElement('div');
            l2.className = 'small text-muted';
            l2.textContent = 'Es un pago de ' + pesos(p.monto) + ' que también cubre otras operaciones; al anularlo vuelven a quedar pendientes.';
            t.appendChild(l2);
        }
        li.appendChild(t);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-sm btn-outline-danger';
        b.textContent = 'Anular';
        b.addEventListener('click', () => {
            if (p.tipo === 'cuenta') {
                cerrar();
                window.anularPagoCliente.abrir({ id: p.id, codigo: '', cliente: nombre, monto: p.monto });
            } else {
                form.action = '/estado-pago/cobros/' + encodeURIComponent(p.id) + '/anular';
                $('pagosOpCobroTexto').textContent = 'Anular el cobro de ' + pesos(p.monto) + ' (' + fecha(p.fecha) + ')';
                motivo.value = '';
                form.hidden = false;
                motivo.focus();
            }
        });
        li.appendChild(b);
        return li;
    }

    async function abrir(boton) {
        actual = { id: boton.dataset.id };
        $('pagosOpNombre').textContent = boton.dataset.nombre || '';
        lista.textContent = ''; form.hidden = true;
        $('pagosOpAviso').hidden = true; $('pagosOpAyuda').hidden = true;
        $('pagosOpCargando').hidden = false;
        modal.style.display = 'flex';
        const mia = actual;
        let r;
        try {
            const resp = await fetch('/estado-pago/' + encodeURIComponent(mia.id) + '/pagos', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
            r = await resp.json();
            if (!resp.ok) throw new Error(r.error || 'Error');
        } catch (e) {
            if (actual !== mia) return;
            $('pagosOpCargando').hidden = true;
            $('pagosOpAviso').hidden = false; $('pagosOpAviso').textContent = 'No se pudieron leer los pagos. Cerrá esta ventana y volvé a intentar.';
            return;
        }
        if (actual !== mia) return;
        $('pagosOpCargando').hidden = true;
        if (r.aviso) { $('pagosOpAviso').hidden = false; $('pagosOpAviso').textContent = r.aviso; }
        else if (!r.pagos.length) { $('pagosOpAviso').hidden = false; $('pagosOpAviso').textContent = 'Esta operación no tiene pagos aplicados.'; }
        else $('pagosOpAyuda').hidden = false;
        r.pagos.forEach((p) => lista.appendChild(fila(p, boton.dataset.nombre || '')));
    }

    document.addEventListener('click', (e) => {
        const boton = e.target.closest('.btn-pagos-op');
        if (boton) { e.preventDefault(); abrir(boton); }
    });
    [$('pagosOpCerrar'), $('pagosOpCerrar2')].forEach((b) => b.addEventListener('click', cerrar));
    $('pagosOpCobroCancelar').addEventListener('click', () => { form.hidden = true; });
    modal.addEventListener('click', (e) => { if (e.target === modal) cerrar(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && actual) cerrar(); });
    form.addEventListener('submit', (e) => {
        if (!motivo.value.trim()) { e.preventDefault(); motivo.focus(); return; }
        setTimeout(() => { form.querySelector('[type=submit]').disabled = true; }, 0);
    });
})();
