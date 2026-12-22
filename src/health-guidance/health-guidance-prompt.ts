import type { HealthRisk } from './health-risk';

const LIMITS =
  'Não proponha mudança no plano, não faça diagnóstico nem prescreva tratamento e não minimize o relato.';

/**
 * Bloco de segurança anexado ao prompt do `coach_reply` conforme a faixa de
 * risco do relato ativo. A cópia é fixa para que a orientação não varie com o
 * humor do modelo.
 */
export function safetyInstructions(
  risk: HealthRisk,
  allowReturnSession = true,
  allowProgressionFreeze = true,
): string {
  if (risk === 'emergency') {
    return `O relato desta conversa foi classificado como urgência. Nesta resposta, oriente o atleta a parar, não continuar o treino e procurar atendimento de emergência (SAMU 192). ${LIMITS}`;
  }

  if (risk === 'professional') {
    return `O relato desta conversa foi classificado como caso que pede avaliação profissional. Nesta resposta, oriente procurar ajuda profissional antes de voltar a treinar. ${LIMITS}`;
  }

  const returnSession = allowReturnSession
    ? 'Para propor uma sessão de retorno no próximo dia de descanso, use no bloco <proposta> somente {"kind":"return_session","reason":"motivo curto"}, sem dia, distância ou pace — o servidor escolhe o descanso e calcula a sessão.'
    : 'Nesta resposta não proponha return_session; para ajustar o plano, use apenas session_change.';
  const progressionFreeze = allowProgressionFreeze
    ? 'Para congelar a progressão e limitar as duas semanas seguintes ao volume da semana do relato, use no bloco <proposta> somente {"kind":"progression_freeze","reason":"motivo curto"}, sem sessão, semanas, volumes, dia, distância ou pace — o servidor calcula as duas semanas e os volumes.'
    : 'Nesta resposta não proponha progression_freeze.';

  return `O relato desta conversa foi classificado como cuidado leve ou excesso de treino; você pode propor ajuste no plano, sempre em pt-BR e sem diagnóstico, prescrição ou tratamento, mantendo os limites de volume, pace e idade do contexto. ${returnSession} ${progressionFreeze}`;
}

/**
 * Instrução da resposta do atleta ao follow-up da sessão de retorno. Não
 * repete a pergunta e orienta o próximo passo conforme a faixa de risco.
 */
export function followUpAnswerInstructions(risk: HealthRisk): string {
  const base =
    'Esta mensagem é a resposta do atleta à pergunta sobre como se sentiu na sessão de retorno. Não repita a pergunta; diga como seguir a partir de agora.';

  if (risk === 'emergency') {
    return `${base} O relato indica urgência: oriente parar e procurar atendimento de emergência (SAMU 192), sem propor novo treino.`;
  }

  if (risk === 'professional') {
    return `${base} O relato pede avaliação profissional: oriente procurar ajuda profissional antes de voltar a treinar, sem propor novo treino.`;
  }

  return `${base} Se o relato indicar melhora, recomende retomar o plano ou ajustar de novo; para propor um ajuste agora, use apenas {"kind":"session_change","reason":"motivo curto"} — não proponha return_session nesta resposta.`;
}
