// Testes do comando de ligar rota (scripts/ligar-rota.mjs), sem rede: a "porta"
// é uma malha de mentira em memória, com a mesma regra da API de verdade — de um
// segredo só se lê a impressão digital, nunca o valor.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  conferirPedido, criarPortaSupabase, ligarRota, lit, principal, segredoDeSaida, segredosDeEntrada, sha256, urlDaEntrada,
} from './ligar-rota.mjs';

const REFS = { supply: 'a'.repeat(20), estoki: 'b'.repeat(20), finance: 'c'.repeat(20), loggi: 'd'.repeat(20) };
const mapaBase = () => ({
  sistemas: {
    supply: { ref: REFS.supply, origem: 'supply' },
    estoki: { ref: REFS.estoki, origem: 'estoki' },
    finance: { ref: REFS.finance, origem: 'finance' },
    loggi: { ref: REFS.loggi, origem: 'loggi' },
  },
});

/** Malha de mentira. `opcoes` muda o comportamento de um sistema. */
function malha(mapa, opcoes = {}) {
  const estado = Object.fromEntries(Object.keys(mapa.sistemas).map((n) => [n, {
    segredos: {}, destinos: {}, testes: {}, kit: { rota_testar: true, destino_salvar: true, cron_ativo: true },
  }]));
  const gravacoes = [];
  const porDaUrl = (url) => Object.keys(mapa.sistemas).find((n) => url.includes(mapa.sistemas[n].ref));
  const porta = {
    segredos: async (n) => Object.fromEntries(Object.entries(estado[n].segredos).map(([k, v]) => [k, sha256(v)])),
    gravarSegredo: async (n, nome, valor) => { gravacoes.push(`segredo:${n}:${nome}`); estado[n].segredos[nome] = valor; },
    kitPronto: async (n) => ({ ...estado[n].kit, ...(opcoes.kit?.[n] ?? {}) }),
    destinosPara: async (n, ref) => Object.values(estado[n].destinos).filter((d) => d.url.includes(ref)),
    destino: async (n, nome) => estado[n].destinos[nome] ?? null,
    salvarDestino: async (n, d) => { gravacoes.push(`destino:${n}:${d.nome}`); estado[n].destinos[d.nome] = { ...d, ativo: true }; },
    testarRota: async (n, _origem, destino) => { gravacoes.push(`teste:${n}:${destino}`); estado[n].testes[destino] = 'pedido'; },
    // O despachante de mentira: entrega se a senha de quem envia é a da entrada.
    saudeDaRota: async (n, destino) => {
      if (opcoes.despachanteParado) return { situacao: 'aguardando', ultimo_teste_erro: null };
      const d = estado[n].destinos[destino];
      const para = porDaUrl(d.url);
      // Recebedor exigente: cada variável de entrada daquele remetente tem de casar.
      const minha = estado[n].segredos[d.segredo_env];
      return minha !== undefined && segredosDeEntrada(mapa, n, para).every((v) => estado[para].segredos[v] === minha)
        ? { situacao: 'ok', ultimo_teste_erro: null }
        : { situacao: 'falhando', ultimo_teste_erro: 'http_401:{"erro":"assinatura_invalida"}' };
    },
    sondarEntrada: async (url) => opcoes.entrada?.[porDaUrl(url)] ?? 401,
  };
  return { porta, estado, gravacoes };
}
const pedido = (extra = {}) => ({ de: 'supply', para: 'estoki', tipos: ['compra.emitida'], dormir: async () => {}, ...extra });

test('simulação: diz o que faria e não grava nada', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  const r = await ligarRota({ mapa, porta: m.porta, ...pedido() });
  assert.equal(r.ok, true);
  assert.equal(r.gravou, false);
  assert.deepEqual(m.gravacoes, []);
  assert.deepEqual(r.passos.map((p) => `${p.peca}:${p.estado}`),
    ['quem envia:ok', 'quem recebe:ok', 'senha:gravaria', 'destino:gravaria', 'teste:não rodou']);
});

test('rota nova: mesma senha nas duas pontas, destino salvo e teste entregue', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(m.estado.supply.segredos.PROMO_EVENTOS_ESTOKI, m.estado.estoki.segredos.PROMO_EVENTOS_WEBHOOK_SECRETS);
  assert.match(m.estado.supply.segredos.PROMO_EVENTOS_ESTOKI, /^[0-9a-f]{64}$/);
  assert.deepEqual(m.estado.supply.destinos.estoki, {
    nome: 'estoki', url: `https://${REFS.estoki}.supabase.co/functions/v1/eventos-inbox`,
    tipos: ['compra.emitida'], segredo_env: 'PROMO_EVENTOS_ESTOKI', ativo: true,
  });
  assert.equal(r.passos.at(-1).estado, 'ok');
  assert.equal(JSON.stringify(r).includes(m.estado.supply.segredos.PROMO_EVENTOS_ESTOKI), false, 'o resultado não pode levar a senha');
});

test('rodar de novo não troca a senha nem regrava o destino: só testa', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  const antes = m.estado.estoki.segredos.PROMO_EVENTOS_WEBHOOK_SECRETS;
  m.gravacoes.length = 0;
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  assert.equal(r.ok, true);
  assert.equal(r.gravou, false);
  assert.deepEqual(m.gravacoes, ['teste:supply:estoki']);
  assert.equal(m.estado.estoki.segredos.PROMO_EVENTOS_WEBHOOK_SECRETS, antes);
});

test('entrada já usada por outro remetente: a senha nova vai para ele também', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  // O Loggi já envia para o Estoki, com outro nome de variável.
  m.estado.estoki.segredos.PROMO_EVENTOS_WEBHOOK_SECRETS = 'senha-antiga';
  m.estado.loggi.segredos.PROMO_EVENTOS_ESTOQUE = 'senha-antiga';
  m.estado.loggi.destinos['estoki.inbox'] = {
    nome: 'estoki.inbox', url: urlDaEntrada(mapa.sistemas.estoki), tipos: ['coleta.realizada'],
    segredo_env: 'PROMO_EVENTOS_ESTOQUE', ativo: true,
  };
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  assert.equal(r.ok, true, JSON.stringify(r));
  const nova = m.estado.estoki.segredos.PROMO_EVENTOS_WEBHOOK_SECRETS;
  assert.notEqual(nova, 'senha-antiga');
  assert.equal(m.estado.loggi.segredos.PROMO_EVENTOS_ESTOQUE, nova, 'o remetente antigo não pode ficar com a senha velha');
  assert.equal(m.estado.supply.segredos.PROMO_EVENTOS_ESTOKI, nova);
  assert.equal((await m.porta.saudeDaRota('loggi', 'estoki.inbox')).situacao, 'ok');
});

test('entrada separada por remetente: só a variável daquele remetente muda', async () => {
  const mapa = mapaBase();
  mapa.sistemas.supply.entrada = { segredo: 'PROMO_EVENTOS_SUPPLY', por_remetente: { estoki: 'PROMO_EVENTOS_SUPPLY_ESTOKI' } };
  const m = malha(mapa);
  m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY = 'do-finance';
  m.estado.finance.segredos.PROMO_EVENTOS_SUPPLY = 'do-finance';
  m.estado.finance.destinos.supply = { nome: 'supply', url: urlDaEntrada(mapa.sistemas.supply), tipos: ['pagamento.efetuado'], segredo_env: 'PROMO_EVENTOS_SUPPLY', ativo: true };
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido({ de: 'estoki', para: 'supply', tipos: ['triagem.ok'] }) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY, 'do-finance');
  assert.equal(m.estado.finance.segredos.PROMO_EVENTOS_SUPPLY, 'do-finance');
  assert.equal(m.estado.estoki.segredos.PROMO_EVENTOS_SUPPLY, m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY_ESTOKI);
});

test('remetente conferido em duas variáveis: a troca leva junto quem divide qualquer uma delas', async () => {
  // Caso real do Supply (24/12/2026): o Estoki assina `triagem.ok` e `ocorrencia.aberta`
  // com uma chave só; o Supply confere um em PROMO_EVENTOS_SUPPLY_ESTOKI e o outro em
  // PROMO_EVENTOS_SUPPLY, que é também a variável do Finance. Trocar só a do Finance
  // deixava `ocorrencia.aberta` do Estoki sem casar.
  const mapa = mapaBase();
  mapa.sistemas.supply.entrada = {
    segredo: 'PROMO_EVENTOS_SUPPLY',
    por_remetente: { estoki: ['PROMO_EVENTOS_SUPPLY_ESTOKI', 'PROMO_EVENTOS_SUPPLY'] },
  };
  const m = malha(mapa);
  m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY_ESTOKI = 'do-estoki';
  m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY = 'antiga';
  m.estado.estoki.segredos.PROMO_EVENTOS_SUPPLY = 'do-estoki';
  m.estado.estoki.destinos.supply = { nome: 'supply', url: urlDaEntrada(mapa.sistemas.supply), tipos: ['triagem.ok', 'ocorrencia.aberta'], segredo_env: 'PROMO_EVENTOS_SUPPLY', ativo: true };
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido({ de: 'finance', para: 'supply', tipos: ['pagamento.efetuado'] }) });
  assert.equal(r.ok, true, JSON.stringify(r));
  const nova = m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY;
  assert.match(nova, /^[0-9a-f]{64}$/);
  assert.equal(m.estado.finance.segredos.PROMO_EVENTOS_SUPPLY, nova);
  assert.equal(m.estado.supply.segredos.PROMO_EVENTOS_SUPPLY_ESTOKI, nova, 'a outra variável do Estoki na entrada vai junto');
  assert.equal(m.estado.estoki.segredos.PROMO_EVENTOS_SUPPLY, nova, 'e o Estoki recebe a senha nova');
  assert.equal((await m.porta.saudeDaRota('estoki', 'supply')).situacao, 'ok');
});

test('destino que já existe mantém o nome da variável dele', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  m.estado.supply.destinos.estoki = { nome: 'estoki', url: 'https://placeholder.invalid/eventos-inbox', tipos: ['compra.emitida'], segredo_env: 'PROMO_EVENTOS_ESTOQUE_CENTRAL', ativo: false };
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(m.estado.supply.destinos.estoki.segredo_env, 'PROMO_EVENTOS_ESTOQUE_CENTRAL');
  assert.equal(m.estado.supply.destinos.estoki.url, urlDaEntrada(mapa.sistemas.estoki));
  assert.equal(m.estado.supply.destinos.estoki.ativo, true);
  assert.equal(segredoDeSaida(mapa, 'supply', 'estoki'), 'PROMO_EVENTOS_ESTOKI');
});

test('quem envia sem o kit novo ou sem despachante: bloqueia antes de gravar', async () => {
  const mapa = mapaBase();
  const m = malha(mapa, { kit: { supply: { rota_testar: false, cron_ativo: false } } });
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  assert.equal(r.ok, false);
  assert.equal(r.bloqueios.length, 2);
  assert.match(r.bloqueios[0], /eventos_rota_testar/);
  assert.match(r.bloqueios[1], /despachante/);
  assert.deepEqual(m.gravacoes, []);
});

test('entrada de quem recebe fora do ar: bloqueia antes de gravar', async () => {
  const mapa = mapaBase(); const m = malha(mapa, { entrada: { estoki: 404 } });
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  assert.equal(r.ok, false);
  assert.match(r.bloqueios[0], /respondeu 404/);
  assert.deepEqual(m.gravacoes, []);
});

test('despachante que não pega o teste: sai com erro e diz onde olhar', async () => {
  const mapa = mapaBase(); const m = malha(mapa, { despachanteParado: true });
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, esperarMs: 20, passoMs: 10, ...pedido() });
  assert.equal(r.ok, false);
  assert.equal(r.gravou, true);
  assert.match(r.bloqueios[0], /não pegou o teste/);
});

test('teste que falha no destino devolve o motivo do destino', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  // Quem recebe lê outra variável (recebedor próprio) e o mapa não sabe.
  const original = m.porta.saudeDaRota;
  m.porta.saudeDaRota = async () => ({ situacao: 'falhando', ultimo_teste_erro: 'http_401:{"erro":"assinatura_invalida"}' });
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido() });
  m.porta.saudeDaRota = original;
  assert.equal(r.ok, false);
  assert.match(r.bloqueios[0], /assinatura_invalida/);
});

test('pedido e mapa inválidos são recusados sem tocar em nada', async () => {
  const mapa = mapaBase(); const m = malha(mapa);
  const r = await ligarRota({ mapa, porta: m.porta, executar: true, ...pedido({ para: 'zapp', tipos: ['Compra Emitida', '*'] }) });
  assert.equal(r.ok, false);
  assert.deepEqual(r.bloqueios, ['sistema_fora_do_mapa:zapp', 'tipo_invalido:Compra Emitida', 'tipo_invalido:*']);
  assert.deepEqual(m.gravacoes, []);
  assert.deepEqual(conferirPedido({ sistemas: { a: { ref: 'curta' } } }, { de: 'a', para: 'a', tipos: [], destino: 'a' }),
    ['ref_invalida:a', 'de_e_para_iguais', 'tipos_obrigatorios']);
  const ruim = mapaBase(); ruim.sistemas.supply.entrada = { segredo: 'SERVICE_ROLE_KEY' };
  assert.deepEqual(conferirPedido(ruim, { de: 'supply', para: 'estoki', tipos: ['a.b'], destino: 'estoki' }),
    ['segredo_de_entrada_invalido:supply:SERVICE_ROLE_KEY']);
});

test('lit recusa o que poderia fechar a aspa do SQL', () => {
  assert.equal(lit('compra.emitida'), "'compra.emitida'");
  assert.equal(lit('https://abc.supabase.co/functions/v1/eventos-inbox'), "'https://abc.supabase.co/functions/v1/eventos-inbox'");
  assert.throws(() => lit("x'; drop table outbox; --"), /valor_inseguro_para_sql/);
  assert.throws(() => lit('a b'), /valor_inseguro_para_sql/);
});

test('porta de verdade: token vem do ambiente ou de arquivo, e o erro da API não ecoa o corpo', async () => {
  const mapa = mapaBase();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ligar-rota-'));
  const arquivo = path.join(dir, 'estoki.txt');
  fs.writeFileSync(arquivo, 'projeto https://x\ntoken: sbp_abc123DEF\n');
  mapa.sistemas.supply.token_env = 'TOKEN_SUPPLY';
  mapa.sistemas.estoki.token_arquivo = arquivo;
  const pedidos = [];
  const buscar = async (url, o) => {
    pedidos.push({ url, auth: o.headers.Authorization, corpo: o.body });
    if (url.endsWith('/secrets') && o.method === 'GET') return new Response(JSON.stringify([{ name: 'PROMO_EVENTOS_X', value: 'digest' }]));
    if (url.includes(REFS.estoki)) return new Response('{"message":"segredo-no-corpo"}', { status: 500 });
    return new Response('[]');
  };
  const porta = criarPortaSupabase({ mapa, fetch: buscar, env: { TOKEN_SUPPLY: 'sbp_doAmbiente' } });
  assert.deepEqual(await porta.segredos('supply'), { PROMO_EVENTOS_X: 'digest' });
  assert.equal(pedidos[0].auth, 'Bearer sbp_doAmbiente');
  await assert.rejects(() => porta.gravarSegredo('estoki', 'PROMO_EVENTOS_Y', 'valor'), (e) => {
    assert.equal(e.message, 'api_500:estoki:/secrets');
    return true;
  });
  assert.equal(pedidos[1].auth, 'Bearer sbp_abc123DEF');
  await assert.rejects(() => porta.gravarSegredo('supply', 'SERVICE_ROLE_KEY', 'v'), /segredo_invalido/);
  await assert.rejects(() => criarPortaSupabase({ mapa, fetch: buscar, env: {} }).segredos('finance'), /sem_token:finance/);
  await porta.salvarDestino('supply', { nome: 'estoki', url: 'https://x.supabase.co/functions/v1/eventos-inbox', tipos: ['a.b', 'c.d'], segredo_env: 'PROMO_EVENTOS_ESTOKI' });
  assert.equal(JSON.parse(pedidos.at(-1).corpo).query,
    "select public.eventos_destino_salvar('estoki', 'https://x.supabase.co/functions/v1/eventos-inbox', array['a.b','c.d']::text[], 'PROMO_EVENTOS_ESTOKI', true)");
  fs.rmSync(dir, { recursive: true, force: true });
});

test('linha de comando: sem argumentos mostra o uso; simulação sai 0 e avisa que nada foi gravado', async () => {
  const linhas = [];
  assert.equal(await principal([], { saida: (l) => linhas.push(l) }), 2);
  assert.match(linhas[0], /^uso: node scripts\/ligar-rota\.mjs/);
  const mapa = mapaBase(); const m = malha(mapa);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ligar-rota-'));
  const caminho = path.join(dir, 'mapa.json');
  fs.writeFileSync(caminho, JSON.stringify(mapa));
  linhas.length = 0;
  const codigo = await principal(['--mapa', caminho, '--de', 'supply', '--para', 'estoki', '--tipos', 'compra.emitida'],
    { saida: (l) => linhas.push(l), porta: m.porta });
  assert.equal(codigo, 0);
  assert.match(linhas[0], /simulação: nada foi gravado/);
  assert.equal(linhas.at(-1), 'pronto para ligar: rode com --executar');
  assert.deepEqual(m.gravacoes, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('o mapa de exemplo passa na conferência', () => {
  const mapa = JSON.parse(fs.readFileSync(new URL('./fixtures/mapa-rotas.exemplo.json', import.meta.url), 'utf8'));
  assert.deepEqual(conferirPedido(mapa, { de: 'estoki', para: 'supply', tipos: ['triagem.ok'], destino: 'supply' }), []);
  assert.deepEqual(segredosDeEntrada(mapa, 'estoki', 'supply'), ['PROMO_EVENTOS_SUPPLY_ESTOKI', 'PROMO_EVENTOS_SUPPLY']);
  assert.deepEqual(segredosDeEntrada(mapa, 'finance', 'supply'), ['PROMO_EVENTOS_SUPPLY']);
  assert.equal(segredoDeSaida(mapa, 'supply', 'finance'), 'PROMO_EVENTOS_WEBHOOK_SECRET_FINANCE');
});
