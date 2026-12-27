import { EmbeddingFailoverService } from './embedding-failover.service';
import type { OpenAiProvider } from './openai-provider';
import type { OpenCodeGoProvider } from './opencode-go-provider';

describe('EmbeddingFailoverService', () => {
  const openCodeGo = {
    isConfigured: jest.fn(() => true),
    createEmbedding: jest.fn((text: string) =>
      Promise.resolve([text.length, 0.1]),
    ),
  };
  const openAi = {
    isConfigured: jest.fn(() => true),
    createEmbedding: jest.fn((text: string) =>
      Promise.resolve([text.length, 0.2]),
    ),
  };

  function createService(): EmbeddingFailoverService {
    return new EmbeddingFailoverService(
      openCodeGo as unknown as OpenCodeGoProvider,
      openAi as unknown as OpenAiProvider,
    );
  }

  beforeEach(() => {
    openCodeGo.isConfigured.mockReturnValue(true);
    openCodeGo.createEmbedding.mockClear();
    openCodeGo.createEmbedding.mockImplementation((text: string) =>
      Promise.resolve([text.length, 0.1]),
    );
    openAi.isConfigured.mockReturnValue(true);
    openAi.createEmbedding.mockClear();
    openAi.createEmbedding.mockImplementation((text: string) =>
      Promise.resolve([text.length, 0.2]),
    );
  });

  it('gera o embedding pelo OpenCode Go sem chamar o OpenAI', async () => {
    const vector = await createService().embed('corrida');

    expect(vector).toEqual([7, 0.1]);
    expect(openCodeGo.createEmbedding).toHaveBeenCalledWith('corrida');
    expect(openAi.createEmbedding).not.toHaveBeenCalled();
  });

  it('cai para o OpenAI quando o OpenCode Go falha', async () => {
    openCodeGo.createEmbedding.mockRejectedValue(new Error('sem saldo'));

    const vector = await createService().embed('corrida');

    expect(vector).toEqual([7, 0.2]);
    expect(openAi.createEmbedding).toHaveBeenCalledWith('corrida');
  });

  it('pula o OpenCode Go quando ele não está configurado', async () => {
    openCodeGo.isConfigured.mockReturnValue(false);

    const vector = await createService().embed('corrida');

    expect(vector).toEqual([7, 0.2]);
    expect(openCodeGo.createEmbedding).not.toHaveBeenCalled();
    expect(openAi.createEmbedding).toHaveBeenCalledWith('corrida');
  });

  it('devolve erro quando nenhum fornecedor de embedding está configurado', async () => {
    openCodeGo.isConfigured.mockReturnValue(false);
    openAi.isConfigured.mockReturnValue(false);

    await expect(createService().embed('corrida')).rejects.toThrow(
      'Nenhum fornecedor de embedding configurado',
    );
  });
});
