#!/usr/bin/env node
/**
 * vendor-sync — copia o promo-tarefas para um sistema, por versão.
 *
 *   node scripts/vendor-sync.mjs <raiz-do-sistema> [--pastas=src,edge/tarefas-inbox,...] [--permitir-sujo]
 *
 *   `--pastas` escolhe o que o sistema recebe (padrão: todas). Ex.: um sistema que só usa a
 *   tela recebe `--pastas=src`; as edges entram na PR que também liga o deploy delas.
 *
 * O que faz no sistema de destino:
 *   1. troca `src/vendor/promo-tarefas/`, as edges (`supabase/functions/_shared/promo-tarefas`,
 *      `tarefas-inbox`, `tarefas-api`) e `supabase/promo-tarefas/` (a migration-modelo)
 *      pelo conteúdo deste repositório (essas pastas são só cópia: nada local mora nelas);
 *   2. copia `scripts/check-promo-tarefas.mjs` (a checagem que reprova edição local) e
 *      `scripts/check-migrations.mjs`, este só se o sistema não tiver um próprio com esse nome;
 *   3. grava `.promo-tarefas.lock` na raiz: versão, commit de origem e o hash de
 *      cada arquivo copiado.
 *
 * Não mexe em mais nada do sistema (package.json, CI, imports): ligar a cópia ao
 * app e a checagem ao CI é a PR de adoção de cada sistema.
 *
 * Recusa rodar com alterações não commitadas aqui (o lock aponta um commit que
 * precisa existir). `--permitir-sujo` só para teste local.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOME_DO_LOCK, hashDaPasta } from './check-promo-tarefas.mjs';

const RAIZ_FONTE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Pastas da fonte → destino no sistema. `sql/` vai como REFERÊNCIA: a migration
 * de verdade é o mesmo arquivo copiado para `supabase/migrations/` com a versão
 * do repositório, na PR de adoção (a regra de versão é de cada sistema).
 */
export const PASTAS = {
  src: 'src/vendor/promo-tarefas',
  'edge/_shared/promo-tarefas': 'supabase/functions/_shared/promo-tarefas',
  'edge/tarefas-inbox': 'supabase/functions/tarefas-inbox',
  'edge/tarefas-api': 'supabase/functions/tarefas-api',
  'edge/eventos-despachante': 'supabase/functions/eventos-despachante',
  'edge/eventos-inbox': 'supabase/functions/eventos-inbox',
  sql: 'supabase/promo-tarefas',
};

/** Scripts de checagem que o sistema roda no proprio CI. */
export const SCRIPTS_COPIADOS = ['check-promo-tarefas.mjs', 'check-migrations.mjs'];

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * O `script` do sistema é dele, e não uma cópia nossa? Compara com todas as versões
 * que o kit já publicou. Mesmo nome com outro conteúdo é verificação própria do
 * sistema (Champions e Design têm a sua): sobrescrever trocava a trava dele em silêncio.
 * Sem histórico para comparar (kit fora do git), conta como do sistema.
 */
function ehDoSistema(raizFonte, script, destino) {
  if (!fs.existsSync(destino)) return false;
  const texto = fs.readFileSync(destino, 'utf8').replace(/\r\n/g, '\n');
  const origem = `scripts/${script}`;
  if (texto === fs.readFileSync(path.join(raizFonte, origem), 'utf8')) return false;
  const versoes = git(['log', '--format=%H', '--', origem], raizFonte)?.split('\n').filter(Boolean) ?? [];
  return !versoes.some((v) => git(['show', `${v}:${origem}`], raizFonte) === texto.trim());
}

/** Copia e grava o lock. Devolve o lock gravado. */
export function sincronizar({ raizFonte = RAIZ_FONTE, raizDestino, permitirSujo = false, pastas: escolhidas = null }) {
  if (!raizDestino || !fs.existsSync(raizDestino)) {
    throw new Error(`destino inexistente: ${raizDestino}`);
  }
  const sujo = git(['status', '--porcelain', '--', ...Object.keys(PASTAS), 'VERSION'], raizFonte);
  if (sujo && !permitirSujo) {
    throw new Error('há alterações não commitadas no promo-tarefas; commite antes (ou use --permitir-sujo em teste local)');
  }
  const selecionadas = escolhidas ?? Object.keys(PASTAS);
  const desconhecidas = selecionadas.filter((p) => !(p in PASTAS));
  if (desconhecidas.length || selecionadas.length === 0) {
    throw new Error(`pastas desconhecidas: ${desconhecidas.join(', ') || '(nenhuma)'}; válidas: ${Object.keys(PASTAS).join(', ')}`);
  }
  const versao = fs.readFileSync(path.join(raizFonte, 'VERSION'), 'utf8').trim();
  const commit = git(['rev-parse', 'HEAD'], raizFonte);

  const pastas = {};
  for (const origemRel of selecionadas) {
    const destinoRel = PASTAS[origemRel];
    const origem = path.join(raizFonte, origemRel);
    const destino = path.join(raizDestino, destinoRel);
    fs.rmSync(destino, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.cpSync(origem, destino, { recursive: true });
    pastas[origemRel] = { destino: destinoRel, ...hashDaPasta(destino) };
  }

  const scriptsDestino = path.join(raizDestino, 'scripts');
  fs.mkdirSync(scriptsDestino, { recursive: true });
  for (const script of SCRIPTS_COPIADOS) {
    if (script !== 'check-promo-tarefas.mjs' && ehDoSistema(raizFonte, script, path.join(scriptsDestino, script))) {
      console.warn(`vendor-sync: scripts/${script} é do próprio sistema e foi mantido (o do kit não foi copiado)`);
      continue;
    }
    fs.copyFileSync(
      path.join(raizFonte, 'scripts', script),
      path.join(scriptsDestino, script),
    );
  }

  const lock = {
    aviso: 'Gerado pelo vendor-sync do adm01-debug/promo-tarefas. Não edite a cópia nem este arquivo.',
    versao,
    commit: commit && sujo ? `${commit}-sujo` : commit,
    pastas,
  };
  fs.writeFileSync(path.join(raizDestino, NOME_DO_LOCK), JSON.stringify(lock, null, 2) + '\n');
  return lock;
}

const executadoDireto = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (executadoDireto) {
  const args = process.argv.slice(2);
  const raizDestino = args.find((a) => !a.startsWith('--'));
  if (!raizDestino) {
    console.error('uso: node scripts/vendor-sync.mjs <raiz-do-sistema> [--pastas=src,...] [--permitir-sujo]');
    process.exit(2);
  }
  try {
    const pastasArg = args.find((a) => a.startsWith('--pastas='));
    const pastas = pastasArg ? pastasArg.slice('--pastas='.length).split(',').map((p) => p.trim()).filter(Boolean) : null;
    const lock = sincronizar({ raizDestino: path.resolve(raizDestino), permitirSujo: args.includes('--permitir-sujo'), pastas });
    const total = Object.values(lock.pastas).reduce((n, p) => n + Object.keys(p.arquivos).length, 0);
    console.log(`vendor-sync: versão ${lock.versao} (${lock.commit ?? 'sem commit'}), ${total} arquivos em ${raizDestino}`);
  } catch (err) {
    console.error(`vendor-sync: ${err.message}`);
    process.exit(1);
  }
}
