import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as reconciliacao from '../src/gestao-financeira/backend/reconciliacao.ts'
import {
  marcarAlteracoes, registrarExclusoes, restaurarTransacoes, semPendencias, sincronizarCopia,
} from '../src/gestao-financeira/backend/reconciliacao.ts'

const transacao = (id, valor = 10) => ({ id, valor })
function estado(...transacoes) {
  return { transacoes, membros: [], contas: [], cartoes: [], categorias: [], dividas: [], metas: [],
    orcamentos: [], investimentos: [], historicoPatrimonio: [] }
}
const copia = (estado, legado = false) => ({ estado, pendencias: semPendencias(legado) })

function carregarModulo(caminho, dependencias) {
  const fonte = readFileSync(new URL(caminho, import.meta.url), 'utf8')
  const { code } = transformSync(fonte, { loader: 'tsx', format: 'cjs' })
  const modulo = { exports: {} }
  runInNewContext(code, { module: modulo, exports: modulo.exports, require: (nome) => dependencias[nome] })
  return modulo.exports
}

function servidor(inicial) {
  let linha = inicial ? { estado: inicial, revisao: 1 } : null
  return {
    lerRemoto: async () => structuredClone(linha),
    gravar: async (estado, lida) => {
      if (linha?.revisao !== lida?.revisao) return false
      linha = { estado: structuredClone(estado), revisao: (linha?.revisao ?? 0) + 1 }
      return true
    },
  }
}

function aparelho(inicial) {
  let local = inicial
  return {
    ler: () => local,
    editar: (estado) => { local = marcarAlteracoes(local, estado) },
    sync: (banco) => sincronizarCopia({
      ...banco, lerLocal: () => local, ativo: () => true, aplicar: (novo) => { local = copia(novo) },
    }),
  }
}

test('a exclusão sobrevive ao reinício e à edição offline de uma cópia anterior', async () => {
  const a = transacao('a')
  const inicial = estado(a)
  const banco = servidor(inicial)
  const primeiro = aparelho(copia(inicial))
  const antigo = aparelho(copia(inicial))
  antigo.editar(estado(transacao('a', 12), transacao('b')))
  primeiro.editar({ ...inicial, transacoes: [], transacoesExcluidas: registrarExclusoes(inicial, [a]) })
  await aparelho(JSON.parse(JSON.stringify(primeiro.ler()))).sync(banco)
  await antigo.sync(banco)
  assert.deepEqual((await banco.lerRemoto()).estado.transacoes, [transacao('b')])
  assert.deepEqual(antigo.ler().estado.transacoesExcluidas, { a: 0 })
})

test('uma restauração explícita recupera o lançamento e uma exclusão posterior remove a nova geração', async () => {
  const backup = estado(transacao('a'))
  const anterior = { ...estado(transacao('b')), transacoesExcluidas: { a: 0 } }
  const cliente = aparelho(copia(anterior))
  const banco = servidor(anterior)
  cliente.editar({ ...backup, ...restaurarTransacoes(anterior, backup) })
  await cliente.sync(banco)
  const restaurado = cliente.ler().estado
  assert.equal(restaurado.transacoes[0].geracaoRestauracao, 1)
  assert.equal(restaurado.transacoesExcluidas.b, 0)
  cliente.editar({ ...restaurado, transacoes: [], transacoesExcluidas: registrarExclusoes(restaurado, restaurado.transacoes) })
  await cliente.sync(banco)
  assert.deepEqual((await banco.lerRemoto()).estado.transacoesExcluidas, { a: 1, b: 0 })
  assert.deepEqual(cliente.ler().estado.transacoes, [])
})

test('leitura indisponível não grava e uma reconexão reaplica a edição sobre o remoto atualizado', async () => {
  const cliente = aparelho(copia(estado(transacao('a'))))
  cliente.editar(estado(transacao('a', 20)))
  await assert.rejects(cliente.sync({
    lerRemoto: async () => { throw new Error('offline') },
    gravar: () => assert.fail('gravou sem ler'),
  }), /offline/)
  const banco = servidor(estado(transacao('a'), transacao('b')))
  await cliente.sync(banco)
  assert.deepEqual((await banco.lerRemoto()).estado.transacoes, [transacao('a', 20), transacao('b')])
})

test('um conflito conserva pendências e a leitura seguinte preserva os dois dispositivos', async () => {
  const inicial = estado(transacao('a'))
  const banco = servidor(inicial)
  const cliente = aparelho(copia(inicial))
  cliente.editar(estado(transacao('a', 17)))
  await cliente.sync({
    ...banco,
    gravar: async (novo, linha) => {
      await banco.gravar(estado(transacao('a'), transacao('b')), linha)
      return banco.gravar(novo, linha)
    },
  })
  assert.deepEqual(cliente.ler().pendencias.transacoes, ['a'])
  await cliente.sync(banco)
  assert.deepEqual((await banco.lerRemoto()).estado.transacoes, [transacao('a', 17), transacao('b')])
})

test('uma edição durante a escrita não é descartada na confirmação', async () => {
  const banco = servidor(null)
  const cliente = aparelho(copia(estado()))
  cliente.editar(estado(transacao('a')))
  await cliente.sync({
    ...banco,
    gravar: (novo, linha) => {
      cliente.editar(estado(transacao('a', 22)))
      return banco.gravar(novo, linha)
    },
  })
  await cliente.sync(banco)
  assert.deepEqual((await banco.lerRemoto()).estado.transacoes, [transacao('a', 22)])
})

test('a hidratação da cópia legada preserva lançamentos offline e exclusões já confirmadas', async () => {
  const banco = servidor({ ...estado(transacao('b')), transacoesExcluidas: { a: 0 } })
  const cliente = aparelho(copia(estado(transacao('a'), transacao('c')), true))
  await cliente.sync(banco)
  assert.deepEqual(cliente.ler().estado.transacoes.map((t) => t.id), ['b', 'c'])
  assert.deepEqual(cliente.ler().pendencias, semPendencias())
})

test('uma conta editada localmente preserva outra conta e um lançamento criados em outro dispositivo', async () => {
  const inicial = { ...estado(), contas: [{ id: 'principal', nome: 'Antigo' }] }
  const alterada = { id: 'principal', nome: 'Novo' }
  const cliente = aparelho(copia(inicial))
  cliente.editar({ ...inicial, contas: [alterada] })
  const externa = { id: 'outra', nome: 'Poupança' }
  const banco = servidor({ ...estado(transacao('externa')), contas: [...inicial.contas, externa] })
  await cliente.sync(banco)
  assert.deepEqual(cliente.ler().estado.contas, [alterada, externa])
  assert.deepEqual(cliente.ler().estado.transacoes, [transacao('externa')])
})

test('resposta pendente após saída da conta não aplica dados nem inicia gravação', async () => {
  let ativo = true
  await sincronizarCopia({
    lerRemoto: async () => { ativo = false; return { estado: estado(), revisao: '1' } },
    ativo: () => ativo,
    lerLocal: () => assert.fail('leu dados locais da nova conta'),
    aplicar: () => assert.fail('aplicou dados da conta anterior'),
    gravar: () => assert.fail('gravou depois da saída'),
  })
})

test('o contexto registra exclusões individuais e em lote e mantém a geração ao editar uma restauração', () => {
  let salvo
  const dependencias = {
    react: {
      createContext: () => ({ Provider: {} }), createElement: (_tipo, props) => props.value,
      useRef: (current) => ({ current }), useCallback: (fn) => fn, useEffect: () => {},
      useState: (inicial) => { salvo = inicial(); return [salvo, (novo) => { salvo = novo }] },
    },
    './backend/reconciliacao': reconciliacao,
    './categoriasPadrao': { CATEGORIAS_PADRAO: [] },
    './permissoes': { novoMembroPrincipal: () => ({ id: 'membro' }), permissoesAtivas: () => ({}) },
    './seguranca': { PREFERENCIAS_SEGURANCA_PADRAO: {} },
    './useLembretesFinanceiros': { useLembretesFinanceiros: () => {} },
    '@/auth/AuthContext': { useAuth: () => ({ sessao: { user: { id: 'conta' } }, perfil: { id: 'conta', status: 'ativo' } }) },
  }
  const { GestaoFinanceiraProvider } = carregarModulo('../src/gestao-financeira/GestaoFinanceiraContext.tsx', dependencias)
  const contexto = GestaoFinanceiraProvider({})
  contexto.importarTransacoes([transacao('a'), transacao('b')])
  contexto.excluirTransacao('a')
  assert.equal(salvo.estado.transacoesExcluidas.a, 0)
  contexto.limparTodosDados()
  assert.equal(salvo.estado.transacoes.length, 0)
  assert.equal(salvo.estado.transacoesExcluidas.b, 0)
  contexto.restaurarBackup(estado(transacao('a')))
  contexto.editarTransacao(transacao('a', 22))
  assert.equal(salvo.estado.transacoes[0].geracaoRestauracao, 1)
  assert.equal(salvo.estado.transacoes[0].valor, 22)
})

test('o adaptador filtra pela revisão lida e trata disputas de inserção sem upsert', async () => {
  const filtros = []
  const query = {
    update: () => query, select: () => query,
    eq: (campo, valor) => { filtros.push([campo, valor]); return query },
    maybeSingle: async () => ({ data: null, error: null }),
    insert: async () => ({ error: { code: '23505' } }),
  }
  const { enviarGfParaServidor } = carregarModulo('../src/gestao-financeira/backend/gfSync.ts', {
    '@/lib/supabase': { supabase: { from: () => query } },
  })
  assert.equal(await enviarGfParaServidor(estado(), 'conta-a', null), false)
  assert.equal(await enviarGfParaServidor(estado(), 'conta-a', { revisao: '2026-11-29T12:00:00Z' }), false)
  assert.deepEqual(filtros, [['user_id', 'conta-a'], ['updated_at', '2026-11-29T12:00:00Z']])
})
