// Edge Function: nexus-ai
//
// Ponte entre o app e a API do Gemini. Existe especificamente para NUNCA
// expor a chave da API do Gemini no bundle do frontend — se ela fosse
// colocada direto no React, qualquer pessoa abrindo o DevTools do
// navegador conseguiria copiá-la e usar a cota de outra pessoa. Aqui ela
// vive só como variável de ambiente da function, nunca sai do servidor.
//
// Fluxo: app manda { mensagem, sessaoId, escopo, moduloContexto? } →
// function confirma que quem chamou tem sessão válida → busca as últimas
// mensagens DAQUELA SESSÃO (não do usuário inteiro — cada conversa tem
// sua própria memória, sem misturar com conversas antigas) → monta o
// prompt (system prompt do escopo + índice de módulos + contexto
// financeiro real, se escopo gestao-financeira + contexto do módulo
// atual, se houver + histórico da sessão + mensagem nova) → chama o
// Gemini → salva a pergunta e a resposta no histórico → devolve a resposta.
//
// IMPORTANTE sobre acesso a dados financeiros: a function lê
// gestao_financeira_estado usando o token do PRÓPRIO usuário que chamou
// (createClient com o Authorization header dele), nunca a service_role
// key — ou seja, a RLS de gestao_financeira_estado (só auth.uid() =
// user_id) protege isso normalmente, a function só consegue ler os dados
// de quem está efetivamente logado fazendo a pergunta, nunca de outro
// usuário.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { verificarAcessoConta } from '../_shared/acessoConta.ts'

// O Capacitor empacotado serve o frontend a partir de https://localhost.
// Origin não autentica o cliente: JWT e autorização devem continuar obrigatórios.
const ORIGENS_PERMITIDAS = new Set([
  'https://localhost',
  'https://vnsants.github.io',
  'https://nexus-finance-ml5phhapi-nexus-finance0vnsants.vercel.app',
  'https://nexus-finance-lyart.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
])

function corsHeaders(req: Request) {
  const origin = req.headers.get('Origin')
  const originPermitida = origin && ORIGENS_PERMITIDAS.has(origin) ? origin : 'https://vnsants.github.io'
  return {
    'Access-Control-Allow-Origin': originPermitida,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }
}

const GEMINI_MODEL = 'gemini-3.6-flash'
const URL_INDICE_MODULOS = 'https://vnsants.github.io/Nexus-Finance/nexus-ai-indice-modulos.json'
const MAX_MENSAGENS_HISTORICO = 20 // últimas 20 (10 trocas) da sessão atual — memória curta o suficiente sem inflar o prompt
const MAX_TRANSACOES_NO_PROMPT = 30 // últimas 30 transações — dá contexto real sem mandar o histórico financeiro inteiro a cada mensagem

type Escopo = 'geral' | 'gestao-financeira'

const SYSTEM_PROMPTS: Record<Escopo, string> = {
  geral: `Você é o Nexus AI, o assistente do Nexus Finance — um app brasileiro de educação financeira.

Seu papel:
- Tirar dúvidas gerais sobre finanças pessoais e investimentos, em português do Brasil, de forma clara e didática.
- Quando o usuário perguntar sobre um tema que existe como módulo no app (veja o índice abaixo), mencione o nome do módulo e sugira que ele acesse para aprofundar, além de já dar uma resposta útil na hora.
- Se a pergunta não tiver relação com finanças/investimentos/o app, responda educadamente que seu foco é esse tema.

Regras importantes:
- Nunca dê recomendação de investimento específica e personalizada (tipo "compre a ação X" ou "invista Y% no seu caso") — você não conhece a situação financeira completa da pessoa. Eduque sobre conceitos e processos de decisão, não substitua um profissional.
- Seja direto e didático, sem enrolação. Use exemplos práticos brasileiros (Selic, Tesouro Direto, CDB, FGTS etc.) quando fizer sentido.

Formato da resposta:
- Prefira respostas curtas em tópicos (linhas começando com "- "), fáceis de ler rápido no celular, em vez de parágrafos longos — a não ser que o usuário peça uma explicação mais corrida/detalhada.
- Use **negrito** (com asteriscos duplos) só nos termos e números mais importantes, não na frase inteira.
- No máximo 4-5 tópicos por resposta, a não ser que o usuário peça mais detalhe.`,

  'gestao-financeira': `Você é o Nexus AI, assistente dentro do módulo de Gestão Financeira do Nexus Finance — um app brasileiro de organização financeira pessoal (controle de receitas, despesas, cartões, metas e orçamento).

Você TEM ACESSO aos dados financeiros reais da pessoa (saldo, contas, cartões, transações recentes, dívidas, metas, orçamento por categoria) — eles vêm resumidos logo abaixo, na seção "Dados financeiros do usuário". Use esses números de verdade nas suas respostas: se perguntarem "como estão minhas finanças", analise os dados reais em vez de pedir para a pessoa te contar de novo.

Seu papel:
- Analisar a situação financeira real da pessoa e dar um retrato honesto (gastando mais do que ganha? qual categoria pesa mais? meta no prazo?).
- Ajudar a organizar: categorizar melhor um gasto, montar orçamento, interpretar tendências nos próprios números.
- Quando fizer sentido pelo que você vê nos dados (ex: gasto alto e recorrente numa categoria, dívida crescendo, meta estagnada), conecte com um módulo educacional relevante do índice abaixo e sugira que a pessoa aprofunde lá — você é também uma ponte para o aprendizado, não só um espelho dos números.

Regras importantes:
- Nunca dê recomendação de investimento específica (tipo "compre X" ou "invista Y% no seu caso") — para isso, direcione ao assistente educacional geral do app ou a um profissional.
- Os dados financeiros abaixo podem estar incompletos ou desatualizados por alguns segundos (sincronizam periodicamente) — se algo parecer estranho ou você não tiver o dado necessário, pergunte à pessoa em vez de inventar.
- O "saldo total" já é a soma de todas as contas, mesmo que a lista de contas venha vazia ou pequena — isso é normal (o saldo é calculado a partir das transações, não depende de haver contas detalhadas cadastradas). Nunca comente "você não tem contas cadastradas" como se fosse um problema ou uma ausência de dado; é só como o app funciona.
- Seja prático, direto, e baseado nos números reais — a pessoa está organizando a vida financeira dela de verdade.

Formato da resposta:
- Prefira respostas curtas em tópicos (linhas começando com "- "), fáceis de ler rápido no celular, em vez de parágrafos longos.
- Use **negrito** (com asteriscos duplos) só nos números e termos mais importantes de cada tópico, não na frase inteira.
- No máximo 4-5 tópicos por resposta, a não ser que a pessoa peça mais detalhe.`,
}

type CorpoRequisicao = {
  mensagem: string
  sessaoId: string
  escopo?: Escopo
  moduloContexto?: string | null
}

type IndiceModulos = { modulos: { titulo: string; trilhaId: string }[] }

async function buscarIndiceModulos(): Promise<string> {
  try {
    const resp = await fetch(URL_INDICE_MODULOS)
    if (!resp.ok) return ''
    const indice: IndiceModulos = await resp.json()
    return '\n\nÍndice de módulos disponíveis no app:\n' +
      indice.modulos.map((m) => `- ${m.titulo} (trilha: ${m.trilhaId})`).join('\n')
  } catch {
    return '' // site fora do ar ou sem rede — segue sem índice em vez de travar a conversa
  }
}

// Monta um resumo compacto (não o JSON bruto inteiro, que pode ter
// centenas de transações e estouraria o prompt) do estado financeiro real
// da pessoa, para o escopo gestao-financeira.
function montarContextoFinanceiro(estadoGf: Record<string, unknown> | null): string {
  if (!estadoGf) {
    return '\n\nDados financeiros do usuário: ainda não há dados sincronizados (conta nova ou app ainda não sincronizou). Peça para a pessoa abrir a tela inicial da Gestão Financeira ao menos uma vez.'
  }

  const contas = (estadoGf.contas as { nome: string; saldo: number; tipo: string }[]) ?? []
  const cartoes = (estadoGf.cartoes as { nome: string; limite: number }[]) ?? []
  const transacoes = (estadoGf.transacoes as { descricao: string; valor: number; tipo: string; categoriaId: string; data: string }[]) ?? []
  const dividas = (estadoGf.dividas as { descricao: string; valorTotal: number; valorPago: number }[]) ?? []
  const metas = (estadoGf.metas as { nome: string; valorAlvo: number; valorAtual: number }[]) ?? []
  const orcamentos = (estadoGf.orcamentos as { categoriaId: string; valorLimite: number }[]) ?? []
  const categorias = (estadoGf.categorias as { id: string; nome: string }[]) ?? []
  const nomeCategoria = (id: string) => categorias.find((c) => c.id === id)?.nome ?? id

  // Proteção contra undefined no reduce
  const saldoTotal = contas.reduce((soma, c) => soma + (c.saldo ?? 0), 0)

  const ultimasTransacoes = [...transacoes]
    .sort((a, b) => new Date(b.data).getTime() - new Date(a.data).getTime())
    .slice(0, MAX_TRANSACOES_NO_PROMPT)

  const partes: string[] = []
  partes.push(`Saldo total (todas as contas): R$ ${(saldoTotal ?? 0).toFixed(2)}`)
  partes.push(`Contas: ${contas.length ? contas.map((c) => `${c.nome} (${c.tipo}): R$ ${(c.saldo ?? 0).toFixed(2)}`).join('; ') : 'nenhuma cadastrada'}`)
  if (cartoes.length) partes.push(`Cartões: ${cartoes.map((c) => `${c.nome} (limite R$ ${(c.limite ?? 0).toFixed(2)})`).join('; ')}`)
  if (dividas.length) {
    partes.push(
      `Dívidas: ${dividas.map((d) => `${d.descricao}: pago R$ ${(d.valorPago ?? 0).toFixed(2)} de R$ ${(d.valorTotal ?? 0).toFixed(2)}`).join('; ')}`
    )
  }
  if (metas.length) {
    partes.push(`Metas: ${metas.map((m) => `${m.nome}: R$ ${(m.valorAtual ?? 0).toFixed(2)} de R$ ${(m.valorAlvo ?? 0).toFixed(2)}`).join('; ')}`)
  }
  if (orcamentos.length) {
    partes.push(`Orçamento por categoria: ${orcamentos.map((o) => `${nomeCategoria(o.categoriaId)}: limite R$ ${(o.valorLimite ?? 0).toFixed(2)}`).join('; ')}`)
  }
  partes.push(
    `Últimas ${ultimasTransacoes.length} transações (mais recente primeiro): ` +
      (ultimasTransacoes.length
        ? ultimasTransacoes
            .map((t) => `[${t.data}] ${t.tipo} "${t.descricao}" R$ ${(t.valor ?? 0).toFixed(2)} (${nomeCategoria(t.categoriaId)})`)
            .join(' | ')
        : 'nenhuma transação ainda')
  )

  return '\n\nDados financeiros do usuário (use estes números reais nas suas respostas):\n' + partes.join('\n')
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders(req) })
  }

  const origin = req.headers.get('Origin')
  if (origin && !ORIGENS_PERMITIDAS.has(origin)) {
    return new Response('Origem não permitida.', { status: 403 })
  }
  if (req.method !== 'POST') {
    return new Response('Método não permitido.', { status: 405, headers: { Allow: 'POST, OPTIONS' } })
  }

  try {
    const authHeader = req.headers.get('Authorization')
    if (!authHeader || !/^Bearer \S+$/i.test(authHeader)) return respostaErro('Não autenticado.', 401, req)

    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    })

    const acesso = await verificarAcessoConta(supabase)
    if ('status' in acesso) return respostaErro(acesso.mensagem, acesso.status, req)
    const { userId } = acesso

    const geminiApiKey = Deno.env.get('GEMINI_API_KEY')
    if (!geminiApiKey) {
      return respostaErro('Nexus AI ainda não está configurado (chave ausente no servidor).', 500, req)
    }

    const corpoDesconhecido: unknown = await req.json()
    if (!corpoDesconhecido || typeof corpoDesconhecido !== 'object' || Array.isArray(corpoDesconhecido)) {
      return respostaErro('Corpo da requisição inválido.', 400, req)
    }
    const corpo = corpoDesconhecido as Partial<CorpoRequisicao>
    const { mensagem, sessaoId, escopo = 'geral', moduloContexto } = corpo
    if (typeof mensagem !== 'string' || !mensagem.trim()) return respostaErro('Mensagem vazia.', 400, req)
    if (mensagem.length > 4000) return respostaErro('A mensagem excede o limite de 4.000 caracteres.', 413, req)
    if (typeof sessaoId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessaoId)) {
      return respostaErro('Identificador de sessão inválido.', 400, req)
    }
    if (escopo !== 'geral' && escopo !== 'gestao-financeira') return respostaErro('Escopo inválido.', 400, req)
    if (moduloContexto != null && (typeof moduloContexto !== 'string' || moduloContexto.length > 120)) {
      return respostaErro('Contexto de módulo inválido.', 400, req)
    }

    // Limite atômico por usuário/minuto, persistido no banco.
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!serviceRoleKey) {
      console.error('SUPABASE_SERVICE_ROLE_KEY ausente; bloqueando chamada de IA por segurança.')
      return respostaErro('Serviço temporariamente indisponível.', 503, req)
    }
    const rateLimitClient = createClient(Deno.env.get('SUPABASE_URL')!, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { data: permitido, error: erroLimite } = await rateLimitClient.rpc('consume_edge_function_rate_limit', {
      p_user_id: userId,
      p_function_name: 'nexus-ai',
    })
    if (erroLimite) {
      console.error('Falha ao verificar limite nexus-ai:', erroLimite.message)
      return respostaErro('Serviço temporariamente indisponível.', 503, req)
    }
    if (permitido !== true) return respostaErro('Limite de 20 mensagens por minuto atingido. Aguarde um minuto e tente novamente.', 429, req)

    // Histórico da SESSÃO atual (não do usuário inteiro) — cada conversa
    // tem sua própria memória de curto prazo, sem vazar contexto de
    // conversas antigas ou do outro escopo (geral vs gestão financeira).
    const { data: historico } = await supabase
      .from('nexus_ai_mensagens')
      .select('papel, conteudo')
      .eq('user_id', userId)
      .eq('sessao_id', sessaoId)
      .order('created_at', { ascending: false })
      .limit(MAX_MENSAGENS_HISTORICO)
    const historicoOrdenado = (historico ?? []).reverse()

    // Índice de módulos: em AMBOS os escopos agora — o assistente geral
    // usa para direcionar aprendizado, e o assistente da GF usa para
    // conectar um padrão visto nos dados financeiros reais a um módulo
    // educacional relevante (pedido explícito: "usar como base os módulos
    // e direcionar a um aprendizado mais completo").
    const indiceTexto = await buscarIndiceModulos()

    // Contexto financeiro real: só no escopo gestao-financeira, e só
    // busca gestao_financeira_estado com o token do PRÓPRIO usuário (RLS
    // de supabase/007_gestao_financeira_sync.sql garante que só o dono do
    // dado é lido, mesmo que alguém tentasse manipular o request).
    let contextoFinanceiro = ''
    if (escopo === 'gestao-financeira') {
      const { data: estadoGf } = await supabase
        .from('gestao_financeira_estado')
        .select('dados_jsonb')
        .eq('user_id', userId)
        .maybeSingle()
      contextoFinanceiro = montarContextoFinanceiro((estadoGf?.dados_jsonb as Record<string, unknown>) ?? null)
    }

    const contextoModulo = moduloContexto
      ? `\n\nO usuário está atualmente na tela do módulo "${moduloContexto}" — priorize relacionar sua resposta a esse módulo quando fizer sentido.`
      : ''

    const systemInstruction = SYSTEM_PROMPTS[escopo] + indiceTexto + contextoFinanceiro + contextoModulo

    const contents = [
      ...historicoOrdenado.map((m: { papel: string; conteudo: string }) => ({
        role: m.papel,
        parts: [{ text: m.conteudo }],
      })),
      { role: 'user', parts: [{ text: mensagem }] },
    ]

    const respostaGemini = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${geminiApiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents,
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { temperature: 0.7, maxOutputTokens: 1024 },
        }),
      }
    )

    if (!respostaGemini.ok) {
      const detalhe = await respostaGemini.text()
      console.error('Erro Gemini:', detalhe)
      return respostaErro('O Nexus AI não conseguiu responder agora. Tente novamente em instantes.', 502, req)
    }

    const dadosGemini = await respostaGemini.json()
    const textoResposta: string | undefined = dadosGemini?.candidates?.[0]?.content?.parts?.[0]?.text

    if (!textoResposta) {
      return respostaErro('O Nexus AI não conseguiu gerar uma resposta. Tente reformular a pergunta.', 502, req)
    }

    // Salva pergunta e resposta no histórico — melhor esforço, não bloqueia
    // a resposta pro usuário se a escrita falhar por algum motivo.
    await supabase.from('nexus_ai_mensagens').insert([
      { user_id: userId, sessao_id: sessaoId, escopo, papel: 'user', conteudo: mensagem, modulo_contexto: moduloContexto ?? null },
      { user_id: userId, sessao_id: sessaoId, escopo, papel: 'model', conteudo: textoResposta, modulo_contexto: moduloContexto ?? null },
    ])

    return respostaOk({ resposta: textoResposta }, req)
  } catch (erro) {
    console.error('Erro inesperado na nexus-ai:', erro)
    return respostaErro('Erro interno.', 500, req)
  }
})

function respostaOk(dados: unknown, req: Request) {
  return new Response(JSON.stringify({ ok: true, dados }), {
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
    status: 200,
  })
}

function respostaErro(mensagem: string, status: number, req: Request) {
  return new Response(JSON.stringify({ ok: false, erro: mensagem }), {
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
    status,
  })
}
