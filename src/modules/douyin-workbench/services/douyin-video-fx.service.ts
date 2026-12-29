import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpensourceVideoClientService } from '../../opensource-video/services/opensource-video-client.service.js';
import {
  clampOpensourceVideoResolution,
  isOpensourceVideoProvider,
  mapOpensourceVideoStatus,
  resolveOpensourceVideoMode,
} from '../../opensource-video/services/opensource-video-params.js';
import { WORKFLOW_NODES } from '../../workflow-model/entities/workflow-model.entity.js';
import { WorkflowModelService } from '../../workflow-model/services/workflow-model.service.js';
import type { DouyinFxClip } from '../entities/douyin-workbench.entity.js';
import { buildFxPrompt } from './douyin-video-kit.js';
import { DouyinVideoStorageService } from './douyin-video-storage.service.js';
import { DouyinWorkbenchRepositoryService } from './douyin-workbench-repository.service.js';

type DouyinScope = { tenantId?: string; userId: string };

/**
 * @description AI 动效素材的时长（秒）：拼接时循环播放，3 秒足够。
 * @keyword-cn 动效素材时长, 特效片段长度
 * @keyword-en fx-clip-seconds, effect-length
 */
export const DOUYIN_FX_SECONDS = 3;

/**
 * @description 一个动效素材生成超过这么久还没好就判失败（不再等）。
 * @keyword-cn 动效素材超时, 生成超时
 * @keyword-en fx-timeout, generation-timeout
 */
export const DOUYIN_FX_TIMEOUT_MS = 20 * 60 * 1000;

/**
 * @description AI 动效素材（视频模型在绿底上生成的几秒特效小片段，相当于 GIF 素材）的后台生成：导演点名的特效登记在 `videoTemplate.kit.fx`，
 *   这里逐个提交给自建 MiniMax-H3 文生视频、轮询、下载存进视频库，状态写回登记表；拼接时可用的特效抠绿后叠到对应段上。
 *   不挡出片：没生成好的段拼接时就不叠。同一选题同时只跑一轮。
 * @keyword-cn AI动效素材生成, 绿底特效视频
 * @keyword-en ai-fx-generation, green-screen-fx-clips
 */
@Injectable()
export class DouyinVideoFxService {
  private readonly logger = new Logger(DouyinVideoFxService.name);
  private readonly running = new Set<number>();
  /** 轮询间隔（毫秒），测试里设小 */
  pollMs = 15 * 1000;

  constructor(
    private readonly repository: DouyinWorkbenchRepositoryService,
    private readonly workflowModels: WorkflowModelService,
    private readonly opensourceVideos: OpensourceVideoClientService,
    private readonly storage: DouyinVideoStorageService,
  ) {}

  /**
   * @description 补齐一个选题的 AI 动效素材：把排队和生成中的逐个往前推，直到都结束（或轮询超过 25 分钟）；出错只记在这一项上。
   * @keyword-cn 补动效素材, 后台轮询
   * @keyword-en fill-fx-clips, background-polling
   * @param topicId 子选题 ID。
   * @param scope 租户用户作用域。
   */
  async fill(topicId: number, scope: DouyinScope): Promise<void> {
    if (this.running.has(topicId)) return;
    this.running.add(topicId);
    try {
      for (let round = 0; round < 100; round += 1) {
        const topic = await this.repository.get(topicId, scope);
        const registry = topic?.videoTemplate?.kit?.fx;
        if (!registry) return;
        const open = Object.entries(registry).filter(
          ([, clip]) => clip.status === 'pending' || clip.status === 'running',
        );
        if (!open.length) return;
        for (const [key, clip] of open) {
          const next = await this.advance(topicId, clip, scope).catch(
            (error: unknown): DouyinFxClip => ({
              ...clip,
              status: 'failed',
              error: error instanceof Error ? error.message : String(error),
              updatedAt: new Date(),
            }),
          );
          if (next !== clip)
            await this.repository.setVideoFxClip(topicId, key, next, scope);
        }
        await new Promise((resolve) => setTimeout(resolve, this.pollMs));
      }
    } catch (error) {
      this.logger.warn(
        `[fill] topic=${topicId} 补动效素材失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running.delete(topicId);
    }
  }

  /**
   * @description 推进一个动效素材一步：排队的提交给视频模型；生成中的查一次，好了下载存视频库、失败或超时记原因；没变化时原样返回同一个对象。
   * @keyword-cn 推进动效素材, 提交查询下载
   * @keyword-en advance-fx-clip, submit-poll-download
   * @param topicId 子选题 ID（存视频库时命名用）。
   * @param clip 当前状态。
   * @param scope 租户用户作用域。
   * @returns 新状态（没变化时是同一个对象）。
   */
  private async advance(
    topicId: number,
    clip: DouyinFxClip,
    scope: DouyinScope,
  ): Promise<DouyinFxClip> {
    const runtime = await this.workflowModels.resolveNodeRuntime(
      WORKFLOW_NODES.douyinWorkbench.key,
      WORKFLOW_NODES.douyinWorkbench.storeVisitVideo,
    );
    const mode = runtime ? resolveOpensourceVideoMode(runtime.model) : null;
    if (!runtime || !isOpensourceVideoProvider(runtime.providerCode) || !mode)
      return {
        ...clip,
        status: 'failed',
        error:
          'AI 动效素材只支持自建 MiniMax-H3：后台「抖音视频制作 · 生视频」节点没有选自建服务',
        updatedAt: new Date(),
      };
    if (clip.status === 'pending' || !clip.jobId) {
      const job = await this.opensourceVideos.createVideo(runtime, {
        prompt: buildFxPrompt(clip.prompt),
        duration: DOUYIN_FX_SECONDS,
        aspect_ratio: '9:16',
        megapixels: clampOpensourceVideoResolution(undefined).megapixels,
        mode,
      });
      return {
        ...clip,
        status: 'running',
        jobId: String(job.id),
        updatedAt: new Date(),
      };
    }
    const job = await this.opensourceVideos.getVideo(runtime, clip.jobId);
    const state = mapOpensourceVideoStatus(job.status);
    if (state === 'failed')
      return {
        ...clip,
        status: 'failed',
        error: '视频模型没生成出这个动效素材',
        updatedAt: new Date(),
      };
    if (state !== 'completed') {
      return Date.now() - new Date(clip.updatedAt).getTime() >
        DOUYIN_FX_TIMEOUT_MS
        ? {
            ...clip,
            status: 'failed',
            error: '生成超时',
            updatedAt: new Date(),
          }
        : clip;
    }
    const target = join(tmpdir(), `douyin-fx-${randomUUID()}.mp4`);
    try {
      await this.opensourceVideos.downloadVideo(runtime, clip.jobId, target);
      const saved = await this.storage.saveFile(target, {
        name: `AI动效素材 ${clip.zh}`.slice(0, 80),
        scope,
        tags: ['抖音动效素材', 'AI生成', `选题${topicId}`],
        origin: 'ai-clip',
        durationSeconds: DOUYIN_FX_SECONDS,
      });
      return {
        ...clip,
        status: 'ready',
        url: saved.url,
        updatedAt: new Date(),
      };
    } finally {
      await unlink(target).catch(() => undefined);
    }
  }
}
