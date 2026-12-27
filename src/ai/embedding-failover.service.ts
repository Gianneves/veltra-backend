import { Injectable } from '@nestjs/common';
import { EmbeddingProvider } from './embedding-provider';
import { OpenAiProvider } from './openai-provider';
import { OpenCodeGoProvider } from './opencode-go-provider';

@Injectable()
export class EmbeddingFailoverService extends EmbeddingProvider {
  constructor(
    private readonly openCodeGo: OpenCodeGoProvider,
    private readonly openAi: OpenAiProvider,
  ) {
    super();
  }

  async embed(text: string): Promise<number[]> {
    let lastError: Error | undefined;

    for (const provider of [this.openCodeGo, this.openAi]) {
      if (!provider.isConfigured()) continue;

      try {
        return await provider.createEmbedding(text);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        console.warn('Falha ao gerar embedding:', lastError.message);
      }
    }

    if (lastError) throw lastError;
    throw new Error('Nenhum fornecedor de embedding configurado');
  }
}
