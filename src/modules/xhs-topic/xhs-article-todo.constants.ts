/**
 * @description 文章生成 Todo 关联子选题时使用的资源类型，供状态轮询按子选题归位（Amber 历史整理也按它找回子选题）。
 * @keyword-cn 生成任务关联资源, 子选题归位
 * @keyword-en generation-todo-resource, topic-binding
 */
export const XHS_ARTICLE_TODO_RESOURCE_TYPE = 'xhs_topic';

/**
 * @description 用户没写要求时生文用的默认要求（新写 / 改写）。会原样记进 Todo 的 description，
 *   Amber 历史整理靠它分辨哪些要求是用户自己写的。
 * @keyword-cn 生文默认要求
 * @keyword-en default-article-prompt
 */
export const XHS_ARTICLE_DEFAULT_PROMPTS = {
  create: '写成适合小红书发布的真实、有信息量、有情绪共鸣的图文文章。',
  revise:
    '先读取当前文章，在保留可靠信息与原有配图的基础上优化标题和正文，使表达更自然、更有信息量。',
} as const;
