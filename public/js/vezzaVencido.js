// ═══════════════════════════════════════════════════════════════════
// Ventana "Pago a VEZZA vencido" (views/partials/modal_vezza_vencido.ejs). El servidor la entrega abierta; acá se le suma lo que
// hace falta para que se comporte como una ventana: toma el foco en "Pagar", Tab no sale de ella, no se desplaza la página de
// atrás y se cierra con la ✕, "Ahora no", Escape o un clic afuera. "Pagar en el portal" (que abre otra pestaña) también la cierra.
// ═══════════════════════════════════════════════════════════════════
(function () {
    const modal = document.getElementById('modal-vezza-vencido');
    if (!modal) return;
    const pagar = modal.querySelector('[data-vezza-pagar] button');
    const overflowPrevio = document.body.style.overflow;

    function cerrar() {
        modal.style.display = 'none';
        document.body.style.overflow = overflowPrevio;
    }

    function enfocables() {
        return Array.from(modal.querySelectorAll('a[href], button:not([disabled])')).filter((el) => el.offsetParent !== null);
    }

    document.body.style.overflow = 'hidden';
    (pagar || enfocables()[0] || modal).focus();

    modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target.closest('[data-vezza-cerrar]')) cerrar();
    });
    // Se cierra después del envío, así el formulario sale con normalidad hacia la pestaña nueva.
    modal.addEventListener('submit', (e) => {
        if (e.target.closest('[data-vezza-pagar]')) setTimeout(cerrar, 0);
    });
    document.addEventListener('keydown', (e) => {
        if (modal.style.display === 'none') return;
        if (e.key === 'Escape') return cerrar();
        if (e.key !== 'Tab') return;
        const lista = enfocables();
        if (!lista.length) return;
        const primero = lista[0];
        const ultimo = lista[lista.length - 1];
        if (!modal.contains(document.activeElement)) { e.preventDefault(); primero.focus(); }
        else if (e.shiftKey && document.activeElement === primero) { e.preventDefault(); ultimo.focus(); }
        else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primero.focus(); }
    });
})();
