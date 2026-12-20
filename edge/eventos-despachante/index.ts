// Edge `eventos-despachante`: entrega a outbox aos destinos, assinada.
// Chamada pelo cron (pg_cron + pg_net) a cada minuto com `x-cron-secret`.
// Segredo do cron: o valor de `promo_eventos_cron_secret` no Vault, conferido pelo banco
// (eventos_cron_valido) — o mesmo que o job do pg_cron lê, então não há cópia para
// ficar fora de sincronia. PROMO_EVENTOS_CRON_SECRET, se existir, também vale.
// Segredos de destino: um por destino (nome em evento_destinos.segredo_env).
// O segredo do destino pode guardar várias chaves com nome ({"ativa":"...","proxima":"..."});
// a usada é a de evento_destinos.nome_chave.
// Deploy com verify_jwt = false (a autenticação é o x-cron-secret).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { criarFilaSupabase, criarHandlerDespachante } from '../_shared/promo-tarefas/eventos.ts';

// Só variáveis com o prefixo do kit podem ser lidas como segredo de destino.
const segredoDe = (nome: string) => (nome.startsWith('PROMO_EVENTOS_') ? Deno.env.get(nome) : undefined);

// Dentro do guarda: assim o módulo pode ser importado em teste sem subir porta
// nem exigir SUPABASE_URL (EX-03).
if (import.meta.main) {
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  Deno.serve(criarHandlerDespachante({
    segredoCron: Deno.env.get('PROMO_EVENTOS_CRON_SECRET'),
    validarCron: async (token) => {
      const { data, error } = await supabase.rpc('eventos_cron_valido', { p_token: token });
      return !error && data === true;
    },
    fila: criarFilaSupabase(supabase),
    segredoDe,
  }));
}
