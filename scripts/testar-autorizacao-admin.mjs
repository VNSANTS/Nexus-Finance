import assert from 'node:assert/strict'
import { perfilEhAdminAtivo } from '../supabase/functions/admin-users/authorization.js'

assert.equal(perfilEhAdminAtivo({ role: 'admin', status: 'ativo' }), true)
assert.equal(perfilEhAdminAtivo({ role: 'admin', status: 'bloqueado' }), false)
assert.equal(perfilEhAdminAtivo({ role: 'usuario', status: 'ativo' }), false)
assert.equal(perfilEhAdminAtivo(null), false)

console.log('Autorização admin: ativo permitido; bloqueado, usuário comum e perfil ausente negados.')
