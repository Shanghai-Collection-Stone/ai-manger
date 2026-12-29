import { Module } from '@nestjs/common';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { GalleryTagLinkService } from '../gallery/services/gallery-tag-link.service.js';
import { MediaOperationService } from './services/media-operation.service.js';
import { MediaTagDictionaryService } from './services/media-tag-dictionary.service.js';

/**
 * @description 图库与视频库共用的标签字典和操作记录。只依赖数据库，两个素材库都可引入而不互相循环依赖。
 * @keyword-cn 素材目录模块, 共用标签字典
 * @keyword-en media-catalog-module, shared-tag-dictionary
 */
@Module({
  imports: [DataSourceModule],
  providers: [GalleryTagLinkService, MediaOperationService, MediaTagDictionaryService],
  exports: [GalleryTagLinkService, MediaOperationService, MediaTagDictionaryService],
})
export class MediaCatalogModule {}
