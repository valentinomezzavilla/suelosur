// ═══════════════════════════════════════════════════════════════════
// Ventana "Detalle de la operación" de la cuenta corriente (#modal-detalle-op).
// Lo abre cualquier botón .btn-detalle-op: data-url (HTML de la tarjeta de la operación, la misma
// de Liquidaciones) y data-nombre. Los botones de adentro (marcar pendiente, ver pagos…) andan
// solos: sus scripts escuchan los clicks en todo el documento.
// ═══════════════════════════════════════════════════════════════════
(function () {
    'use strict';
    const modal = document.getElementById('modal-detalle-op');
    if (!modal) return;
    const cuerpo = document.getElementById('detalleOpCuerpo');
    let pedido = 0;

    function cerrar() { pedido++; modal.style.display = 'none'; }

    async function abrir(boton) {
        const mio = ++pedido;
        document.getElementById('detalleOpNombre').textContent = boton.dataset.nombre || '';
        cuerpo.innerHTML = '<p class="text-muted">Cargando…</p>';
        modal.style.display = 'flex';
        let html;
        try {
            const resp = await fetch(boton.dataset.url, { credentials: 'same-origin' });
            html = await resp.text();
        } catch (e) {
            html = '<p class="text-danger">No se pudo cargar el detalle. Cerrá esta ventana y volvé a intentar.</p>';
        }
        if (mio !== pedido) return;
        cuerpo.innerHTML = html; // HTML armado por el servidor (EJS escapa los datos)
        if (window.bootstrap) cuerpo.querySelectorAll('[data-bs-toggle="tooltip"]').forEach((el) => bootstrap.Tooltip.getOrCreateInstance(el));
    }

    document.addEventListener('click', (e) => {
        const b = e.target.closest('.btn-detalle-op');
        if (b) { e.preventDefault(); abrir(b); }
    });
    document.getElementById('detalleOpCerrar').addEventListener('click', cerrar);
    modal.addEventListener('click', (e) => { if (e.target === modal) cerrar(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal.style.display !== 'none') cerrar(); });
})();
