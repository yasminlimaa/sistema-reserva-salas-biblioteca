import { criarClienteHttp } from '../api/client.js'
import { apiUrls } from '../api/config.js'

const cliente = criarClienteHttp(apiUrls.usuarios)
export const consultarPerfil = (token, sinal) => cliente.get('/auth/me', { token, sinal })
export const atualizarPerfil = (token, dados) => cliente.patch('/auth/me', dados, { token })
export const alterarSenha = (token, senhaAtual, novaSenha) => cliente.post('/auth/me/senha', { senha_atual: senhaAtual, nova_senha: novaSenha }, { token })
