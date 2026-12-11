/**
 * `exigirColaboradorAtivo()` (E039): quem saiu do DP não entra em sistema
 * nenhum, e status que o kit não conhece também não entra.
 *
 *   deno test --node-modules-dir=none edge/_shared/promo-chaves/sessao.test.ts
 */
import { assertEquals } from 'jsr:@std/assert@1';
import { STATUS_QUE_ENTRAM, exigirColaboradorAtivo } from './sessao.ts';

const ID = '7b2f1c54-8f3a-4a0e-9c21-0d7e4b6a1f90';
const AGORA = Date.parse('2026-12-11T07:00:00Z');

Deno.test('ativo entra', () => {
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: ID, status: 'ativo' }, AGORA), {
    ok: true,
    dpColaboradorId: ID,
    status: 'ativo',
  });
});

Deno.test('todo status da lista de entrada entra', () => {
  for (const status of STATUS_QUE_ENTRAM) {
    const r = exigirColaboradorAtivo({ dp_colaborador_id: ID, status }, AGORA);
    assertEquals(r.ok, true, status);
  }
});

Deno.test('desligado não entra', () => {
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: ID, status: 'desligado' }, AGORA), {
    ok: false,
    motivo: 'colaborador_desligado',
  });
});

Deno.test('pendente ainda não entra', () => {
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: ID, status: 'pendente' }, AGORA), {
    ok: false,
    motivo: 'colaborador_pendente',
  });
});

Deno.test('sem colaborador identificado é não', () => {
  assertEquals(exigirColaboradorAtivo(null, AGORA), { ok: false, motivo: 'sem_colaborador' });
  assertEquals(exigirColaboradorAtivo({ status: 'ativo' }, AGORA), { ok: false, motivo: 'sem_colaborador' });
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: '', status: 'ativo' }, AGORA), {
    ok: false,
    motivo: 'sem_colaborador',
  });
});

Deno.test('sem status é não', () => {
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: ID }, AGORA), { ok: false, motivo: 'sem_status' });
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: ID, status: '  ' }, AGORA), {
    ok: false,
    motivo: 'sem_status',
  });
});

Deno.test('status que o kit não conhece é não (fail-closed)', () => {
  assertEquals(exigirColaboradorAtivo({ dp_colaborador_id: ID, status: 'licenca_nova' }, AGORA), {
    ok: false,
    motivo: 'status_desconhecido',
  });
});

Deno.test('data de desligamento vencida ganha do status desatualizado', () => {
  assertEquals(
    exigirColaboradorAtivo({ dp_colaborador_id: ID, status: 'ativo', data_desligamento: '2026-12-05' }, AGORA),
    { ok: false, motivo: 'colaborador_desligado' },
  );
});

Deno.test('desligamento futuro ainda entra (último dia trabalhado)', () => {
  const r = exigirColaboradorAtivo(
    { dp_colaborador_id: ID, status: 'ativo', data_desligamento: '2026-12-31' },
    AGORA,
  );
  assertEquals(r.ok, true);
});

Deno.test('data de desligamento no próprio dia ainda entra até o fim do dia', () => {
  const r = exigirColaboradorAtivo(
    { dp_colaborador_id: ID, status: 'ativo', data_desligamento: '2026-12-11' },
    AGORA,
  );
  assertEquals(r.ok, true);
});

Deno.test('status vem normalizado em maiúscula/espaco', () => {
  const r = exigirColaboradorAtivo({ dp_colaborador_id: ID, status: ' ATIVO ' }, AGORA);
  assertEquals(r, { ok: true, dpColaboradorId: ID, status: 'ativo' });
});
