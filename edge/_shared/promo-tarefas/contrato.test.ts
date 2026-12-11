/**
 * Contrato de evento (E013): o registro central reprova o que hoje chega errado.
 * Teste puro — sem banco, sem rede:
 *
 *   deno test --node-modules-dir=none edge/_shared/promo-tarefas/contrato.test.ts
 */
import { assert, assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { registroDo, tiposRegistrados, validarContrato } from './contrato.ts';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const AGORA = '2026-12-11T12:00:00Z';

function erro(r: { erros: string[] }): string {
  return r.erros.join(' | ');
}

Deno.test('o registro tem os 25 contratos da espinha e dos acrescimos', () => {
  const tipos = tiposRegistrados();
  assertEquals(tipos.length, 25);
  for (
    const t of [
      'orcamento.criado', 'pedido.criado', 'os.aberta', 'os.fechada', 'compra.emitida',
      'coleta.realizada', 'triagem.ok', 'gravacao.concluida', 'manuseio.concluido',
      'nf.autorizada', 'romaneio.pronto', 'pedido.despachado', 'pedido.entregue',
      'champions.pedido.status',
      'tarefa.criada', 'tarefa.atualizada', 'tarefa.concluida', 'tarefa.cancelada',
      'pedido.cancelado', 'pedido.alterado', 'produto.variante.indisponivel',
      'pagamento.efetuado', 'ocorrencia.aberta', 'acesso.provisionar', 'acesso.revogar',
    ]
  ) {
    assert(tipos.includes(t), `faltou ${t} no registro`);
  }
});

Deno.test('cada contrato diz quem e o dono e para quem vai', () => {
  for (const tipo of tiposRegistrados()) {
    const r = registroDo(tipo, 1)!;
    assert(r.dono.length > 0, `${tipo} sem dono`);
    assert(r.destinos.length > 0, `${tipo} sem destino`);
  }
});

Deno.test('tipo ou versao sem contrato registrado levanta erro (nunca passa calado)', () => {
  assertThrows(() => validarContrato('pedido.inventado', 1, { ids: {}, dados: {} }), Error, 'contrato_nao_registrado');
  assertThrows(() => validarContrato('pedido.criado', 7, { ids: {}, dados: {} }), Error, 'contrato_nao_registrado');
});

// --- pedido.criado: o evento 9, que hoje chega ao Supply sem valor nem prazo ---
const PEDIDO_CRIADO = {
  ids: { champions_pedido_id: UUID_A, champions_item_id: UUID_B, singu_empresa_id: UUID_A },
  dados: {
    numero: 'PED-1001', valor_total: 2500.5, prazo_dias: 15,
    item: { gifts_produto_id: UUID_B, quantidade: 100 },
  },
};

Deno.test('pedido.criado com todos os ids e aprovado', () => {
  const r = validarContrato('pedido.criado', 1, PEDIDO_CRIADO);
  assertEquals(r.ok, true, erro(r));
});

Deno.test('pedido.criado sem champions_pedido_id e reprovado', () => {
  const sem = { ...PEDIDO_CRIADO, ids: { champions_item_id: UUID_B, singu_empresa_id: UUID_A } };
  const r = validarContrato('pedido.criado', 1, sem);
  assertEquals(r.ok, false);
  assert(erro(r).includes('champions_pedido_id'), erro(r));
});

Deno.test('pedido.criado sem valor nem prazo e reprovado (foi o que travou 284 itens na triagem)', () => {
  const r = validarContrato('pedido.criado', 1, {
    ids: PEDIDO_CRIADO.ids,
    dados: { numero: 'PED-1001', item: { gifts_produto_id: UUID_B, quantidade: 100 } },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('valor_total'), erro(r));
  assert(erro(r).includes('prazo_dias'), erro(r));
});

// --- rateio de frete por peso: sem peso por item nao ha fonte ---
Deno.test('romaneio.pronto sem peso_kg no item e reprovado', () => {
  const base = {
    ids: { champions_pedido_id: UUID_A },
    dados: { romaneio_id: 'ROM-9', volumes: 3, itens: [{ champions_item_id: UUID_B, quantidade: 100 }] },
  };
  const r = validarContrato('romaneio.pronto', 1, base);
  assertEquals(r.ok, false);
  assert(erro(r).includes('peso_kg'), erro(r));

  const comPeso = structuredClone(base);
  (comPeso.dados.itens[0] as Record<string, unknown>).peso_kg = 42.5;
  assertEquals(validarContrato('romaneio.pronto', 1, comPeso).ok, true);
});

Deno.test('coleta.realizada tambem exige peso_kg por item', () => {
  const r = validarContrato('coleta.realizada', 1, {
    ids: { loggi_coleta_id: UUID_A, supply_pedido_compra_id: UUID_B },
    dados: { coletado_em: AGORA, itens: [{ champions_item_id: UUID_B, quantidade: 10 }] },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('peso_kg'), erro(r));
});

// --- entrega em remessas: RN-10 (vencimento conta da entrega completa) ---
const ENTREGUE = {
  ids: { champions_pedido_id: UUID_A, loggi_entrega_id: UUID_B },
  dados: {
    remessa_id: 'REM-1', entregue_em: AGORA, entrega_total: false,
    itens: [{ champions_item_id: UUID_B, quantidade: 40 }],
  },
};

Deno.test('pedido.entregue com remessa_id e entrega_total e aprovado', () => {
  const r = validarContrato('pedido.entregue', 1, ENTREGUE);
  assertEquals(r.ok, true, erro(r));
});

Deno.test('pedido.entregue sem remessa_id e reprovado', () => {
  const { remessa_id: _, ...dados } = ENTREGUE.dados;
  const r = validarContrato('pedido.entregue', 1, { ids: ENTREGUE.ids, dados });
  assertEquals(r.ok, false);
  assert(erro(r).includes('remessa_id'), erro(r));
});

Deno.test('pedido.entregue sem entrega_total e reprovado', () => {
  const { entrega_total: _, ...dados } = ENTREGUE.dados;
  const r = validarContrato('pedido.entregue', 1, { ids: ENTREGUE.ids, dados });
  assertEquals(r.ok, false);
  assert(erro(r).includes('entrega_total'), erro(r));
});

Deno.test('pedido.despachado exige as mesmas tres coisas', () => {
  const r = validarContrato('pedido.despachado', 1, {
    ids: { champions_pedido_id: UUID_A, loggi_entrega_id: UUID_B },
    dados: { despachado_em: AGORA },
  });
  assertEquals(r.ok, false);
  for (const campo of ['remessa_id', 'entrega_total', 'itens']) {
    assert(erro(r).includes(campo), `${campo} deveria ser exigido: ${erro(r)}`);
  }
});

// --- cancelamento: quem gastou precisa saber o que fazer com o sinal ---
Deno.test('pedido.cancelado sem custo_incorrido e reprovado', () => {
  const r = validarContrato('pedido.cancelado', 1, {
    ids: { champions_pedido_id: UUID_A, champions_item_id: UUID_B },
    dados: { fase_em_que_cancelou: 'compra', motivo: 'cliente desistiu', destino_do_sinal: 'retido' },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('custo_incorrido'), erro(r));
});

Deno.test('pedido.cancelado com custo zero e aprovado (0 vale; ausente e nulo nao)', () => {
  const dados = {
    fase_em_que_cancelou: 'arte', motivo: 'cliente desistiu',
    custo_incorrido: 0, destino_do_sinal: 'devolver',
  };
  const ids = { champions_pedido_id: UUID_A, champions_item_id: UUID_B };
  assertEquals(validarContrato('pedido.cancelado', 1, { ids, dados }).ok, true);
  const comNulo = validarContrato('pedido.cancelado', 1, { ids, dados: { ...dados, custo_incorrido: null } });
  assertEquals(comNulo.ok, false);
});

Deno.test('pedido.cancelado com destino do sinal fora da lista e reprovado', () => {
  const r = validarContrato('pedido.cancelado', 1, {
    ids: { champions_pedido_id: UUID_A, champions_item_id: UUID_B },
    dados: {
      fase_em_que_cancelou: 'compra', motivo: 'x', custo_incorrido: 10,
      destino_do_sinal: 'sumiu',
    },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('enum'), erro(r));
});

// --- os quatro tipos que os destinos assinam e que nao tinham contrato ---
Deno.test('pagamento.efetuado sem pagamento_id e reprovado', () => {
  const r = validarContrato('pagamento.efetuado', 1, {
    ids: { supply_pedido_compra_id: UUID_A },
    dados: { parcela_numero: 1, valor: 1000, comprovante: 'https://exemplo.invalid/c.pdf' },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('pagamento_id'), erro(r));
});

Deno.test('ocorrencia.aberta exige a quantidade divergente e o motivo', () => {
  const r = validarContrato('ocorrencia.aberta', 1, {
    ids: { supply_pedido_compra_id: UUID_A, champions_item_id: UUID_B },
    dados: { ocorrencia_id: 'OC-1' },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('quantidade_divergente'), erro(r));
  assert(erro(r).includes('motivo'), erro(r));
});

Deno.test('acesso.revogar sem dp_colaborador_id e reprovado', () => {
  const r = validarContrato('acesso.revogar', 1, {
    ids: {},
    dados: { sistema: 'Promo_Finance_V2', vigencia: { inicio: AGORA } },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('dp_colaborador_id'), erro(r));
});

Deno.test('acesso.provisionar exige o perfil; acesso.revogar nao', () => {
  const ids = { dp_colaborador_id: UUID_A };
  const semPerfil = { sistema: 'Estoki_V2', vigencia: { inicio: AGORA } };
  assertEquals(validarContrato('acesso.provisionar', 1, { ids, dados: semPerfil }).ok, false);
  assertEquals(validarContrato('acesso.revogar', 1, { ids, dados: semPerfil }).ok, true);
});

// --- formato e tipo de verdade, nao so presenca ---
Deno.test('data/hora invalida e numero no lugar de texto sao reprovados', () => {
  const r = validarContrato('nf.autorizada', 1, {
    ids: { finance_nf_id: UUID_A, champions_pedido_id: UUID_B, finance_empresa_id: UUID_A },
    dados: { numero: 123, serie: '1', chave: 'x'.repeat(44), autorizada_em: 'ontem', valor_total: 10 },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('numero'), erro(r));
  assert(erro(r).includes('autorizada_em'), erro(r));
});

Deno.test('id fora do contrato em ids e reprovado (ids e lista fechada)', () => {
  const r = validarContrato('triagem.ok', 1, {
    ids: {
      supply_pedido_compra_id: UUID_A, champions_pedido_id: UUID_A, champions_item_id: UUID_B,
      bitrix_deal_id: '99',
    },
    dados: { aprovado_em: AGORA, quantidade_aprovada: 10 },
  });
  assertEquals(r.ok, false);
  assert(erro(r).includes('bitrix_deal_id'), erro(r));
});

Deno.test('tarefa.criada exige sistema_dono e versao_dono (DD-88)', () => {
  const ids = { tarefa_dono_id: UUID_A };
  assertEquals(validarContrato('tarefa.criada', 1, { ids, dados: { titulo: 'Pagar fornecedor' } }).ok, false);
  const ok = validarContrato('tarefa.criada', 1, {
    ids,
    dados: { sistema_dono: 'Promo_Finance_V2', versao_dono: 1, titulo: 'Pagar fornecedor' },
  });
  assertEquals(ok.ok, true, erro(ok));
});
