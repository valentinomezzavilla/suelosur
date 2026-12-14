---
name: Suelosur (landing pública)
description: Juego de planos de obra, planta naranja de agrimensor y corte con la tierra real, para pedir presupuesto por WhatsApp.
colors:
  naranja-agrimensor: "#f39a1c"
  tinta-de-plano: "#0c2340"
  azul-logo: "#3078c0"
  azul-remito: "#2a68b0"
  papel-de-plano: "#eaf0f6"
  blanco: "#ffffff"
  tinta-suave: "#3a4a63"
  naranja-claro-foco: "#fdecd0"
  naranja-claro-hover: "#fff6e6"
  verde-whatsapp: "#128c4a"
  tosca: "#d9894e"
  arena-fina: "#ead3a0"
  arena-gruesa: "#d8b977"
  piedra-partida: "#4a5d6e"
  piedra-bola: "#6c7074"
  canto-rodado: "#6e4f3a"
typography:
  display:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(2.75rem, 7vw, 5.75rem)"
    fontWeight: 800
    lineHeight: 0.92
    letterSpacing: "-0.005em"
  headline:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(2.4rem, 4.8vw, 3.9rem)"
    fontWeight: 700
    lineHeight: 0.98
    letterSpacing: "0em"
  title:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "clamp(1.75rem, 3vw, 2.25rem)"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "0.01em"
  body:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    letterSpacing: "0.06em"
  cota:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "1.375rem"
    fontWeight: 500
    lineHeight: 1.2
rounded:
  none: "0px"
spacing:
  xs: "8px"
  sm: "16px"
  md: "32px"
  section: "clamp(4.5rem, 9vw, 8rem)"
  rail: "64px"
components:
  button-ink:
    backgroundColor: "{colors.tinta-de-plano}"
    textColor: "{colors.blanco}"
    rounded: "{rounded.none}"
    padding: "0 22px"
    height: "48px"
  button-ink-hover:
    backgroundColor: "{colors.blanco}"
    textColor: "{colors.tinta-de-plano}"
  button-ink-lg:
    backgroundColor: "{colors.tinta-de-plano}"
    textColor: "{colors.blanco}"
    rounded: "{rounded.none}"
    padding: "0 28px"
    height: "56px"
  cajetin:
    backgroundColor: "{colors.blanco}"
    textColor: "{colors.tinta-de-plano}"
    rounded: "{rounded.none}"
  cajetin-title:
    backgroundColor: "{colors.tinta-de-plano}"
    textColor: "{colors.blanco}"
    padding: "13px 16px"
  field:
    backgroundColor: "{colors.blanco}"
    textColor: "{colors.tinta-de-plano}"
    typography: "{typography.cota}"
    padding: "11px 16px 12px"
  field-focus:
    backgroundColor: "{colors.naranja-claro-foco}"
  band-tosca:
    backgroundColor: "{colors.tosca}"
    textColor: "{colors.tinta-de-plano}"
  band-piedra-partida:
    backgroundColor: "{colors.piedra-partida}"
    textColor: "{colors.blanco}"
  rail:
    backgroundColor: "{colors.tinta-de-plano}"
    width: "64px"
  rail-mark:
    backgroundColor: "{colors.naranja-agrimensor}"
    textColor: "{colors.tinta-de-plano}"
    height: "22px"
---

# Design System: Suelosur (landing pública)

Alcance: solo la landing pública `/`, todo colgado de `.landing-body`. El panel `/admin` conserva sus propios estilos Bootstrap/Inter y no forma parte de este sistema.

## Overview

**Creative North Star: "Plano y corte de obra"**

La página es el juego de planos de una obra. Arriba la planta: un campo naranja de cinta de agrimensor con curvas de nivel vivas dibujadas en línea tinta, que leen la cota bajo el cursor. Más abajo el corte: la tierra real, capa por capa, en los colores verdaderos de cada material (tosca, arenas, piedras, canto rodado) con grano y rayado de plano, hasta el lecho de roca azul tinta. Termina en la superficie naranja otra vez, con el contacto.

La densidad es alta y de dibujo técnico: bordes de 2 px en tinta, esquinas vivas, cotas en monoespaciada, titulares en condensada de señalización en mayúsculas. Todo se resuelve con color plano y línea; la profundidad la da la secuencia de capas, no las sombras. Se lee a pleno sol: tinta sobre naranja y blanco, contraste alto.

**Key Characteristics:**
- Dos tintas, un campo: naranja `#f39a1c` y azul tinta `#0c2340`, con blanco y papel cuadriculado como soporte.
- Esquinas vivas (radio 0) en todo; solo la cota del cursor y el botón flotante son excepciones de forma mínimas.
- Cotas, medidas y volúmenes siempre en JetBrains Mono con cifras tabulares.
- Margen izquierdo graduado (64 px, solo desde 1024 px) con la cota de profundidad que baja con el scroll.
- Los materiales aparecen con su color real; el resto de la paleta no los imita.

## Colors

Paleta de plano: un naranja de campo, una tinta, y los colores de tierra reservados al corte.

### Primary
- **Naranja de Cinta de Agrimensor** (#f39a1c): campo del hero y de la sección de contacto, marca de cota del margen, números de paso, hover de filas de leyenda. Es el color de la superficie; nunca texto sobre blanco.
- **Azul Tinta de Plano** (#0c2340): texto, líneas de 2 px, botones principales, margen graduado, lecho de roca, pie. Es el único color de línea y de texto.

### Secondary
- **Azul del Logo** (#3078c0): reservado al logo; definido como variable pero sin uso visible propio.
- **Azul de Remito** (#2a68b0): firma y sello del remito ilustrativo, el único azul "bolígrafo".
- **Verde WhatsApp** (#128c4a): solo el botón flotante de WhatsApp.

### Tertiary (tierras del corte)
- **Tosca** (#d9894e), **Arena Fina** (#ead3a0), **Arena Gruesa** (#d8b977), **Piedra Partida** (#4a5d6e), **Piedra Bola** (#6c7074), **Canto Rodado** (#6e4f3a): fondo de cada banda del corte. Las tres últimas llevan texto blanco; las tres primeras, tinta.

### Neutral
- **Papel de Plano** (#eaf0f6): fondo de secciones con cuadrícula de 32 px a 7% de tinta, y del corte.
- **Blanco** (#ffffff): cajetín, fichas de símbolo, secciones de texto, remito.
- **Tinta Suave** (#3a4a63): etiquetas, notas y texto secundario.
- **Naranja Claro** (#fdecd0 foco, #fff6e6 hover): estados de los campos del cajetín.

### Named Rules
**The Dos Tintas Rule.** Línea y texto van en azul tinta, superficie en naranja; ningún otro color de marca entra al sistema. Los colores de tierra viven solo en las bandas del corte.

**The Tierra Real Rule.** Cada material se pinta con su color verdadero y su grano; no se usa su color como acento decorativo fuera del corte.

## Typography

**Display Font:** Barlow Condensed (con Arial Narrow, sans-serif), 600/700/800, autoalojada
**Body Font:** Barlow (con system-ui, sans-serif), 400/500/600
**Label/Mono Font:** JetBrains Mono (500), para cotas, medidas, volumen y números de paso

**Character:** Condensada de señalización de obra contra una humanista de lectura limpia, con la mono dando la voz del plano. Todo h1-h4 va en mayúsculas.

### Hierarchy
- **Display** (800, clamp(2.75rem, 7vw, 5.75rem), 0.92): título del hero y del contacto (hasta 6rem).
- **Headline** (700, clamp(2.4rem, 4.8vw, 3.9rem), 0.98): títulos de sección; las bandas del corte usan 800 hasta 4rem.
- **Title** (700, 1.75-2.25rem, 1): nombres de servicio, motivos y pasos (1.875rem).
- **Body** (400, 1.0625rem, 1.55): texto corrido; los de apertura de sección suben a 1.1875rem, máx. 46-56ch.
- **Label** (600, 0.8125rem, 0.06em, mayúsculas): etiquetas de campo y de datos.
- **Cota** (500, 1.375rem mono; 2.25rem el volumen; 0.6875-0.875rem las marcas de profundidad): números de plano.

### Named Rules
**The Cota en Mono Rule.** Toda cifra que mida algo (metros, cm, m³, profundidad, nº de paso) va en JetBrains Mono con cifras tabulares.

## Layout

Contenedor `.landing-wrap` de 1240 px máx. con gutters de clamp(1.25rem, 4vw, 2.5rem). Desde 1024 px aparece el margen graduado fijo de 64 px y la hoja se corre a su derecha. Secciones con padding vertical clamp(4.5rem, 9vw, 8rem). El hero ocupa 100svh, pasa bajo el header sticky (76 px) y se organiza en dos columnas desde 960 px: titular a la izquierda, cajetín (320-392 px) abajo a la derecha. La leyenda de servicios pasa de 2 a 4 columnas (símbolo, nombre, texto, lista) en 900 px; las bandas del corte a 4 columnas (profundidad, nombre, texto, enlace). Ritmo en múltiplos de 8 con saltos grandes entre secciones. Breakpoints observados: 480, 600, 700, 900, 960, 1024.

## Elevation & Depth

Plano por defecto. La profundidad se transmite apilando capas de color y con bordes de 2 px, no con sombra. Excepciones: dos sombras ambientales suaves bajo las piezas que flotan sobre un campo de color (cajetín y lista de contacto) y bajo el remito y el botón flotante. Un halo de text-shadow del color del fondo despeja curvas y grano bajo el texto.

### Shadow Vocabulary
- **Cajetín / contacto** (`box-shadow: 0 28px 48px -20px rgba(12,35,64,.45)`): separa la ficha blanca del campo naranja.
- **Remito** (`box-shadow: 0 36px 60px -24px rgba(0,0,0,.7)`): papel apoyado sobre el lecho de roca.
- **WhatsApp flotante** (`box-shadow: 0 14px 24px -10px rgba(12,35,64,.6)`).
- **Halo de legibilidad** (`text-shadow: 0 0 .5em <color del fondo>` ×3): solo sobre curvas de nivel y grano.

### Named Rules
**The Capas, No Sombras Rule.** La jerarquía sale de la secuencia planta, leyenda, corte, lecho; la sombra solo despega una ficha blanca de un campo de color.

## Shapes

Esquinas vivas: radio 0 en botones, fichas, campos, símbolos, cajetín. Bordes de 2 px en azul tinta delimitan cada pieza (cajetín, leyenda, contacto, símbolos); el pie usa 2 px a 40% de blanco. Las bandas del corte tienen borde superior ondulado (máscara SVG de 480×14 px, desfasada por banda) que sugiere el estrato. El remito va rotado -2.2° con borde superior punteado y sello rotado -9°. Excepciones circulares: solo la mira de cota del cursor del hero.

## Components

### Buttons
- **Shape:** rectángulo sin radio, borde de 2 px tinta.
- **Primary (ink):** fondo tinta, texto blanco, 48 px de alto (header 44 px; grande 56 px, 1.1875rem), Barlow 700.
- **Hover / Focus:** invierte a fondo blanco y texto tinta (.15s); `:active` baja 1 px; foco con outline de 3 px y offset 3 px (blanco sobre fondos oscuros).
- **Flotante WhatsApp:** 56 px, verde `#128c4a`, borde tinta; aparece al salir del hero.

### Cajetín (calculadora de volumen)
Ficha blanca con borde de 2 px; título en barra tinta (Barlow Condensed 700, 1.5rem), campos separados por líneas de 2 px (material, largo, ancho, espesor en tres columnas), resultado en m³ en mono 2.25rem y botón de WhatsApp. Foco de campo: fondo `#fdecd0` y outline de 3 px interior; hover `#fff6e6`.

### Leyenda de servicios
Filas separadas por líneas de 2 px: símbolo SVG de plano en ficha blanca de 72/112 px, nombre condensado, descripción y lista con viñeta cuadrada de 8 px. Hover o foco interior tiñe la fila de naranja.

### Banda del corte (componente firma)
Estrato de ancho completo: fondo del color real del material, textura SVG de grano y rayado enmascarada de izquierda a derecha, borde superior ondulado, profundidad en mono, nombre en condensada 800 y enlace subrayado "Calcular m³". Hover aclara 7%.

### Navegación y margen graduado
Header sticky de 76 px, transparente sobre el hero; al scrollear toma fondo blanco y borde inferior de 2 px. Enlaces Barlow 600 con subrayado de 3 px al hover. El margen izquierdo (desde 1024 px) es una regla tinta con marcas cada 8 px y 40 px y una etiqueta naranja en mono con la cota actual.

### Remito
Hoja blanca ilustrativa, rotada, con filas dt/dd punteadas, firma en azul remito y sello "Ejemplo ilustrativo".

### Movimiento
Curvas de nivel en canvas con tinta a 24% y 50% (curvas maestras), reaccionan al cursor; scroll suave solo bajo `prefers-reduced-motion: no-preference`; transiciones de 0.15-0.2 s en color y filtro, desactivadas con `reduce`.

## Do's and Don'ts

### Do:
- **Do** dibujar con línea tinta de 2 px y esquinas vivas; separar con líneas, no con sombras ni tarjetas redondeadas.
- **Do** poner naranja `#f39a1c` como campo y tinta `#0c2340` como texto y línea; blanco para fichas.
- **Do** componer todos los números de medida en JetBrains Mono tabular.
- **Do** dar a cada material su color real y su grano dentro del corte, con texto blanco sobre piedras y canto rodado.
- **Do** mantener el botón de WhatsApp como acción principal, con 48 px de alto mínimo, y foco visible de 3 px.
- **Do** respetar `prefers-reduced-motion`.

### Don't:
- **Don't** usar fotos de camión, amarillo y negro ni tarjetas de iconos: el arreglo de la categoría está rechazado.
- **Don't** tocar el logo azul y naranja ni cambiar su color.
- **Don't** inventar precios, clientes, cifras ni fotos; el remito lleva el sello de ejemplo.
- **Don't** redondear esquinas ni agregar sombras duras de desplazamiento.
- **Don't** extender estos estilos al panel `/admin`.
- **Don't** usar los colores de tierra como acento fuera del corte.
