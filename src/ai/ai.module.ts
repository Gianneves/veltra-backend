import { Module } from '@nestjs/common';
import { RedisModule } from 'src/redis/redis.module';
import { AiFailoverService } from './ai-failover.service';
import { AiProvider } from './ai-provider';
import { AiProviderStateService } from './ai-provider-state.service';
import { AiService } from './ai.service';
import { DeepSeekProvider } from './deepseek-provider';
import { EmbeddingFailoverService } from './embedding-failover.service';
import { EmbeddingProvider } from './embedding-provider';
import { AiModelRouter } from './model-router';
import { OpenAiProvider } from './openai-provider';
import { OpenCodeGoProvider } from './opencode-go-provider';

@Module({
  imports: [RedisModule],
  providers: [
    AiService,
    AiModelRouter,
    OpenAiProvider,
    OpenCodeGoProvider,
    DeepSeekProvider,
    AiProviderStateService,
    AiFailoverService,
    EmbeddingFailoverService,
    { provide: AiProvider, useExisting: AiFailoverService },
    { provide: EmbeddingProvider, useExisting: EmbeddingFailoverService },
  ],
  exports: [AiService, AiProviderStateService],
})
export class AiModule {}
