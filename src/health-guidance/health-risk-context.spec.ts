import {
  buildHealthRiskContext,
  type HealthRiskHistoryMessage,
} from './health-risk-context';

interface ParsedContext {
  mensagem: string;
  ultimasMensagens: { autor: 'atleta' | 'coach'; texto: string }[];
  treinoDeReferencia?: {
    dia: string;
    data: string;
    tipo: string;
    distanciaKm: number;
    pace: string;
  };
}

function parse(context: string): ParsedContext {
  return JSON.parse(context) as ParsedContext;
}

describe('buildHealthRiskContext', () => {
  it('envia a mensagem e no máximo as seis últimas mensagens da conversa', () => {
    const history: HealthRiskHistoryMessage[] = Array.from(
      { length: 8 },
      (_, index) => ({
        role: index % 2 === 0 ? 'user' : 'coach',
        content: `mensagem ${index + 1}`,
      }),
    );

    const context = parse(
      buildHealthRiskContext({
        message: 'Senti um desconforto no joelho.',
        history,
      }),
    );

    expect(context.mensagem).toBe('Senti um desconforto no joelho.');
    expect(context.ultimasMensagens).toHaveLength(6);
    expect(context.ultimasMensagens[0]).toEqual({
      autor: 'atleta',
      texto: 'mensagem 3',
    });
    expect(context.ultimasMensagens[5]).toEqual({
      autor: 'coach',
      texto: 'mensagem 8',
    });
    expect(context.treinoDeReferencia).toBeUndefined();
  });

  it('limita o tamanho de cada mensagem', () => {
    const context = parse(
      buildHealthRiskContext({ message: 'a'.repeat(700), history: [] }),
    );

    expect(context.mensagem).toHaveLength(603);
    expect(context.mensagem.endsWith('...')).toBe(true);
  });

  it('inclui o treino de referência quando existe', () => {
    const context = parse(
      buildHealthRiskContext({
        message: 'Sinto dor no joelho.',
        history: [],
        session: {
          dia: 'Qua',
          data: '16/12/2026',
          tipo: 'easy',
          distanciaKm: 8,
          pace: '5:50/km',
        },
      }),
    );

    expect(context.treinoDeReferencia).toEqual({
      dia: 'Qua',
      data: '16/12/2026',
      tipo: 'easy',
      distanciaKm: 8,
      pace: '5:50/km',
    });
  });
});
