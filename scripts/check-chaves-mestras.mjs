#!/usr/bin/env node
/**
 * check-chaves-mestras — o gate das chaves do dono (E039).
 *
 *   node scripts/check-chaves-mestras.mjs [--dirs=supabase/migrations,src] [--base=main]
 *                                         [--arquivos=a.sql,b.ts] [--raiz=.]
 *
 * Reprova duas coisas, medidas como causa real de chave perdida:
 *
 *  1. `chave_do_dono_ausente` — migration que cria tabela de cliente,
 *     fornecedor, transportadora, produto, variante, técnica, contato, empresa
 *     ou colaborador SEM a coluna da chave do dono. Medido em 11/12/2026: o
 *     Finance e o Supply têm ZERO colunas `singu_*`.
 *
 *  2. `cnpj_so_digitos` — código que apaga a letra do CNPJ alfanumérico
 *     (`replace(/\D/g, '')`, `replace(/[^0-9]/g, '')`) ou valida com
 *     `^[0-9]{14}$` em campo de CNPJ. A partir de julho/2026 o CNPJ tem 12
 *     posições alfanuméricas (IN RFB 2.229/2024): apagar a letra destrói a
 *     chave na porta de entrada, sem volta. O substituto é
 *     `edge/_shared/promo-chaves/cnpj.ts`.
 *
 * Exceção declarada: `scripts/chaves-mestras-excecoes.json`, e só vale com
 * `motivo` preenchido (exceção sem motivo é tratada como inexistente).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Entidade → coluna da chave do dono. Espelha `chave_mestra_registro`. */
export const CHAVE_POR_ENTIDADE = {
  empresa: 'singu_empresa_id',
  contato: 'singu_contato_id',
  fornecedor: 'singu_fornecedor_id',
  transportadora: 'singu_transportadora_id',
  cliente: 'cnpj',
  produto: 'gifts_produto_id',
  variante: 'gifts_variante_id',
  tecnica: 'gifts_tecnica_id',
  colaborador: 'dp_colaborador_id',
};

/** Nome de tabela → entidade. A primeira que casar vale. */
const PADROES_DE_TABELA = [
  [/(^|_)transportadora(s)?(_|$)/, 'transportadora'],
  [/(^|_)fornecedor(es)?(_|$)/, 'fornecedor'],
  [/(^|_)colaborador(es)?(_|$)/, 'colaborador'],
  [/(^|_)cliente(s)?(_|$)/, 'cliente'],
  [/(^|_)variante(s)?(_|$)/, 'variante'],
  [/(^|_)tecnica(s)?(_|$)/, 'tecnica'],
  [/(^|_)produto(s)?(_|$)/, 'produto'],
  [/(^|_)contato(s)?(_|$)/, 'contato'],
  [/(^|_)empresa(s)?(_|$)/, 'empresa'],
];

/** Apagadores de não-dígito e validador só-numérico. */
const APAGADORES_DE_LETRA = [
  /replace\s*\(\s*\/\\D\/g/,
  /replace\s*\(\s*\/\[\^0-9\]\/g/,
  /replace\s*\(\s*\/\[\^\\d\]\/g/,
  /\^\[0-9\]\{14\}\$/,
  /\^\\d\{14\}\$/,
];
const PERTO_DE_CNPJ = /cnpj/i;
/** Linha que é só comentário: o gate reprova código, não prosa. */
const COMENTARIO = /^\s*(--|\/\/|\*|\/\*)/;
const EXTENSOES_CODIGO = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.sql']);
const PULAR = ['node_modules', '.git', 'dist', 'build', 'coverage', 'manifesto'];

export function entidadeDaTabela(nome) {
  const limpo = String(nome).toLowerCase().replace(/^"|"$/g, '').split('.').pop();
  for (const [padrao, entidade] of PADROES_DE_TABELA) if (padrao.test(limpo)) return entidade;
  return null;
}

/** Os `create table` de um SQL, com nome, corpo e linha onde começam. */
export function tabelasCriadas(sql) {
  const achados = [];
  const re = /create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z0-9_".]+)\s*\(/gi;
  let m;
  while ((m = re.exec(sql))) {
    const abre = re.lastIndex - 1;
    let profundidade = 0;
    let fim = abre;
    for (let i = abre; i < sql.length; i++) {
      if (sql[i] === '(') profundidade++;
      else if (sql[i] === ')') {
        profundidade--;
        if (profundidade === 0) {
          fim = i;
          break;
        }
      }
    }
    achados.push({
      nome: m[1],
      corpo: sql.slice(abre + 1, fim),
      linha: sql.slice(0, m.index).split('\n').length,
    });
  }
  return achados;
}

export function problemasDoSql(relativo, sql) {
  const problemas = [];
  for (const tabela of tabelasCriadas(sql)) {
    const entidade = entidadeDaTabela(tabela.nome);
    if (!entidade) continue;
    const coluna = CHAVE_POR_ENTIDADE[entidade];
    const temColuna = new RegExp(`(^|[\\s,("])${coluna}([\\s,)]|$)`, 'i').test(tabela.corpo);
    if (!temColuna) {
      problemas.push(
        `chave_do_dono_ausente ${relativo}:${tabela.linha} ${tabela.nome} e tabela de ${entidade} ` +
          `e nasceu sem a coluna ${coluna} — chave do dono ausente`,
      );
    }
  }
  return problemas;
}

export function problemasDeCnpj(relativo, texto) {
  const problemas = [];
  const linhas = texto.split('\n');
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (COMENTARIO.test(linha)) continue;
    if (!APAGADORES_DE_LETRA.some((p) => p.test(linha))) continue;
    // Só vale quando a linha (ou a vizinhança) fala de CNPJ: `replace(/\D/g)`
    // em telefone ou CEP é legítimo.
    const vizinhanca = linhas.slice(Math.max(0, i - 2), i + 3).join('\n');
    if (!PERTO_DE_CNPJ.test(vizinhanca)) continue;
    problemas.push(`cnpj_so_digitos ${relativo}:${i + 1} ${linha.trim().slice(0, 120)}`);
  }
  return problemas;
}

function excecoes(raiz) {
  const arquivo = path.join(raiz, 'scripts/chaves-mestras-excecoes.json');
  if (!fs.existsSync(arquivo)) return new Set();
  const bruto = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  const itens = Array.isArray(bruto) ? bruto : (bruto.excecoes ?? []);
  return new Set(itens.filter((e) => e && typeof e.motivo === 'string' && e.motivo.trim()).map((e) => e.arquivo));
}

function listar(raiz, dirs) {
  const achados = [];
  for (const dir of dirs) {
    const base = path.join(raiz, dir);
    if (!fs.existsSync(base)) continue;
    const pilha = [base];
    while (pilha.length) {
      const atual = pilha.pop();
      for (const entrada of fs.readdirSync(atual, { withFileTypes: true })) {
        if (PULAR.includes(entrada.name)) continue;
        const cheio = path.join(atual, entrada.name);
        if (entrada.isDirectory()) pilha.push(cheio);
        else if (EXTENSOES_CODIGO.has(path.extname(entrada.name))) achados.push(cheio);
      }
    }
  }
  return achados;
}

function mudadosDesde(raiz, base) {
  const saida = execFileSync('git', ['-C', raiz, 'diff', '--name-only', '--diff-filter=d', `${base}...HEAD`], {
    encoding: 'utf8',
  });
  return saida
    .split('\n')
    .filter(Boolean)
    .filter((f) => EXTENSOES_CODIGO.has(path.extname(f)))
    .map((f) => path.join(raiz, f))
    .filter((f) => fs.existsSync(f));
}

export function conferir({ raiz = '.', dirs = ['supabase/migrations', 'sql', 'src', 'edge'], base = null, arquivos = null } = {}) {
  const liberados = excecoes(raiz);
  const alvos = arquivos
    ? arquivos.map((f) => path.resolve(raiz, f))
    : base
      ? mudadosDesde(raiz, base)
      : listar(raiz, dirs);
  const problemas = [];
  for (const cheio of alvos) {
    const relativo = path.relative(path.resolve(raiz), cheio).split(path.sep).join('/');
    if (liberados.has(relativo)) continue;
    const texto = fs.readFileSync(cheio, 'utf8');
    if (path.extname(cheio) === '.sql') problemas.push(...problemasDoSql(relativo, texto));
    problemas.push(...problemasDeCnpj(relativo, texto));
  }
  return { problemas, analisados: alvos.length };
}

function argumento(nome, padrao = null) {
  const achado = process.argv.find((a) => a.startsWith(`--${nome}=`));
  return achado ? achado.slice(nome.length + 3) : padrao;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const raiz = argumento('raiz', '.');
  const dirsBruto = argumento('dirs');
  const resultado = conferir({
    raiz,
    dirs: dirsBruto ? dirsBruto.split(',').map((d) => d.trim()).filter(Boolean) : undefined,
    base: argumento('base'),
    arquivos: argumento('arquivos') ? argumento('arquivos').split(',').map((a) => a.trim()).filter(Boolean) : null,
  });
  for (const problema of resultado.problemas) console.error(`ERRO ${problema}`);
  if (resultado.problemas.length) {
    console.error(
      `check-chaves-mestras: ${resultado.problemas.length} problema(s) em ${resultado.analisados} arquivo(s). ` +
        'Chave do dono: use a coluna do catálogo (sql/modelo_chaves_mestras.sql). ' +
        'CNPJ: normalize com edge/_shared/promo-chaves/cnpj.ts, nunca apagando a letra.',
    );
    process.exit(1);
  }
  console.log(`check-chaves-mestras: ok (${resultado.analisados} arquivo(s) conferido(s))`);
}
