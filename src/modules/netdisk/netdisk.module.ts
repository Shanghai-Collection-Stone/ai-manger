import { Module } from '@nestjs/common';
import { BehaviorModule } from '../behavior/behavior.module.js';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { AdminModule } from '../admin/admin.module.js';
import { AuditLogModule } from '../audit-log/audit-log.module.js';
import { WorkspaceModule } from '../workspace/workspace.module.js';
import { VideoLibraryModule } from '../video-library/video-library.module.js';
import { NetdiskController } from './controller/netdisk.controller.js';
import { DriveTransferController } from './controller/drive-transfer.controller.js';
import { DriveController } from './controller/drive.controller.js';
import { NetdiskService } from './services/netdisk.service.js';
import { NetdiskStorageService } from './services/netdisk-storage.service.js';
import { DriveService } from './services/drive.service.js';
import { DriveTagService } from './services/drive-tag.service.js';
import { DriveStorageService } from './services/drive-storage.service.js';
import { MemoryLinkService } from './services/memory-link.service.js';

/**
 * @description 网盘模块(v2),租户网盘真实文件存储、文件树 CRUD、容量配额与审计埋点；
 *   团队记忆(原团队网盘：Obsidian 式笔记、双链与版本、成员个人目录、标签与全文检索、本地/OSS 附件存储、直传)由 `DriveService`
 *   与 `MemoryLinkService` 提供，导出给 tenant-mcp 的 memory_ 工具使用。
 *   `VideoLibraryModule` 提供 OSS 签名与对象读写。
 * @keyword-en netdisk module
 * @keyword-cn 网盘模块
 */
@Module({
  imports: [
    DataSourceModule,
    AdminModule,
    AuditLogModule,
    BehaviorModule,
    WorkspaceModule,
    VideoLibraryModule,
  ],
  controllers: [NetdiskController, DriveController, DriveTransferController],
  providers: [
    NetdiskService,
    NetdiskStorageService,
    DriveService,
    DriveTagService,
    DriveStorageService,
    MemoryLinkService,
  ],
  exports: [NetdiskService, DriveService],
})
export class NetdiskModule {}
