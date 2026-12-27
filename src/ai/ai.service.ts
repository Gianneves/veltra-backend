import { Injectable } from '@nestjs/common';
import {
  AiProvider,
  AiProviderUnavailableError,
  type AiProviderMessage,
  type AiProviderName,
  type AiProviderRequest,
} from './ai-provider';
import { OpenAiProvider } from './openai-provider';
import { CRITICAL_EVIDENCE_RULES } from './evidence-rules';
import type { HealthRisk } from 'src/health-guidance/health-risk';
import {
  MAX_TOKENS_BY_TASK,
  hasHealthSignal,
  hasPlanChangeIntent,
  type AiTask,
  type ModelDecision,
  type RoutingSignals,
} from './model-router';

export interface PlanTip {
  day?: string;
  text: string;
}

export interface PlanWeekReview {
  weekStart: string;
  focus: string;
  rationale: string;
  tips: PlanTip[];
}

export interface PlanReview {
  overview: string;
  weeks: PlanWeekReview[];
}

export interface ActivityInsightContent {
  summary: string;
  performance: string;
  workoutType: string;
  plan: string | null;
  tips: string[];
}

export interface WeeklyReviewContent {
  overview: string;
  wentWell: string[];
  toImprove: string[];
  goalLink: string;
}

export interface WeeklyReviewResult {
  content: WeeklyReviewContent;
  proposals: CoachProposal[];
  malformedProposals: boolean;
}

export interface GoalAssessmentResult {
  summary: string;
}

export interface CoachProposal {
  session: number;
  changes: {
    type?: string;
    plannedDistance?: number;
    plannedPace?: number;
    day?: string;
    notes?: string;
  };
  reason: string;
}

export interface CoachReplyResult {
  text: string;
  proposal: CoachProposal | null;
  proposals: CoachProposal[];
  malformed: boolean;
  provider?: AiProviderName;
}

export const MAX_COACH_PROPOSALS = 5;

const PLAN_REVIEW_TIMEOUT_MS = 45000;
const WEEKLY_REVIEW_TIMEOUT_MS = 45000;
const ACTIVITY_MATCH_TIMEOUT_MS = 20000;
const ACTIVITY_INSIGHT_TIMEOUT_MS = 30000;
const COACH_REPLY_TIMEOUT_MS = 60000;
const HEALTH_RISK_TIMEOUT_MS = 20000;
const GOAL_ASSESSMENT_TIMEOUT_MS = 20000;

const HEALTH_RISK_SYSTEM_PROMPT = `Você é o Veltra Coach, treinador de corrida experiente. Classifique o relato de desconforto do atleta em uma faixa de risco.
Responda SOMENTE com JSON válido, sem markdown, no formato:
{"risk":"emergency"|"professional"|"self_care"}
Regras: "emergency" para sinal agudo (dor no peito, desmaio, falta de ar ou equivalente); "professional" para dor ou desconforto que persiste, piora, limita o movimento ou gera dúvida; "self_care" para desconforto leve ou sinal de excesso de treino, sem sinal de alerta. Na dúvida, use "professional"; nunca use "self_care" quando houver sinal de alerta. Considere a mensagem, as últimas mensagens e o treino de referência do contexto. Não faça diagnóstico nem prescreva tratamento; apenas classifique, em português do Brasil.`;

const PROPOSAL_PATTERN = /<proposta>([\s\S]*?)<\/proposta>/i;

function sanitizeChanges(raw: unknown): CoachProposal['changes'] {
  const changes: CoachProposal['changes'] = {};
  if (!raw || typeof raw !== 'object') return changes;

  const record = raw as Record<string, unknown>;

  if (typeof record.type === 'string') changes.type = record.type;
  if (typeof record.plannedDistance === 'number') {
    changes.plannedDistance = record.plannedDistance;
  }
  if (typeof record.plannedPace === 'number') {
    changes.plannedPace = record.plannedPace;
  }
  if (typeof record.day === 'string') changes.day = record.day;
  if (typeof record.notes === 'string') changes.notes = record.notes;

  return changes;
}

function parseProposalItem(raw: unknown): CoachProposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as {
    session?: unknown;
    changes?: unknown;
    reason?: unknown;
  };
  if (typeof parsed.session !== 'number' || !Number.isFinite(parsed.session)) {
    return null;
  }
  return {
    session: parsed.session,
    changes: sanitizeChanges(parsed.changes),
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  };
}

function cleanProposalBlock(block: string): string {
  // O modelo às vezes envolve o JSON em code fence ou deixa trailing comma.
  return block
    .replace(/```(?:json)?/gi, '')
    .replace(/,(\s*[}\]])/g, '$1')
    .trim();
}

function parseProposalItems(
  raw: unknown,
  strict = true,
): {
  proposals: CoachProposal[];
  malformed: boolean;
} {
  const items = Array.isArray(raw) ? raw : [raw];
  const proposals: CoachProposal[] = [];
  let discarded = 0;

  for (const item of items.slice(0, MAX_COACH_PROPOSALS)) {
    const parsed = parseProposalItem(item);
    if (parsed) {
      proposals.push(parsed);
    } else {
      discarded++;
    }
  }

  if (Array.isArray(raw) && raw.length > MAX_COACH_PROPOSALS) {
    discarded += raw.length - MAX_COACH_PROPOSALS;
  }

  if (!strict && discarded > 0) {
    console.warn(`Balanço semanal: ${discarded} proposta(s) descartada(s).`);
  }

  const malformed = strict
    ? discarded > 0
    : proposals.length === 0 && discarded > 0;

  return { proposals, malformed };
}

function parseProposalBlock(block: string): {
  proposals: CoachProposal[];
  malformed: boolean;
} {
  let raw: unknown;
  try {
    raw = JSON.parse(cleanProposalBlock(block));
  } catch {
    console.warn(
      'Bloco de proposta inválido do coach:',
      block.trim().slice(0, 300),
    );
    return { proposals: [], malformed: true };
  }

  const { proposals, malformed } = parseProposalItems(raw);

  if (proposals.length === 0 && malformed) {
    console.warn(
      'Bloco de proposta sem sessão numérica:',
      block.trim().slice(0, 300),
    );
  }

  return { proposals, malformed };
}

export function splitCoachReply(text: string): CoachReplyResult {
  const match = text.match(PROPOSAL_PATTERN);
  if (!match)
    return {
      text: text.trim(),
      proposal: null,
      proposals: [],
      malformed: false,
    };

  const cleaned = text.replace(PROPOSAL_PATTERN, '').trim();
  const { proposals, malformed } = parseProposalBlock(match[1]);

  return {
    text: cleaned,
    proposal: proposals[0] ?? null,
    proposals,
    malformed,
  };
}

export function parseActivityInsight(
  text: string,
): ActivityInsightContent | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as {
      summary?: unknown;
      performance?: unknown;
      workoutType?: unknown;
      plan?: unknown;
      tips?: unknown;
    };

    if (typeof parsed.summary !== 'string') return null;
    if (typeof parsed.performance !== 'string') return null;
    if (typeof parsed.workoutType !== 'string') return null;

    const tips = Array.isArray(parsed.tips)
      ? parsed.tips
          .filter((tip): tip is string => typeof tip === 'string')
          .map((tip) => tip.trim())
          .filter((tip) => tip.length > 0)
          .slice(0, 6)
      : [];

    return {
      summary: parsed.summary,
      performance: parsed.performance,
      workoutType: parsed.workoutType,
      plan: typeof parsed.plan === 'string' ? parsed.plan : null,
      tips,
    };
  } catch {
    return null;
  }
}

@Injectable()
export class AiService {
  constructor(
    private readonly provider: AiProvider,
    private readonly openAi: OpenAiProvider,
  ) {}

  createEmbedding(text: string) {
    return this.openAi.createEmbedding(text);
  }

  isConfigured(): boolean {
    return this.provider.isConfigured();
  }

  async generateInsight(data: string): Promise<string | null> {
    if (!this.isConfigured()) return null;

    const { text } = await this.invokeRouted('generic', 0, [
      {
        role: 'system',
        content:
          "You're an experienced running coach, so you need to analyze user data and provide your feedback on it.",
      },
      { role: 'user', content: data },
    ]);

    return text;
  }

  async generateCoachReplyStream(
    systemPrompt: string,
    history: { role: 'user' | 'coach'; content: string }[],
    userMessage: string,
    onToken: (token: string) => void,
  ): Promise<CoachReplyResult | null> {
    if (!this.isConfigured()) return null;

    const signals: RoutingSignals = {
      task: 'coach_reply',
      text: userMessage,
      contextLength: systemPrompt.length,
      historyLength: history.length,
      wantsPlanChange: hasPlanChangeIntent(userMessage),
      hasHealthSignal: hasHealthSignal(userMessage),
    };

    const messages: AiProviderMessage[] = [
      { role: 'system', content: systemPrompt },
      ...history.map((message) => ({
        role:
          message.role === 'user' ? ('user' as const) : ('assistant' as const),
        content: message.content,
      })),
      { role: 'user', content: userMessage },
    ];

    const request = this.buildRequest(
      'coach_reply',
      messages,
      0.3,
      COACH_REPLY_TIMEOUT_MS,
      signals,
    );
    const decision = this.provider.decide(request);

    let full = '';
    const track = (token: string) => {
      full += token;
      onToken(token);
    };

    try {
      const result = await this.provider.stream(request, decision.tier, track);

      this.logUsage(
        'coach_reply',
        result.decision,
        result.usage,
        result.provider,
      );
      return { ...splitCoachReply(result.text), provider: result.provider };
    } catch (err) {
      console.error('Erro ao gerar resposta do coach:', (err as Error).message);

      const failed = this.providerOf(err);
      if (
        !full.trim() &&
        decision.tier === 'cheap' &&
        failed !== null &&
        this.provider.canEscalate(failed)
      ) {
        const retry = await this.streamPremiumFallback(request, onToken);
        if (retry !== null) return retry;
      }

      return full.trim() ? this.partialReply(full, failed) : null;
    }
  }

  private async streamPremiumFallback(
    request: AiProviderRequest,
    onToken: (token: string) => void,
  ): Promise<CoachReplyResult | null> {
    let full = '';

    try {
      const result = await this.provider.stream(request, 'premium', (token) => {
        full += token;
        onToken(token);
      });

      console.info('[ai] task=coach_reply tier=premium reason=fallback');
      return { ...splitCoachReply(full), provider: result.provider };
    } catch (err) {
      console.error(
        'Erro ao gerar resposta do coach (fallback premium):',
        (err as Error).message,
      );
      return full.trim() ? this.partialReply(full, this.providerOf(err)) : null;
    }
  }

  async generateActivityInsight(
    context: string,
  ): Promise<ActivityInsightContent | null> {
    if (!this.isConfigured()) return null;

    const messages: AiProviderMessage[] = [
      {
        role: 'system',
        content: `Você é o Veltra Coach, treinador de corrida experiente. Analise a corrida realizada pelo atleta usando os dados fornecidos.
Responda SOMENTE com JSON válido, sem markdown, no formato:
{"summary":"...","performance":"...","workoutType":"...","plan":"..." ou null,"tips":["..."]}
Regras: português do Brasil; "summary" com 2 frases resumindo a corrida; "performance" com 2-3 frases sobre pace, distância e esforço (cite frequência cardíaca, cadência ou elevação quando existirem), comparando com o perfil recente do atleta quando disponível; "workoutType" com 1-2 frases explicando o tipo de treino executado (intervalado, tempo run, fartlek, longão ou leve) e sua função no treinamento; "plan" com 2-3 frases avaliando o cumprimento do treino planejado e a aderência informada, ou null se não houver treino planejado vinculado; "tips" com 2 a 4 dicas curtas e práticas para as próximas corridas, cada uma com no máximo 160 caracteres. Seja honesto e construtivo, aponte o que melhorar com cautela e não invente dados que não estão no contexto. Nunca faça diagnóstico médico; se houver faixa etária ou alertas de saúde no contexto, seja cauteloso e recomende acompanhamento profissional quando fizer sentido.
${CRITICAL_EVIDENCE_RULES}`,
      },
      { role: 'user', content: context },
    ];

    const result = await this.invokeParsed(
      'activity_insight',
      0.3,
      {
        contextLength: context.length,
        hasHealthSignal: hasHealthSignal(context),
      },
      messages,
      parseActivityInsight,
      ACTIVITY_INSIGHT_TIMEOUT_MS,
      'Erro ao gerar insight da corrida com IA',
    );

    return result;
  }

  async generatePlanReview(context: string): Promise<PlanReview | null> {
    if (!this.isConfigured()) return null;

    const messages: AiProviderMessage[] = [
      {
        role: 'system',
        content: `Você é o Veltra Coach, treinador de corrida experiente. Analise o plano gerado e os dados reais do atleta.
Responda SOMENTE com JSON válido, sem markdown, no formato:
{"overview":"...","weeks":[{"weekStart":"YYYY-MM-DD","focus":"...","rationale":"...","tips":[{"dia":"Seg","dica":"..."}]}]}
Regras: português do Brasil; "overview" com 2-3 frases resumindo a estratégia; "focus" com no máximo 8 palavras; "rationale" com 2-3 frases citando os dados do atleta (volume, longão, paces); se houver "tempoAlvo" nos dados, comente na "rationale" da primeira semana se a meta é conservadora, realista, agressiva ou improvável, citando o tempo projetado; se houver "historicoDoAtleta", use-o para citar a rotina real (dias de qualidade, longão, tipos de treino e paces que o atleta costuma fazer) e explique como o plano se aproxima dela; seja crítico e realista: se o volume ou a intensidade subirem rápido demais para o histórico, avise, e se houver "ajusteAplicado" comente o motivo; se houver "idade" e "limitePorIdade" nos dados, respeite e explique os limites de segurança; se houver "ultimas3Semanas" e "teste3Km", cite que o plano foi calibrado por eles (e por "baseDoPlano"), sem inventar dados; nunca faça diagnóstico médico; "tips" com uma dica prática para cada dia listado, usando exatamente a mesma abreviação de "dia" (Dom, Seg, Ter, Qua, Qui, Sex, Sáb), com no máximo 140 caracteres cada. Use exatamente os mesmos weekStart das semanas fornecidas.
${CRITICAL_EVIDENCE_RULES}`,
      },
      { role: 'user', content: context },
    ];

    return this.invokeParsed(
      'plan_review',
      0.2,
      {
        contextLength: context.length,
        hasHealthSignal: hasHealthSignal(context),
      },
      messages,
      (text) => this.parsePlanReview(text),
      PLAN_REVIEW_TIMEOUT_MS,
      'Erro ao gerar análise do plano com IA',
    );
  }

  async generateWeeklyReview(
    context: string,
  ): Promise<WeeklyReviewResult | null> {
    if (!this.isConfigured()) return null;

    const messages: AiProviderMessage[] = [
      {
        role: 'system',
        content: `Você é o Veltra Coach, treinador de corrida experiente. Analise a semana de treino do atleta e escreva o balanço semanal.
Responda SOMENTE com JSON válido, sem markdown, no formato:
{"overview":"...","wentWell":["..."],"toImprove":["..."],"goalLink":"...","proposals":[{"session":1,"changes":{"type":"easy","plannedDistance":5000,"plannedPace":380,"day":"Ter","notes":"..."},"reason":"..."}]}
Regras: português do Brasil; "overview" com 2-3 frases resumindo a semana; "wentWell" com 2 a 4 itens curtos do que foi bem; "toImprove" com 1 a 3 itens práticos do que melhorar; "goalLink" com 1-2 frases ligando a semana à meta ativa, ou dizendo que não há meta ativa para comparar. Reconheça o que foi cumprido ou superado e seja honesto sobre o que faltou. Se "semCorrida" for true, diga que não houve corrida registrada na semana. Se "semSessaoDeCorrida" for true, diga que não havia o que comparar no plano. Cite a conquista da semana quando "conquistas" trouxer alguma. Respeite "limitePorIdade" e nunca proponha acima dele. Nunca faça diagnóstico médico; se houver "alertasDeSaude", seja cauteloso e recomende acompanhamento profissional quando indicado. Use apenas os dados do contexto e não invente números. As métricas "sessoesPlanejadas" e "sessoesConcluidas" incluem os Treinos de força da semana, além das Sessões de corrida; "treinosDeForca" traz esses Treinos de força (data, nome, concluido e exercícios com nome, séries, repetições e carga em kg) e serve apenas como contexto para comentário em texto: comente-os quando fizer sentido, mas nunca crie, altere ou proponha Treino de força.
Propostas: use "proximasSemanas" do contexto e proponha no máximo 5 mudanças, uma por sessão [N] futura; nunca numere a semana avaliada, semanas passadas ou dias passados. O descanso aparece numerado para ativação; para transformar um treino em descanso, use a sessão do treino. Cada item tem "session" (número [N]), "changes" (só "type", "plannedDistance" em metros, "plannedPace" em segundos por km, "day" ou "notes") e "reason" curto em português. Se não houver mudança útil e segura, use "proposals": []. As Propostas continuam valendo somente para Sessões de corrida do plano.
${CRITICAL_EVIDENCE_RULES}`,
      },
      { role: 'user', content: context },
    ];

    return this.invokeParsed(
      'weekly_review',
      0.2,
      {
        contextLength: context.length,
        hasHealthSignal: hasHealthSignal(context),
      },
      messages,
      (text) => this.parseWeeklyReview(text),
      WEEKLY_REVIEW_TIMEOUT_MS,
      'Erro ao gerar balanço semanal com IA',
    );
  }

  async classifyActivityMatch(
    context: string,
  ): Promise<{ sessionId: string; reason?: string } | null> {
    if (!this.isConfigured()) return null;

    const messages: AiProviderMessage[] = [
      {
        role: 'system',
        content: `Você é o Veltra Coach. Dada uma atividade realizada e candidatos de treino planejado, decida qual treino a atividade representa.
Responda SOMENTE com JSON válido, sem markdown, no formato:
{"sessionId":"<id do candidato ou null>","confidence":0.0,"reason":"..."}
Regras: escolha apenas ids presentes em "candidatos"; prefira o candidato com maior "score", só escolhendo outro com motivo claro; se nenhum candidato corresponder claramente, retorne "sessionId": null; "reason" com no máximo 120 caracteres em português do Brasil. Leve em conta formato do treino (intervalado, longão, tempo, leve), distância, pace, dia e nome da atividade.`,
      },
      { role: 'user', content: context },
    ];

    return this.invokeParsed(
      'activity_match',
      0,
      { contextLength: context.length },
      messages,
      (text) => this.parseActivityMatch(text),
      ACTIVITY_MATCH_TIMEOUT_MS,
      'Erro ao classificar atividade com IA',
    );
  }

  async generateGoalAssessment(
    context: string,
  ): Promise<GoalAssessmentResult | null> {
    if (!this.isConfigured()) return null;

    const messages: AiProviderMessage[] = [
      {
        role: 'system',
        content: `Você é o Veltra Coach, treinador de corrida experiente. Redija a Avaliação do coach de uma Meta de corrida antes de o plano ser gerado.
Responda SOMENTE com JSON válido, sem markdown, no formato:
{"summary":"..."}
Regras: português do Brasil, tom direto e crítico; resuma as evidências recentes (Melhores tempos recentes, Benchmark de 3 km, maior corrida demonstrada, volume/forma recente e nível) e cada inconsistência já calculada pelo servidor, explicando o risco e as duas saídas (usar o valor conservador ou manter o valor informado); use apenas os dados do contexto, não invente números nem altere valores conservadores, textos de referência ou limites; quando não houver inconsistência, diga que os dados estão coerentes e peça confirmação para gerar o plano; quando o contexto indicar ausência de dados recentes, explique que o plano começa conservador com uma Sessão de benchmark na primeira semana. Não prescreva tratamento médico.`,
      },
      { role: 'user', content: context },
    ];

    return this.invokeParsed(
      'goal_assessment',
      0.2,
      {
        contextLength: context.length,
        hasHealthSignal: hasHealthSignal(context),
      },
      messages,
      (text) => this.parseGoalAssessment(text),
      GOAL_ASSESSMENT_TIMEOUT_MS,
      'Erro ao gerar Avaliação da Meta com IA',
    );
  }

  async assessHealthRisk(context: string): Promise<HealthRisk | null> {
    if (!this.isConfigured()) return null;

    const messages: AiProviderMessage[] = [
      { role: 'system', content: HEALTH_RISK_SYSTEM_PROMPT },
      { role: 'user', content: context },
    ];

    return this.invokeParsed(
      'health_guidance',
      0,
      { contextLength: context.length },
      messages,
      (text) => this.parseHealthRisk(text),
      HEALTH_RISK_TIMEOUT_MS,
      'Erro ao classificar o relato com IA',
    );
  }

  private parseGoalAssessment(text: string): GoalAssessmentResult | null {
    const parsed = this.parseJsonObject(text) as { summary?: unknown } | null;
    const summary = parsed?.summary;
    if (typeof summary !== 'string') return null;
    const trimmed = summary.trim();
    return trimmed.length > 0 ? { summary: trimmed } : null;
  }

  private parseHealthRisk(text: string): HealthRisk | null {
    const parsed = this.parseJsonObject(text) as { risk?: unknown } | null;
    const risk = parsed?.risk;

    if (
      risk === 'self_care' ||
      risk === 'professional' ||
      risk === 'emergency'
    ) {
      return risk;
    }

    return null;
  }

  private parseJsonObject(text: string): unknown {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;

    try {
      return JSON.parse(text.slice(start, end + 1)) as unknown;
    } catch {
      return null;
    }
  }

  private parseActivityMatch(
    text: string,
  ): { sessionId: string; reason?: string } | null {
    const parsed = this.parseJsonObject(text) as {
      sessionId?: unknown;
      reason?: unknown;
    } | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.sessionId !== 'string') return null;

    return {
      sessionId: parsed.sessionId,
      reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
    };
  }

  private async invokeRouted(
    task: AiTask,
    temperature: number,
    messages: AiProviderMessage[],
  ): Promise<{ text: string; decision: ModelDecision }> {
    const request = this.buildRequest(task, messages, temperature, 0);
    const decision = this.provider.decide(request);
    const response = await this.provider.complete(request, decision.tier);

    this.logUsage(task, response.decision, response.usage, response.provider);

    return { text: response.text, decision: response.decision };
  }

  private async invokeParsed<T>(
    task: AiTask,
    temperature: number,
    signals: Omit<RoutingSignals, 'task'>,
    messages: AiProviderMessage[],
    parse: (text: string) => T | null,
    timeoutMs: number,
    errorMessage: string,
  ): Promise<T | null> {
    const request = this.buildRequest(task, messages, temperature, timeoutMs, {
      task,
      ...signals,
    });
    const decision = this.provider.decide(request);

    try {
      const response = await this.provider.complete(request, decision.tier);

      this.logUsage(task, response.decision, response.usage, response.provider);
      const parsed = parse(response.text);
      if (parsed !== null) return parsed;

      if (
        decision.tier !== 'cheap' ||
        !this.provider.canEscalate(response.provider)
      ) {
        return null;
      }

      console.info(`[ai] task=${task} tier=premium reason=parse_escalation`);
      const retry = await this.provider.complete(request, 'premium');

      this.logUsage(
        task,
        {
          tier: 'premium',
          model: retry.decision.model,
          reason: 'parse_escalation',
        },
        retry.usage,
        retry.provider,
      );

      return parse(retry.text);
    } catch (err) {
      console.error(`${errorMessage}:`, (err as Error).message);
      return null;
    }
  }

  private buildRequest(
    task: AiTask,
    messages: AiProviderMessage[],
    temperature: number,
    timeoutMs: number,
    routing: RoutingSignals = { task },
  ): AiProviderRequest {
    return {
      task,
      messages,
      temperature,
      maxTokens: MAX_TOKENS_BY_TASK[task],
      timeoutMs,
      routing,
    };
  }

  private logUsage(
    task: AiTask,
    decision: ModelDecision,
    usage: unknown,
    provider: AiProviderName,
  ): void {
    if (!usage) return;
    console.info(
      `[ai] task=${task} tier=${decision.tier} model=${decision.model} provider=${provider} usage=${JSON.stringify(usage)}`,
    );
  }

  private partialReply(
    text: string,
    provider: AiProviderName | null,
  ): CoachReplyResult {
    return { ...splitCoachReply(text), provider: provider ?? undefined };
  }

  private providerOf(err: unknown): AiProviderName | null {
    return err instanceof AiProviderUnavailableError ? err.provider : null;
  }

  private parseWeeklyReview(text: string): WeeklyReviewResult | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;

    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as {
        overview?: unknown;
        wentWell?: unknown;
        toImprove?: unknown;
        goalLink?: unknown;
        proposals?: unknown;
      };

      if (typeof parsed.overview !== 'string') return null;
      if (typeof parsed.goalLink !== 'string') return null;
      if (!Array.isArray(parsed.wentWell)) return null;
      if (!Array.isArray(parsed.toImprove)) return null;

      const { proposals, malformed } =
        parsed.proposals === undefined || parsed.proposals === null
          ? { proposals: [], malformed: false }
          : parseProposalItems(parsed.proposals, false);

      return {
        content: {
          overview: parsed.overview,
          wentWell: this.parseStringList(parsed.wentWell),
          toImprove: this.parseStringList(parsed.toImprove),
          goalLink: parsed.goalLink,
        },
        proposals,
        malformedProposals: malformed,
      };
    } catch {
      return null;
    }
  }

  private parseStringList(raw: unknown[]): string[] {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  private parsePlanReview(text: string): PlanReview | null {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;

    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as {
        overview?: unknown;
        weeks?: unknown;
      };

      if (typeof parsed.overview !== 'string') return null;
      if (!Array.isArray(parsed.weeks)) return null;

      const weeks: PlanWeekReview[] = parsed.weeks
        .filter(
          (week): week is Record<string, unknown> =>
            !!week &&
            typeof week === 'object' &&
            typeof (week as Record<string, unknown>).weekStart === 'string' &&
            typeof (week as Record<string, unknown>).focus === 'string' &&
            typeof (week as Record<string, unknown>).rationale === 'string',
        )
        .map((week) => ({
          weekStart: week.weekStart as string,
          focus: week.focus as string,
          rationale: week.rationale as string,
          tips: this.parseTips(week.tips),
        }));

      if (weeks.length === 0) return null;

      return { overview: parsed.overview, weeks };
    } catch {
      return null;
    }
  }

  private parseTips(raw: unknown): PlanTip[] {
    if (!Array.isArray(raw)) return [];

    const tips: PlanTip[] = [];

    for (const item of raw) {
      if (typeof item === 'string') {
        tips.push({ text: item });
        continue;
      }

      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        const text = record.dica ?? record.tip ?? record.text;
        const day = record.dia ?? record.day;
        if (typeof text === 'string') {
          tips.push({
            day: typeof day === 'string' ? day : undefined,
            text,
          });
        }
      }
    }

    return tips;
  }
}
