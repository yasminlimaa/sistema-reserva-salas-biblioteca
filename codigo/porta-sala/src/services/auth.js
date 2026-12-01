const base = (import.meta.env?.VITE_USUARIOS_API_URL || '/api/usuarios').replace(/\/$/, '')

export async function entrarFuncionario(email, senha) {
  const resposta = await fetch(`${base}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: email.trim().toLowerCase(), senha, perfil: 'funcionario' }),
  })
  const dados = await resposta.json().catch(() => ({}))
  if (!resposta.ok || dados.usuario?.perfil !== 'funcionario' || dados.usuario?.ativo !== true || typeof dados.token !== 'string' || !dados.token.trim()) {
    throw new Error('Não foi possível entrar. Confira as credenciais de funcionário.')
  }
  return dados.token
}

export async function encerrarSessao(token) {
  await fetch(`${base}/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })
}
