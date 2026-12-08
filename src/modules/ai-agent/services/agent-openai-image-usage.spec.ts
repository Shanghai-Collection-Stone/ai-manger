import { AgentService } from './agent.service';
import type { AiImageBillingUsage } from '../../ai-billing/entities/ai-usage-record.entity';

/**
 * @description 以最小 this 调用私有的 OpenAI 生图用量解析，避免构造整套 AgentService 依赖。
 * @keyword-cn 生图用量解析测试, 私有方法调用
 * @keyword-en openai-image-usage-test, private-method-call
 */
function readUsage(
  json: Record<string, unknown>,
  request: { quality?: string; size: string },
): AiImageBillingUsage {
  const fn = (
    AgentService.prototype as unknown as {
      readOpenAiImageUsage: (
        this: unknown,
        json: Record<string, unknown>,
        request: { quality?: string; size: string },
      ) => AiImageBillingUsage;
    }
  ).readOpenAiImageUsage;
  return fn.call({ logger: { log: jest.fn() } }, json, request);
}

describe('AgentService.readOpenAiImageUsage', () => {
  it('gpt-image-1 响应：输入拆文字 / 图片 Token，输出无分项时全部算图片 Token', () => {
    const result = readUsage(
      {
        data: [],
        usage: {
          input_tokens: 350,
          output_tokens: 4160,
          total_tokens: 4510,
          input_tokens_details: { text_tokens: 90, image_tokens: 260 },
        },
      },
      { quality: 'medium', size: '1024x1536' },
    );
    expect(result).toEqual({
      tokens: { inputTokens: 350, outputTokens: 4160, totalTokens: 4510 },
      detail: {
        quality: 'medium',
        size: '1024x1536',
        inputTextTokens: 90,
        inputImageTokens: 260,
        outputImageTokens: 4160,
      },
    });
  });

  it('输出带分项时按分项记录，缺 total 时用输入加输出', () => {
    const result = readUsage(
      {
        usage: {
          input_tokens: 40,
          output_tokens: 1200,
          input_tokens_details: { text_tokens: 40 },
          output_tokens_details: { image_tokens: 1100, text_tokens: 100 },
        },
      },
      { quality: 'low', size: '1536x2048' },
    );
    expect(result.tokens).toEqual({
      inputTokens: 40,
      outputTokens: 1200,
      totalTokens: 1240,
    });
    expect(result.detail).toEqual({
      quality: 'low',
      size: '1536x2048',
      inputTextTokens: 40,
      outputImageTokens: 1100,
      outputTextTokens: 100,
    });
  });

  it('中转站去掉 usage 时不给 tokens，只保留质量与尺寸', () => {
    const result = readUsage(
      { data: [{ b64_json: 'x' }] },
      { size: '1536x2048', quality: 'auto' },
    );
    expect(result).toEqual({
      tokens: undefined,
      detail: { quality: 'auto', size: '1536x2048' },
    });
  });
});
