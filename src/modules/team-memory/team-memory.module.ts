import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module.js';
import { AiAgentModule } from '../ai-agent/ai-agent.module.js';
import { BehaviorModule } from '../behavior/behavior.module.js';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { NetdiskModule } from '../netdisk/netdisk.module.js';
import { WorkflowModelModule } from '../workflow-model/workflow-model.module.js';
import { TeamMemoryController } from './controller/team-memory.controller.js';
import { AmberInsightService } from './services/amber-insight.service.js';
import { AmberLinkService } from './services/amber-link.service.js';
import { MemoryAutomationService } from './services/memory-automation.service.js';
import { MemoryClassifyService } from './services/memory-classify.service.js';
import { MemoryDataService } from './services/memory-data.service.js';
import { MemoryHistoryService } from './services/memory-history.service.js';
import { MemoryLlmService } from './services/memory-llm.service.js';
import { MemoryPreferenceService } from './services/memory-preference.service.js';
import { WorkNoteService } from './services/work-note.service.js';

/**
 * @description Amber 自动整理模块：业务数据引用（笔记里的数据卡片）、作品笔记（由行为事件自动建）、AI 分类（归类、合并、改名、规律）
 *   、母选题推理分析（标签连线成推理图并给选题建议）、个人偏好笔记（按本人行为记录总结，生成时注入）、定时整理与历史整理（开始记录行为之前的旧数据一次补进来）。笔记读写走 NetdiskModule 的 DriveService；MemoryDataService 导出给 tenant-mcp 的 amber_data 工具，
 *   MemoryPreferenceService 导出给小红书选题 / 文章与抖音脚本生成注入个人偏好。
 * @keyword-cn Amber 自动整理模块
 * @keyword-en team-memory-module
 */
@Module({
  imports: [
    DataSourceModule,
    AdminModule,
    AiAgentModule,
    BehaviorModule,
    NetdiskModule,
    WorkflowModelModule,
  ],
  controllers: [TeamMemoryController],
  providers: [
    MemoryDataService,
    AmberLinkService,
    AmberInsightService,
    MemoryLlmService,
    WorkNoteService,
    MemoryClassifyService,
    MemoryPreferenceService,
    MemoryHistoryService,
    MemoryAutomationService,
  ],
  exports: [
    MemoryDataService,
    AmberLinkService,
    AmberInsightService,
    MemoryAutomationService,
    MemoryPreferenceService,
  ],
})
export class TeamMemoryModule {}
