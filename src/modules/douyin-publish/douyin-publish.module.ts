import { Module } from '@nestjs/common';
import { BehaviorModule } from '../behavior/behavior.module.js';
import { AdminModule } from '../admin/admin.module.js';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { DouyinWorkbenchModule } from '../douyin-workbench/douyin-workbench.module.js';
import { DouyinPublishController } from './controller/douyin-publish.controller.js';
import { DouyinPublishTaskController } from './controller/douyin-publish-task.controller.js';
import { DouyinPublishWebhookController } from './controller/douyin-publish-webhook.controller.js';
import { DouyinPublishTokenGuard } from './guards/douyin-publish-token.guard.js';
import { DouyinPublishWebhookGuard } from './guards/douyin-publish-webhook.guard.js';
import { DouyinMiniappSchemaService } from './services/douyin-miniapp-schema.service.js';
import { DouyinPublishLibraryService } from './services/douyin-publish-library.service.js';
import { DouyinPublishTrashService } from './services/douyin-publish-trash.service.js';
import { DouyinPublishWorkService } from './services/douyin-publish-work.service.js';
import { DouyinPublishWebhookService } from './services/douyin-publish-webhook.service.js';

/**
 * @description 装配抖音视频发布库管理端与小程序扫码发布能力。
 * @keyword-cn 抖音发布模块, 扫码发布
 * @keyword-en douyin-publish-module, qr-publishing
 */
@Module({
  imports: [
    AdminModule,
    BehaviorModule,
    DataSourceModule,
    DouyinWorkbenchModule,
  ],
  controllers: [
    DouyinPublishController,
    DouyinPublishTaskController,
    DouyinPublishWebhookController,
  ],
  providers: [
    DouyinMiniappSchemaService,
    DouyinPublishLibraryService,
    DouyinPublishWorkService,
    DouyinPublishTrashService,
    DouyinPublishTokenGuard,
    DouyinPublishWebhookService,
    DouyinPublishWebhookGuard,
  ],
  exports: [DouyinPublishLibraryService, DouyinPublishWorkService],
})
export class DouyinPublishModule {}
