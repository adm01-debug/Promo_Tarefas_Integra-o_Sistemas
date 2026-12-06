// Edge `tarefas-inbox` do sistema dono das tarefas. Deploy com verify_jwt = false
// (a autenticação é a assinatura HMAC). Segredo: PROMO_TAREFAS_WEBHOOK_SECRETS.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { lerSegredos } from '../_shared/promo-tarefas/assinatura.ts';
import { criarBancoSupabase } from '../_shared/promo-tarefas/bancoSupabase.ts';
import { criarHandlerInbox } from '../_shared/promo-tarefas/inbox.ts';

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

Deno.serve(criarHandlerInbox({
  segredos: lerSegredos(Deno.env.get('PROMO_TAREFAS_WEBHOOK_SECRETS')),
  banco: criarBancoSupabase(supabase),
}));
