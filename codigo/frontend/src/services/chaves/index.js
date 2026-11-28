import { criarClienteHttp } from '../api/client.js'
import { apiUrls } from '../api/config.js'
import { disponibilidadeProvider } from '../disponibilidade/index.js'
import * as mock from '../reservas/chaves.js'

const cliente = criarClienteHttp(apiUrls.chaves)
export function criarProvedorChaves(nome = disponibilidadeProvider.nome) {
  if (nome === 'mock') return {
    listar: ({ data }) => mock.listarServicoChavesDoDia(data),
    retirar: ({ id, usuario }) => mock.registrarRetiradaChave(id, usuario.nome),
    devolver: ({ id, usuario }) => mock.registrarDevolucaoChave(id, usuario.nome),
    historico: async ({ item }) => item,
  }
  if (nome !== 'api') throw new Error('Provedor de Chaves inválido.')
  function opcoes(token, sinal) {
    if (!token) throw new Error('Entre novamente para acessar Chaves.')
    return { token, sinal }
  }
  return {
    async listar({ data, token, sinal }) {
      return (await cliente.get('/chaves/dia', { ...opcoes(token, sinal), query: { data } })).chaves
    },
    retirar: ({ id, token }) => cliente.post(`/chaves/reservas/${encodeURIComponent(id)}/retirada`, undefined, opcoes(token)),
    devolver: ({ id, token }) => cliente.post(`/chaves/reservas/${encodeURIComponent(id)}/devolucao`, undefined, opcoes(token)),
    async historico({ item, token }) {
      if (!item.reservaId) return item
      const status = await cliente.get(`/chaves/reservas/${encodeURIComponent(item.reservaId)}/historico`, opcoes(token))
      return { ...item, historico: status.historico }
    },
  }
}
export const chavesProvider = criarProvedorChaves()
