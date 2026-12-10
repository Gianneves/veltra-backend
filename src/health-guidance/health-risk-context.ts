const HISTORY_LIMIT = 6;
const MESSAGE_LIMIT = 600;

export interface HealthRiskHistoryMessage {
  role: 'user' | 'coach';
  content: string;
}

export interface HealthRiskSessionReference {
  dia: string;
  data: string;
  tipo: string;
  distanciaKm: number;
  pace: string;
}

export interface HealthRiskContextInput {
  message: string;
  history: HealthRiskHistoryMessage[];
  session?: HealthRiskSessionReference | null;
}

function truncate(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MESSAGE_LIMIT) return trimmed;
  return `${trimmed.slice(0, MESSAGE_LIMIT)}...`;
}

/**
 * Contexto enxuto da classificação: só a mensagem, as últimas mensagens da
 * conversa e o treino de referência. O contexto completo do coach (perfil,
 * planos e atividades) não é enviado, para não pagar tokens que a
 * classificação não usa.
 */
export function buildHealthRiskContext(input: HealthRiskContextInput): string {
  const payload: {
    mensagem: string;
    ultimasMensagens: { autor: 'atleta' | 'coach'; texto: string }[];
    treinoDeReferencia?: HealthRiskSessionReference;
  } = {
    mensagem: truncate(input.message),
    ultimasMensagens: input.history.slice(-HISTORY_LIMIT).map((message) => ({
      autor: message.role === 'user' ? 'atleta' : 'coach',
      texto: truncate(message.content),
    })),
  };

  if (input.session) payload.treinoDeReferencia = input.session;

  return JSON.stringify(payload);
}
