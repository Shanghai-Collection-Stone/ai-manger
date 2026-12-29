import { Module } from '@nestjs/common';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { AdminModule } from '../admin/admin.module.js';
import { AiAgentModule } from '../ai-agent/ai-agent.module.js';
import { VideoLibraryModule } from '../video-library/video-library.module.js';
import { GalleryController } from './controller/gallery.controller.js';
import { GalleryTagAdminController } from './controller/gallery-tag-admin.controller.js';
import { GalleryService } from './services/gallery.service.js';
import { GalleryAiImageService } from './services/gallery-ai-image.service.js';
import { GalleryGroupService } from './services/gallery-group.service.js';
import { GalleryTagLibraryService } from './services/gallery-tag-library.service.js';
import { GalleryTagAdminService } from './services/gallery-tag-admin.service.js';
import { MediaCatalogModule } from '../media-catalog/media-catalog.module.js';
import { MaterialStyleService } from './material-styles/services/material-style.service.js';

/**
 * @description 装配图库服务，复用视频库模块导出的 OSS 存储服务。
 * @keyword-cn 图库模块, 图库存储
 * @keyword-en gallery-module, gallery-storage
 */
@Module({
  imports: [DataSourceModule, AdminModule, AiAgentModule, VideoLibraryModule, MediaCatalogModule],
  controllers: [GalleryController, GalleryTagAdminController],
  providers: [
    GalleryService,
    GalleryAiImageService,
    GalleryGroupService,
    GalleryTagLibraryService,
    GalleryTagAdminService,
    MaterialStyleService,
  ],
  exports: [
    GalleryService,
    GalleryAiImageService,
    GalleryGroupService,
    GalleryTagLibraryService,
    MaterialStyleService,
  ],
})
export class GalleryModule {}
