# Suelosur S.A.S. — Sistema de Gestión Integral

## Instalación

```bash
npm install
npm run dev    # desarrollo con nodemon
npm start      # producción
```

La base de datos SQLite se crea automáticamente en `data/suelosur.db` al primer inicio.

## Credenciales de prueba (contraseña: suelosur123)

| Usuario          | Rol             |
|-----------------|-----------------|
| valentino        | Dueño (todos los módulos) |
| admin_ventas     | Admin Ventas    |
| admin_contable   | Admin Contable  |
| chofer1          | Chofer          |

## Landing pública e inicio del sistema

- `/` — Landing pública de la empresa (servicios, materiales, contacto). Se ve con o sin sesión.
- `/inicio` — Inicio del sistema: lleva a cada usuario a su pantalla según el rol (dueño → `/dashboard`, admin ventas → `/ventas`, admin contable → `/liquidaciones`, chofer → `/hoja-de-ruta`). Sin sesión, al login.
- Contacto de la landing por variables de entorno (las vacías no se muestran): `EMPRESA_WHATSAPP` (con código de país, ej. `5493510000000`), `EMPRESA_TELEFONO`, `EMPRESA_EMAIL`, `EMPRESA_DIRECCION`, `EMPRESA_ZONA`, `EMPRESA_HORARIO`.
- Código: `views/pages/landing.ejs`, `views/layouts/landing.ejs`, `src/scss/pages/_landing.scss`, `src/config/empresa.js`, `src/utils/inicio.js`.

## Despliegue

Está deployado en **Coolify** (no en Render ni en otro PaaS), en `suelosur.vezza.shop`.

- Build: `npm install && npm run build` (compila el SCSS a `public/css/main.css`).
- Start: `node server.js`.
- Coolify termina el HTTPS con su proxy; la app confía en él (`trust proxy`).
- Variables de entorno (se cargan en Coolify, pestaña Environment Variables):

| Variable | Obligatoria | Qué es |
|---|---|---|
| `NODE_ENV` | sí | `production` |
| `SESSION_SECRET` | sí | cadena larga aleatoria |
| `DATABASE_URL` | sí | conexión a Postgres |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET` | para fotos de remitos | Supabase Storage (bucket `remitos`) |
| `VEZZA_URL`, `VEZZA_TOKEN` | no | conexión con VEZZA (ver más abajo) |
| `EMPRESA_*` | no | contacto de la landing (ver arriba) |

## Módulos disponibles (Sprint 1)

- `/ventas` — Ventas en cantera y con viaje (áridos)
- `/alquileres/contenedores` — Alquileres de contenedores
- `/alquileres/maquinaria` — Alquileres de Bobcat / maquinaria
- `/contenedores` — Catálogo físico de contenedores
- `/maquinaria` — Catálogo físico de maquinaria
- `/clientes` — Gestión de clientes
- `/productos` — Catálogo de áridos
- `/stock` — Control de stock de áridos
- `/transacciones` — Historial de transacciones
- `/vezza` — Acceder a VEZZA (solo Dueño, en Gerencia): la cuenta del negocio con VEZZA, el botón "Pagar en el portal de VEZZA" y los comprobantes de pago

## Acceder a VEZZA

VEZZA es quien hizo y mantiene el sistema. El módulo muestra la cuenta del negocio con VEZZA (suscripción, pendientes y últimos pagos) y lleva al portal de VEZZA, donde se paga con Mercado Pago, transferencia o débito. **Este sistema nunca cobra**: solo abre el portal con un enlace de un solo uso que le pide a VEZZA.

Se configura con dos variables (se piden en VEZZA: ficha del cliente → Sistemas → Conectar sistema). Sin ellas el módulo avisa que no está configurado y el resto del sistema anda igual:

| Variable      | Qué es                                      |
|---------------|---------------------------------------------|
| `VEZZA_URL`   | Dirección de VEZZA, sin barra final         |
| `VEZZA_TOKEN` | Credencial de este sistema (no se comparte) |

- **Comprobantes:** cada pago que se le hace a VEZZA tiene su comprobante (no válido como factura). Se copian a las tablas `vezza_comprobantes` y `vezza_sincronizacion` (las crea `initDB`) al arrancar, cada 6 horas y al abrir `/vezza`, así que se ven y se imprimen en A4 aunque VEZZA no responda. Un comprobante solo puede pasar a anulado; nunca vuelve a vigente ni cambia su contenido.
- **Alerta en el inicio:** al entrar, el dueño ve arriba del Dashboard un aviso cuando el pago a VEZZA vence en 3 días o menos (o ya venció), con el botón "Pagar en el portal de VEZZA" y un link a la cuenta. Cuentan los planes activos que se pagan a mano (no el débito automático activo); con varios, el más urgente. El Dashboard no depende de VEZZA: espera como mucho 2,5 segundos y, si tarda o falla, carga igual sin la alerta.
- **Pago vencido: ventana en todo el sistema:** si el pago ya venció, cada pantalla del sistema (todos los módulos) abre una ventana emergente para abonar el saldo vencido, con el mismo aviso: plan, monto, vencimiento, "Pagar en el portal de VEZZA", "Ver mi cuenta" y "Ahora no". Solo la ve el dueño (los demás roles no pueden pagar y por ellos ni se consulta a VEZZA) y solo al abrir una pantalla (GET): un formulario que vuelve con errores no queda tapado. No aparece dentro de "Acceder a VEZZA", donde ya está el botón de pagar. La alerta se pide recién cuando la pantalla se va a dibujar (las descargas, el JSON, las redirecciones y las vistas sin layout, como el remito, no esperan a VEZZA); se guarda 30 segundos (también si VEZZA falló) y se espera como mucho 2,5 s: si VEZZA tarda o falla, la pantalla abre igual, sin la ventana. "Ahora no" (o Escape, la ✕ o un clic afuera) la cierra solo en esa pantalla: vuelve en la próxima hasta que VEZZA registre el pago, lo que puede tardar un minuto en reflejarse.
- **Código:** `src/services/vezza.service.js` (cuenta, acceso y `alertaDelPanel`), `src/models/vezzaComprobantes.model.js` (copia local), `src/utils/vezza.js` (reglas puras, incluida la de la alerta), `src/middlewares/alertaVezza.js` (carga la alerta para todas las pantallas), `views/partials/alerta-vezza.ejs` (aviso del Dashboard), `views/partials/modal_vezza_vencido.ejs` y `public/js/vezzaVencido.js` (la ventana, incluida desde `views/layouts/main.ejs`), `src/controllers/vezza.controller.js`, `views/pages/vezza/`.
- **Tests:** `tests/vezza-*.test.js` (`vezza-vencido` prueba la ventana en el layout real y el middleware). `vezza-comprobantes` usa una base real (en una transacción con rollback): correrlo siempre con `DATABASE_URL` de una base de prueba.

## Sprints futuros

| Sprint | Módulo |
|--------|--------|
| 3 | Circuitos logísticos |
| 4 | Cobranzas y CC clientes |
| 5 | Compras y proveedores |
| 6 | Flota + facturación ARCA |
| 7 | Dashboard KPIs + deploy en Coolify |
