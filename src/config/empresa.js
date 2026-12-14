'use strict'
// Datos de contacto de la empresa para la landing pública (/).
// Se cargan por variables de entorno; los que no estén cargados no se muestran.
const limpio = (v) => String(v || '').trim()

function datosEmpresa() {
  const whatsapp = limpio(process.env.EMPRESA_WHATSAPP).replace(/[^\d]/g, '') // solo dígitos, con código de país (ej. 5493510000000)
  const mensaje = 'Hola Suelosur, quiero pedir un presupuesto.'
  return {
    nombre:    'Suelosur S.A.S.',
    whatsapp:  whatsapp || null,
    whatsappUrl: whatsapp ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(mensaje)}` : null,
    telefono:  limpio(process.env.EMPRESA_TELEFONO) || null,
    email:     limpio(process.env.EMPRESA_EMAIL) || null,
    direccion: limpio(process.env.EMPRESA_DIRECCION) || null,
    zona:      limpio(process.env.EMPRESA_ZONA) || null,
    horario:   limpio(process.env.EMPRESA_HORARIO) || null,
  }
}

module.exports = { datosEmpresa }
