import { Module } from '@nestjs/common';
import { DataSourceModule } from '../data-source/data-source.module.js';
import { BehaviorEventService } from './services/behavior-event.service.js';
import { BehaviorSettingsService } from './services/behavior-settings.service.js';

/**
 * @description 行为埋点模块：只提供事件写入、查询与租户采集开关，接口挂在 Amber（网盘）控制器下，
 *   被小红书选题、文章库、抖音工作台、抖音发布、视频库模块注入做埋点。
 * @keyword-cn 行为埋点模块
 * @keyword-en behavior-tracking-module
 */
@Module({
  imports: [DataSourceModule],
  providers: [BehaviorEventService, BehaviorSettingsService],
  exports: [BehaviorEventService, BehaviorSettingsService],
})
export class BehaviorModule {}
