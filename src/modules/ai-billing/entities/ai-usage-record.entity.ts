import type { ObjectId } from 'mongodb';

/**
 * @description AI 调用的业务归属信息，平台任务必须显式使用 platformScope。
 * @keyword-cn 计费上下文, 调用归属
 * @keyword-en billing-context, call-attribution
 */
export interface AiBillingContext {
  tenantId?: string;
  userId?: string;
  sessionId?: string;
  operationId?: string;
  source?: string;
  platformScope?: boolean;
}

/**
 * @description AI 提供商在一次调用中使用的计费快照。
 * @keyword-cn 提供商计费, 固定Token
 * @keyword-en provider-billing, fixed-token
 */
export interface AiProviderBillingSnapshot {
  providerId?: string;
  providerCode: string;
  model?: string;
  modelCategory: 'llm' | 'image';
  tokensPerCredit?: number;
  fixedTokensPerCall?: number;
  streaming?: boolean;
}

/**
 * @description 生图调用明细：请求的质量 / 尺寸与供应商返回的分项 Token，用于按官方单价核算真实成本。
 * @keyword-cn 生图明细, 分项Token
 * @keyword-en image-usage-detail, token-breakdown
 */
export interface AiImageUsageDetail {
  /** 实际请求的质量档位；auto 表示未传参数 */
  quality?: string;
  /** 实际请求的像素尺寸 */
  size?: string;
  /** 输入里的文字 Token */
  inputTextTokens?: number;
  /** 输入里的图片 Token（底图、参考图） */
  inputImageTokens?: number;
  /** 输出里的图片 Token */
  outputImageTokens?: number;
  /** 输出里的文字 Token（部分模型会有） */
  outputTextTokens?: number;
}

/**
 * @description 一次生图调用交给计费服务的用量：供应商返回了 usage 才有 tokens，明细总是带质量与尺寸。
 * @keyword-cn 生图用量, 生图明细
 * @keyword-en image-billing-usage, image-usage-detail
 */
export interface AiImageBillingUsage {
  tokens?: { inputTokens: number; outputTokens: number; totalTokens: number };
  detail: AiImageUsageDetail;
}

/**
 * @description AI 调用用量流水，记录真实 Token、计费 Token 与 Credit 变化。
 * @keyword-cn AI用量流水, Credit扣费
 * @keyword-en ai-usage-ledger, credit-charge
 */
export interface AiUsageRecordEntity {
  _id: ObjectId;
  callId: string;
  parentCallId?: string;
  tenantId?: string;
  userId?: string;
  sessionId?: string;
  operationId?: string;
  source?: string;
  modality: 'chat' | 'image';
  providerId?: string;
  providerCode: string;
  model?: string;
  modelCategory: 'llm' | 'image';
  status: 'started' | 'succeeded' | 'failed' | 'credit_exhausted';
  tokenSource: 'actual' | 'fixed' | 'estimated';
  inputTokens: number;
  outputTokens: number;
  actualTotalTokens?: number;
  billedTokens: number;
  tokensPerCredit?: number;
  fixedTokensPerCall?: number;
  reservedUnits: number;
  chargedUnits: number;
  theoreticalUnits: number;
  unlimited: boolean;
  /** 免费提供商调用：provider 未配置 tokensPerCredit，不扣费只记用量 */
  free?: boolean;
  /** 费用已计入服务级固定扣费（如小红书文章生成），本条只记录不扣费 */
  serviceBilled?: boolean;
  /** 生图明细，仅 image 调用 */
  imageDetail?: AiImageUsageDetail;
  errorCode?: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
}
