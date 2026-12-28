import { ChatOpenAI } from '@langchain/openai';
import type { AiModelRouter } from './model-router';
import type { AiProviderRequest } from './ai-provider';
import { OpenCodeGoProvider } from './opencode-go-provider';

jest.mock('@langchain/openai', () => ({
  ChatOpenAI: jest.fn(),
  OpenAIEmbeddings: jest.fn(),
}));

const chatOpenAIMock = ChatOpenAI as unknown as jest.Mock;

describe('OpenCodeGoProvider headers', () => {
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

  beforeEach(() => {
    process.env.OPENCODE_GO_API_KEY = 'chave';
    process.env.OPENCODE_GO_MODEL = 'deepseek-v4.1-flash';
    chatOpenAIMock.mockReset();
    chatOpenAIMock.mockImplementation(() => ({
      invoke: jest.fn().mockResolvedValue({ content: 'ok' }),
    }));
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.OPENCODE_GO_API_KEY;
    else process.env.OPENCODE_GO_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENCODE_GO_MODEL;
    else process.env.OPENCODE_GO_MODEL = originalModel;
  });

  it('envia x-opencode-session estável e User-Agent próprio nas chamadas de texto', async () => {
    const provider = new OpenCodeGoProvider(router as unknown as AiModelRouter);

    await provider.complete(request, 'premium');
    await provider.complete(request, 'premium');

    const calls = chatOpenAIMock.mock.calls as unknown as Array<
      [
        {
          configuration?: {
            baseURL?: string;
            defaultHeaders?: Record<string, string>;
          };
        },
      ]
    >;
    const first = calls[0][0];
    const second = calls[1][0];
    const headers = first.configuration?.defaultHeaders ?? {};

    expect(first.configuration?.baseURL).toBe(
      'https://opencode.ai/inference/go/openai/v1',
    );
    expect(headers['x-opencode-session']).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers['User-Agent']).toBe('veltra-coach/1.0');
    expect(second.configuration?.defaultHeaders?.['x-opencode-session']).toBe(
      headers['x-opencode-session'],
    );
  });
});
