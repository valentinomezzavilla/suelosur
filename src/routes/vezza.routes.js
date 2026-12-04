'use strict'
const express = require('express')
const router  = express.Router()
const auth    = require('../middlewares/auth')
const roles   = require('../middlewares/roles')
const ctrl    = require('../controllers/vezza.controller')

// Solo el dueño: ve la cuenta del negocio con VEZZA y entra a su portal para pagar.
const acceso = roles('dueno')

router.get('/',                      auth, acceso, ctrl.index)
router.post('/acceder',              auth, acceso, ctrl.acceder)
router.get('/comprobantes/:numero',  auth, acceso, ctrl.comprobante)

module.exports = router
