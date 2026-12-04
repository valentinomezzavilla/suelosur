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
- **Código:** `src/services/vezza.service.js` (cuenta y acceso), `src/models/vezzaComprobantes.model.js` (copia local), `src/utils/vezza.js` (reglas puras, incluida la de la alerta), `views/partials/alerta-vezza.ejs`, `src/controllers/vezza.controller.js`, `views/pages/vezza/`.
- **Tests:** `tests/vezza-*.test.js`. `vezza-comprobantes` usa una base real (en una transacción con rollback): correrlo siempre con `DATABASE_URL` de una base de prueba.

## Sprints futuros

| Sprint | Módulo |
|--------|--------|
| 3 | Circuitos logísticos |
| 4 | Cobranzas y CC clientes |
| 5 | Compras y proveedores |
| 6 | Flota + facturación ARCA |
| 7 | Dashboard KPIs + deploy Railway |
