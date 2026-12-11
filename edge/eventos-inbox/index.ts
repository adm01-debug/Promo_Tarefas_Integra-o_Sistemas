// Edge `eventos-inbox`: recebedor genérico da malha (grava em evento_inbox sem duplicar).
// Deploy com verify_jwt = false (a autenticação é a assinatura HMAC).
// Segredo: PROMO_EVENTOS_WEBHOOK_SECRETS (vários separados por vírgula = rotação).
// Contrato: PROMO_EVENTOS_CONTRATO = off (padrão) | avisar | exigir (contratos/registro.json).
import { createClient } from 'npm:@supabase/supabase-js@2';
import { lerSegredos } from '../_shared/promo-tarefas/assinatura.ts';
import { criarCaixaSupabase, criarHandlerRecebedor, lerModoContrato } from '../_shared/promo-tarefas/eventos.ts';

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

Deno.serve(criarHandlerRecebedor({
  segredos: lerSegredos(Deno.env.get('PROMO_EVENTOS_WEBHOOK_SECRETS')),
  caixa: criarCaixaSupabase(supabase),
  // PROMO_EVENTOS_CONTRATO: off (padrao, nada muda) | avisar (log) | exigir (422).
  modoContrato: lerModoContrato(Deno.env.get('PROMO_EVENTOS_CONTRATO')),
}));
