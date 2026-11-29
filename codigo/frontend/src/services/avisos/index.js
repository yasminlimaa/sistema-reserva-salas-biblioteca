import { criarClienteHttp } from '../api/client.js'
import { apiUrls } from '../api/config.js'
import { isoParaDataHoraFortaleza } from '../api/fortaleza.js'
import { disponibilidadeProvider } from '../disponibilidade/index.js'
import { listarAvisos, contarAvisosNaoLidos } from '../reservas/mock.js'

const cliente = criarClienteHttp(apiUrls.notificacoes)
export function criarProvedorAvisos(nome = disponibilidadeProvider.nome) {
  if (nome === 'mock') return {
    nome,
    async consultar({ usuario }) {
      const [avisos, naoLidos] = await Promise.all([listarAvisos(usuario.id), contarAvisosNaoLidos(usuario.id)])
      return { avisos: avisos.slice(0, 3), naoLidos }
    },
  }
  if (nome !== 'api') throw new Error('Provedor de avisos inválido.')
  return {
    nome,
    async listarPagina({ token, sinal, limite = 20, offset = 0 }) {
      if (!token) throw new Error('Entre novamente para consultar os avisos.')
      const lista = await cliente.get('/avisos', { token, sinal, query: { limite, offset } })
      return { ...lista, avisos: lista.avisos.map((aviso) => ({ ...aviso, criadoEm: isoParaDataHoraFortaleza(aviso.criadoEm) })) }
    },
    async consultar({ token, sinal }) {
      if (!token) throw new Error('Entre novamente para consultar os avisos.')
      const [lista, contagem] = await Promise.all([
        cliente.get('/avisos', { token, sinal, query: { limite: 3, offset: 0 } }),
        cliente.get('/avisos/nao-lidos/contagem', { token, sinal }),
      ])
      return { avisos: lista.avisos.map((aviso) => ({ ...aviso, criadoEm: isoParaDataHoraFortaleza(aviso.criadoEm) })), naoLidos: contagem.nao_lidos }
    },
    async marcarLido({ token, id }) {
      if (!token) throw new Error('Entre novamente para marcar o aviso como lido.')
      return cliente.post(`/avisos/${encodeURIComponent(id)}/leitura`, undefined, { token })
    },
  }
}
export const avisosProvider = criarProvedorAvisos()
