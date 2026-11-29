import type { GestaoFinanceiraState } from '../types'
import type { LinhaFinanceira } from './reconciliacao'
import { supabase } from '@/lib/supabase'

/**
 * Sincronização remota do estado da Gestão Financeira (tabela
 * `gestao_financeira_estado`, ver supabase/007_gestao_financeira_sync.sql).
 *
 * Mesmo modelo de src/backend/remoto/progressSync.ts (progresso
 * educacional): localStorage continua sendo a fonte instantânea — isto
 * roda por cima, em segundo plano, sem nunca bloquear a UI.
 */

export async function enviarGfParaServidor(estado: GestaoFinanceiraState, userId: string, linha: LinhaFinanceira | null): Promise<boolean> {
  const tabela = supabase.from('gestao_financeira_estado')
  if (!linha) {
    const { error } = await tabela.insert({ user_id: userId, dados_jsonb: estado })
    if (error?.code === '23505') return false
    if (error) throw new Error(error.message)
    return true
  }
  const update = tabela.update({ dados_jsonb: estado }).eq('user_id', userId)
  const condicional = linha.revisao === null ? update.is('updated_at', null) : update.eq('updated_at', linha.revisao)
  const { data, error } = await condicional.select('user_id').maybeSingle()
  if (error) throw new Error(error.message)
  return data !== null
}

export async function buscarGfDoServidor(userId: string): Promise<LinhaFinanceira | null> {
  const { data, error } = await supabase
    .from('gestao_financeira_estado')
    .select('dados_jsonb,updated_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) throw new Error(error.message)
  if (!data) return null
  return { estado: data.dados_jsonb as GestaoFinanceiraState, revisao: data.updated_at }
}
