import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

/** @keyword-en mcp-endpoint-dto, input-validation */
export class CreateMcpEndpointDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name!: string;
}

/** @keyword-en mcp-endpoint-dto, input-validation */
export class UpdateMcpEndpointDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

/** @keyword-en mcp-key-dto, input-validation */
export class CreateMcpKeyDto extends CreateMcpEndpointDto {
  @IsArray()
  @ArrayMaxSize(128)
  @IsString({ each: true })
  permissions!: string[];
  @IsOptional() @IsISO8601() expiresAt?: string | null;
}

/** @keyword-en mcp-key-dto, input-validation */
export class UpdateMcpKeyDto extends UpdateMcpEndpointDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(128)
  @IsString({ each: true })
  permissions?: string[];
  @IsOptional() @IsISO8601() expiresAt?: string | null;
  /** 旧密钥指定过别人的网盘身份时传 null 改回创建人；不能再指定成别人(谁生成用谁的) */
  @IsOptional()
  @IsIn([null], { message: 'MCP_DRIVE_MEMBER_RETIRED' })
  driveMemberId?: null;
}
