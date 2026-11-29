import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'

const origem = 'https://localhost'
const userId = '11111111-1111-4111-8111-111111111111'
const env = new Map([
  ['SUPABASE_URL', 'https://supabase.invalid'],
  ['SUPABASE_ANON_KEY', 'publica-local'],
  ['SUPABASE_SERVICE_ROLE_KEY', 'service-role-local'],
  ['GEMINI_API_KEY', 'gemini-local'],
])

const funcoes = new Map()
const loader = registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === 'jsr:@supabase/supabase-js@2' ? '@supabase/supabase-js' : specifier, context)
  },
})
after(() => {
  loader.deregister()
  delete globalThis.Deno
})
for (const nome of ['mercado-cotacoes', 'mercado-ia', 'nexus-ai']) {
  globalThis.Deno = { env, serve: (handler) => funcoes.set(nome, handler) }
  await import(`../supabase/functions/${nome}/index.ts`)
}

const casos = [
  { nome: 'convidado sem sessão', bearer: null, status: 401, chamadas: [] },
  { nome: 'credencial malformada', bearer: 'Basic token', status: 401, chamadas: [] },
  { nome: 'sessão inválida', authStatus: 401, status: 401, chamadas: ['auth'] },
  { nome: 'sessão anônima', anonimo: true, status: 403, chamadas: ['auth'] },
  { nome: 'perfil ausente', perfilAusente: true, status: 403, chamadas: ['auth', 'perfil'] },
  { nome: 'administrador bloqueado', role: 'admin', perfilStatus: 'bloqueado', status: 403, chamadas: ['auth', 'perfil'] },
  { nome: 'perfil indisponível', perfilErro: true, status: 503, chamadas: ['auth', 'perfil'] },
  { nome: 'configuração ausente', configAusente: true, status: 503, chamadas: ['auth', 'perfil', 'config'] },
  { nome: 'configuração inválida', manutencao: null, status: 503, chamadas: ['auth', 'perfil', 'config'] },
  { nome: 'conta comum em manutenção', manutencao: true, status: 503, chamadas: ['auth', 'perfil', 'config'] },
  { nome: 'conta comum fora da manutenção', status: 429, chamadas: ['auth', 'perfil', 'config', 'limite'] },
  { nome: 'administrador ativo em manutenção', manutencao: true, role: 'admin', status: 429, chamadas: ['auth', 'perfil', 'config', 'limite'] },
]

for (const [nome, handler] of funcoes) {
  test(nome, async (t) => {
    for (const caso of casos) {
      await t.test(caso.nome, async (sub) => {
        const chamadas = []
        sub.mock.method(globalThis, 'fetch', async (input, init) => {
          const url = new URL(input)
          const headers = new Headers(init?.headers)
          if (url.origin !== 'https://supabase.invalid') {
            chamadas.push(url.origin)
            throw Error('Provedor inesperado')
          }

          if (url.pathname === '/rest/v1/rpc/consume_edge_function_rate_limit') {
            chamadas.push('limite')
            assert.equal(headers.get('authorization'), 'Bearer service-role-local')
            assert.deepEqual(JSON.parse(init.body), { p_user_id: userId, p_function_name: nome })
            return Response.json(false)
          }

          assert.equal(headers.get('authorization'), 'Bearer token-local')
          if (url.pathname === '/auth/v1/user') {
            chamadas.push('auth')
            return caso.authStatus
              ? Response.json({ code: 'bad_jwt', message: 'Sessão inválida.' }, { status: caso.authStatus })
              : Response.json({ id: userId, is_anonymous: caso.anonimo ?? false })
          }
          if (url.pathname === '/rest/v1/profiles') {
            chamadas.push('perfil')
            assert.equal(url.searchParams.get('id'), 'eq.' + userId)
            if (caso.perfilErro) return Response.json({ message: 'Indisponível.' }, { status: 400 })
            return Response.json(caso.perfilAusente ? [] : [{ role: caso.role ?? 'usuario', status: caso.perfilStatus ?? 'ativo' }])
          }
          if (url.pathname === '/rest/v1/app_config') {
            chamadas.push('config')
            assert.equal(url.searchParams.get('id'), 'eq.true')
            if (caso.configAusente) return Response.json({ message: 'Configuração ausente.' }, { status: 406 })
            return Response.json({ modo_manutencao: caso.manutencao === undefined ? false : caso.manutencao })
          }

          chamadas.push(url.pathname)
          throw Error('Endpoint inesperado')
        })

        const headers = new Headers({ Origin: origem, 'Content-Type': 'application/json' })
        if (caso.bearer !== null) headers.set('Authorization', caso.bearer ?? 'Bearer token-local')
        const response = await handler(new Request('https://edge.invalid/' + nome, {
          method: 'POST',
          headers,
          body: JSON.stringify({ mensagem: 'Olá', sessaoId: userId, tickers: ['PETR4'] }),
        }))
        assert.equal(response.status, caso.status)
        assert.equal(response.headers.get('access-control-allow-origin'), origem)
        assert.deepEqual(chamadas, caso.chamadas)
      })
    }
  })
}
