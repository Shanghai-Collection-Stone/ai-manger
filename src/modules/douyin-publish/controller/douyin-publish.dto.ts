import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

/**
 * @description 校验发布库名称。
 * @keyword-cn 发布库名称参数
 * @keyword-en publish-library-name-dto
 */
export class CreateDouyinPublishLibraryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  name!: string;
}

/**
 * @description 校验发布库改名参数。
 * @keyword-cn 发布库改名参数
 * @keyword-en update-publish-library-dto
 */
export class UpdateDouyinPublishLibraryDto extends CreateDouyinPublishLibraryDto {}

/**
 * @description 校验作品入库参数。
 * @keyword-cn 作品入库参数
 * @keyword-en create-publish-work-dto
 */
export class CreateDouyinPublishWorkDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  topicId?: number;

  @IsString()
  @MinLength(1)
  videoId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(60)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(21, { each: true })
  @Transform(({ value }: { value: unknown }): unknown =>
    Array.isArray(value)
      ? value.map((item) => String(item).replace(/^#+/, '').trim())
      : value,
  )
  tags?: string[];
}

/**
 * @description 校验作品可编辑字段与换库目标。
 * @keyword-cn 作品更新参数, 换库参数
 * @keyword-en update-publish-work-dto, move-library-dto
 */
export class UpdateDouyinPublishWorkDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(21, { each: true })
  @Transform(({ value }: { value: unknown }): unknown =>
    Array.isArray(value)
      ? value.map((item) => String(item).replace(/^#+/, '').trim())
      : value,
  )
  tags?: string[];

  @IsOptional()
  @IsMongoId()
  libraryId?: string;
}

/**
 * @description 校验回收站批量操作的作品编号。
 * @keyword-cn 回收站作品参数
 * @keyword-en trash-work-ids-dto
 */
export class DouyinPublishTrashIdsDto {
  @IsArray()
  @ArrayMinSize(1, { message: '请选择要操作的作品' })
  @IsMongoId({ each: true, message: '请选择要操作的作品' })
  ids!: string[];
}

/**
 * @description 校验彻底清除参数：清空必须显式传 `all: true`，否则要给出作品编号。
 * @keyword-cn 彻底清除参数, 清空回收站
 * @keyword-en purge-works-dto, empty-work-trash
 */
export class PurgeDouyinPublishTrashDto {
  @IsOptional()
  @Equals(true)
  all?: true;

  @ValidateIf((body: PurgeDouyinPublishTrashDto) => body.all !== true)
  @IsArray({ message: '请选择要操作的作品' })
  @ArrayMinSize(1, { message: '请选择要操作的作品' })
  @IsMongoId({ each: true, message: '请选择要操作的作品' })
  ids?: string[];
}

/**
 * @description 校验成功、失败或待补ID状态及可选作品链接。
 * @keyword-cn 发布结果参数
 * @keyword-en publish-result-dto
 */
export class DouyinPublishResultDto {
  @IsIn(['published', 'failed', 'identity-pending'])
  status!: 'published' | 'failed' | 'identity-pending';

  @IsOptional()
  @IsString()
  @MaxLength(200)
  douyinVideoId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  douyinUrl?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(21, { each: true })
  @Transform(({ value }: { value: unknown }): unknown =>
    Array.isArray(value)
      ? value.map((item) => String(item).replace(/^#+/, '').trim())
      : value,
  )
  tags?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  errorMessage?: string;
}
