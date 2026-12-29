import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module.js';
import { AiAgentModule } from '../ai-agent/ai-agent.module.js';
import { AiBillingModule } from '../ai-billing/ai-billing.module.js';
import { ArticleLibraryModule } from '../article-library/article-library.module.js';
import { BehaviorModule } from '../behavior/behavior.module.js';
import { CanvasModule } from '../canvas/canvas.module.js';
import { McpFunctionCallModule } from '../function-call/mcp/mcp.module.js';
import { GalleryModule } from '../gallery/gallery.module.js';
import { GenerationQueueModule } from '../generation-queue/generation-queue.module.js';
import { KnowledgeModule } from '../knowledge/knowledge.module.js';
import { TodoModule } from '../todo/todo.module.js';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { TeamMemoryModule } from '../team-memory/team-memory.module.js';
import { WorkflowModelModule } from '../workflow-model/workflow-model.module.js';
import { XhsTopicController } from './controller/xhs-topic.controller.js';
import { XhsTopicService } from './services/xhs-topic.service.js';
import { XhsTopicRepositoryService } from './services/xhs-topic-repository.service.js';
import { XhsArticleGenerationService } from './services/xhs-article-generation.service.js';
import { XhsTopicCleanupService } from './services/xhs-topic-cleanup.service.js';
import { XhsTopicCleanupSettingsService } from './services/xhs-topic-cleanup-settings.service.js';

/**
 * @description 小红书 AI 选题模块，编排 Agent 候选、MCP 搜索、Todo、真实图库与 MongoDB 真实选题。
 * @keyword-cn 小红书选题模块, 选题生成
 * @keyword-en xhs-topic-module, topic-generation
 */
@Module({
  imports: [
    AdminModule,
    AiAgentModule,
    AiBillingModule,
    ArticleLibraryModule,
    BehaviorModule,
    CanvasModule,
    DataSourceModule,
    GalleryModule,
    GenerationQueueModule,
    KnowledgeModule,
    McpFunctionCallModule,
    TodoModule,
    TeamMemoryModule,
    WorkflowModelModule,
  ],
  controllers: [XhsTopicController],
  providers: [
    XhsArticleGenerationService,
    XhsTopicCleanupService,
    XhsTopicCleanupSettingsService,
    XhsTopicRepositoryService,
    // 文章库回收站按字符串令牌清空选题文章，避免两个模块静态互相依赖
    {
      provide: 'XhsTopicRepositoryService',
      useExisting: XhsTopicRepositoryService,
    },
    XhsTopicService,
  ],
  exports: [
    XhsArticleGenerationService,
    XhsTopicRepositoryService,
    XhsTopicService,
  ],
})
export class XhsTopicModule {}
