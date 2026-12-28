import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Put,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DriveService } from '../services/drive.service.js';
import { driveMimeOf } from '../services/drive-path.js';

/**
 * @description 网盘本地存储模式的直传与下载入口。不走后台登录态，凭 `amber_attach_begin` / `amber_download_url`
 *   签发的 HMAC 令牌访问(令牌带有效期，只能用于对应的上传会话或文件)。OSS 模式下客户端直连 OSS，不经过这里。
 * @keyword-en drive transfer controller
 * @keyword-cn 网盘传输控制器
 */
@Controller(['api/amber/transfer', 'api/drive/transfer'])
export class DriveTransferController {
  constructor(private readonly drive: DriveService) {}

  /**
   * @description 接收 PUT 原始字节(`curl -T 文件 URL`)，写完后需再调 `amber_attach_commit` 登记
   * @keyword-en drive local upload endpoint
   * @keyword-cn 本地直传端点
   */
  @Put('upload/:token')
  async upload(@Param('token') token: string, @Req() req: Request) {
    const payload = this.drive.storage.verifyToken(token);
    if (!payload || payload.t !== 'up')
      throw new UnauthorizedException(
        'DRIVE_TRANSFER_TOKEN_INVALID：上传链接无效或已过期，请重新调用 amber_attach_begin',
      );
    if (
      req.readableEnded ||
      (req.body &&
        typeof req.body === 'object' &&
        Object.keys(req.body as object).length)
    )
      throw new BadRequestException(
        'DRIVE_UPLOAD_BODY_PARSED：请用 Content-Type: application/octet-stream 上传原始文件字节',
      );
    const result = await this.drive.receiveLocalUpload(payload.u, req);
    return {
      ok: true,
      receivedBytes: result.receivedBytes,
      next: '文件已收到，请调用 amber_attach_commit 登记',
    };
  }

  /**
   * @description 凭下载令牌返回文件(附原始文件名)
   * @keyword-en drive local download endpoint
   * @keyword-cn 本地下载端点
   */
  @Get('download/:token')
  download(@Param('token') token: string, @Res() res: Response) {
    const payload = this.drive.storage.verifyToken(token);
    if (!payload || payload.t !== 'down')
      throw new NotFoundException(
        'DRIVE_TRANSFER_TOKEN_INVALID：下载链接无效或已过期',
      );
    const onError = (error?: Error) => {
      if (error && !res.headersSent)
        res.status(404).json({ message: 'DRIVE_FILE_MISSING' });
    };
    if (payload.i) {
      // 预览链接：浏览器里直接展示图片、视频、PDF，文件名照样带上
      res.sendFile(
        this.drive.storage.localPath(payload.k),
        {
          headers: {
            'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(payload.n)}`,
            'Content-Type': driveMimeOf(payload.n),
          },
        },
        onError,
      );
      return;
    }
    res.download(this.drive.storage.localPath(payload.k), payload.n, onError);
  }
}
