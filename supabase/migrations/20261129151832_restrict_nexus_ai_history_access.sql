-- As permissões atuais por dono continuam valendo, inclusive para administradores.
-- Uma política restritiva também protege o histórico acessado direto pelo PostgREST.
create policy nexus_ai_historico_acesso_disponivel
  on public.nexus_ai_mensagens as restrictive for all to authenticated
  using (
    (select auth.jwt() ->> 'is_anonymous') is distinct from 'true'
    and exists (
      select 1
      from public.profiles as perfil
      join public.app_config as config on config.id
      where perfil.id = (select auth.uid())
        and perfil.status = 'ativo'
        and (not config.modo_manutencao or perfil.role = 'admin')
    )
  );
