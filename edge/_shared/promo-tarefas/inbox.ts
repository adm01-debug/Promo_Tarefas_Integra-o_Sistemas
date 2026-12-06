/**
 * tarefas-inbox — recebe os eventos da malha e cria/conclui tarefas pelas regras.
 *
 * Envelope (o mesmo do kit de eventos, RB-004):
 *   { "evento_id": uuid, "tipo": "pagamento.solicitado", "origem": "supply", "dados": { ... } }
 *
 * Três travas contra duplicata (anexo de tarefas §2.3), todas na função SQL:
 *   1. `tarefa_inbox.evento_id` único → o mesmo evento reenviado responde 200 e não faz nada;
 *   2. `tarefas.chave_idempotencia` única (`regra:chave_de_negocio`) → dois eventos do mesmo fato, uma tarefa;
 *   3. conclusão por evento só mexe em tarefa aberta → o segundo "efetuado" não reabre nem duplica.
 */
import type { BancoTarefas } from './banco.ts';
import { json, lerPostAssinado, UUID } from './http.ts';

export function criarHandlerInbox(opts: {
  segredos: string[];
  banco: BancoTarefas;
  agoraMs?: () => number;
  logErro?: (...args: unknown[]) => void;
}): (req: Request) => Promise<Response> {
  return async (req) => {
    const lido = await lerPostAssinado(req, opts.segredos, opts.agoraMs?.());
    if ('resposta' in lido) return lido.resposta;
    const { evento_id, tipo, origem } = lido.corpo;
    const dados = lido.corpo.dados ?? {};
    if (typeof evento_id !== 'string' || !UUID.test(evento_id)) return json({ erro: 'evento_id_invalido' }, 400);
    if (typeof tipo !== 'string' || !/^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(tipo)) return json({ erro: 'tipo_invalido' }, 400);
    if (typeof dados !== 'object' || dados === null || Array.isArray(dados)) return json({ erro: 'dados_invalidos' }, 400);
    try {
      const resultado = await opts.banco.processarEvento({
        evento_id,
        tipo,
        origem: typeof origem === 'string' ? origem : null,
        dados: dados as Record<string, unknown>,
      });
      return json({ ok: true, ...resultado });
    } catch (erro) {
      // 500 = o remetente tenta de novo; a trava 1 garante que a nova tentativa não duplica.
      (opts.logErro ?? console.error)('tarefas-inbox: falha ao processar', evento_id, erro);
      return json({ erro: 'falha_ao_processar' }, 500);
    }
  };
}
