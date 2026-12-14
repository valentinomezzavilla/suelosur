# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Clientes de Suelosur que buscan proveedor para una obra: constructoras y empresas, contratistas, y particulares que necesitan áridos, un contenedor o una máquina. Llegan desde el celular o la PC, con una necesidad concreta (material, cantidad, fecha, dirección de obra) y quieren un precio y una respuesta rápida. El contacto principal es WhatsApp.

Fuera de alcance de este trabajo: el panel interno del sistema (login y módulos de gestión), usado por dueño, administradores y choferes.

## Product Purpose
Suelosur S.A.S. vende áridos (retiro en cantera o entrega con viaje), alquila contenedores y minicargadoras (Bobcat) y hace movimiento de suelo. La landing pública (`/`) presenta la empresa y sus servicios y convierte la visita en un pedido de presupuesto. Éxito: que el visitante escriba por WhatsApp o llame.

## Positioning
Flota y equipos propios, entrega coordinada en obra, remito firmado en cada entrega, cuenta corriente para empresas y clientes frecuentes. Un solo proveedor para materiales, equipos y logística.

## Operating Context
Los datos de contacto salen de variables de entorno `EMPRESA_*` (WhatsApp, teléfono, email, dirección, zona, horario) en `src/config/empresa.js`; los que no estén cargados no se muestran. La página es EJS renderizada por Express con estilos SCSS compilados a `public/css/main.css` (`npm run build`). Desde la landing hay un acceso al sistema interno (`/auth/login`, o `/inicio` si ya hay sesión).

## Capabilities and Constraints
- Stack existente: Express + EJS + SCSS (Bootstrap en el panel, no necesario en la landing). Se conserva.
- Solo cambia la landing: `views/pages/landing.ejs`, `views/layouts/landing.ejs`, `src/scss/pages/_landing.scss`. El panel y sus estilos no se tocan.
- Idioma: español rioplatense (voseo). Contenido de servicios y materiales ya existente en la landing.
- Materiales listados: arena fina, arena gruesa, piedra partida, piedra bola, canto rodado, tosca.
- No hay precios publicados; no inventar precios, clientes, cifras ni testimonios.

## Brand Commitments
Nombre Suelosur S.A.S. Logo en `public/img/logo.png` y `public/img/suelosurjpg.jpg`. Dirección confirmada por el usuario: más realidad, con el material real del rubro (piedra, arena, tierra, tosca) como base de la identidad.

## Evidence on Hand
Solo los dos logos. No hay fotos reales de productos, camiones ni obras, ni testimonios, ni cifras. No fabricar nada de eso.

## Product Principles
1. El presupuesto por WhatsApp es la acción; todo lo demás la sostiene.
2. Mostrar el material y la obra reales antes que describirlos.
3. Decir solo lo que la empresa puede cumplir; sin cifras ni clientes inventados.
4. Que se lea bien en el celular, a pleno sol, desde una obra.

## Accessibility & Inclusion
Contraste suficiente para uso al aire libre, foco visible, `prefers-reduced-motion` respetado.
