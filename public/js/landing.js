'use strict';
// Landing pública (/): curvas de nivel del hero, calculadora de volumen, cota de profundidad y estado del header.
// Todo es mejora progresiva: sin JS la página se lee igual y el botón de presupuesto abre el contacto de siempre.
(function () {
  const $ = (id) => document.getElementById(id)
  const reducirMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // ── Calculadora de volumen (cajetín) ───────────────────────────
  const form = $('presupuesto')
  if (form) {
    const material = $('cx-material'), largo = $('cx-largo'), ancho = $('cx-ancho'), espesor = $('cx-espesor')
    const salida = $('cx-volumen'), boton = $('cx-pedir')
    const wa = form.dataset.wa, email = form.dataset.email
    const baseHref = boton.getAttribute('href')
    const numero = (v) => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) && n > 0 ? n : 0 }
    const fmt = (n) => n.toLocaleString('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 2 })

    const actualizar = () => {
      const l = numero(largo.value), a = numero(ancho.value), e = numero(espesor.value)
      const vol = l * a * e / 100 // largo × ancho (m) × espesor (cm → m)
      salida.textContent = vol ? fmt(vol) + ' m³' : '— m³'
      const mensaje = vol
        ? 'Hola Suelosur, quiero pedir un presupuesto de ' + material.value.toLowerCase() + ': ' + fmt(vol) + ' m³ (' + fmt(l) + ' m × ' + fmt(a) + ' m × ' + fmt(e) + ' cm). ¿Me pasan precio y fecha de entrega?'
        : 'Hola Suelosur, quiero pedir un presupuesto.'
      if (wa) boton.href = 'https://wa.me/' + wa + '?text=' + encodeURIComponent(mensaje)
      else if (email) boton.href = 'mailto:' + email + '?subject=' + encodeURIComponent('Pedido de presupuesto') + '&body=' + encodeURIComponent(mensaje)
      else boton.setAttribute('href', baseHref)
    }
    form.addEventListener('input', actualizar)
    form.addEventListener('submit', (ev) => ev.preventDefault())
    actualizar()

    // Los renglones del corte eligen el material en el cajetín
    document.querySelectorAll('[data-material]').forEach((el) => {
      el.addEventListener('click', () => {
        material.value = el.dataset.material
        actualizar()
        setTimeout(() => material.focus({ preventScroll: true }), 400)
      })
    })
  }

  // ── Header: pasa a papel al salir del hero ─────────────────────
  const header = document.querySelector('.landing-header')
  const flotante = document.querySelector('.landing-wa-float')
  // ── Cota de profundidad en el margen del plano ─────────────────
  const marca = $('landing-cota-rail')
  const PROFUNDIDAD_TOTAL = 8.4 // metros de dibujo a lo largo de toda la página
  const alScroll = () => {
    const max = document.documentElement.scrollHeight - window.innerHeight
    const p = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0
    if (header) header.classList.toggle('is-scrolled', window.scrollY > 40)
    if (flotante) flotante.classList.toggle('is-on', window.scrollY > window.innerHeight * 0.7)
    if (marca) {
      marca.style.transform = 'translateY(' + (p * (window.innerHeight - marca.offsetHeight)).toFixed(1) + 'px)'
      const d = p * PROFUNDIDAD_TOTAL
      marca.firstElementChild.textContent = (d < 0.005 ? '' : '−') + d.toFixed(2).replace('.', ',') + ' m'
    }
  }
  let pendiente = false
  window.addEventListener('scroll', () => {
    if (pendiente) return
    pendiente = true
    requestAnimationFrame(() => { pendiente = false; alScroll() })
  }, { passive: true })
  window.addEventListener('resize', alScroll)
  alScroll()

  // ── Curvas de nivel (planta del hero) ──────────────────────────
  const canvas = $('landing-contours')
  const lectura = $('landing-cota-readout')
  if (!canvas || !canvas.getContext) return
  const hero = canvas.parentElement
  const ctx = canvas.getContext('2d')
  const CELDA = 14        // px por celda de la grilla
  const NIVELES = 18      // curvas entre el punto más bajo y el más alto
  const INDICE = 4        // cada 4ª curva es "maestra" (más marcada)
  let ancho = 0, alto = 0, cols = 0, filas = 0, valores = new Float32Array(0)
  const p = { x: 0, y: 0, dentro: false, fuerza: 0, tactil: false }
  let t = 0, visible = true, ultimo = 0, ocultar = 0

  const medir = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    ancho = hero.clientWidth; alto = hero.clientHeight
    canvas.width = Math.round(ancho * dpr); canvas.height = Math.round(alto * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    cols = Math.ceil(ancho / CELDA) + 1; filas = Math.ceil(alto / CELDA) + 1
    valores = new Float32Array((cols + 1) * (filas + 1))
    dibujar()
  }

  // Terreno: suma de ondas deformadas entre sí + una loma bajo el puntero
  const altura = (x, y) => {
    let h = 0.5
    h += 0.22 * Math.sin(x * 0.0046 + Math.sin(y * 0.0061 + t * 0.35) * 1.7 + t * 0.22)
    h += 0.19 * Math.sin(y * 0.0058 + Math.sin(x * 0.0049 - t * 0.28) * 1.4 + 2.1)
    h += 0.11 * Math.sin((x + y) * 0.0097 + t * 0.2 + 0.7)
    if (p.fuerza > 0.001) {
      const dx = x - p.x, dy = y - p.y
      h += p.fuerza * 0.34 * Math.exp(-(dx * dx + dy * dy) / (2 * 150 * 150))
    }
    return h
  }

  const dibujar = () => {
    if (!ancho) return
    for (let j = 0; j <= filas; j++) for (let i = 0; i <= cols; i++) valores[j * (cols + 1) + i] = altura(i * CELDA, j * CELDA)
    ctx.clearRect(0, 0, ancho, alto)
    ctx.lineCap = 'round'
    for (let n = 0; n < NIVELES; n++) {
      const L = 0.2 + (n / (NIVELES - 1)) * 0.74
      const maestra = n % INDICE === 0
      ctx.beginPath()
      ctx.lineWidth = maestra ? 1.7 : 1
      ctx.strokeStyle = maestra ? 'rgba(12,35,64,.5)' : 'rgba(12,35,64,.24)'
      for (let j = 0; j < filas; j++) {
        for (let i = 0; i < cols; i++) {
          const a = valores[j * (cols + 1) + i], b = valores[j * (cols + 1) + i + 1]
          const d = valores[(j + 1) * (cols + 1) + i + 1], c = valores[(j + 1) * (cols + 1) + i]
          const caso = (a >= L ? 8 : 0) | (b >= L ? 4 : 0) | (d >= L ? 2 : 0) | (c >= L ? 1 : 0)
          if (caso === 0 || caso === 15) continue
          const x = i * CELDA, y = j * CELDA
          // puntos sobre los bordes: arriba, derecha, abajo, izquierda
          const T = [x + (L - a) / (b - a) * CELDA, y]
          const R = [x + CELDA, y + (L - b) / (d - b) * CELDA]
          const B = [x + (L - c) / (d - c) * CELDA, y + CELDA]
          const Lf = [x, y + (L - a) / (c - a) * CELDA]
          let seg
          switch (caso) {
            case 1: case 14: seg = [[Lf, B]]; break
            case 2: case 13: seg = [[B, R]]; break
            case 3: case 12: seg = [[Lf, R]]; break
            case 4: case 11: seg = [[T, R]]; break
            case 5: seg = [[T, Lf], [B, R]]; break
            case 6: case 9: seg = [[T, B]]; break
            case 7: case 8: seg = [[T, Lf]]; break
            case 10: seg = [[T, R], [Lf, B]]; break
          }
          for (const s of seg) { ctx.moveTo(s[0][0], s[0][1]); ctx.lineTo(s[1][0], s[1][1]) }
        }
      }
      ctx.stroke()
    }
    if (lectura && p.dentro) {
      const h = altura(p.x, p.y)
      const cota = (h - 0.5) * 24 // metros respecto del nivel de calle del dibujo
      lectura.firstElementChild.textContent = (cota >= 0 ? '+' : '−') + Math.abs(cota).toFixed(2).replace('.', ',') + ' m'
      lectura.style.transform = 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px)'
    }
  }

  const cuadro = (ahora) => {
    requestAnimationFrame(cuadro)
    if (!visible || document.hidden || ahora - ultimo < 33) return // ~30 cuadros por segundo
    const dt = Math.min(ahora - ultimo, 100); ultimo = ahora
    t += dt * 0.00035
    p.fuerza += ((p.dentro ? 1 : 0) - p.fuerza) * 0.08
    dibujar()
  }

  let redibujo = 0
  const pedirDibujo = () => {
    if (redibujo) return
    redibujo = requestAnimationFrame(() => { redibujo = 0; p.fuerza = p.dentro ? 1 : 0; dibujar() })
  }

  const mover = (ev) => {
    const r = hero.getBoundingClientRect()
    p.x = ev.clientX - r.left; p.y = ev.clientY - r.top
    p.tactil = ev.pointerType === 'touch'
    // sobre el cajetín o el header no hay cota que leer
    p.dentro = !ev.target.closest('.landing-cajetin, .landing-header')
    if (lectura) lectura.classList.toggle('is-on', p.dentro)
    clearTimeout(ocultar)
    if (reducirMovimiento) pedirDibujo()
  }
  const salir = () => {
    p.dentro = false
    if (lectura) lectura.classList.remove('is-on')
    if (reducirMovimiento) pedirDibujo()
  }
  hero.addEventListener('pointermove', mover)
  hero.addEventListener('pointerdown', (ev) => { mover(ev); if (ev.pointerType === 'touch') ocultar = setTimeout(salir, 1800) })
  hero.addEventListener('pointerleave', salir)

  if ('ResizeObserver' in window) new ResizeObserver(medir).observe(hero)
  else window.addEventListener('resize', medir)
  if ('IntersectionObserver' in window) new IntersectionObserver((es) => { visible = es[0].isIntersecting }).observe(hero)
  medir()
  if (!reducirMovimiento) requestAnimationFrame(cuadro)
})()
