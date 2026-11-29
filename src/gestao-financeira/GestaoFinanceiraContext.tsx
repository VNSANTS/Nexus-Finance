import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Cartao, Categoria, Conta, Divida, GestaoFinanceiraState, Investimento, Membro, Meta, OrcamentoCategoria, PreferenciasNotificacoes, PreferenciasPrivacidade, PreferenciasSeguranca, RegistroHistoricoPatrimonio, Transacao } from './types'
import { CATEGORIAS_PADRAO } from './categoriasPadrao'
import { novoMembroPrincipal, permissoesAtivas } from './permissoes'
import { PREFERENCIAS_SEGURANCA_PADRAO } from './seguranca'
import type { PermissoesMembro } from './types'
import { buscarGfDoServidor, enviarGfParaServidor } from './backend/gfSync'
import { marcarAlteracoes, registrarExclusoes, restaurarTransacoes, semPendencias, sincronizarCopia, type CopiaFinanceira, type PendenciasFinanceiras } from './backend/reconciliacao'
import { useAuth } from '@/auth/AuthContext'
import { useLembretesFinanceiros } from './useLembretesFinanceiros'

// Estado 100% isolado do useUserProgress: chave própria no localStorage,
// contexto próprio, nenhum import cruzado. É literalmente "um novo app"
// vivendo dentro do mesmo bundle, como pedido.
const STORAGE_KEY = 'nexus-gestao-financeira:v2'
const STORAGE_VERSION = 1
const PERSIST_DEBOUNCE_MS = 400

function estadoInicial(): GestaoFinanceiraState {
  const membroPrincipal = novoMembroPrincipal()
  return {
    versao: STORAGE_VERSION,
    membros: [membroPrincipal],
    membroAtivoId: membroPrincipal.id,
    contas: [],
    cartoes: [],
    categorias: CATEGORIAS_PADRAO,
    transacoes: [],
    dividas: [],
    metas: [],
    orcamentos: [],
    investimentos: [],
    historicoPatrimonio: [],
    metaEconomiaMensal: 0,
    primeiroAcessoFeito: false,
    moedaPadrao: 'BRL',
    notificacoesLidas: [],
    idioma: 'pt-BR',
    formatoValor: 'simbolo-antes',
    casasDecimais: 2,
    separadorDecimal: ',',
    separadorMilhares: '.',
    primeiroDiaMesFinanceiro: 1,
    semanaComecaEm: 'domingo',
    formatoData: 'DD/MM/AAAA',
    preferenciasNotificacoes: {
      ativas: true,
      notificacaoNavegador: false,
      vibrar: true,
      dividas: { ativa: true, diasAntecedencia: 7 },
      orcamento: { ativa: true, percentualAlerta: 90 },
      metas: { ativa: true, diasAntecedencia: 14 },
      insights: { ativa: true, boasNoticias: true, pontosAtencao: true },
      estiloExibicao: 'detalhado',
      agruparPor: 'prioridade',
      ocultarValores: false,
      som: { ativo: true, volume: 70, estilo: 'classico' },
    },
    preferenciasPrivacidade: {
      ocultarValoresAoAbrir: false,
      ocultarAoTrocarDeApp: false,
      permitirFotoMetas: true,
    },
    preferenciasSeguranca: { ...PREFERENCIAS_SEGURANCA_PADRAO },
  }
}

function carregarCopia(identity: string): CopiaFinanceira {
  const inicial = estadoInicial()
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY}:${encodeURIComponent(identity)}`)
    if (raw) {
      const { pendenciasDeSincronizacao, ...salvo } = JSON.parse(raw) as Partial<GestaoFinanceiraState> & {
        pendenciasDeSincronizacao?: PendenciasFinanceiras
      }
      if (salvo.versao === STORAGE_VERSION) {
        return { estado: { ...inicial, ...salvo }, pendencias: pendenciasDeSincronizacao ?? semPendencias(true) }
      }
    }
  } catch { /* Storage indisponível ou cópia inválida. */ }
  return { estado: { ...inicial, primeiroAcessoFeito: identity.startsWith('guest:') }, pendencias: semPendencias() }
}

type Acao =
  | { tipo: 'ADICIONAR_TRANSACAO'; payload: Transacao }
  | { tipo: 'IMPORTAR_TRANSACOES'; payload: Transacao[] }
  | { tipo: 'EDITAR_TRANSACAO'; payload: Transacao }
  | { tipo: 'EXCLUIR_TRANSACAO'; payload: { id: string } }
  | { tipo: 'ADICIONAR_CONTA'; payload: Conta }
  | { tipo: 'EDITAR_CONTA'; payload: Conta }
  | { tipo: 'EXCLUIR_CONTA'; payload: { id: string } }
  | { tipo: 'ADICIONAR_CARTAO'; payload: Cartao }
  | { tipo: 'EDITAR_CARTAO'; payload: Cartao }
  | { tipo: 'EXCLUIR_CARTAO'; payload: { id: string } }
  | { tipo: 'ADICIONAR_DIVIDA'; payload: Divida }
  | { tipo: 'EDITAR_DIVIDA'; payload: Divida }
  | { tipo: 'EXCLUIR_DIVIDA'; payload: { id: string } }
  | { tipo: 'ADICIONAR_META'; payload: Meta }
  | { tipo: 'EDITAR_META'; payload: Meta }
  | { tipo: 'EXCLUIR_META'; payload: { id: string } }
  | { tipo: 'ADICIONAR_CATEGORIA'; payload: Categoria }
  | { tipo: 'EDITAR_CATEGORIA'; payload: Categoria }
  | { tipo: 'EXCLUIR_CATEGORIA'; payload: { id: string } }
  | { tipo: 'DEFINIR_ORCAMENTO'; payload: OrcamentoCategoria }
  | { tipo: 'REMOVER_ORCAMENTO'; payload: { categoriaId: string } }
  | { tipo: 'ADICIONAR_INVESTIMENTO'; payload: Investimento }
  | { tipo: 'EDITAR_INVESTIMENTO'; payload: Investimento }
  | { tipo: 'EXCLUIR_INVESTIMENTO'; payload: { id: string } }
  | { tipo: 'REGISTRAR_HISTORICO_PATRIMONIO'; payload: RegistroHistoricoPatrimonio }
  | { tipo: 'DEFINIR_META_ECONOMIA'; payload: { valor: number } }
  | { tipo: 'MARCAR_PRIMEIRO_ACESSO' }
  | { tipo: 'DEFINIR_MOEDA'; payload: { moeda: string } }
  | { tipo: 'MARCAR_NOTIFICACAO_LIDA'; payload: { id: string } }
  | { tipo: 'MARCAR_NOTIFICACOES_LIDAS'; payload: { ids: string[] } }
  | { tipo: 'DEFINIR_CONFIG_FINANCEIRA'; payload: Partial<Pick<GestaoFinanceiraState,
      'idioma' | 'formatoValor' | 'casasDecimais' | 'separadorDecimal' | 'separadorMilhares' | 'primeiroDiaMesFinanceiro' | 'semanaComecaEm' | 'formatoData'>> }
  | { tipo: 'DEFINIR_PREFERENCIAS_NOTIFICACOES'; payload: Partial<PreferenciasNotificacoes> }
  | { tipo: 'RESTAURAR_PREFERENCIAS_NOTIFICACOES' }
  | { tipo: 'DEFINIR_PREFERENCIAS_PRIVACIDADE'; payload: Partial<PreferenciasPrivacidade> }
  | { tipo: 'DEFINIR_PREFERENCIAS_SEGURANCA'; payload: Partial<PreferenciasSeguranca> }
  | { tipo: 'ADICIONAR_MEMBRO'; payload: Membro }
  | { tipo: 'EDITAR_MEMBRO'; payload: Membro }
  | { tipo: 'EXCLUIR_MEMBRO'; payload: { id: string } }
  | { tipo: 'DEFINIR_MEMBRO_ATIVO'; payload: { id: string } }
  | { tipo: 'LIMPAR_TODOS_DADOS' }
  | { tipo: 'RESTAURAR_BACKUP'; payload: GestaoFinanceiraState }

function reducer(estado: GestaoFinanceiraState, acao: Acao): GestaoFinanceiraState {
  switch (acao.tipo) {
    case 'ADICIONAR_TRANSACAO':
      return { ...estado, transacoes: [acao.payload, ...estado.transacoes] }
    case 'IMPORTAR_TRANSACOES':
      return { ...estado, transacoes: [...acao.payload, ...estado.transacoes] }
    case 'EDITAR_TRANSACAO':
      return { ...estado, transacoes: estado.transacoes.map((t) => (t.id === acao.payload.id ? { ...t, ...acao.payload } : t)) }
    case 'EXCLUIR_TRANSACAO':
      return {
        ...estado,
        transacoes: estado.transacoes.filter((t) => t.id !== acao.payload.id),
        transacoesExcluidas: registrarExclusoes(estado, estado.transacoes.filter((t) => t.id === acao.payload.id)),
      }

    case 'ADICIONAR_CONTA':
      return { ...estado, contas: [...estado.contas, acao.payload] }
    case 'EDITAR_CONTA':
      return { ...estado, contas: estado.contas.map((c) => (c.id === acao.payload.id ? acao.payload : c)) }
    case 'EXCLUIR_CONTA':
      return { ...estado, contas: estado.contas.filter((c) => c.id !== acao.payload.id) }

    case 'ADICIONAR_CARTAO':
      return { ...estado, cartoes: [...estado.cartoes, acao.payload] }
    case 'EDITAR_CARTAO':
      return { ...estado, cartoes: estado.cartoes.map((c) => (c.id === acao.payload.id ? acao.payload : c)) }
    case 'EXCLUIR_CARTAO':
      return { ...estado, cartoes: estado.cartoes.filter((c) => c.id !== acao.payload.id) }

    case 'ADICIONAR_DIVIDA':
      return { ...estado, dividas: [...estado.dividas, acao.payload] }
    case 'EDITAR_DIVIDA':
      return { ...estado, dividas: estado.dividas.map((d) => (d.id === acao.payload.id ? acao.payload : d)) }
    case 'EXCLUIR_DIVIDA':
      return { ...estado, dividas: estado.dividas.filter((d) => d.id !== acao.payload.id) }

    case 'ADICIONAR_META':
      return { ...estado, metas: [...estado.metas, acao.payload] }
    case 'EDITAR_META':
      return { ...estado, metas: estado.metas.map((m) => (m.id === acao.payload.id ? acao.payload : m)) }
    case 'EXCLUIR_META':
      return { ...estado, metas: estado.metas.filter((m) => m.id !== acao.payload.id) }

    case 'ADICIONAR_CATEGORIA':
      return { ...estado, categorias: [...estado.categorias, acao.payload] }
    case 'EDITAR_CATEGORIA':
      return { ...estado, categorias: estado.categorias.map((c) => (c.id === acao.payload.id ? acao.payload : c)) }
    case 'EXCLUIR_CATEGORIA':
      return { ...estado, categorias: estado.categorias.filter((c) => c.id !== acao.payload.id) }

    case 'DEFINIR_ORCAMENTO': {
      const outros = estado.orcamentos.filter((o) => o.categoriaId !== acao.payload.categoriaId)
      return { ...estado, orcamentos: [...outros, acao.payload] }
    }
    case 'REMOVER_ORCAMENTO':
      return { ...estado, orcamentos: estado.orcamentos.filter((o) => o.categoriaId !== acao.payload.categoriaId) }

    case 'ADICIONAR_INVESTIMENTO':
      return { ...estado, investimentos: [...estado.investimentos, acao.payload] }
    case 'EDITAR_INVESTIMENTO':
      return { ...estado, investimentos: estado.investimentos.map((i) => (i.id === acao.payload.id ? acao.payload : i)) }
    case 'EXCLUIR_INVESTIMENTO':
      return { ...estado, investimentos: estado.investimentos.filter((i) => i.id !== acao.payload.id) }
    case 'REGISTRAR_HISTORICO_PATRIMONIO': {
      // Upsert por data — reabrir a tela várias vezes no mesmo dia refina o
      // mesmo ponto em vez de duplicar. Mantém só os últimos 400 registros
      // (~13 meses) pra não crescer sem limite no localStorage/Supabase.
      const outros = estado.historicoPatrimonio.filter((r) => r.data !== acao.payload.data)
      const historicoPatrimonio = [...outros, acao.payload].sort((a, b) => a.data.localeCompare(b.data)).slice(-400)
      return { ...estado, historicoPatrimonio }
    }
    case 'DEFINIR_META_ECONOMIA':
      return { ...estado, metaEconomiaMensal: acao.payload.valor }
    case 'MARCAR_PRIMEIRO_ACESSO':
      return { ...estado, primeiroAcessoFeito: true }
    case 'DEFINIR_MOEDA':
      return { ...estado, moedaPadrao: acao.payload.moeda }
    case 'DEFINIR_CONFIG_FINANCEIRA':
      return { ...estado, ...acao.payload }
    case 'DEFINIR_PREFERENCIAS_NOTIFICACOES':
      return { ...estado, preferenciasNotificacoes: { ...estado.preferenciasNotificacoes, ...acao.payload } }
    case 'RESTAURAR_PREFERENCIAS_NOTIFICACOES':
      return { ...estado, preferenciasNotificacoes: estadoInicial().preferenciasNotificacoes }
    case 'DEFINIR_PREFERENCIAS_PRIVACIDADE':
      return { ...estado, preferenciasPrivacidade: { ...estado.preferenciasPrivacidade, ...acao.payload } }
    case 'DEFINIR_PREFERENCIAS_SEGURANCA':
      return { ...estado, preferenciasSeguranca: { ...estado.preferenciasSeguranca, ...acao.payload } }

    case 'ADICIONAR_MEMBRO':
      return { ...estado, membros: [...estado.membros, acao.payload] }
    case 'EDITAR_MEMBRO':
      return { ...estado, membros: estado.membros.map((m) => (m.id === acao.payload.id ? acao.payload : m)) }
    case 'EXCLUIR_MEMBRO': {
      // Guarda de verdade fica na tela (não deixa clicar em excluir pro
      // membro principal nem pro último administrador) — aqui é só uma
      // segunda trava, silenciosa, caso a ação chegue de outro lugar.
      const alvo = estado.membros.find((m) => m.id === acao.payload.id)
      if (!alvo || alvo.principal) return estado
      const membros = estado.membros.filter((m) => m.id !== acao.payload.id)
      const membroAtivoId = estado.membroAtivoId === acao.payload.id ? (membros.find((m) => m.principal)?.id ?? membros[0]?.id ?? null) : estado.membroAtivoId
      return { ...estado, membros, membroAtivoId }
    }
    case 'DEFINIR_MEMBRO_ATIVO':
      return estado.membros.some((m) => m.id === acao.payload.id) ? { ...estado, membroAtivoId: acao.payload.id } : estado

    case 'LIMPAR_TODOS_DADOS':
      // Apaga tudo (lançamentos, contas, cartões, dívidas, metas,
      // orçamentos) mas preserva as preferências (aparência, moeda,
      // notificações, privacidade) e não força o onboarding de novo —
      // é uma limpeza de dados, não um "resetar o app".
      return {
        ...estadoInicial(),
        transacoesExcluidas: registrarExclusoes(estado, estado.transacoes),
        primeiroAcessoFeito: true,
        moedaPadrao: estado.moedaPadrao,
        idioma: estado.idioma,
        formatoValor: estado.formatoValor,
        casasDecimais: estado.casasDecimais,
        separadorDecimal: estado.separadorDecimal,
        separadorMilhares: estado.separadorMilhares,
        primeiroDiaMesFinanceiro: estado.primeiroDiaMesFinanceiro,
        semanaComecaEm: estado.semanaComecaEm,
        formatoData: estado.formatoData,
        preferenciasNotificacoes: estado.preferenciasNotificacoes,
        preferenciasPrivacidade: estado.preferenciasPrivacidade,
        membros: estado.membros,
        membroAtivoId: estado.membroAtivoId,
        preferenciasSeguranca: estado.preferenciasSeguranca,
      }
    case 'RESTAURAR_BACKUP': {
      const backup = acao.payload
      return { ...estadoInicial(), ...backup, ...restaurarTransacoes(estado, backup), versao: STORAGE_VERSION, primeiroAcessoFeito: true }
    }
    case 'MARCAR_NOTIFICACAO_LIDA':
      return estado.notificacoesLidas.includes(acao.payload.id)
        ? estado
        : { ...estado, notificacoesLidas: [...estado.notificacoesLidas, acao.payload.id] }
    case 'MARCAR_NOTIFICACOES_LIDAS': {
      const novas = acao.payload.ids.filter((id) => !estado.notificacoesLidas.includes(id))
      return novas.length === 0 ? estado : { ...estado, notificacoesLidas: [...estado.notificacoesLidas, ...novas] }
    }

    default:
      return estado
  }
}

interface GestaoFinanceiraContextValue {
  estado: GestaoFinanceiraState
  somenteLeitura: boolean
  // Permissões efetivas do perfil ativo agora (deriva de estado.membros +
  // estado.membroAtivoId — ver permissoesAtivas em permissoes.ts). Exposto
  // aqui pra ser a fonte única que telas e componentes consultam antes de
  // permitir lançar, editar, excluir, ver saldos ou gerenciar membros —
  // trocar de perfil em Família e perfis muda isto instantaneamente pro
  // app inteiro, como trocar de usuário com permissões definidas por quem
  // administra a família.
  permissoes: PermissoesMembro
  adicionarTransacao: (t: Transacao) => void
  importarTransacoes: (ts: Transacao[]) => void
  editarTransacao: (t: Transacao) => void
  excluirTransacao: (id: string) => void
  adicionarConta: (c: Conta) => void
  editarConta: (c: Conta) => void
  excluirConta: (id: string) => void
  adicionarCartao: (c: Cartao) => void
  editarCartao: (c: Cartao) => void
  excluirCartao: (id: string) => void
  adicionarDivida: (d: Divida) => void
  editarDivida: (d: Divida) => void
  excluirDivida: (id: string) => void
  adicionarMeta: (m: Meta) => void
  editarMeta: (m: Meta) => void
  excluirMeta: (id: string) => void
  adicionarCategoria: (c: Categoria) => void
  editarCategoria: (c: Categoria) => void
  excluirCategoria: (id: string) => void
  definirOrcamento: (o: OrcamentoCategoria) => void
  removerOrcamento: (categoriaId: string) => void
  adicionarInvestimento: (i: Investimento) => void
  editarInvestimento: (i: Investimento) => void
  excluirInvestimento: (id: string) => void
  registrarHistoricoPatrimonio: (r: RegistroHistoricoPatrimonio) => void
  definirMetaEconomia: (valor: number) => void
  marcarPrimeiroAcesso: () => void
  definirMoeda: (moeda: string) => void
  marcarNotificacaoLida: (id: string) => void
  marcarNotificacoesLidas: (ids: string[]) => void
  definirConfigFinanceira: (config: Partial<Pick<GestaoFinanceiraState,
    'idioma' | 'formatoValor' | 'casasDecimais' | 'separadorDecimal' | 'separadorMilhares' | 'primeiroDiaMesFinanceiro' | 'semanaComecaEm' | 'formatoData'>>) => void
  definirPreferenciasNotificacoes: (prefs: Partial<PreferenciasNotificacoes>) => void
  restaurarPreferenciasNotificacoes: () => void
  definirPreferenciasPrivacidade: (prefs: Partial<PreferenciasPrivacidade>) => void
  definirPreferenciasSeguranca: (prefs: Partial<PreferenciasSeguranca>) => void
  adicionarMembro: (m: Membro) => void
  editarMembro: (m: Membro) => void
  excluirMembro: (id: string) => void
  definirMembroAtivo: (id: string) => void
  limparTodosDados: () => void
  restaurarBackup: (dados: GestaoFinanceiraState) => void
}

const GestaoFinanceiraContext = createContext<GestaoFinanceiraContextValue | null>(null)

export function GestaoFinanceiraProvider({ children }: { children: ReactNode }) {
  const auth = useAuth()
  const identity = auth.sessao?.user?.id ? `user:${auth.sessao.user.id}` : auth.guestId ? `guest:${auth.guestId}` : 'anonymous'
  const [copia, setCopia] = useState(() => carregarCopia(identity))
  const copiaRef = useRef(copia)
  const estado = copia.estado
  const atualizar = useCallback((nova: CopiaFinanceira) => {
    copiaRef.current = nova
    setCopia(nova)
  }, [])
  const guestRef = useRef(auth.ehConvidado)
  guestRef.current = auth.ehConvidado
  const dispatch = useCallback((acao: Acao) => {
    if (guestRef.current) return
    const atual = copiaRef.current
    const novo = reducer(atual.estado, acao)
    if (novo !== atual.estado) atualizar(marcarAlteracoes(atual, novo))
  }, [atualizar])

  const persistir = useCallback(() => {
    const atual = copiaRef.current
    try {
      window.localStorage.setItem(`${STORAGE_KEY}:${encodeURIComponent(identity)}`, JSON.stringify({
        ...atual.estado, pendenciasDeSincronizacao: atual.pendencias,
      }))
    } catch { /* Modo privado ou quota local esgotada. */ }
  }, [identity])
  useEffect(() => {
    const timer = setTimeout(persistir, PERSIST_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [copia, persistir])
  useEffect(() => {
    window.addEventListener('pagehide', persistir)
    return () => {
      window.removeEventListener('pagehide', persistir)
      persistir()
    }
  }, [persistir])

  const userId = auth.perfil?.id === auth.sessao?.user.id && auth.perfil?.status === 'ativo' ? auth.perfil.id : null
  useLembretesFinanceiros(estado, userId)
  useEffect(() => {
    if (!userId || auth.ehConvidado) return
    let ativo = true
    let emAndamento = false
    const sincronizar = async () => {
      if (emAndamento) return
      emAndamento = true
      try {
        await sincronizarCopia({
          lerRemoto: () => buscarGfDoServidor(userId),
          gravar: (novo, linha) => enviarGfParaServidor(novo, userId, linha),
          lerLocal: () => copiaRef.current,
          aplicar: (novo) => atualizar({ estado: { ...estadoInicial(), ...novo }, pendencias: semPendencias() }),
          ativo: () => ativo,
        })
      } catch {
        // Mantém todas as operações locais pendentes. Cada tentativa começa com uma nova leitura.
      } finally {
        emAndamento = false
      }
    }
    const aoMudarVisibilidade = () => {
      if (document.visibilityState === 'hidden') persistir()
      void sincronizar()
    }
    void sincronizar()
    const intervalo = setInterval(sincronizar, 30_000)
    window.addEventListener('online', sincronizar)
    window.addEventListener('pagehide', sincronizar)
    document.addEventListener('visibilitychange', aoMudarVisibilidade)
    return () => {
      ativo = false
      clearInterval(intervalo)
      window.removeEventListener('online', sincronizar)
      window.removeEventListener('pagehide', sincronizar)
      document.removeEventListener('visibilitychange', aoMudarVisibilidade)
    }
  }, [userId, auth.ehConvidado, atualizar, persistir])

  const adicionarTransacao = useCallback((t: Transacao) => dispatch({ tipo: 'ADICIONAR_TRANSACAO', payload: t }), [])
  const importarTransacoes = useCallback((ts: Transacao[]) => dispatch({ tipo: 'IMPORTAR_TRANSACOES', payload: ts }), [])
  const editarTransacao = useCallback((t: Transacao) => dispatch({ tipo: 'EDITAR_TRANSACAO', payload: t }), [])
  const excluirTransacao = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_TRANSACAO', payload: { id } }), [])

  const adicionarConta = useCallback((c: Conta) => dispatch({ tipo: 'ADICIONAR_CONTA', payload: c }), [])
  const editarConta = useCallback((c: Conta) => dispatch({ tipo: 'EDITAR_CONTA', payload: c }), [])
  const excluirConta = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_CONTA', payload: { id } }), [])

  const adicionarCartao = useCallback((c: Cartao) => dispatch({ tipo: 'ADICIONAR_CARTAO', payload: c }), [])
  const editarCartao = useCallback((c: Cartao) => dispatch({ tipo: 'EDITAR_CARTAO', payload: c }), [])
  const excluirCartao = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_CARTAO', payload: { id } }), [])

  const adicionarDivida = useCallback((d: Divida) => dispatch({ tipo: 'ADICIONAR_DIVIDA', payload: d }), [])
  const editarDivida = useCallback((d: Divida) => dispatch({ tipo: 'EDITAR_DIVIDA', payload: d }), [])
  const excluirDivida = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_DIVIDA', payload: { id } }), [])

  const adicionarMeta = useCallback((m: Meta) => dispatch({ tipo: 'ADICIONAR_META', payload: m }), [])
  const editarMeta = useCallback((m: Meta) => dispatch({ tipo: 'EDITAR_META', payload: m }), [])
  const excluirMeta = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_META', payload: { id } }), [])

  const adicionarCategoria = useCallback((c: Categoria) => dispatch({ tipo: 'ADICIONAR_CATEGORIA', payload: c }), [])
  const editarCategoria = useCallback((c: Categoria) => dispatch({ tipo: 'EDITAR_CATEGORIA', payload: c }), [])
  const excluirCategoria = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_CATEGORIA', payload: { id } }), [])

  const definirOrcamento = useCallback((o: OrcamentoCategoria) => dispatch({ tipo: 'DEFINIR_ORCAMENTO', payload: o }), [])
  const removerOrcamento = useCallback((categoriaId: string) => dispatch({ tipo: 'REMOVER_ORCAMENTO', payload: { categoriaId } }), [])
  const adicionarInvestimento = useCallback((i: Investimento) => dispatch({ tipo: 'ADICIONAR_INVESTIMENTO', payload: i }), [])
  const editarInvestimento = useCallback((i: Investimento) => dispatch({ tipo: 'EDITAR_INVESTIMENTO', payload: i }), [])
  const excluirInvestimento = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_INVESTIMENTO', payload: { id } }), [])
  const registrarHistoricoPatrimonio = useCallback((r: RegistroHistoricoPatrimonio) => dispatch({ tipo: 'REGISTRAR_HISTORICO_PATRIMONIO', payload: r }), [])
  const definirMetaEconomia = useCallback((valor: number) => dispatch({ tipo: 'DEFINIR_META_ECONOMIA', payload: { valor } }), [])
  const marcarPrimeiroAcesso = useCallback(() => dispatch({ tipo: 'MARCAR_PRIMEIRO_ACESSO' }), [])
  const definirMoeda = useCallback((moeda: string) => dispatch({ tipo: 'DEFINIR_MOEDA', payload: { moeda } }), [])
  const marcarNotificacaoLida = useCallback((id: string) => dispatch({ tipo: 'MARCAR_NOTIFICACAO_LIDA', payload: { id } }), [])
  const marcarNotificacoesLidas = useCallback((ids: string[]) => dispatch({ tipo: 'MARCAR_NOTIFICACOES_LIDAS', payload: { ids } }), [])
  const definirConfigFinanceira = useCallback(
    (config: Parameters<GestaoFinanceiraContextValue['definirConfigFinanceira']>[0]) =>
      dispatch({ tipo: 'DEFINIR_CONFIG_FINANCEIRA', payload: config }),
    [],
  )
  const definirPreferenciasNotificacoes = useCallback(
    (prefs: Partial<PreferenciasNotificacoes>) => dispatch({ tipo: 'DEFINIR_PREFERENCIAS_NOTIFICACOES', payload: prefs }),
    [],
  )
  const restaurarPreferenciasNotificacoes = useCallback(() => dispatch({ tipo: 'RESTAURAR_PREFERENCIAS_NOTIFICACOES' }), [])
  const definirPreferenciasPrivacidade = useCallback(
    (prefs: Partial<PreferenciasPrivacidade>) => dispatch({ tipo: 'DEFINIR_PREFERENCIAS_PRIVACIDADE', payload: prefs }),
    [],
  )
  const definirPreferenciasSeguranca = useCallback(
    (prefs: Partial<PreferenciasSeguranca>) => dispatch({ tipo: 'DEFINIR_PREFERENCIAS_SEGURANCA', payload: prefs }),
    [],
  )
  const adicionarMembro = useCallback((m: Membro) => dispatch({ tipo: 'ADICIONAR_MEMBRO', payload: m }), [])
  const editarMembro = useCallback((m: Membro) => dispatch({ tipo: 'EDITAR_MEMBRO', payload: m }), [])
  const excluirMembro = useCallback((id: string) => dispatch({ tipo: 'EXCLUIR_MEMBRO', payload: { id } }), [])
  const definirMembroAtivo = useCallback((id: string) => dispatch({ tipo: 'DEFINIR_MEMBRO_ATIVO', payload: { id } }), [])
  const limparTodosDados = useCallback(() => dispatch({ tipo: 'LIMPAR_TODOS_DADOS' }), [])
  const restaurarBackup = useCallback((dados: GestaoFinanceiraState) => dispatch({ tipo: 'RESTAURAR_BACKUP', payload: dados }), [])

  const permissoes = permissoesAtivas(estado)

  const value: GestaoFinanceiraContextValue = {
    estado,
    somenteLeitura: auth.ehConvidado,
    permissoes,
    adicionarTransacao,
    importarTransacoes,
    editarTransacao,
    excluirTransacao,
    adicionarConta,
    editarConta,
    excluirConta,
    adicionarCartao,
    editarCartao,
    excluirCartao,
    adicionarDivida,
    editarDivida,
    excluirDivida,
    adicionarMeta,
    editarMeta,
    excluirMeta,
    adicionarCategoria,
    editarCategoria,
    excluirCategoria,
    definirOrcamento,
    removerOrcamento,
    adicionarInvestimento,
    editarInvestimento,
    excluirInvestimento,
    registrarHistoricoPatrimonio,
    definirMetaEconomia,
    marcarPrimeiroAcesso,
    definirMoeda,
    marcarNotificacaoLida,
    marcarNotificacoesLidas,
    definirConfigFinanceira,
    definirPreferenciasNotificacoes,
    restaurarPreferenciasNotificacoes,
    definirPreferenciasPrivacidade,
    definirPreferenciasSeguranca,
    adicionarMembro,
    editarMembro,
    excluirMembro,
    definirMembroAtivo,
    limparTodosDados,
    restaurarBackup,
  }

  return createElement(GestaoFinanceiraContext.Provider, { value }, children)
}

export function useGestaoFinanceira() {
  const ctx = useContext(GestaoFinanceiraContext)
  if (!ctx) throw new Error('useGestaoFinanceira precisa estar dentro de <GestaoFinanceiraProvider>')
  return ctx
}
