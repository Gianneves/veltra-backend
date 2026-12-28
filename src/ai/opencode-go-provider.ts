import { Injectable } from '@nestjs/common';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { randomUUID } from 'crypto';
import {
  AiProvider,
  PRIMARY_AI_PROVIDER,
  type AiProviderName,
  type AiProviderRequest,
  type AiProviderResult,
} from './ai-provider';
import { AiModelRouter, type AiTier, type ModelDecision } from './model-router';
import {
  messageText,
  runProviderCall,
  toProviderMessages,
} from './provider-runtime';

const PROVIDER_NAME: AiProviderName = PRIMARY_AI_PROVIDER;
const BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
const DEFAULT_MODEL = 'deepseek-v4.1-flash';
const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';
const CLIENT_USER_AGENT = 'veltra-coach/1.0';

@Injectable()
export class OpenCodeGoProvider extends AiProvider {
  private readonly sessionId = randomUUID();

  constructor(private readonly modelRouter: AiModelRouter) {
    super();
  }

  decide(request: AiProviderRequest): ModelDecision {
    const routed = this.modelRouter.decide(request.routing);
    const decision: ModelDecision = {
      tier: routed.tier,
      model: this.modelName(),
      reason: routed.reason,
    };
    console.info(
      `[ai] task=${request.task} tier=${decision.tier} model=${decision.model} reason=${decision.reason}`,
    );
    return decision;
  }

  canEscalate(): boolean {
    return false;
  }

  isConfigured(): boolean {
    return !!process.env.OPENCODE_GO_API_KEY?.trim();
  }

  async complete(
    request: AiProviderRequest,
    tier: AiTier,
  ): Promise<AiProviderResult> {
    return runProviderCall(PROVIDER_NAME, request.timeoutMs, async (signal) => {
      const model = this.createModel(request);
      const response = await model.invoke(
        toProviderMessages(request.messages),
        { signal },
      );

      return {
        text: messageText(response),
        decision: this.decision(tier),
        usage: response.usage_metadata,
        provider: PROVIDER_NAME,
      };
    });
  }

  async stream(
    request: AiProviderRequest,
    tier: AiTier,
    onToken: (token: string) => void,
  ): Promise<AiProviderResult> {
    return runProviderCall(PROVIDER_NAME, request.timeoutMs, async (signal) => {
      const model = this.createModel(request);
      const stream = await model.stream(toProviderMessages(request.messages), {
        signal,
      });

      let text = '';
      let usage: unknown;

      for await (const chunk of stream) {
        if (chunk.usage_metadata) usage = chunk.usage_metadata;
        const token = typeof chunk.content === 'string' ? chunk.content : '';
        if (!token) continue;
        text += token;
        onToken(token);
      }

      return {
        text,
        decision: this.decision(tier),
        usage,
        provider: PROVIDER_NAME,
      };
    });
  }

  createEmbedding(text: string): Promise<number[]> {
    const cleanSpaces = text.replace(/\s+/g, ' ').trim();
    const embeddings = new OpenAIEmbeddings({
      apiKey: process.env.OPENCODE_GO_API_KEY,
      model: this.embeddingModelName(),
      configuration: { baseURL: BASE_URL },
    });

    return embeddings.embedQuery(cleanSpaces);
  }

  private createModel(request: AiProviderRequest): ChatOpenAI {
    return new ChatOpenAI({
      apiKey: process.env.OPENCODE_GO_API_KEY,
      model: this.modelName(),
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      streamUsage: false,
      configuration: {
        baseURL: BASE_URL,
        defaultHeaders: {
          'x-opencode-session': this.sessionId,
          'User-Agent': CLIENT_USER_AGENT,
        },
      },
    });
  }

  private modelName(): string {
    const name = process.env.OPENCODE_GO_MODEL?.trim();
    return name && name.length > 0 ? name : DEFAULT_MODEL;
  }

  private embeddingModelName(): string {
    const name = process.env.OPENCODE_GO_EMBEDDING_MODEL?.trim();
    return name && name.length > 0 ? name : DEFAULT_EMBEDDING_MODEL;
  }

  private decision(tier: AiTier): ModelDecision {
    return {
      tier,
      model: this.modelName(),
      reason: 'primary_single_model',
    };
  }
}
