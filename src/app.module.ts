import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AiContextModule } from './modules/ai-context/ai-context.module';
import { ContextModule } from './modules/context/context.module';
import { SchemaModule } from './modules/schema/schema.module';
import { AiAgentModule } from './modules/ai-agent/ai-agent.module';
import { FormatModule } from './modules/format/format.module';
import { ChatMainModule } from './modules/chat-main/chat-main.module';
import { EmbeddingModule } from './modules/shared/embedding/embedding.module';
import { DataSourceModule } from './modules/data-source/data-source.module';
import { SkillThoughtModule } from './modules/skill-thought/skill-thought.module';
import { SkillThoughtTestModule } from './modules/skill-thought-test/skill-thought-test.module';
import { BatchTaskModule } from './modules/batch-task/batch-task.module';
import { GalleryModule } from './modules/gallery/gallery.module';
import { VideoLibraryModule } from './modules/video-library/video-library.module.js';
import { GalleryZipImportModule } from './modules/gallery/zip-import/gallery-zip-import.module';
import { CanvasModule } from './modules/canvas/canvas.module';
import { GraphModule } from './modules/graph/graph.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { SassModule } from './modules/sass/sass.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { DecisionCardModule } from './modules/decision-card/decision-card.module.js';
import { MongoQueryModule } from './modules/mongo-query/mongo-query.module.js';
import { DashboardConfigModule } from './modules/dashboard-config/dashboard-config.module.js';
import { ImageAntiDetectionModule } from './modules/image-anti-detection/image-anti-detection.module.js';
import { ArticleLibraryModule } from './modules/article-library/article-library.module.js';
import { FeaturedArticleModule } from './modules/featured-article/featured-article.module.js';
import { TenantCredentialModule } from './modules/tenant-credential/tenant-credential.module.js';
import { FinanceModule } from './modules/finance/finance.module.js';
import { AuditLogModule } from './modules/audit-log/audit-log.module.js';
import { WorkspaceModule } from './modules/workspace/workspace.module.js';
import { WorkspaceCollabModule } from './modules/workspace-collab/workspace-collab.module.js';
import { NetdiskModule } from './modules/netdisk/netdisk.module.js';
import { TeamMemoryModule } from './modules/team-memory/team-memory.module.js';
import { NoticeModule } from './modules/notice/notice.module.js';
import { XhsTopicModule } from './modules/xhs-topic/xhs-topic.module.js';
import { XhsTopicDataModule } from './modules/xhs-topic-data/xhs-topic-data.module.js';
import { HotTopicModule } from './modules/hot-topic/hot-topic.module.js';
import { SuperClawModule } from './modules/super-claw/super-claw.module.js';
import { BrowserAuthModule } from './modules/browser-auth/browser-auth.module.js';
import { AiBillingModule } from './modules/ai-billing/ai-billing.module.js';
import { DouyinPersonaModule } from './modules/douyin-persona/douyin-persona.module.js';
import { DouyinMusicModule } from './modules/douyin-music/douyin-music.module.js';
import { DouyinWorkbenchModule } from './modules/douyin-workbench/douyin-workbench.module.js';
import { DouyinPublishModule } from './modules/douyin-publish/douyin-publish.module.js';
import { DouyinDataModule } from './modules/douyin-data/douyin-data.module.js';
import { KnowledgeModule } from './modules/knowledge/knowledge.module.js';
import { WorkflowModelModule } from './modules/workflow-model/workflow-model.module.js';
import { ModelConcurrencyModule } from './modules/model-concurrency/model-concurrency.module.js';
import { SmsVerificationModule } from './modules/sms-verification/sms-verification.module.js';
import { AliyunConfigModule } from './modules/aliyun-config/aliyun-config.module.js';
import { MailModule } from './modules/mail/mail.module.js';
import { EmailVerificationModule } from './modules/email-verification/email-verification.module.js';
import { TenantCreditModule } from './modules/tenant-credit/tenant-credit.module.js';
import { TenantJoinModule } from './modules/tenant-join/tenant-join.module.js';
import { OpsReportModule } from './modules/ops-report/ops-report.module.js';
import { TenantMcpModule } from './modules/tenant-mcp/tenant-mcp.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '.env.development', '.env.local'],
    }),
    EmbeddingModule,
    ContextModule,
    AiContextModule,
    SchemaModule,
    AiAgentModule,
    FormatModule,
    ChatMainModule,
    DataSourceModule,
    SkillThoughtModule,
    SkillThoughtTestModule,
    BatchTaskModule,
    GalleryModule,
    GalleryZipImportModule,
    VideoLibraryModule,
    CanvasModule,
    GraphModule,
    DashboardModule,
    SassModule,
    AdminModule,
    DecisionCardModule,
    MongoQueryModule,
    DashboardConfigModule,
    ImageAntiDetectionModule,
    ArticleLibraryModule,
    FeaturedArticleModule,
    TenantCredentialModule,
    FinanceModule,
    AuditLogModule,
    WorkspaceModule,
    WorkspaceCollabModule,
    NetdiskModule,
    TeamMemoryModule,
    NoticeModule,
    XhsTopicModule,
    XhsTopicDataModule,
    HotTopicModule,
    SuperClawModule,
    BrowserAuthModule,
    SmsVerificationModule,
    AliyunConfigModule,
    MailModule,
    EmailVerificationModule,
    TenantCreditModule,
    TenantJoinModule,
    OpsReportModule,
    TenantMcpModule,
    AiBillingModule,
    DouyinPersonaModule,
    DouyinMusicModule,
    DouyinWorkbenchModule,
    DouyinPublishModule,
    DouyinDataModule,
    KnowledgeModule,
    WorkflowModelModule,
    ModelConcurrencyModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
