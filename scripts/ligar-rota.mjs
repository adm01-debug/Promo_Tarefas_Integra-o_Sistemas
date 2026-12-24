#!/usr/bin/env node
/**
 * ligar-rota — liga UMA rota do barramento (sistema que envia -> sistema que
 * recebe) de uma vez e prova que ela entrega.
 *
 * Por que existir: ligar uma rota era acertar quatro peças à mão, em dois
 * projetos — o destino em `evento_destinos`, a senha de quem envia, a senha de
 * quem recebe e o agendador — e cada rota parada da malha estava quebrada numa
 * peça diferente. Este comando faz as peças na ordem, confere cada uma e termina
 * com o teste de rota do kit (`eventos_rota_testar`, 0.20.0): só sai 0 quando o
 * aviso de teste chegou do outro lado.
 *
 *   node scripts/ligar-rota.mjs --mapa <mapa.json> --de <sistema> --para <sistema> \
 *        --tipos compra.emitida,compra.coleta_autorizada [--destino <nome>] \
 *        [--esperar 180] [--executar]
 *
 * SEM `--executar` nada é gravado: o comando só lê e diz o que faria.
 *
 * O que faz, nesta ordem (para no primeiro bloqueio, antes de gravar qualquer coisa):
 *   1. confere quem envia: kit com `eventos_rota_testar` e despachante agendado;
 *   2. confere quem recebe: a entrada responde 401 a um POST sem assinatura;
 *   3. senha: se a de quem envia já é igual à da entrada, não mexe; senão grava
 *      UMA senha nova na entrada e em TODOS os sistemas do mapa que já enviam
 *      para ela (a API só devolve a impressão digital do segredo, então não dá
 *      para acrescentar uma chave sem trocar a de todos);
 *   4. destino: `eventos_destino_salvar` em quem envia (endereço, tipos, nome da
 *      variável da senha), ativo;
 *   5. teste: `eventos_rota_testar` e espera `evento_rota_saude` dizer `ok`.
 *
 * O valor da senha nasce aqui, vai direto para os dois projetos e não é impresso
 * nem guardado. O mapa (ver scripts/fixtures/mapa-rotas.exemplo.json) lista os
 * sistemas; o token de cada um vem de uma variável de ambiente ou de um arquivo
 * local, nunca do mapa.
 *
 * Limite conhecido: remetente que NÃO está no mapa e usa a mesma entrada perde a
 * senha na troca. O mapa precisa listar todos os sistemas da malha.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOME = /^[a-z][a-z0-9_.-]{0,62}$/;
const TIPO = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;
const ENV = /^PROMO_EVENTOS_[A-Z0-9_]+$/;
const REF = /^[a-z]{20}$/;
export const ENTRADA_PADRAO = 'PROMO_EVENTOS_WEBHOOK_SECRETS';

export const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const novaSenha = () => crypto.randomBytes(32).toString('hex');

/** Endereço da entrada de um sistema (o do mapa ou o padrão do kit). */
export function urlDaEntrada(sistema) {
  return sistema.entrada?.url ?? `https://${sistema.ref}.supabase.co/functions/v1/eventos-inbox`;
}

/**
 * Nomes das variáveis que guardam, em `para`, a senha conferida para avisos de
 * `de`. Quase sempre uma; recebedor próprio pode conferir tipos diferentes do
 * mesmo remetente em variáveis diferentes (o remetente assina tudo com uma chave
 * só, então todas precisam ter a mesma senha).
 */
export function segredosDeEntrada(mapa, de, para) {
  const e = mapa.sistemas[para].entrada ?? {};
  const v = e.por_remetente?.[de] ?? e.segredo ?? ENTRADA_PADRAO;
  return Array.isArray(v) ? v : [v];
}

/**
 * Nome da variável que guarda, em `de`, a senha com que ele assina para `para`:
 * a do mapa; senão a do destino que já está cadastrado (não renomeia o que
 * funciona); senão `PROMO_EVENTOS_<PARA>`.
 */
export function segredoDeSaida(mapa, de, para, jaCadastrado = undefined) {
  return mapa.sistemas[de].saida?.segredo_para?.[para] ?? jaCadastrado ??
    `PROMO_EVENTOS_${para.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

/** Confere o mapa e o pedido. Devolve a lista de problemas (vazia = bom). */
export function conferirPedido(mapa, { de, para, tipos, destino }) {
  const p = [];
  const s = mapa?.sistemas;
  if (!s || typeof s !== 'object') return ['mapa_sem_sistemas'];
  for (const [nome, v] of Object.entries(s)) {
    if (!NOME.test(nome)) p.push(`sistema_invalido:${nome}`);
    if (!REF.test(v?.ref ?? '')) p.push(`ref_invalida:${nome}`);
    if (!NOME.test(v?.origem ?? nome)) p.push(`origem_invalida:${nome}`);
    const e = v?.entrada ?? {};
    for (const n of [e.segredo, ...Object.values(e.por_remetente ?? {})].flat()) {
      if (n !== undefined && !ENV.test(n)) p.push(`segredo_de_entrada_invalido:${nome}:${n}`);
    }
    if (e.url !== undefined && !/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9/_-]+$/.test(e.url)) p.push(`url_invalida:${nome}`);
    for (const n of Object.values(v?.saida?.segredo_para ?? {})) {
      if (!ENV.test(n)) p.push(`segredo_de_saida_invalido:${nome}:${n}`);
    }
  }
  if (!s[de]) p.push(`sistema_fora_do_mapa:${de}`);
  if (!s[para]) p.push(`sistema_fora_do_mapa:${para}`);
  if (de === para) p.push('de_e_para_iguais');
  if (!Array.isArray(tipos) || tipos.length === 0) p.push('tipos_obrigatorios');
  for (const t of tipos ?? []) if (!TIPO.test(t)) p.push(`tipo_invalido:${t}`);
  if (!NOME.test(destino ?? '')) p.push(`destino_invalido:${destino}`);
  return p;
}

const iguais = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * Liga a rota. `porta` é o acesso aos projetos (criarPortaSupabase, ou uma de
 * teste). Devolve { ok, gravou, passos[], bloqueios[] }; nunca devolve senha.
 */
export async function ligarRota({ mapa, de, para, tipos, destino = para, executar = false, porta, esperarMs = 180_000, passoMs = 5_000, dormir }) {
  const passos = [];
  const diz = (peca, estado, detalhe = '') => passos.push({ peca, estado, detalhe });
  const fim = (ok, bloqueios = [], gravou = false) => ({ ok, gravou, passos, bloqueios });
  const espera = dormir ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  const problemas = conferirPedido(mapa, { de, para, tipos, destino });
  if (problemas.length) return fim(false, problemas);
  const origem = mapa.sistemas[de].origem ?? de;
  const url = urlDaEntrada(mapa.sistemas[para]);
  const envsEntrada = segredosDeEntrada(mapa, de, para);

  // 1 e 2: só leitura. Qualquer bloqueio aqui sai antes de gravar.
  const bloqueios = [];
  const kit = await porta.kitPronto(de);
  if (!kit.rota_testar) bloqueios.push(`${de}: kit sem eventos_rota_testar (precisa da 0.20.0 ou mais nova)`);
  if (!kit.destino_salvar) bloqueios.push(`${de}: kit sem eventos_destino_salvar`);
  if (!kit.cron_ativo) bloqueios.push(`${de}: despachante não está agendado (cron eventos-despachante)`);
  diz('quem envia', bloqueios.length ? 'bloqueado' : 'ok', `kit e despachante de ${de}`);
  const status = await porta.sondarEntrada(url);
  if (status !== 401) bloqueios.push(`${para}: a entrada respondeu ${status} a um POST sem assinatura (esperado 401)`);
  diz('quem recebe', status === 401 ? 'ok' : 'bloqueado', `entrada de ${para} respondeu ${status}`);
  if (bloqueios.length) return fim(false, bloqueios);

  const atual = await porta.destino(de, destino);
  const envSaida = segredoDeSaida(mapa, de, para, ENV.test(atual?.segredo_env ?? '') ? atual.segredo_env : undefined);

  // 3: senha. Mesma impressão digital nos dois lados = mesma senha.
  const [dDe, dPara] = [await porta.segredos(de), await porta.segredos(para)];
  const casa = dDe[envSaida] !== undefined && envsEntrada.every((n) => dPara[n] === dDe[envSaida]);
  /**
   * Todos os que precisam receber a senha nova. Um remetente assina com uma chave
   * só, então as variáveis de entrada se agrupam: quem confere em alguma variável
   * do grupo entra com todas as dele, até o grupo parar de crescer.
   */
  const grupo = new Set(envsEntrada);
  const remetentes = new Set();
  if (!casa) {
    for (let cresceu = true; cresceu;) {
      cresceu = false;
      for (const outro of Object.keys(mapa.sistemas)) {
        if (outro === para || outro === de || remetentes.has(outro)) continue;
        const dele = segredosDeEntrada(mapa, outro, para);
        if (!dele.some((n) => grupo.has(n))) continue;
        remetentes.add(outro);
        for (const n of dele) grupo.add(n);
        cresceu = true;
      }
    }
  }
  // A entrada primeiro, depois quem envia.
  const alvos = [...[...grupo].map((nome) => ({ sistema: para, nome })), { sistema: de, nome: envSaida }];
  for (const outro of remetentes) {
    for (const d of await porta.destinosPara(outro, mapa.sistemas[para].ref)) {
      if (!alvos.some((a) => a.sistema === outro && a.nome === d.segredo_env)) {
        alvos.push({ sistema: outro, nome: d.segredo_env });
      }
    }
  }
  const quem = alvos.map((a) => `${a.sistema}:${a.nome}`).join(', ');
  if (casa) diz('senha', 'ok', `já casa (${de}:${envSaida} = ${para}:${envsEntrada.join(' e ')})`);
  else diz('senha', executar ? 'a gravar' : 'gravaria', `senha nova em ${quem}`);

  // 4: destino.
  const destinoBom = !!atual && atual.url === url && atual.segredo_env === envSaida && atual.ativo === true &&
    iguais(atual.tipos ?? [], tipos);
  if (destinoBom) diz('destino', 'ok', `${destino} já está cadastrado e ativo`);
  else diz('destino', executar ? 'a gravar' : 'gravaria', `${destino} -> ${url} [${tipos.join(', ')}] com ${envSaida}`);

  if (!executar) {
    diz('teste', 'não rodou', 'sem --executar nada é gravado nem testado');
    return fim(true);
  }

  let gravou = false;
  if (!casa) {
    const senha = novaSenha();
    const digest = sha256(senha);
    // A entrada primeiro: se parar no meio, quem envia falha com 401 e a fila
    // segura o aviso — nada se perde, e rodar de novo conserta.
    for (const a of alvos) { await porta.gravarSegredo(a.sistema, a.nome, senha); gravou = true; }
    for (const a of alvos) {
      if ((await porta.segredos(a.sistema))[a.nome] !== digest) {
        passos.find((x) => x.peca === 'senha').estado = 'falhou';
        return fim(false, [`senha não conferiu em ${a.sistema}:${a.nome}`], gravou);
      }
    }
    passos.find((x) => x.peca === 'senha').estado = 'gravada';
  }
  if (!destinoBom) {
    await porta.salvarDestino(de, { nome: destino, url, tipos, segredo_env: envSaida });
    gravou = true;
    passos.find((x) => x.peca === 'destino').estado = 'gravado';
  }

  // 5: teste de rota.
  await porta.testarRota(de, origem, destino);
  let saude = null;
  for (let passado = 0; passado <= esperarMs; passado += passoMs) {
    saude = await porta.saudeDaRota(de, destino);
    if (saude?.situacao === 'ok' || saude?.situacao === 'falhando') break;
    await espera(passoMs);
  }
  if (saude?.situacao === 'ok') {
    diz('teste', 'ok', `aviso de teste entregue em ${para}`);
    return fim(true, [], gravou);
  }
  if (saude?.situacao === 'falhando') {
    diz('teste', 'falhou', String(saude.ultimo_teste_erro ?? 'sem motivo'));
    return fim(false, [`a rota não entregou: ${saude.ultimo_teste_erro ?? 'sem motivo'}`], gravou);
  }
  diz('teste', 'sem resposta', `situação ${saude?.situacao ?? 'desconhecida'} depois de ${Math.round(esperarMs / 1000)} s`);
  return fim(false, [`o despachante de ${de} não pegou o teste em ${Math.round(esperarMs / 1000)} s: confira o cron e o segredo do cron`], gravou);
}

// ---------------------------------------------------------------------------
// Acesso real: API de gestão do Supabase
// ---------------------------------------------------------------------------
/** Literal SQL de texto. Recusa o que não deveria aparecer em nome, tipo ou URL. */
export function lit(v) {
  const s = String(v);
  if (!/^[A-Za-z0-9_.:/*-]*$/.test(s)) throw new Error(`valor_inseguro_para_sql: ${s.slice(0, 40)}`);
  return `'${s}'`;
}

/** Token do sistema: variável de ambiente ou arquivo local (nunca o mapa). */
export function lerToken(sistema, nome, env = process.env) {
  if (sistema.token_env && env[sistema.token_env]) return env[sistema.token_env];
  if (sistema.token_arquivo) {
    const m = fs.readFileSync(sistema.token_arquivo, 'utf8').match(/sbp_[A-Za-z0-9]+/);
    if (m) return m[0];
  }
  throw new Error(`sem_token:${nome}`);
}

export function criarPortaSupabase({ mapa, fetch: buscar = fetch, env = process.env }) {
  const cab = (nome) => ({
    Authorization: `Bearer ${lerToken(mapa.sistemas[nome], nome, env)}`,
    'Content-Type': 'application/json',
    'User-Agent': 'promo-tarefas-ligar-rota',
  });
  const base = (nome) => `https://api.supabase.com/v1/projects/${mapa.sistemas[nome].ref}`;
  async function chamar(nome, caminho, corpo) {
    const r = await buscar(base(nome) + caminho, {
      method: corpo === undefined ? 'GET' : 'POST', headers: cab(nome),
      ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`api_${r.status}:${nome}:${caminho}`);   // sem o corpo: pode ecoar o pedido
    return texto ? JSON.parse(texto) : null;
  }
  const sql = (nome, query) => chamar(nome, '/database/query', { query });
  return {
    async segredos(nome) {
      return Object.fromEntries((await chamar(nome, '/secrets')).map((x) => [x.name, x.value]));
    },
    async gravarSegredo(nome, segredo, valor) {
      if (!ENV.test(segredo)) throw new Error(`segredo_invalido:${segredo}`);
      await chamar(nome, '/secrets', [{ name: segredo, value: valor }]);
    },
    async kitPronto(nome) {
      const [l] = await sql(nome, `select
        to_regprocedure('public.eventos_rota_testar(text,text)') is not null as rota_testar,
        to_regprocedure('public.eventos_destino_salvar(text,text,text[],text,boolean,integer)') is not null as destino_salvar,
        case when to_regclass('cron.job') is null then false
             else (select count(*) > 0 from cron.job where active and command ilike '%eventos-despachante%') end as cron_ativo`);
      return l;
    },
    destinosPara: (nome, ref) =>
      sql(nome, `select nome, segredo_env, ativo from public.evento_destinos where url like '%' || ${lit(ref)} || '%'`),
    async destino(nome, destino) {
      const [l] = await sql(nome, `select nome, url, tipos, segredo_env, ativo from public.evento_destinos where nome = ${lit(destino)}`);
      return l ?? null;
    },
    salvarDestino: (nome, d) =>
      sql(nome, `select public.eventos_destino_salvar(${lit(d.nome)}, ${lit(d.url)}, array[${d.tipos.map(lit).join(',')}]::text[], ${lit(d.segredo_env)}, true)`),
    testarRota: (nome, origem, destino) =>
      sql(nome, `select public.eventos_rota_testar(${lit(origem)}, ${lit(destino)})`),
    async saudeDaRota(nome, destino) {
      const [l] = await sql(nome, `select situacao, ultimo_teste_erro from public.evento_rota_saude where destino = ${lit(destino)}`);
      return l ?? null;
    },
    async sondarEntrada(url) {
      try {
        const r = await buscar(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        await r.body?.cancel();
        return r.status;
      } catch {
        return 0;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Linha de comando
// ---------------------------------------------------------------------------
function argumento(args, nome, padrao = null) {
  const i = args.indexOf(`--${nome}`);
  return i === -1 ? padrao : args[i + 1] ?? padrao;
}

export async function principal(args = process.argv.slice(2), { saida = console.log, porta = null } = {}) {
  const caminho = argumento(args, 'mapa');
  const de = argumento(args, 'de');
  const para = argumento(args, 'para');
  const tipos = (argumento(args, 'tipos') ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  if (!caminho || !de || !para) {
    saida('uso: node scripts/ligar-rota.mjs --mapa <mapa.json> --de <sistema> --para <sistema> --tipos a.b,c.d [--destino <nome>] [--esperar 180] [--executar]');
    return 2;
  }
  const mapa = JSON.parse(fs.readFileSync(caminho, 'utf8'));
  const executar = args.includes('--executar');
  const r = await ligarRota({
    mapa, de, para, tipos, executar,
    destino: argumento(args, 'destino', para),
    esperarMs: Number(argumento(args, 'esperar', '180')) * 1000,
    porta: porta ?? criarPortaSupabase({ mapa }),
  });
  saida(`rota ${de} -> ${para}${executar ? '' : ' (simulação: nada foi gravado)'}`);
  for (const p of r.passos) saida(`  ${p.peca.padEnd(12)} ${p.estado.padEnd(12)} ${p.detalhe}`);
  for (const b of r.bloqueios) saida(`  BLOQUEIO: ${b}`);
  saida(r.ok ? (executar ? 'rota ligada e provada' : 'pronto para ligar: rode com --executar') : 'rota NÃO ligada');
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  principal().then((c) => process.exit(c), (e) => { console.error(`ligar-rota: ${e.message}`); process.exit(1); });
}
