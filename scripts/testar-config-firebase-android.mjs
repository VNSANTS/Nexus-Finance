import assert from 'node:assert/strict'
import { validarConfigFirebaseAndroid } from './firebase-config.mjs'

const configValida = JSON.stringify({
  project_info: { project_id: 'nexus-finance-45c9e' },
  client: [{ client_info: { android_client_info: { package_name: 'com.nexusfinance.app' } } }],
})

assert.equal(validarConfigFirebaseAndroid(configValida), configValida)
assert.throws(() => validarConfigFirebaseAndroid(JSON.stringify({ project_info: { project_id: 'outro-projeto' }, client: [] })))
assert.throws(() => validarConfigFirebaseAndroid(JSON.stringify({ project_info: { project_id: 'nexus-finance-45c9e' }, client: [] })))
assert.throws(() => validarConfigFirebaseAndroid('{json inválido'))

console.log('Configuração Firebase: projeto e pacote certos aceitos; projeto/pacote divergentes e JSON inválido rejeitados.')
