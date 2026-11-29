export function perfilEhAdminAtivo(perfil) {
  return perfil?.role === 'admin' && perfil?.status === 'ativo'
}
