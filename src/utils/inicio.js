'use strict'
// Inicio del sistema según el rol: adonde va cada usuario al ingresar o al tocar "Ir al sistema".
// La raíz del sitio (/) es la landing pública; el inicio del sistema es /inicio.
const INICIO_POR_ROL = {
  dueno:          '/dashboard',
  admin_ventas:   '/ventas',
  admin_contable: '/liquidaciones',
  chofer:         '/hoja-de-ruta',
}

const inicioPorRol = (rol) => INICIO_POR_ROL[rol] || '/ventas'

module.exports = { INICIO_POR_ROL, inicioPorRol }
