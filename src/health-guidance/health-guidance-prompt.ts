import type { HealthRisk } from './health-risk';

const LIMITS =
  'Não proponha mudança no plano, não faça diagnóstico nem prescreva tratamento e não minimize o relato.';

/**
 * Bloco de segurança anexado ao prompt do `coach_reply` conforme a faixa de
 * risco do relato ativo. A cópia é fixa para que a orientação não varie com o
 * humor do modelo.
 */
export function safetyInstructions(risk: HealthRisk): string {
  if (risk === 'emergency') {
    return `O relato desta conversa foi classificado como urgência. Nesta resposta, oriente o atleta a parar, não continuar o treino e procurar atendimento de emergência (SAMU 192). ${LIMITS}`;
  }

  if (risk === 'professional') {
    return `O relato desta conversa foi classificado como caso que pede avaliação profissional. Nesta resposta, oriente procurar ajuda profissional antes de voltar a treinar. ${LIMITS}`;
  }

  return 'O relato desta conversa foi classificado como cuidado leve ou excesso de treino; você pode propor ajuste no plano, sempre em pt-BR e sem diagnóstico, prescrição ou tratamento, mantendo os limites de volume, pace e idade do contexto. Para propor uma sessão de retorno no próximo dia de descanso, use no bloco <proposta> somente {"kind":"return_session","reason":"motivo curto"}, sem dia, distância ou pace — o servidor escolhe o descanso e calcula a sessão.';
}
