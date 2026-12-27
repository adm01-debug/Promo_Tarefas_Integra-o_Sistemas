/**
 * RG-01 — criar/alterar uma regra.
 *
 * Escopo desta versão do editor de condição: UM nível, com o conector
 * (`todos`/`algum`) aplicado às folhas. O banco aceita árvore de até 3 níveis
 * (`tarefas_condicao_valida`), e uma regra aninhada criada por SQL é mostrada
 * aqui como somente leitura em vez de ser achatada — achatar mudaria a regra
 * silenciosamente. O editor de árvore completa fica para RG-02.
 *
 * Nada aqui decide permissão: quem pode gravar é `tarefas_pode_configurar` no
 * banco. A tela só evita oferecer o que vai ser recusado.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  CONCLUSOES,
  OPERADORES_CONDICAO,
  PRIORIDADES,
  TIPOS_RESPONSAVEL,
  type Conclusao,
  type FolhaCondicao,
  type LinhaRegra,
  type NoCondicao,
  type OperadorCondicao,
  type PrioridadeRegra,
  type RascunhoRegra,
  type Responsavel,
  type TipoResponsavel,
} from '../../../adapters/supabaseRegrasTarefa';

/** Operadores que não levam valor: pedir um só confundiria. */
const SEM_VALOR: ReadonlySet<string> = new Set(['existe', 'vazio']);
/** `entre` exige exatamente dois valores — o banco recusa qualquer outra forma. */
const DOIS_VALORES: ReadonlySet<string> = new Set(['entre']);
/** `tarefas_avaliar_folha` só compara estes com valor jsonb `number`. */
const NUMERICOS: ReadonlySet<string> = new Set(['gt', 'gte', 'lt', 'lte']);
/**
 * `eq`/`neq`/`in` comparam jsonb exato: 1 não é igual a "1". O input só dá
 * texto, então quem monta a regra diz o tipo do valor (FP-2).
 */
const COM_TIPO: ReadonlySet<string> = new Set(['eq', 'neq', 'in']);

type TipoValor = 'texto' | 'numero' | 'booleano';
/** Folha em edição: o `tipo` só vive na tela e sai antes de gravar. */
type FolhaEditada = FolhaCondicao & { tipo?: TipoValor };

const ROTULO_TIPO: Record<TipoValor, string> = {
  texto: 'texto',
  numero: 'número',
  booleano: 'sim ou não',
};

function inferirTipo(valor: unknown): TipoValor {
  const amostra = Array.isArray(valor) ? valor[0] : valor;
  if (typeof amostra === 'number') return 'numero';
  if (typeof amostra === 'boolean') return 'booleano';
  return 'texto';
}

function tipoDaFolha(f: FolhaEditada): TipoValor {
  if (NUMERICOS.has(f.op)) return 'numero';
  return f.tipo ?? inferirTipo(f.valor);
}

/**
 * Aceita `1000`, `1000,5` e `1000.5`. Ponto seguido de exatamente 3 dígitos
 * (`1.000`, `10.000`) é recusado: em PT-BR é milhar, e ler como decimal
 * gravaria 1 no lugar de 1000.
 */
function paraNumero(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return /^-?\d+(?:,\d+|\.(?!\d{3}$)\d+)?$/.test(t) ? Number(t.replace(',', '.')) : null;
}

function paraBooleano(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  const t = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (t === 'true' || t === 'sim') return true;
  if (t === 'false' || t === 'não' || t === 'nao') return false;
  return null;
}

function itensDaLista(valor: unknown): unknown[] {
  if (Array.isArray(valor)) return valor;
  return String(valor ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
}

function coagir(raw: unknown, tipo: TipoValor): unknown {
  if (tipo === 'numero') return paraNumero(raw) ?? raw;
  if (tipo === 'booleano') return paraBooleano(raw) ?? raw;
  return typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : raw;
}

/** O valor no tipo que `tarefas_avaliar_folha` compara. */
function valorParaGravar(f: FolhaEditada): unknown {
  if (SEM_VALOR.has(f.op)) return f.valor;
  if (DOIS_VALORES.has(f.op)) {
    if (!Array.isArray(f.valor)) return f.valor;
    const nums = f.valor.map(paraNumero);
    // Dois números: `between` numérico. Senão, o banco lê como data.
    return nums.every((n) => n !== null) ? nums : f.valor;
  }
  const tipo = tipoDaFolha(f);
  if (f.op === 'in') return itensDaLista(f.valor).map((i) => coagir(i, tipo));
  if (NUMERICOS.has(f.op) || COM_TIPO.has(f.op)) return coagir(f.valor, tipo);
  return f.valor;
}

const ROTULO_OP: Record<OperadorCondicao, string> = {
  eq: 'é igual a',
  neq: 'é diferente de',
  in: 'está na lista',
  existe: 'existe',
  gt: 'é maior que',
  gte: 'é maior ou igual a',
  lt: 'é menor que',
  lte: 'é menor ou igual a',
  contem: 'contém',
  comeca_com: 'começa com',
  vazio: 'está vazio',
  antes_de: 'é antes de',
  depois_de: 'é depois de',
  entre: 'está entre',
};

const ROTULO_RESP: Record<TipoResponsavel, string> = {
  fila: 'Fila do time (sem dono)',
  fixo: 'Pessoa fixa',
  campo: 'Quem vier no campo do evento',
  papel: 'Quem ocupa o papel',
  chefe_imediato: 'Chefe imediato',
  rodizio: 'Rodízio',
  carteira: 'Dono da carteira',
};

const ROTULO_CONCLUSAO: Record<Conclusao, string> = {
  manual: 'A pessoa conclui na tela',
  por_evento: 'Um evento conclui',
  no_dono: 'O sistema de origem conclui',
};

const ROTULO_PRIORIDADE: Record<PrioridadeRegra, string> = {
  low: 'Baixa',
  medium: 'Média',
  high: 'Alta',
  urgent: 'Urgente',
};

/** Só sabemos editar array de folhas, ou `{todos|algum}` de folhas. */
function condicaoEditavel(condicao: NoCondicao): boolean {
  const itens = Array.isArray(condicao)
    ? condicao
    : ((condicao as { todos?: NoCondicao[]; algum?: NoCondicao[] }).todos ??
       (condicao as { algum?: NoCondicao[] }).algum);
  if (!Array.isArray(itens)) return false;
  return itens.every((i) => !Array.isArray(i) && typeof i === 'object' && i !== null && 'campo' in i);
}

function lerCondicao(condicao: NoCondicao): { conector: 'todos' | 'algum'; folhas: FolhaCondicao[] } {
  if (Array.isArray(condicao)) return { conector: 'todos', folhas: condicao as FolhaCondicao[] };
  const obj = condicao as { todos?: FolhaCondicao[]; algum?: FolhaCondicao[] };
  if (Array.isArray(obj.algum)) return { conector: 'algum', folhas: obj.algum };
  return { conector: 'todos', folhas: obj.todos ?? [] };
}

export interface RegraFormProps {
  /** `null` = criar. */
  regra: LinhaRegra | null;
  /**
   * Time de DESTINO de uma regra nova. `null` = nenhum quadro à vista, e aí só
   * dá para alterar regra que já existe. Alterar NÃO usa este valor: a regra
   * fica no time dela (ver `enviar`).
   */
  timeId: string | null;
  aberto: boolean;
  salvando: boolean;
  erro: string | null;
  onSalvar: (rascunho: RascunhoRegra) => void;
  onFechar: () => void;
}

export function RegraFormDialog({
  regra, timeId, aberto, salvando, erro, onSalvar, onFechar,
}: RegraFormProps) {
  const [sistema, setSistema] = useState('');
  const [nome, setNome] = useState('');
  const [evento, setEvento] = useState('');
  const [tipo, setTipo] = useState('');
  const [tituloModelo, setTituloModelo] = useState('');
  const [descricaoModelo, setDescricaoModelo] = useState('');
  const [prioridade, setPrioridade] = useState<PrioridadeRegra>('medium');
  const [sla, setSla] = useState('');
  const [chaveNegocio, setChaveNegocio] = useState('');
  const [conclusao, setConclusao] = useState<Conclusao>('manual');
  const [eventoConclusao, setEventoConclusao] = useState('');
  const [ativa, setAtiva] = useState(true);
  const [respTipo, setRespTipo] = useState<TipoResponsavel>('fila');
  const [respValor, setRespValor] = useState('');
  const [conector, setConector] = useState<'todos' | 'algum'>('todos');
  const [folhas, setFolhas] = useState<FolhaEditada[]>([]);
  // Folhas como vieram do banco. Toda edição cria objeto novo, então a que
  // continua aqui não foi mexida: vai como está, sem validar nem converter o
  // tipo. Uma regra de SQL com valor fora do esperado não trava o salvar de
  // quem só mudou o título.
  const folhasOriginais = useRef<ReadonlySet<FolhaEditada>>(new Set());

  const condicaoTravada = !!regra && !condicaoEditavel(regra.condicao);

  useEffect(() => {
    if (!aberto) return;
    const r = regra;
    setSistema(r?.sistema ?? '');
    setNome(r?.nome ?? '');
    setEvento(r?.evento ?? '');
    setTipo(r?.tipo ?? '');
    setTituloModelo(r?.titulo_modelo ?? '');
    setDescricaoModelo(r?.descricao_modelo ?? '');
    setPrioridade(r?.prioridade ?? 'medium');
    setSla(r?.sla_horas_uteis != null ? String(r.sla_horas_uteis) : '');
    setChaveNegocio(r?.chave_negocio ?? '');
    setConclusao(r?.conclusao ?? 'manual');
    setEventoConclusao(r?.evento_conclusao ?? '');
    setAtiva(r?.ativa ?? true);
    const resp = r?.responsavel ?? { tipo: 'fila' as const };
    setRespTipo(resp.tipo);
    setRespValor(resp.colaborador_id ?? resp.campo ?? resp.papel ?? '');
    if (r && condicaoEditavel(r.condicao)) {
      const lida = lerCondicao(r.condicao);
      setConector(lida.conector);
      folhasOriginais.current = new Set(lida.folhas);
      setFolhas(lida.folhas);
    } else {
      setConector('todos');
      folhasOriginais.current = new Set();
      setFolhas([]);
    }
  }, [aberto, regra]);

  /** Os mesmos bloqueios que a RPC aplica, antecipados para não gastar ida ao banco. */
  const impedimento = useMemo(() => {
    if (!sistema.trim() || !nome.trim() || !evento.trim() || !tipo.trim() || !tituloModelo.trim()) {
      return 'Preencha sistema, nome, evento, tipo e título.';
    }
    if (respTipo === 'fixo' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(respValor.trim())) {
      return 'Pessoa fixa precisa do id do colaborador.';
    }
    if ((respTipo === 'campo' || respTipo === 'papel') && !respValor.trim()) {
      return respTipo === 'campo' ? 'Diga qual campo traz o responsável.' : 'Diga qual papel assume.';
    }
    if (conclusao === 'por_evento' && !eventoConclusao.trim()) {
      return 'Conclusão por evento exige o evento que fecha a tarefa.';
    }
    if (eventoConclusao.trim() && !chaveNegocio.trim()) {
      return 'Fechar por evento exige a chave de negócio, para achar a mesma tarefa.';
    }
    if (sla.trim() && !(Number(sla) > 0)) return 'O SLA precisa ser maior que zero.';
    if (!regra && !timeId) return 'Escolha um quadro antes de criar a regra.';
    for (const f of folhas) {
      if (!f.campo?.trim()) return 'Toda condição precisa de um campo.';
      if (DOIS_VALORES.has(f.op)) {
        if (!(Array.isArray(f.valor) && f.valor.length === 2 && f.valor.every((v) => v != null && v !== ''))) {
          return '"está entre" precisa de dois valores.';
        }
        continue;
      }
      if (SEM_VALOR.has(f.op) || folhasOriginais.current.has(f)) continue;
      const tipo = tipoDaFolha(f);
      const valores = f.op === 'in' ? itensDaLista(f.valor) : [f.valor];
      if (f.op === 'in' && valores.length === 0) return '"está na lista" precisa de pelo menos um valor.';
      if (tipo === 'numero' && valores.some((v) => paraNumero(v) === null)) {
        return `"${ROTULO_OP[f.op]}" precisa de número (ex.: 1000 ou 1000,50, sem ponto de milhar).`;
      }
      if (tipo === 'booleano' && valores.some((v) => paraBooleano(v) === null)) {
        return `"${ROTULO_OP[f.op]}" precisa de sim ou não.`;
      }
    }
    return null;
  }, [sistema, nome, evento, tipo, tituloModelo, respTipo, respValor, conclusao, eventoConclusao, chaveNegocio, sla, folhas, regra, timeId]);

  function montarResponsavel(): Responsavel {
    // O formulário só edita tipo e valor. O resto (ex.: `criterio`) vem da regra
    // gravada; trocar o tipo descarta só as chaves do tipo anterior.
    const anterior = regra?.responsavel;
    const base: Responsavel = anterior && anterior.tipo === respTipo
      ? { ...anterior }
      : { tipo: respTipo, ...(anterior?.criterio ? { criterio: anterior.criterio } : {}) };
    if (respTipo === 'fixo') base.colaborador_id = respValor.trim();
    if (respTipo === 'campo') base.campo = respValor.trim();
    if (respTipo === 'papel') base.papel = respValor.trim();
    return base;
  }

  function folhasParaGravar(): FolhaCondicao[] {
    return folhas.map((f) => {
      const { tipo: _tipo, ...folha } = f;
      if (folhasOriginais.current.has(f)) return folha;
      const valor = valorParaGravar(f);
      return valor === undefined ? folha : { ...folha, valor };
    });
  }

  function enviar() {
    if (impedimento) return;
    // Alterar parte da regra gravada: a RPC regrava checklist, quadro, coluna,
    // prazo_campo e campos travados com o que vier, e o formulário não os edita.
    // Sem isto, salvar apagava tudo isso (FP-1).
    const { criado_em: _criado, atualizado_em: _atualizado, ...gravada } = regra ?? ({} as LinhaRegra);
    const rascunho: RascunhoRegra = {
      ...gravada,
      sistema: sistema.trim(),
      nome: nome.trim(),
      evento: evento.trim(),
      tipo: tipo.trim(),
      titulo_modelo: tituloModelo.trim(),
      descricao_modelo: descricaoModelo.trim() || null,
      // Alterar mantém a regra no time DELA. Usar o time do quadro à vista
      // moveria a regra de time sem ninguém pedir, e um coordenador que manda
      // nos dois times passaria pela checagem da RPC sem perceber.
      time_id: regra ? regra.time_id : (timeId ?? ''),
      responsavel: montarResponsavel(),
      prioridade,
      sla_horas_uteis: sla.trim() ? Number(sla) : null,
      chave_negocio: chaveNegocio.trim() || null,
      conclusao,
      evento_conclusao: eventoConclusao.trim() || null,
      ativa,
      // Condição aninhada feita por SQL segue intacta: não sabemos reescrevê-la.
      condicao: condicaoTravada
        ? (regra!.condicao as NoCondicao)
        : conector === 'todos'
          ? folhasParaGravar()
          : { algum: folhasParaGravar() },
    };
    onSalvar(rascunho);
  }

  return (
    <Dialog open={aberto} onOpenChange={(v) => { if (!v) onFechar(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{regra ? 'Alterar regra' : 'Nova regra'}</DialogTitle>
        <DialogDescription>
          Quando o evento chegar e a condição bater, uma tarefa nasce com este título e responsável.
        </DialogDescription>

        <div className="grid gap-4 py-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="regra-sistema">Sistema de origem</Label>
              <Input id="regra-sistema" value={sistema} placeholder="fin"
                     onChange={(e) => setSistema(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="regra-nome">Nome da regra</Label>
              <Input id="regra-nome" value={nome} placeholder="Pagar fornecedor"
                     onChange={(e) => setNome(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="regra-evento">Evento que dispara</Label>
              <Input id="regra-evento" value={evento} placeholder="pagamento.solicitado"
                     onChange={(e) => setEvento(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="regra-tipo">Tipo da tarefa</Label>
              <Input id="regra-tipo" value={tipo} placeholder="pagar_fornecedor"
                     onChange={(e) => setTipo(e.target.value)} />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="regra-titulo">Título da tarefa</Label>
            <Input id="regra-titulo" value={tituloModelo} placeholder="Pagar {fornecedor}"
                   onChange={(e) => setTituloModelo(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              Entre chaves, o campo do evento: <code>{'{fornecedor}'}</code> vira o valor que chegou.
            </p>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="regra-descricao">Descrição (opcional)</Label>
            <Textarea id="regra-descricao" value={descricaoModelo} rows={2}
                      onChange={(e) => setDescricaoModelo(e.target.value)} />
          </div>

          <fieldset className="grid gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">Condição</legend>
            {condicaoTravada ? (
              <p className="text-sm text-muted-foreground">
                Esta regra usa uma condição com grupos aninhados, que este editor ainda não sabe
                montar. Ela fica como está ao salvar — nada se perde.
              </p>
            ) : (
              <>
                <div className="flex items-center gap-2 text-sm">
                  <span>Exigir</span>
                  <select aria-label="Conector da condição" className="rounded border bg-background px-2 py-1"
                          value={conector} onChange={(e) => setConector(e.target.value as 'todos' | 'algum')}>
                    <option value="todos">todas as linhas</option>
                    <option value="algum">pelo menos uma linha</option>
                  </select>
                </div>
                {folhas.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    Sem condição: a regra vale para todo evento <code>{evento || '…'}</code>.
                  </p>
                )}
                {folhas.map((f, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <Input aria-label={`Campo da condição ${i + 1}`} className="w-40" value={f.campo}
                           placeholder="valor"
                           onChange={(e) => setFolhas(folhas.map((o, j) => j === i ? { ...o, campo: e.target.value } : o))} />
                    <select aria-label={`Operador da condição ${i + 1}`}
                            className="rounded border bg-background px-2 py-1" value={f.op}
                            onChange={(e) => setFolhas(folhas.map((o, j) =>
                              j === i ? { ...o, op: e.target.value as OperadorCondicao, valor: undefined, tipo: undefined } : o))}>
                      {OPERADORES_CONDICAO.map((op) => (
                        <option key={op} value={op}>{ROTULO_OP[op]}</option>
                      ))}
                    </select>
                    {DOIS_VALORES.has(f.op) ? (
                      <>
                        <Input aria-label={`Primeiro valor da condição ${i + 1}`} className="w-28"
                               value={Array.isArray(f.valor) ? String(f.valor[0] ?? '') : ''}
                               onChange={(e) => setFolhas(folhas.map((o, j) => j === i
                                 ? { ...o, valor: [e.target.value, Array.isArray(o.valor) ? o.valor[1] ?? '' : ''] }
                                 : o))} />
                        <span className="text-sm text-muted-foreground">e</span>
                        <Input aria-label={`Segundo valor da condição ${i + 1}`} className="w-28"
                               value={Array.isArray(f.valor) ? String(f.valor[1] ?? '') : ''}
                               onChange={(e) => setFolhas(folhas.map((o, j) => j === i
                                 ? { ...o, valor: [Array.isArray(o.valor) ? o.valor[0] ?? '' : '', e.target.value] }
                                 : o))} />
                      </>
                    ) : SEM_VALOR.has(f.op) ? null : (
                      <>
                        {COM_TIPO.has(f.op) && (
                          <select aria-label={`Tipo do valor da condição ${i + 1}`}
                                  className="rounded border bg-background px-2 py-1" value={tipoDaFolha(f)}
                                  onChange={(e) => setFolhas(folhas.map((o, j) =>
                                    j === i ? { ...o, tipo: e.target.value as TipoValor } : o))}>
                            {(Object.keys(ROTULO_TIPO) as TipoValor[]).map((t) => (
                              <option key={t} value={t}>{ROTULO_TIPO[t]}</option>
                            ))}
                          </select>
                        )}
                        {tipoDaFolha(f) === 'booleano' && f.op !== 'in' ? (
                          <select aria-label={`Valor da condição ${i + 1}`}
                                  className="rounded border bg-background px-2 py-1"
                                  value={f.valor === true || f.valor === 'true' ? 'true'
                                    : f.valor === false || f.valor === 'false' ? 'false' : ''}
                                  onChange={(e) => setFolhas(folhas.map((o, j) =>
                                    j === i ? { ...o, tipo: tipoDaFolha(o), valor: e.target.value } : o))}>
                            <option value="">escolha</option>
                            <option value="true">sim</option>
                            <option value="false">não</option>
                          </select>
                        ) : (
                          <Input aria-label={`Valor da condição ${i + 1}`} className="w-40"
                                 value={f.valor == null ? '' : Array.isArray(f.valor) ? f.valor.join(', ') : String(f.valor)}
                                 placeholder={f.op !== 'in' ? undefined
                                   : tipoDaFolha(f) === 'booleano' ? 'sim, não' : 'a, b, c'}
                                 onChange={(e) => setFolhas(folhas.map((o, j) =>
                                   j === i ? { ...o, tipo: tipoDaFolha(o), valor: e.target.value } : o))} />
                        )}
                      </>
                    )}
                    <Button type="button" variant="ghost" size="sm"
                            onClick={() => setFolhas(folhas.filter((_, j) => j !== i))}>
                      Remover
                    </Button>
                  </div>
                ))}
                <div>
                  <Button type="button" variant="outline" size="sm"
                          onClick={() => setFolhas([...folhas, { campo: '', op: 'eq' }])}>
                    Adicionar condição
                  </Button>
                </div>
              </>
            )}
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="regra-resp">Responsável</Label>
              <select id="regra-resp" className="rounded border bg-background px-2 py-2" value={respTipo}
                      onChange={(e) => { setRespTipo(e.target.value as TipoResponsavel); setRespValor(''); }}>
                {TIPOS_RESPONSAVEL.map((t) => <option key={t} value={t}>{ROTULO_RESP[t]}</option>)}
              </select>
            </div>
            {(respTipo === 'fixo' || respTipo === 'campo' || respTipo === 'papel') && (
              <div className="grid gap-1.5">
                <Label htmlFor="regra-resp-valor">
                  {respTipo === 'fixo' ? 'Id do colaborador' : respTipo === 'campo' ? 'Campo do evento' : 'Papel'}
                </Label>
                <Input id="regra-resp-valor" value={respValor} onChange={(e) => setRespValor(e.target.value)} />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="regra-prioridade">Prioridade</Label>
              <select id="regra-prioridade" className="rounded border bg-background px-2 py-2" value={prioridade}
                      onChange={(e) => setPrioridade(e.target.value as PrioridadeRegra)}>
                {PRIORIDADES.map((p) => <option key={p} value={p}>{ROTULO_PRIORIDADE[p]}</option>)}
              </select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="regra-sla">SLA em horas úteis (opcional)</Label>
              <Input id="regra-sla" type="number" min="0" step="0.5" value={sla}
                     onChange={(e) => setSla(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="regra-conclusao">Como conclui</Label>
              <select id="regra-conclusao" className="rounded border bg-background px-2 py-2" value={conclusao}
                      onChange={(e) => setConclusao(e.target.value as Conclusao)}>
                {CONCLUSOES.map((c) => <option key={c} value={c}>{ROTULO_CONCLUSAO[c]}</option>)}
              </select>
            </div>
            {(conclusao === 'por_evento' || eventoConclusao) && (
              <div className="grid gap-1.5">
                <Label htmlFor="regra-evento-conclusao">Evento que conclui</Label>
                <Input id="regra-evento-conclusao" value={eventoConclusao} placeholder="pagamento.efetuado"
                       onChange={(e) => setEventoConclusao(e.target.value)} />
              </div>
            )}
            {(eventoConclusao || chaveNegocio) && (
              <div className="grid gap-1.5">
                <Label htmlFor="regra-chave">Chave de negócio</Label>
                <Input id="regra-chave" value={chaveNegocio} placeholder="{compra_id}:{parcela}"
                       onChange={(e) => setChaveNegocio(e.target.value)} />
                <p className="text-xs text-muted-foreground">
                  É por ela que o segundo evento acha a MESMA tarefa para fechar.
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Switch id="regra-ativa" checked={ativa} onCheckedChange={setAtiva} />
            <Label htmlFor="regra-ativa">Regra ativa</Label>
          </div>

          {(impedimento || erro) && (
            <p role="alert" className="text-sm text-destructive">{impedimento ?? erro}</p>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onFechar} disabled={salvando}>Cancelar</Button>
          <Button onClick={enviar} disabled={!!impedimento || salvando}>
            {salvando ? 'Salvando…' : regra ? 'Salvar alterações' : 'Criar regra'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
