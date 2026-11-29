import type { GestaoFinanceiraState, Transacao } from '../types'

type Campo = keyof GestaoFinanceiraState
const listas = ['membros', 'contas', 'cartoes', 'categorias', 'dividas', 'metas', 'orcamentos', 'investimentos', 'historicoPatrimonio'] as const
type Lista = typeof listas[number]

function itensPorChave(estado: GestaoFinanceiraState, campo: Lista) {
  type Item = { id?: string; data?: string; categoriaId?: string }
  const itens = new Map<string, Item>()
  for (const item of (estado[campo] ?? []) as Item[]) {
    const chave = item.id ?? item.data ?? item.categoriaId
    if (chave) itens.set(chave, item)
  }
  return itens
}

// Estes marcadores acompanham a cópia local, inclusive depois de fechar o app.
// Só o estado financeiro e os marcadores de exclusão vão para o servidor.
export interface PendenciasFinanceiras {
  legado: boolean
  campos: Campo[]
  transacoes: string[]
  itens?: Partial<Record<Lista, string[]>>
}

export interface CopiaFinanceira {
  estado: GestaoFinanceiraState
  pendencias: PendenciasFinanceiras
}

export function semPendencias(legado = false): PendenciasFinanceiras {
  return { legado, campos: [], transacoes: [] }
}

export function marcarAlteracoes(copia: CopiaFinanceira, estado: GestaoFinanceiraState): CopiaFinanceira {
  const campos = Object.keys(estado) as Campo[]
  const alterados = campos.filter((campo) => estado[campo] !== copia.estado[campo])
  const ids = new Set(copia.pendencias.transacoes)
  if (alterados.includes('transacoes')) {
    const antes = new Map(copia.estado.transacoes.map((t) => [t.id, t]))
    for (const t of estado.transacoes) if (antes.get(t.id) !== t) ids.add(t.id)
  }
  const itens = { ...copia.pendencias.itens }
  for (const campo of listas) {
    if (!alterados.includes(campo)) continue
    const antes = itensPorChave(copia.estado, campo)
    const depois = itensPorChave(estado, campo)
    const pendentes = new Set(itens[campo])
    for (const [id, item] of depois) if (item !== antes.get(id)) pendentes.add(id)
    for (const id of antes.keys()) if (!depois.has(id)) pendentes.add(id)
    itens[campo] = [...pendentes]
  }
  return {
    estado,
    pendencias: {
      legado: copia.pendencias.legado,
      campos: [...new Set([...copia.pendencias.campos, ...alterados])],
      transacoes: [...ids],
      itens,
    },
  }
}

export function registrarExclusoes(estado: GestaoFinanceiraState, removidas: Transacao[]) {
  const excluidas = { ...estado.transacoesExcluidas }
  for (const t of removidas) {
    excluidas[t.id] = Math.max(excluidas[t.id] ?? -1, t.geracaoRestauracao ?? 0)
  }
  return excluidas
}

function combinarExclusoes(local: GestaoFinanceiraState, remoto: GestaoFinanceiraState) {
  const excluidas = { ...remoto.transacoesExcluidas }
  for (const [id, geracao] of Object.entries(local.transacoesExcluidas ?? {})) {
    excluidas[id] = Math.max(excluidas[id] ?? -1, geracao)
  }
  return excluidas
}

export function restaurarTransacoes(estado: GestaoFinanceiraState, backup: GestaoFinanceiraState) {
  const ids = new Set(backup.transacoes.map((t) => t.id))
  const removidas = estado.transacoes.filter((t) => !ids.has(t.id))
  const excluidas = combinarExclusoes({ ...estado, transacoesExcluidas: registrarExclusoes(estado, removidas) }, backup)
  const atuais = new Map(estado.transacoes.map((t) => [t.id, t]))
  const transacoes = backup.transacoes.map((t) => {
    const geracao = Math.max(t.geracaoRestauracao ?? 0, atuais.get(t.id)?.geracaoRestauracao ?? 0, excluidas[t.id] ?? 0)
    return { ...t, geracaoRestauracao: geracao + 1 }
  })
  return { transacoes, transacoesExcluidas: excluidas }
}

function mesclarLegado(local: GestaoFinanceiraState, remoto: GestaoFinanceiraState) {
  const resultado = { ...remoto, ...local }
  // Uma cópia anterior ao registro de alterações pode conter dados offline.
  for (const campo of listas) {
    const porId = new Map([...itensPorChave(remoto, campo), ...itensPorChave(local, campo)])
    Object.assign(resultado, { [campo]: [...porId.values()] })
  }
  resultado.preferenciasNotificacoes = { ...remoto.preferenciasNotificacoes, ...local.preferenciasNotificacoes }
  resultado.preferenciasPrivacidade = { ...remoto.preferenciasPrivacidade, ...local.preferenciasPrivacidade }
  resultado.preferenciasSeguranca = { ...remoto.preferenciasSeguranca, ...local.preferenciasSeguranca }
  return resultado
}

export function reconciliar(copia: CopiaFinanceira, remoto: GestaoFinanceiraState): GestaoFinanceiraState {
  const { estado: local, pendencias } = copia
  const resultado = pendencias.legado ? mesclarLegado(local, remoto) : { ...remoto }
  for (const campo of pendencias.campos) {
    if (campo !== 'transacoes' && campo !== 'transacoesExcluidas') {
      Object.assign(resultado, { [campo]: local[campo] })
    }
  }
  for (const campo of listas) {
    const ids = pendencias.itens?.[campo]
    if (!ids) continue
    const remotos = itensPorChave(remoto, campo)
    const locais = itensPorChave(local, campo)
    if (pendencias.legado) for (const [id, item] of locais) remotos.set(id, item)
    for (const id of ids) {
      const item = locais.get(id)
      if (item) remotos.set(id, item)
      else remotos.delete(id)
    }
    Object.assign(resultado, { [campo]: [...remotos.values()] })
  }
  const excluidas = combinarExclusoes(local, remoto)
  const idsPendentes = new Set(pendencias.transacoes)
  const transacoes = new Map((remoto.transacoes ?? []).map((t) => [t.id, t]))
  for (const t of local.transacoes) {
    const remota = transacoes.get(t.id)
    const geracao = t.geracaoRestauracao ?? 0
    const geracaoRemota = remota?.geracaoRestauracao ?? 0
    if ((pendencias.legado || idsPendentes.has(t.id)) && geracao >= geracaoRemota) transacoes.set(t.id, t)
  }
  resultado.transacoes = [...transacoes.values()].filter((t) => (t.geracaoRestauracao ?? 0) > (excluidas[t.id] ?? -1))
  resultado.transacoesExcluidas = excluidas
  return resultado
}

export interface LinhaFinanceira {
  estado: GestaoFinanceiraState
  revisao: string | null
}

interface CicloFinanceiro {
  lerRemoto: () => Promise<LinhaFinanceira | null>
  gravar: (estado: GestaoFinanceiraState, linha: LinhaFinanceira | null) => Promise<boolean>
  lerLocal: () => CopiaFinanceira
  aplicar: (estado: GestaoFinanceiraState) => void
  ativo: () => boolean
}

export async function sincronizarCopia({ lerRemoto, gravar, lerLocal, aplicar, ativo }: CicloFinanceiro) {
  const remoto = await lerRemoto()
  if (!ativo()) return
  const local = lerLocal()
  const p = local.pendencias
  const estado = remoto ? reconciliar(local, remoto.estado) : local.estado
  // Um cliente legado pode ter regravado o JSON sem os marcadores de exclusão.
  const faltamExclusoes = remoto && Object.entries(local.estado.transacoesExcluidas ?? {}).some(
    ([id, geracao]) => geracao > (remoto.estado.transacoesExcluidas?.[id] ?? -1),
  )
  if (p.legado || p.campos.length > 0 || faltamExclusoes) {
    if (!await gravar(estado, remoto)) return // Outra gravação venceu. O próximo ciclo relê a linha.
  } else if (!remoto) {
    return
  }
  // Uma edição durante a gravação continua pendente e entra no próximo ciclo.
  if (ativo() && lerLocal() === local) aplicar(estado)
}
