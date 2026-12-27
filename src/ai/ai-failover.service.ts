import { Injectable } from '@nestjs/common';
import {
  AiProvider,
  AiProviderUnavailableError,
  PRIMARY_AI_PROVIDER,
  type AiProviderName,
  type AiProviderRequest,
  type AiProviderResult,
} from './ai-provider';
import { AiProviderStateService } from './ai-provider-state.service';
import { DeepSeekProvider } from './deepseek-provider';
import type { AiTier, ModelDecision } from './model-router';
import { OpenAiProvider } from './openai-provider';
import { OpenCodeGoProvider } from './opencode-go-provider';

const SECONDARY: AiProviderName = 'deepseek';

interface ProviderEntry {
  name: AiProviderName;
  provider: AiProvider;
}

@Injectable()
export class AiFailoverService extends AiProvider {
  constructor(
    private readonly openCodeGo: OpenCodeGoProvider,
    private readonly deepSeek: DeepSeekProvider,
    private readonly openAi: OpenAiProvider,
    private readonly state: AiProviderStateService,
  ) {
    super();
  }

  decide(request: AiProviderRequest): ModelDecision {
    const entry =
      this.chain().find((item) => item.provider.isConfigured()) ??
      this.chain()[0];
    return entry.provider.decide(request);
  }

  canEscalate(provider: AiProviderName): boolean {
    const entry = this.chain().find((item) => item.name === provider);
    return entry ? entry.provider.canEscalate(provider) : false;
  }

  isConfigured(): boolean {
    return this.chain().some((entry) => entry.provider.isConfigured());
  }

  async complete(
    request: AiProviderRequest,
    tier: AiTier,
  ): Promise<AiProviderResult> {
    const { candidates, marker } = await this.candidates();
    if (candidates.length === 0) {
      throw new AiProviderUnavailableError(PRIMARY_AI_PROVIDER, 'transport');
    }

    for (let index = 0; index < candidates.length; index++) {
      const entry = candidates[index];
      const isPrimary = entry.name === PRIMARY_AI_PROVIDER;
      const hasNext = index < candidates.length - 1;

      try {
        const result = await entry.provider.complete(request, tier);
        if (!result.text.trim() && hasNext) {
          throw new AiProviderUnavailableError(entry.name, 'empty');
        }
        if (isPrimary && marker) await this.state.clearPrimaryDown();
        return result;
      } catch (err) {
        const switchable = this.switchesOn(err);

        if (isPrimary) {
          if (hasNext && switchable) {
            await this.state.markPrimaryDown();
            continue;
          }
          throw err;
        }

        if (hasNext && switchable) continue;

        await this.state.clearPrimaryDown();
        throw err;
      }
    }

    throw new AiProviderUnavailableError(PRIMARY_AI_PROVIDER, 'transport');
  }

  async stream(
    request: AiProviderRequest,
    tier: AiTier,
    onToken: (token: string) => void,
  ): Promise<AiProviderResult> {
    const { candidates, marker } = await this.candidates();
    if (candidates.length === 0) {
      throw new AiProviderUnavailableError(PRIMARY_AI_PROVIDER, 'transport');
    }

    for (let index = 0; index < candidates.length; index++) {
      const entry = candidates[index];
      const isPrimary = entry.name === PRIMARY_AI_PROVIDER;
      const hasNext = index < candidates.length - 1;
      let emitted = false;

      try {
        const result = await entry.provider.stream(request, tier, (token) => {
          emitted = true;
          onToken(token);
        });
        if (isPrimary && marker) await this.state.clearPrimaryDown();
        return result;
      } catch (err) {
        const switchable = this.switchesOn(err);

        if (isPrimary) {
          if (hasNext && switchable) {
            await this.state.markPrimaryDown();
            if (emitted) throw err;
            continue;
          }
          throw err;
        }

        if (hasNext && switchable && !emitted) continue;

        await this.state.clearPrimaryDown();
        throw err;
      }
    }

    throw new AiProviderUnavailableError(PRIMARY_AI_PROVIDER, 'transport');
  }

  private chain(): ProviderEntry[] {
    return [
      { name: PRIMARY_AI_PROVIDER, provider: this.openCodeGo },
      { name: SECONDARY, provider: this.deepSeek },
      { name: 'openai', provider: this.openAi },
    ];
  }

  private async candidates(): Promise<{
    candidates: ProviderEntry[];
    marker: { until: number } | null;
  }> {
    const configured = this.chain().filter((entry) =>
      entry.provider.isConfigured(),
    );
    const primaryConfigured = configured.some(
      (entry) => entry.name === PRIMARY_AI_PROVIDER,
    );
    const hasFallback = configured.some(
      (entry) => entry.name !== PRIMARY_AI_PROVIDER,
    );
    const marker = await this.state.primaryDown();
    const markedDown = marker !== null && marker.until > Date.now();
    const skipPrimary = primaryConfigured && hasFallback && markedDown;

    return {
      candidates: configured.filter(
        (entry) => !(skipPrimary && entry.name === PRIMARY_AI_PROVIDER),
      ),
      marker,
    };
  }

  private switchesOn(err: unknown): boolean {
    if (!(err instanceof AiProviderUnavailableError)) return false;

    if (err.reason === 'transport' || err.reason === 'timeout') return true;
    if (err.reason === 'empty') return true;

    if (err.reason === 'http' && err.status !== undefined) {
      return [401, 402, 403, 429].includes(err.status) || err.status >= 500;
    }

    return false;
  }
}
