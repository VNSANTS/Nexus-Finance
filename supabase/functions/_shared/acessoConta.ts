import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'

type AcessoConta =
  | { userId: string }
  | { status: 401 | 403 | 503; mensagem: string }

export async function verificarAcessoConta(supabase: SupabaseClient): Promise<AcessoConta> {
  const { data: { user }, error: erroUsuario } = await supabase.auth.getUser()
  if (erroUsuario && erroUsuario.status !== 401 && erroUsuario.status !== 403) {
    return { status: 503, mensagem: 'Autenticação indisponível.' }
  }
  if (erroUsuario || !user) return { status: 401, mensagem: 'Sessão inválida.' }
  if (user.is_anonymous) return { status: 403, mensagem: 'Uma conta cadastrada é necessária.' }

  const { data: perfil, error: erroPerfil } = await supabase
    .from('profiles').select('role,status').eq('id', user.id).maybeSingle()
  if (erroPerfil) return { status: 503, mensagem: 'Não foi possível verificar o perfil.' }
  if (perfil?.status !== 'ativo') return { status: 403, mensagem: 'Conta sem acesso.' }

  const { data: config, error: erroConfig } = await supabase
    .from('app_config').select('modo_manutencao').eq('id', true).single()
  if (erroConfig || typeof config?.modo_manutencao !== 'boolean') {
    return { status: 503, mensagem: 'Configuração indisponível.' }
  }
  if (config.modo_manutencao && perfil.role !== 'admin') {
    return { status: 503, mensagem: 'Manutenção em andamento.' }
  }

  return { userId: user.id }
}
