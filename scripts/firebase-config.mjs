export function validarConfigFirebaseAndroid(raw) {
  const config = JSON.parse(raw)
  const projectMatches = config.project_info?.project_id === 'nexus-finance-45c9e'
  const packageMatches = config.client?.some(
    (client) => client.client_info?.android_client_info?.package_name === 'com.nexusfinance.app',
  )
  if (!projectMatches || !packageMatches) {
    throw new Error('A configuração Firebase não corresponde ao projeto/app Android esperado.')
  }
  return raw
}
