import { OpenCodeGoProvider } from './opencode-go-provider';
import type { AiModelRouter } from './model-router';
import type { AiProviderRequest } from './ai-provider';

describe('OpenCodeGoProvider', () => {
  const originalKey = process.env.OPENCODE_GO_API_KEY;
  const originalModel = process.env.OPENCODE_GO_MODEL;
  const router = {
    decide: jest.fn(() => ({
      tier: 'premium' as const,
      model: 'gpt-4o',
      reason: 'goal_assessment_summary',
    })),
  };
  const request: AiProviderRequest = {
    task: 'goal_assessment',
    messages: [{ role: 'user', content: 'contexto' }],
    temperature: 0.2,
    maxTokens: 500,
    timeoutMs: 20000,
    routing: { task: 'goal_assessment' },
  };

  afterEach(() => {
    if (originalKey === undefined) delete process.env.OPENCODE_GO_API_KEY;
    else process.env.OPENCODE_GO_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENCODE_GO_MODEL;
    else process.env.OPENCODE_GO_MODEL = originalModel;
  });

  it('configura-se apenas com OPENCODE_GO_API_KEY', () => {
    const provider = new OpenCodeGoProvider(router as unknown as AiModelRouter);

    delete process.env.OPENCODE_GO_API_KEY;
    expect(provider.isConfigured()).toBe(false);

    process.env.OPENCODE_GO_API_KEY = 'chave';
    expect(provider.isConfigured()).toBe(true);
  });

  it('decide com o tier do router e o modelo único configurado', () => {
    process.env.OPENCODE_GO_API_KEY = 'chave';
    process.env.OPENCODE_GO_MODEL = 'deepseek-v4.1-flash';
    const provider = new OpenCodeGoProvider(router as unknown as AiModelRouter);
    const info = jest.spyOn(console, 'info').mockImplementation();

    const decision = provider.decide(request);

    expect(decision).toEqual({
      tier: 'premium',
      model: 'deepseek-v4.1-flash',
      reason: 'goal_assessment_summary',
    });
    expect(provider.canEscalate()).toBe(false);
    info.mockRestore();
  });
});
