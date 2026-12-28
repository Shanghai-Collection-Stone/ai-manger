import React, { useEffect, useMemo, useState } from 'react';
import '@uiw/react-md-editor/markdown-editor.css';
import {
  adminApi,
  clearAdminToken,
  resolveFrontendPageHref,
  resolveLoginPageHref,
} from './adminApi';
import DouyinPersonaPanel from './DouyinPersonaPanel';
import DouyinMusicPanel from './DouyinMusicPanel';
import HotTopicPanel from './HotTopicPanel';
import MailSettingPanel from './MailSettingPanel';
import OpsReportPanel from './OpsReportPanel';
import AliyunSettingPanel from './AliyunSettingPanel';
import TenantJoinPanel from './TenantJoinPanel';
import WorkflowModelPanel from './WorkflowModelPanel';
import TenantMcpPanel from './TenantMcpPanel';
import DrivePanel from './DrivePanel';
import MemberCreditPanel from './MemberCreditPanel';

const LazyMDEditor = React.lazy(() => import('@uiw/react-md-editor'));
const LazyMDMarkdown = React.lazy(() =>
  import('@uiw/react-md-editor').then((mod) => ({
    default: mod.default.Markdown,
  })),
);

/**
 * @description Markdown 编辑器，@uiw/react-md-editor(含 CodeMirror) 在首次渲染时才按需加载，不进后台首屏包
 * @keyword-cn 按需加载, Markdown编辑器
 * @keyword-en lazy-import, markdown-editor
 * @param {object} props - 透传给 @uiw/react-md-editor 的属性
 * @returns {JSX.Element} 编辑器节点
 */
const MDEditor = (props) => (
  <React.Suspense
    fallback={
      <div
        className="w-full rounded border border-slate-200 bg-slate-50 text-xs text-slate-400 flex items-center justify-center"
        style={{ height: props.height || 200 }}
      >
        编辑器加载中…
      </div>
    }
  >
    <LazyMDEditor {...props} />
  </React.Suspense>
);

/**
 * @description Markdown 只读渲染，与编辑器共用同一个按需加载的 chunk
 * @keyword-cn 按需加载, Markdown渲染
 * @keyword-en lazy-import, markdown-preview
 * @param {object} props - 透传给 MDEditor.Markdown 的属性
 * @returns {JSX.Element} 渲染节点
 */
MDEditor.Markdown = (props) => (
  <React.Suspense
    fallback={<div className="text-xs text-slate-400">渲染中…</div>}
  >
    <LazyMDMarkdown {...props} />
  </React.Suspense>
);

const PAGE_SIZE = 6;
const ADMIN_ACTIVE_TAB_KEY = 'admin_active_tab';

const toText = (value) => (typeof value === 'string' ? value : '');

const toLower = (value) => toText(value).toLowerCase();

/**
 * @description 将财务 Agent tool 参数/结果格式化为可展示文本
 * @keyword-en finance-agent-tool-value, tool-display
 * @param {unknown} value
 * @returns {string}
 */
const formatFinanceToolValue = (value) => {
  if (value === undefined || value === null) return '';
  const text =
    typeof value === 'string'
      ? value
      : (() => {
          try {
            return JSON.stringify(value, null, 2);
          } catch {
            return String(value);
          }
        })();
  return text.length > 1200 ? `${text.slice(0, 1200)}\n...` : text;
};

/**
 * @description 合并财务 Agent tool 流式事件到消息工具列表
 * @keyword-en finance-agent-tool-event, tool-stream
 * @param {Array<Record<string, unknown>>} tools
 * @param {Record<string, unknown>} patch
 * @returns {Array<Record<string, unknown>>}
 */
const mergeFinanceToolEvent = (tools = [], patch = {}) => {
  const key =
    toText(patch.id) || `${toText(patch.name) || 'tool'}:${patch.index ?? 0}`;
  const next = Array.isArray(tools) ? [...tools] : [];
  const idx = next.findIndex((item) => {
    const itemKey =
      toText(item.id) || `${toText(item.name) || 'tool'}:${item.index ?? 0}`;
    return itemKey === key;
  });
  const existing = idx >= 0 ? next[idx] : {};
  const merged = {
    ...existing,
    ...patch,
    id: toText(patch.id) || toText(existing.id) || key,
    name: toText(patch.name) || toText(existing.name) || 'tool',
  };
  if (patch.argsChunk) {
    merged.argsText = `${toText(existing.argsText)}${toText(patch.argsChunk)}`;
    delete merged.argsChunk;
  }
  if (idx >= 0) {
    next[idx] = merged;
  } else {
    next.push(merged);
  }
  return next;
};

/**
 * @description 清洗发送给财务 Agent 后端的消息,只保留 DTO 允许的 role/content
 * @keyword-en finance-agent-message-sanitize, chat-payload
 * @param {Array<Record<string, unknown>>} messages
 * @returns {Array<{role: string, content: string}>}
 */
const sanitizeFinanceAgentMessages = (messages = []) =>
  (Array.isArray(messages) ? messages : [])
    .map((message) => ({
      role: ['user', 'assistant', 'system'].includes(message?.role)
        ? message.role
        : 'assistant',
      content: toText(message?.content).trim(),
    }))
    .filter((message) => message.content.length > 0);

/**
 * @description 读取后台管理当前tab（用于刷新保留）
 * @keyword-en read admin active tab
 * @returns {string}
 */
const readAdminActiveTab = () => {
  if (typeof window === 'undefined') return '';
  const saved = toText(window.localStorage.getItem(ADMIN_ACTIVE_TAB_KEY)).trim();
  // 团队记忆改名 Amber 前这个 Tab 叫 drive
  return saved === 'drive' ? 'amber' : saved;
};

/**
 * @description 写入后台管理当前tab（用于刷新保留）
 * @keyword-en write admin active tab
 * @param {string} tabId
 * @returns {void}
 */
const writeAdminActiveTab = (tabId) => {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(ADMIN_ACTIVE_TAB_KEY, toText(tabId));
};

const toDateInput = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
};

const ROLE_OPTIONS = [
  { value: 'super_admin', label: '平台超级管理员' },
  { value: 'tenant_admin', label: '租户管理员' },
  { value: 'operator', label: '运营人员' },
];

const PROVIDER_CODE_OPTIONS = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'doubao', label: '豆包 Doubao' },
  { value: 'nvidia', label: 'NVIDIA' },
  { value: 'minimax', label: 'MiniMax' },
  { value: 'glm', label: '智谱 GLM (z.ai 国际端)' },
  { value: 'kimi', label: 'Kimi (Moonshot)' },
  { value: 'shuyan', label: '数眼智能 ShuyanAI（OpenAI 兼容中转）' },
  { value: 'pixmax', label: 'PixMax（生视频 / 多模型中转）' },
  {
    value: 'opensource-video',
    label: '自建 MiniMax-H3 视频服务（opensource-video · GPU 服务器）',
  },
  {
    value: 'dashscope',
    label: '阿里云百炼 DashScope（探店音色克隆与配音 · CosyVoice）',
  },
];

/**
 * @description 已下线、不再出现在下拉里的提供商编码；编辑旧记录时仍显示出来并标注已下线，避免下拉框显示成空白。
 * @keyword-cn 已下线提供商编码, 旧记录兼容
 * @keyword-en retired-provider-codes, legacy-record-compat
 */
const RETIRED_PROVIDER_CODE_LABELS = {
  'digital-human': '通用数字人服务（已下线，探店改用阿里云百炼 + 数眼智能）',
};

/**
 * @description Credit 流水类型的后台中文标签。
 * @keyword-cn 流水类型标签, Credit账本
 * @keyword-en transaction-type-label, credit-ledger
 */
const CREDIT_TRANSACTION_LABELS = {
  initial_credit: '初始额度',
  recharge: '充值',
  manual_adjustment: '人工调账',
  service_charge: '服务消费',
  provider_charge: '模型消费',
  refund: '退款',
};

const getRoleLabel = (role) => {
  const match = ROLE_OPTIONS.find((item) => item.value === role);
  return match?.label || role || '';
};

const hasAdminFullAccess = (role) =>
  role === 'super_admin' || role === 'tenant_admin';

const buildPagedRows = (rows, page) => {
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const start = (currentPage - 1) * PAGE_SIZE;
  return {
    rows: rows.slice(start, start + PAGE_SIZE),
    currentPage,
    totalPages,
  };
};

const renderPager = (pageInfo, onPrev, onNext) => (
  <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
    <span>
      第 {pageInfo.currentPage} / {pageInfo.totalPages} 页
    </span>
    <div className="flex gap-2">
      <button className="px-2 py-1 border rounded" onClick={onPrev}>
        上一页
      </button>
      <button className="px-2 py-1 border rounded" onClick={onNext}>
        下一页
      </button>
    </div>
  </div>
);

/**
 * @description 判断是否为母平台超级管理员（区别于 hasAdminFullAccess 包含 tenant_admin）
 * @keyword-en check super admin role
 */
const isSuperAdmin = (role) => role === 'super_admin';

/**
 * @description 将成员关系接口错误码转换为租户管理员和超管可执行的中文提示
 * @keyword-cn 成员错误提示, 租户只读资料
 * @keyword-en member-error-message, tenant-profile-readonly
 */
const formatUserMutationError = (message) => {
  if (String(message).includes('ACCOUNT_NOT_FOUND')) {
    return '该手机号尚未注册，请让对方先注册，或到「入驻审批」生成邀请链接发送给对方';
  }
  if (String(message).includes('ACCOUNT_DELETED')) {
    return '该账号已注销，不能加入租户';
  }
  if (String(message).includes('PHONE_ALREADY_IN_TENANT')) {
    return '该手机号已在该租户中';
  }
  if (String(message).includes('MEMBER_PROFILE_READONLY')) {
    return '租户不能修改成员的昵称和密码';
  }
  return message;
};

const PUSH_STATUS_COLOR = {
  ok: 'bg-emerald-100 text-emerald-700',
  auth: 'bg-red-100 text-red-700',
  scope: 'bg-orange-100 text-orange-700',
  validation: 'bg-amber-100 text-amber-700',
  network: 'bg-slate-200 text-slate-700',
  unknown: 'bg-slate-200 text-slate-700',
};
const PUSH_STATUS_LABEL = {
  ok: '连通正常',
  auth: 'API Key 无效',
  scope: '缺少 scope',
  validation: '校验失败',
  network: '网络错误',
  unknown: '未知错误',
};

/**
 * @description 财务子 Tab 预设(name 内部固定,用户不可见;每种类预置默认 flow/partyType,提交 binding 时自动注入)
 * 对齐 api.md §6 的四类业务:银行流水 / 报销审批 / 应付 / 应收
 * @keyword-en finance kinds preset, four kinds bank approval payable receivable, hidden name, flow and party type defaults
 */
const FINANCE_KINDS = [
  {
    id: 'bank',
    label: '流水表',
    // 银行流水 in/out 都有(由 DSL 按金额正负或借贷字段决定),不预设 flowDefault
    flowDefault: undefined,
    partyTypeDefault: 'counterparty',
    hint: '银行/支付通道流水(收支混合,直接结算落账)',
  },
  {
    id: 'expense',
    label: '审批表',
    flowDefault: 'out',
    partyTypeDefault: 'employee',
    hint: '报销/差旅/办公等员工审批支出(stage 由审批状态映射:已通过→settled、审批中→intent、驳回→dead)',
  },
  {
    id: 'payable',
    label: '应付表',
    flowDefault: 'out',
    partyTypeDefault: 'supplier',
    hint: '采购/物料/服务等供应商应付(committed 挂账 → settled 已付)',
  },
  {
    id: 'receivable',
    label: '应收表',
    flowDefault: 'in',
    partyTypeDefault: 'customer',
    hint: '客户应收(committed 挂账 → settled 已收)',
  },
];

/**
 * @description 全量 Tab 定义(platformOnly:仅 super_admin 可见;tenantOnly:仅租户级用户可见;adminOnly:仅 super_admin 与 tenant_admin 可见)
 * @keyword-cn 后台标签, 角色过滤
 * @keyword-en admin-tabs, role-filter
 */
const ALL_TABS = [
  { id: 'users', label: '用户管理' },
  { id: 'providers', label: 'Ai提供商设置', platformOnly: true },
  { id: 'workflow_models', label: '工作流节点模型', platformOnly: true },
  { id: 'ai_services', label: '服务管理', platformOnly: true },
  { id: 'tenants', label: '租户管理', platformOnly: true },
  { id: 'keys', label: 'key管理' },
  { id: 'sources', label: '数据源管理' },
  { id: 'claw_configs', label: 'Claw管理', platformOnly: true },
  { id: 'super_claws', label: 'SuperClaw管理', platformOnly: true },
  { id: 'agent_configs', label: 'Agent管理', platformOnly: true },
  { id: 'social_accounts', label: '自媒体账号管理' },
  { id: 'dashboard_configs', label: '看板配置' },
  { id: 'platform_info', label: '平台AI配置' },
  { id: 'feishu_credentials', label: '飞书凭证' },
  { id: 'xhs_crawl', label: '小红书采集' },
  { id: 'hot_topic', label: '热点采集榜' },
  { id: 'douyin_personas', label: '抖音预设人物' },
  { id: 'douyin_music', label: '背景音乐曲库', adminOnly: true },
  { id: 'tenant_join', label: '入驻审批', adminOnly: true },
  { id: 'member_credits', label: '成员 Credit', adminOnly: true },
  { id: 'ops_reports', label: '运维上报', adminOnly: true },
  { id: 'amber', label: 'Amber', adminOnly: true },
  { id: 'tenant_mcp', label: 'MCP 接入', adminOnly: true },
  { id: 'aliyun_settings', label: '阿里云配置', platformOnly: true },
  { id: 'mail_settings', label: '发信邮箱', platformOnly: true },
  { id: 'finance', label: '财务' },
];

/**
 * @description 小红书采集渠道选项(与后端 XhsCrawlChannel 一一对应)
 * @keyword-cn 采集渠道选项, 渠道切换
 * @keyword-en crawl channel options, channel switch
 */
const XHS_CRAWL_CHANNELS = [
  {
    id: 'super_claw',
    label: 'SuperClaw 节点',
    hint: '由绑定节点跑 Playwright 采集脚本，需要有已启用的数据追踪 Agent 和有效的小红书登录态。',
  },
  {
    id: 'tikhub',
    label: 'TikHub 开放接口',
    hint: '平台直接调 TikHub 接口按 NoteId 取数，不占节点、不需要登录态，按调用次数计费。',
  },
];

/**
 * @description TikHub API 域名选项(与后端白名单逐字一致)
 * @keyword-cn 接口域名选项, 国内直连
 * @keyword-en base url options, mainland endpoint
 */
const TIKHUB_BASE_URLS = [
  { id: 'https://api.tikhub.io', label: 'api.tikhub.io（默认）' },
  { id: 'https://api.tikhub.dev', label: 'api.tikhub.dev（国内直连）' },
];

/**
 * @description 小红书采集的默认每日定点(与后端 DEFAULT_CRAWL_DAILY_AT 一致):每天 23:59 取当日收盘数据
 * @keyword-cn 默认抓取时刻, 每日定点
 * @keyword-en default crawl time, daily fixed time
 */
const XHS_CRAWL_DEFAULT_AT = '23:59';

/**
 * @description 每日抓取时刻格式校验(HH:mm 24 小时制)
 * @keyword-cn 时刻格式校验, 每日定点
 * @keyword-en daily time pattern, daily fixed time
 */
const XHS_CRAWL_AT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const AdminApp = () => {
  const [currentRole, setCurrentRole] = useState('');
  const tabs = useMemo(
    () =>
      ALL_TABS.filter(
        (t) =>
          (!t.platformOnly || isSuperAdmin(currentRole)) &&
          (!t.tenantOnly || !isSuperAdmin(currentRole)) &&
          (!t.adminOnly || ['super_admin', 'tenant_admin'].includes(currentRole)),
      ),
    [currentRole],
  );

  const [activeTab, setActiveTab] = useState(() => {
    const stored = readAdminActiveTab();
    const fallback = 'users';
    // 初始时 tabs 可能不含 platformOnly 项，安全回退
    return ALL_TABS.some((t) => t.id === stored) ? stored : fallback;
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [me, setMe] = useState(null);
  const [users, setUsers] = useState([]);
  const [providers, setProviders] = useState([]);
  const [aiServices, setAiServices] = useState([]);
  const [savingServiceCode, setSavingServiceCode] = useState('');
  const [tenants, setTenants] = useState([]);
  const [keys, setKeys] = useState([]);
  const [sources, setSources] = useState([]);
  const [dashboardConfigs, setDashboardConfigs] = useState([]);
  const [platformInfo, setPlatformInfo] = useState(null);
  const [clawConfigs, setClawConfigs] = useState([]);
  const [superClaws, setSuperClaws] = useState([]);
  const [superClawSecret, setSuperClawSecret] = useState('');
  const [agentConfigs, setAgentConfigs] = useState([]);
  const [xhsAccounts, setXhsAccounts] = useState([]);
  const [feishuCredentials, setFeishuCredentials] = useState([]);
  /** 小红书采集设置(含渠道与 TikHub 配置视图) | @keyword-en xhs crawl settings state */
  const [xhsCrawlSettings, setXhsCrawlSettings] = useState(null);
  /** TikHub 连通性自检结果 | @keyword-en tikhub probe result state */
  const [tikhubProbe, setTikhubProbe] = useState(null);
  /** binding 列表(按 name 任意多个) | @keyword-en finance bindings array */
  const [financeBindings, setFinanceBindings] = useState([]);
  /** transforms 按 name 索引 | @keyword-en finance transforms by name */
  const [financeTransforms, setFinanceTransforms] = useState({});
  /** 每个 binding name 一份独立聊天历史(持久化到 localStorage,跨刷新保留;清空对话才会删) | @keyword-en finance chat history per binding name persisted to localStorage */
  const [financeChat, setFinanceChat] = useState(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem('finance_chat_history');
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};
      const restored = {};
      for (const [k, v] of Object.entries(parsed)) {
        const messages = Array.isArray(v?.messages) ? v.messages : [];
        restored[k] = { messages, input: '', loading: false };
      }
      return restored;
    } catch {
      return {};
    }
  });
  /** 推送配置(每作用域一份) | @keyword-en finance push config single */
  const [financePushConfig, setFinancePushConfig] = useState(null);
  /** AI 财务官开通状态(财务系统里的租户绑定) | @keyword-cn AI财务官开通状态 | @keyword-en finance activation state */
  const [financeActivation, setFinanceActivation] = useState({
    loading: false,
    data: null,
    error: '',
  });
  /** 授权开通 / 解除授权进行中 | @keyword-en finance activation pending */
  const [financeActivationPending, setFinanceActivationPending] =
    useState(false);
  /** 推送类按钮 loading(test/save 全局,run 记录当前正在 run 的 name) | @keyword-en finance push pending flags */
  const [financePushPending, setFinancePushPending] = useState({
    test: false,
    save: false,
    run: '',
  });
  /** 推送即时反馈(全局一条) | @keyword-en finance push transient result */
  const [financePushFeedback, setFinancePushFeedback] = useState(null);
  /** 推送时间窗(按 occurredAt 过滤,YYYY-MM-DD;空=全量) | @keyword-en finance push date window */
  const [financePushDateWindow, setFinancePushDateWindow] = useState({
    startDate: '',
    endDate: '',
  });
  /** 当前选中的 binding name(空=新建) | @keyword-en finance currently selected binding name */
  const [financeSelectedName, setFinanceSelectedName] = useState('');
  const [editingUserId, setEditingUserId] = useState('');
  /** 超管新增用户方式：new=新建用户，existing=按手机号把已有账号加入租户 | @keyword-cn 新增用户方式 @keyword-en user-create-mode */
  const [userCreateMode, setUserCreateMode] = useState('new');
  const [editingProviderId, setEditingProviderId] = useState('');
  const [editingTenantId, setEditingTenantId] = useState('');
  /** Credit 充值/调账及流水弹窗状态 | @keyword-en credit account dialog state */
  const [creditAccountDialog, setCreditAccountDialog] = useState({
    open: false,
    tenant: null,
    transactions: [],
    loading: false,
    submitting: false,
    mode: 'recharge',
    amount: '',
    reason: '',
    referenceId: '',
  });
  const [editingKeyId, setEditingKeyId] = useState('');
  const [editingSourceCode, setEditingSourceCode] = useState('');
  const [editingDashboardConfigId, setEditingDashboardConfigId] = useState('');
  const [editingClawConfigId, setEditingClawConfigId] = useState('');
  const [editingSuperClawId, setEditingSuperClawId] = useState('');
  const [pingLoadingId, setPingLoadingId] = useState('');
  const [editingAgentConfigId, setEditingAgentConfigId] = useState('');
  const [editingXhsAccountId, setEditingXhsAccountId] = useState('');
  const [testLoginLoadingId, setTestLoginLoadingId] = useState('');
  /** 自媒体账号管理当前平台子 Tab | @keyword-en social account platform sub tab */
  const [socialAccountSubTab, setSocialAccountSubTab] = useState('xhs');
  /** 财务子 Tab(预设 expense/payable;切换会自动同步对应 binding 到表单) | @keyword-en finance sub tab */
  const [financeSubTab, setFinanceSubTab] = useState(FINANCE_KINDS[0].id);
  /** 推送配置卡片折叠态 | @keyword-en finance push config collapsed */
  const [financePushCollapsed, setFinancePushCollapsed] = useState(true);
  /** 飞书多维表批量添加弹窗(挂在当前编辑的 binding 上,不再带 category) | @keyword-en bitable batch picker modal state */
  const [bitableModal, setBitableModal] = useState({
    open: false,
    appToken: '',
    loading: false,
    tables: [],
    selected: {},
    error: '',
  });
  const [filters, setFilters] = useState({
    users: { keyword: '', tenantId: '' },
    providers: { keyword: '' },
    tenants: { keyword: '' },
    keys: { keyword: '', tenantId: '' },
    sources: { keyword: '', status: '' },
    dashboardConfigs: { keyword: '', tenantId: '' },
    clawConfigs: { keyword: '' },
    superClaws: { keyword: '' },
    agentConfigs: { keyword: '' },
    xhsAccounts: { keyword: '' },
  });
  const [pages, setPages] = useState({
    users: 1,
    providers: 1,
    tenants: 1,
    keys: 1,
    sources: 1,
    dashboardConfigs: 1,
    clawConfigs: 1,
    superClaws: 1,
    agentConfigs: 1,
    xhsAccounts: 1,
  });
  const [forms, setForms] = useState({
    user: {
      username: '',
      phone: '',
      displayName: '',
      password: '',
      role: 'operator',
      tenantId: '',
      enabled: true,
    },
    provider: {
      providerCode: '',
      name: '',
      baseUrl: '',
      modelCategory: 'llm',
      model: '',
      apiKey: '',
      enabled: true,
      isDefault: false,
      tokensPerCredit: '',
      fixedTokensPerCall: '',
      imageQuality: 'medium',
    },
    tenant: {
      name: '',
      description: '',
      superClawId: '',
      xhsArticleConcurrencyLimit: 2,
      douyinGenerationConcurrencyLimit: 3,
      initialCredit: 0,
    },
    key: {
      tenantId: '',
      name: '',
      expireDays: 365,
      expiresAt: '',
      revokedAt: '',
    },
    source: {
      code: '',
      name: '',
      description: '',
      moduleRef: '',
      status: 'active',
    },
    dashboardConfig: {
      dashboardCode: 'ai-commander',
      tenantId: '',
      filePath: 'config/dashboards/platform.dashboard.json',
      enabled: true,
    },
    platformInfo: {
      aiPromptSupplement: '',
      enableAiCover: false,
      xhsArticleGlobalConcurrencyLimit: 4,
      douyinGenerationGlobalConcurrencyLimit: 6,
      salesWechatQrCodeUrl: '',
      salesContactTip: '',
    },
    clawConfig: {
      name: '',
      description: '',
      token: '',
      serviceUrl: '',
    },
    superClaw: {
      name: '',
      description: '',
      capacity: 1,
    },
    agentConfig: {
      name: '',
      module: 'xhs_publisher',
      clawConfigId: '',
      clawAgentId: 'main',
      prompt: '',
      enabled: true,
    },
    xhsAccount: {
      username: '',
      adspowerId: '',
      clawConfigId: '',
      clawAgentId: '',
      notes: '',
    },
    feishuCredential: {
      appId: '',
      appSecret: '',
      remark: '',
    },
    /** 小红书采集设置表单;tikhubApiKey 留空表示不改动已保存的 Key | @keyword-en xhs crawl settings form */
    xhsCrawl: {
      dailyCrawlAt: XHS_CRAWL_DEFAULT_AT,
      channel: 'super_claw',
      tikhubApiKey: '',
      tikhubBaseUrl: 'https://api.tikhub.io',
    },
    /** 当前编辑中的 binding 表单 | @keyword-en finance binding edit form */
    financeBinding: {
      name: '',
      flowDefault: '',
      partyTypeDefault: '',
      sources: [],
      remark: '',
      dslText: '',
      explanation: '',
    },
    /** 全局推送配置表单 | @keyword-en finance push config form */
    financePush: {
      baseUrl: '',
      apiKey: '',
      externalTenantId: '',
    },
  });

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const meRes = await adminApi.me();
      if (!hasAdminFullAccess(meRes?.role)) {
        window.location.href = resolveFrontendPageHref('ai-commander');
        return;
      }
      setMe(meRes);
      setCurrentRole(meRes?.role || '');
      const isSA = meRes?.role === 'super_admin';

      // 母平台加载全部数据；租户跳过 providers / tenants
      const [u, p, serviceResult, t, k, s, dc] = await Promise.all([
        adminApi.listUsers(),
        isSA ? adminApi.listProviders() : { providers: [] },
        isSA ? adminApi.listAiServices() : { services: [] },
        adminApi.listTenants(),
        adminApi.listKeys(),
        adminApi.listDataSources(),
        adminApi.listDashboardConfigMappings(),
      ]);
      const tenantRows = t.tenants || [];
      setUsers(u.users || []);
      setProviders(p.providers || []);
      setAiServices(serviceResult.services || []);
      setTenants(tenantRows);
      setKeys(k.keys || []);
      setSources(s.sources || []);
      setDashboardConfigs(dc.rows || []);
      // 加载 Claw 和 Agent 配置（仅超级管理员）
      if (isSA) {
        try {
          const [cc, sc, ac] = await Promise.all([
            adminApi.listClawConfigs(),
            adminApi.listSuperClaws(),
            adminApi.listAgentConfigs(),
          ]);
          setClawConfigs(cc.clawConfigs || []);
          setSuperClaws(sc.superClaws || []);
          setAgentConfigs(ac.agentConfigs || []);
        } catch {
          // 忽略加载失败
        }
      }
      // 加载平台AI配置（租户级）
      try {
        const pi = await adminApi.getPlatformInfo();
        setPlatformInfo(pi.platformInfo || null);
        setForms((prev) => ({
          ...prev,
          platformInfo: {
            aiPromptSupplement: pi.platformInfo?.aiPromptSupplement || '',
            enableAiCover: Boolean(pi.platformInfo?.enableAiCover),
            xhsArticleGlobalConcurrencyLimit:
              pi.platformInfo?.xhsArticleGlobalConcurrencyLimit || 4,
            douyinGenerationGlobalConcurrencyLimit:
              pi.platformInfo?.douyinGenerationGlobalConcurrencyLimit || 6,
            salesWechatQrCodeUrl: pi.platformInfo?.salesWechatQrCodeUrl || '',
            salesContactTip: pi.platformInfo?.salesContactTip || '',
          },
        }));
      } catch {
        // 忽略加载失败
      }
      // 加载小红书账号（租户级）
      try {
        const xa = await adminApi.listXhsAccounts();
        setXhsAccounts(xa.accounts || []);
      } catch {
        // 忽略加载失败
      }
      // 加载小红书采集设置(租户用户级)
      try {
        const cs = await adminApi.getXhsCrawlSettings();
        setXhsCrawlSettings(cs);
        setForms((prev) => ({
          ...prev,
          xhsCrawl: {
            dailyCrawlAt: cs?.dailyCrawlAt || prev.xhsCrawl.dailyCrawlAt,
            channel: cs?.channel || prev.xhsCrawl.channel,
            // Key 永远不回填明文，留空即代表"保持不变"
            tikhubApiKey: '',
            tikhubBaseUrl: cs?.tikhub?.baseUrl || prev.xhsCrawl.tikhubBaseUrl,
          },
        }));
      } catch {
        // 忽略加载失败
      }
      // 加载飞书凭证 + 财务配置(租户级)
      try {
        const [fc, fb, ft, fp] = await Promise.all([
          adminApi.listFeishuCredentials(),
          adminApi.listFinanceBindings(),
          adminApi.listFinanceTransforms(),
          adminApi.getFinancePushConfig().catch(() => ({ config: null })),
        ]);
        const credentials = fc.credentials || [];
        setFeishuCredentials(credentials);
        const ownCred = meRes?.tenantId
          ? credentials.find((c) => c.tenantId === meRes.tenantId)
          : credentials[0];
        const bindingList = fb.bindings || [];
        setFinanceBindings(bindingList);
        const transformsByName = (ft.transforms || []).reduce(
          (acc, row) => ({ ...acc, [row.name]: row }),
          {},
        );
        setFinanceTransforms(transformsByName);
        // 仅为没有持久化历史的 binding 补一份空聊天态(保留已有的 localStorage 历史)
        setFinanceChat((prev) => {
          const next = { ...prev };
          for (const b of bindingList) {
            if (!next[b.name]) {
              next[b.name] = { messages: [], input: '', loading: false };
            }
          }
          return next;
        });
        const pushConfig = fp?.config || null;
        setFinancePushConfig(pushConfig);
        // AI 财务官开通状态只对具体租户有意义(平台账号没有财务租户)
        if (meRes?.tenantId) void refreshFinanceActivation();
        // 默认选中第一个 binding(useEffect 会再按当前 financeSubTab 同步覆盖)
        const firstName = bindingList[0]?.name || '';
        setFinanceSelectedName(firstName);
        const firstBinding = bindingList[0] || null;
        const firstTransform = firstName ? transformsByName[firstName] : null;
        setForms((prev) => ({
          ...prev,
          feishuCredential: ownCred
            ? {
                appId: ownCred.appId || '',
                appSecret: ownCred.appSecret || '',
                remark: ownCred.remark || '',
              }
            : prev.feishuCredential,
          financeBinding: {
            name: firstName,
            flowDefault: firstBinding?.flowDefault || '',
            partyTypeDefault: firstBinding?.partyTypeDefault || '',
            sources: firstBinding?.sources || [],
            remark: firstBinding?.remark || '',
            dslText: firstTransform?.dsl
              ? JSON.stringify(firstTransform.dsl, null, 2)
              : '',
            explanation: firstTransform?.explanation || '',
          },
          financePush: {
            baseUrl: pushConfig?.baseUrl || '',
            apiKey: pushConfig?.apiKey || '',
            externalTenantId: pushConfig?.externalTenantId || '',
          },
        }));
      } catch {
        // 忽略加载失败
      }
      if (tenantRows.length > 0) {
        setForms((prev) => ({
          ...prev,
          key: {
            ...prev.key,
            tenantId: prev.key.tenantId || tenantRows[0]._id,
          },
          // 租户管理员默认锁定自己的 tenantId
          dashboardConfig: {
            ...prev.dashboardConfig,
            tenantId: meRes?.tenantId || prev.dashboardConfig.tenantId,
          },
        }));
      }
    } catch {
      clearAdminToken();
      window.location.href = resolveLoginPageHref({
        from: 'admin',
        next: 'admin',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  // 角色变更后若当前 Tab 不可见，回退到首个可见 Tab
  useEffect(() => {
    if (tabs.length && !tabs.some((t) => t.id === activeTab)) {
      setActiveTab(tabs[0].id);
    }
  }, [tabs]);

  useEffect(() => {
    writeAdminActiveTab(activeTab);
  }, [activeTab]);

  // 持久化 financeChat 到 localStorage(仅保存 messages,input/loading 是临时态)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const persisted = {};
      for (const [k, v] of Object.entries(financeChat || {})) {
        if (Array.isArray(v?.messages) && v.messages.length > 0) {
          persisted[k] = {
            messages: v.messages.map((m) => ({
              role: m.role,
              content: toText(m.content),
              ...(Array.isArray(m.tools) && m.tools.length > 0
                ? { tools: m.tools }
                : {}),
            })),
          };
        }
      }
      window.localStorage.setItem(
        'finance_chat_history',
        JSON.stringify(persisted),
      );
    } catch {
      // ignore quota errors
    }
  }, [financeChat]);

  // 切换财务子 Tab 时把对应 binding 同步到表单(用户不感知 name 概念);binding/transform 列表变化(初次 load / 保存后)也同步一次
  useEffect(() => {
    if (activeTab !== 'finance') return;
    onSelectFinanceBinding(financeSubTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, financeSubTab, financeBindings.length]);

  const updateForm = (group, key, value) => {
    setForms((prev) => ({
      ...prev,
      [group]: {
        ...prev[group],
        [key]: value,
      },
    }));
  };

  const updateFilter = (group, key, value) => {
    setFilters((prev) => ({
      ...prev,
      [group]: {
        ...prev[group],
        [key]: value,
      },
    }));
    setPages((prev) => ({ ...prev, [group]: 1 }));
  };

  const gotoPage = (group, next) => {
    setPages((prev) => ({ ...prev, [group]: Math.max(1, next) }));
  };

  /**
   * @description 刷新看板配置映射列表
   * @keyword-en reload dashboard config mappings
   * @returns {Promise<void>}
   */
  const reloadDashboardConfigs = async () => {
    const res = await adminApi.listDashboardConfigMappings();
    setDashboardConfigs(res.rows || []);
  };

  /**
   * @description 提交看板配置映射（创建/更新）
   * @keyword-en submit dashboard config mapping
   * @returns {Promise<void>}
   */
  const onSubmitDashboardConfig = async () => {
    const payload = {
      dashboardCode:
        toText(forms.dashboardConfig.dashboardCode).trim() || undefined,
      tenantId: toText(forms.dashboardConfig.tenantId).trim() || undefined,
      filePath: toText(forms.dashboardConfig.filePath).trim(),
      enabled: Boolean(forms.dashboardConfig.enabled),
    };
    const res = await adminApi.upsertDashboardConfigMapping(payload);
    setEditingDashboardConfigId(toText(res?.row?._id));
    await reloadDashboardConfigs();
    setNotice(
      editingDashboardConfigId ? '看板配置映射已更新' : '看板配置映射已创建',
    );
  };

  /**
   * @description 删除看板配置映射
   * @keyword-en delete dashboard config mapping
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onDeleteDashboardConfig = async (id) => {
    await adminApi.deleteDashboardConfigMapping(id);
    await reloadDashboardConfigs();
    if (editingDashboardConfigId === id) {
      setEditingDashboardConfigId('');
    }
    setNotice('看板配置映射已删除');
  };

  /**
   * @description 重置 AI 修改的 customConfig，回退到文件配置
   * @keyword-en reset dashboard custom config to file config
   * @param {string} dashboardCode
   * @returns {Promise<void>}
   */
  const onResetDashboardCustomConfig = async (dashboardCode) => {
    await adminApi.resetDashboardCustomConfig(dashboardCode || 'ai-commander');
    setNotice('已重置 AI 修改，已回退到文件配置');
  };

  /**
   * @description 保存平台AI配置
   * @keyword-en submit platform info
   * @returns {Promise<void>}
   */
  const onSubmitPlatformInfo = async () => {
    const res = await adminApi.upsertPlatformInfo(
      forms.platformInfo.aiPromptSupplement,
      forms.platformInfo.enableAiCover,
      Number(forms.platformInfo.xhsArticleGlobalConcurrencyLimit) || 4,
      Number(forms.platformInfo.douyinGenerationGlobalConcurrencyLimit) || 6,
      isSuperAdmin(currentRole)
        ? {
            wechatQrCodeUrl: forms.platformInfo.salesWechatQrCodeUrl,
            tip: forms.platformInfo.salesContactTip,
          }
        : undefined,
    );
    setPlatformInfo(res.platformInfo || null);
    setForms((prev) => ({
      ...prev,
      platformInfo: {
        aiPromptSupplement: res.platformInfo?.aiPromptSupplement || '',
        enableAiCover: Boolean(res.platformInfo?.enableAiCover),
        xhsArticleGlobalConcurrencyLimit:
          res.platformInfo?.xhsArticleGlobalConcurrencyLimit || 4,
        douyinGenerationGlobalConcurrencyLimit:
          res.platformInfo?.douyinGenerationGlobalConcurrencyLimit || 6,
        salesWechatQrCodeUrl: res.platformInfo?.salesWechatQrCodeUrl || '',
        salesContactTip: res.platformInfo?.salesContactTip || '',
      },
    }));
    setNotice('平台AI配置已保存');
  };

  /**
   * @description 选择业务员微信二维码图片并转为 data URI 写入表单（≤500KB，保存后生效）
   * @keyword-cn 上传业务员二维码, 图片转DataURI
   * @keyword-en pick-sales-qrcode, image-to-data-uri
   * @param {File | undefined} file - 选中的图片文件
   * @returns {void}
   */
  const onPickSalesQrCode = (file) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setError('二维码仅支持 PNG / JPG / WEBP 图片');
      return;
    }
    if (file.size > 500 * 1024) {
      setError('二维码图片不能超过 500KB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () =>
      updateForm('platformInfo', 'salesWechatQrCodeUrl', String(reader.result));
    reader.onerror = () => setError('读取二维码图片失败');
    reader.readAsDataURL(file);
  };

  /**
   * @description 保存飞书凭证（appId / appSecret，仅本租户）
   * @keyword-en submit feishu credential
   */
  const onSubmitFeishuCredential = async () => {
    const payload = {
      appId: toText(forms.feishuCredential.appId).trim(),
      appSecret: toText(forms.feishuCredential.appSecret).trim(),
      remark: toText(forms.feishuCredential.remark).trim() || undefined,
    };
    if (!payload.appId || !payload.appSecret) {
      throw new Error('appId 和 appSecret 必填');
    }
    await adminApi.upsertFeishuCredential(payload);
    const fc = await adminApi.listFeishuCredentials();
    const credentials = fc.credentials || [];
    setFeishuCredentials(credentials);
    const own = credentials[0];
    setForms((prev) => ({
      ...prev,
      feishuCredential: own
        ? {
            appId: own.appId || '',
            appSecret: own.appSecret || '',
            remark: own.remark || '',
          }
        : prev.feishuCredential,
    }));
    setNotice('飞书凭证已保存');
  };

  /**
   * @description 删除当前租户的飞书凭证
   * @keyword-en delete feishu credential
   */
  const onDeleteFeishuCredential = async (id) => {
    await adminApi.deleteFeishuCredential(id);
    const fc = await adminApi.listFeishuCredentials();
    setFeishuCredentials(fc.credentials || []);
    setForms((prev) => ({
      ...prev,
      feishuCredential: { appId: '', appSecret: '', remark: '' },
    }));
    setNotice('飞书凭证已删除');
  };

  /**
   * @description 保存小红书采集设置(抓取频率 + 采集渠道 + TikHub 凭证)。
   *   Key 输入框留空表示保持不变，所以只有用户真的填了才把该字段发上去。
   * @keyword-cn 保存采集设置, 切换渠道
   * @keyword-en submit xhs crawl settings, switch channel
   */
  const onSubmitXhsCrawlSettings = async () => {
    const form = forms.xhsCrawl;
    // 部分浏览器的 time 控件会带上秒（HH:mm:ss），后端只认 HH:mm，这里先截掉再校验。
    const dailyCrawlAt = toText(form.dailyCrawlAt).trim().slice(0, 5);
    if (!XHS_CRAWL_AT_PATTERN.test(dailyCrawlAt)) {
      throw new Error('每日抓取时刻必须是 HH:mm 形式，例如 23:59');
    }
    const apiKey = toText(form.tikhubApiKey).trim();
    const payload = {
      dailyCrawlAt,
      channel: form.channel,
      tikhubBaseUrl: form.tikhubBaseUrl,
      ...(apiKey ? { tikhubApiKey: apiKey } : {}),
    };
    const saved = await adminApi.saveXhsCrawlSettings(payload);
    setXhsCrawlSettings(saved);
    setTikhubProbe(null);
    setForms((prev) => ({
      ...prev,
      xhsCrawl: {
        dailyCrawlAt: saved?.dailyCrawlAt || prev.xhsCrawl.dailyCrawlAt,
        channel: saved?.channel || prev.xhsCrawl.channel,
        tikhubApiKey: '',
        tikhubBaseUrl: saved?.tikhub?.baseUrl || prev.xhsCrawl.tikhubBaseUrl,
      },
    }));
    setNotice('采集设置已保存');
  };

  /**
   * @description 清空已保存的 TikHub API Key(发空串给后端)。
   * @keyword-cn 清空密钥, 移除凭证
   * @keyword-en clear tikhub api key, remove credential
   */
  const onClearTikhubApiKey = async () => {
    const saved = await adminApi.saveXhsCrawlSettings({ tikhubApiKey: '' });
    setXhsCrawlSettings(saved);
    setTikhubProbe(null);
    setForms((prev) => ({
      ...prev,
      xhsCrawl: { ...prev.xhsCrawl, tikhubApiKey: '' },
    }));
    setNotice('TikHub API Key 已清空');
  };

  /**
   * @description 用已保存的 Key 与域名做一次 TikHub 连通性自检。
   * @keyword-cn 测试TikHub连接, 密钥自检
   * @keyword-en test tikhub connection, api key probe
   */
  const onTestTikhubConnection = async () => {
    setTikhubProbe({ testing: true });
    try {
      const result = await adminApi.testTikhubConnection();
      setTikhubProbe({ ...result, testing: false });
    } catch (err) {
      setTikhubProbe({ ok: false, message: err.message, testing: false });
    }
  };

  /**
   * @description 把指定 name 的 binding/transform 同步到表单(切 Tab 时自动调用,name 由 FINANCE_KINDS 预设)
   * @keyword-en sync binding by preset name to form
   */
  const onSelectFinanceBinding = (name) => {
    const binding = financeBindings.find((b) => b.name === name) || null;
    const transform = name ? financeTransforms[name] : null;
    setFinanceSelectedName(name);
    setForms((prev) => ({
      ...prev,
      financeBinding: {
        name,
        flowDefault: binding?.flowDefault || '',
        partyTypeDefault: binding?.partyTypeDefault || '',
        sources: binding?.sources || [],
        remark: binding?.remark || '',
        dslText: transform?.dsl ? JSON.stringify(transform.dsl, null, 2) : '',
        explanation: transform?.explanation || '',
      },
    }));
  };

  /**
   * @description 打开"添加多维表"弹窗(挂在当前编辑 binding)
   * @keyword-en open bitable batch picker modal
   */
  const onAddBitableSource = () => {
    setBitableModal({
      open: true,
      appToken: '',
      loading: false,
      tables: [],
      selected: {},
      error: '',
    });
  };

  /**
   * @description 关闭多维表弹窗
   * @keyword-en close bitable modal
   */
  const onCloseBitableModal = () => {
    setBitableModal((prev) => ({ ...prev, open: false }));
  };

  /**
   * @description 拉取 appToken 下所有 tables
   * @keyword-en load bitable tables list
   */
  const onLoadBitableTables = async () => {
    const token = toText(bitableModal.appToken).trim();
    if (!token) {
      setBitableModal((prev) => ({ ...prev, error: '请输入 appToken' }));
      return;
    }
    setBitableModal((prev) => ({
      ...prev,
      loading: true,
      error: '',
      tables: [],
      selected: {},
    }));
    try {
      const res = await adminApi.listBitableTables(token);
      setBitableModal((prev) => ({
        ...prev,
        loading: false,
        tables: res.tables || [],
      }));
    } catch (err) {
      setBitableModal((prev) => ({
        ...prev,
        loading: false,
        error: err.message || '加载失败',
      }));
    }
  };

  /**
   * @description 切换某张 table 的勾选状态
   * @keyword-en toggle bitable table selection
   */
  const onToggleBitableTable = (tableId) => {
    setBitableModal((prev) => ({
      ...prev,
      selected: { ...prev.selected, [tableId]: !prev.selected[tableId] },
    }));
  };

  /**
   * @description 批量把勾选的 tables 加入到当前 binding 的 sources(去重)
   * @keyword-en confirm bitable batch add to sources
   */
  const onConfirmBitableModal = () => {
    const { appToken, tables, selected } = bitableModal;
    const token = toText(appToken).trim();
    const picks = tables.filter((t) => selected[t.tableId]);
    if (picks.length === 0) {
      setBitableModal((prev) => ({ ...prev, error: '请至少勾选一张表' }));
      return;
    }
    setForms((prev) => {
      const existing = new Set(
        prev.financeBinding.sources
          .filter((s) => s.type === 'bitable')
          .map((s) => `${s.appToken}::${s.tableId}`),
      );
      const additions = picks
        .filter((t) => !existing.has(`${token}::${t.tableId}`))
        .map((t) => ({
          type: 'bitable',
          appToken: token,
          tableId: t.tableId,
          alias: t.name || '',
        }));
      return {
        ...prev,
        financeBinding: {
          ...prev.financeBinding,
          sources: [...prev.financeBinding.sources, ...additions],
        },
      };
    });
    setBitableModal((prev) => ({ ...prev, open: false }));
  };

  /**
   * @description 添加 approval 源到当前 binding 表单
   * @keyword-en add approval source
   */
  const onAddApprovalSource = () => {
    setForms((prev) => ({
      ...prev,
      financeBinding: {
        ...prev.financeBinding,
        sources: [
          ...prev.financeBinding.sources,
          { type: 'approval', approvalCode: '', alias: '' },
        ],
      },
    }));
  };

  /**
   * @description 修改某个 source 字段
   * @keyword-en update finance source field
   */
  const onUpdateSourceField = (idx, key, value) => {
    setForms((prev) => {
      const next = [...prev.financeBinding.sources];
      next[idx] = { ...next[idx], [key]: value };
      return {
        ...prev,
        financeBinding: { ...prev.financeBinding, sources: next },
      };
    });
  };

  /**
   * @description 移除一个 source
   * @keyword-en remove finance source
   */
  const onRemoveSource = (idx) => {
    setForms((prev) => ({
      ...prev,
      financeBinding: {
        ...prev.financeBinding,
        sources: prev.financeBinding.sources.filter((_, i) => i !== idx),
      },
    }));
  };

  /**
   * @description 保存当前子 Tab 的 binding(name + flow/partyType 默认值由 FINANCE_KINDS 自动注入,用户不感知)
   * @keyword-en submit finance binding with preset name and defaults
   */
  const onSubmitFinanceBinding = async () => {
    const kind =
      FINANCE_KINDS.find((k) => k.id === financeSubTab) || FINANCE_KINDS[0];
    const form = forms.financeBinding;
    const sources = (form.sources || []).map((s) => {
      const base = { alias: toText(s.alias).trim() || undefined };
      if (s.type === 'bitable') {
        return {
          ...base,
          type: 'bitable',
          appToken: toText(s.appToken).trim(),
          tableId: toText(s.tableId).trim(),
        };
      }
      return {
        ...base,
        type: 'approval',
        approvalCode: toText(s.approvalCode).trim(),
      };
    });
    if (sources.length === 0) throw new Error('至少绑定一个源');
    const payload = {
      name: kind.id,
      sources,
      remark: toText(form.remark).trim() || undefined,
      flowDefault: kind.flowDefault,
      partyTypeDefault: kind.partyTypeDefault,
    };
    const res = await adminApi.upsertFinanceBinding(payload);
    const fb = await adminApi.listFinanceBindings();
    setFinanceBindings(fb.bindings || []);
    setFinanceSelectedName(res.binding.name);
    setNotice(`${kind.label}已保存`);
  };

  /**
   * @description 财务聊天输入框联动(按 binding name)
   * @keyword-en update finance chat input
   */
  const onUpdateFinanceChatInput = (name, value) => {
    setFinanceChat((prev) => ({
      ...prev,
      [name]: { ...(prev[name] || { messages: [] }), input: value },
    }));
  };

  /**
   * @description 清空当前 binding 的聊天历史
   * @keyword-en clear finance chat
   */
  const onClearFinanceChat = (name) => {
    setFinanceChat((prev) => ({
      ...prev,
      [name]: { messages: [], input: '', loading: false },
    }));
  };

  /**
   * @description 刷新 transform 显示(agent 可能调用 patch_transform 落库;按 name 索引)
   * @keyword-en reload finance transforms after chat
   */
  const reloadFinanceTransforms = async () => {
    const ft = await adminApi.listFinanceTransforms();
    const transformsByName = (ft.transforms || []).reduce(
      (acc, row) => ({ ...acc, [row.name]: row }),
      {},
    );
    setFinanceTransforms(transformsByName);
    // 如果当前编辑中的 binding 的 transform 被 agent 改了,同步更新表单
    const cur = financeSelectedName;
    if (!cur) return;
    const t = transformsByName[cur];
    if (t?.dsl) {
      setForms((prev) => ({
        ...prev,
        financeBinding: {
          ...prev.financeBinding,
          dslText: JSON.stringify(t.dsl, null, 2),
          explanation: t.explanation || prev.financeBinding.explanation,
        },
      }));
    }
  };

  /**
   * @description 发送财务 Agent 聊天(按 binding name;结束后刷新 transform)
   * @keyword-en send finance agent chat
   */
  const onSendFinanceChat = async (name) => {
    if (!name) return;
    const current = financeChat[name] || {
      messages: [],
      input: '',
      loading: false,
    };
    const text = toText(current.input).trim();
    if (!text) return;
    const displayHistory = [
      ...current.messages,
      { role: 'user', content: text },
    ];
    const requestHistory = sanitizeFinanceAgentMessages(displayHistory);
    const assistantIndex = displayHistory.length;
    const initialAssistant = {
      role: 'assistant',
      content: '',
      tools: [],
      streaming: true,
      status: 'Agent 已开始处理...',
    };
    const initialMessages = [...displayHistory, initialAssistant];
    setFinanceChat((prev) => ({
      ...prev,
      [name]: { messages: initialMessages, input: '', loading: true },
    }));

    /**
     * @description 更新当前财务 Agent 流式 assistant 消息
     * @keyword-en finance-agent-stream-message, streaming-ui
     * @param {(message: Record<string, unknown>) => Record<string, unknown>} updater
     * @returns {void}
     */
    const patchAssistant = (updater) => {
      setFinanceChat((prev) => {
        const prevState = prev[name] || {};
        const messages = [...(prevState.messages || initialMessages)];
        const currentMessage = messages[assistantIndex] || initialAssistant;
        messages[assistantIndex] = updater(currentMessage);
        return {
          ...prev,
          [name]: {
            ...prevState,
            messages,
            input: '',
            loading: true,
          },
        };
      });
    };
    try {
      await adminApi.chatFinanceAgentStream(
        { name, messages: requestHistory },
        {
          onStart: () => {
            patchAssistant((m) => ({
              ...m,
              status: 'Agent 已连接,等待模型输出...',
            }));
          },
          onToken: (payload) => {
            const chunk = toText(payload?.text);
            if (!chunk) return;
            patchAssistant((m) => ({
              ...m,
              content: `${toText(m.content)}${chunk}`,
              status: '正在生成回复...',
            }));
          },
          onToolStart: (payload) => {
            const toolName = toText(payload?.name) || 'tool';
            patchAssistant((m) => ({
              ...m,
              tools: mergeFinanceToolEvent(m.tools, {
                id: payload?.id,
                name: toolName,
                input: payload?.input,
                status: 'running',
              }),
              status: `正在调用工具: ${toolName}`,
            }));
          },
          onToolChunk: (payload) => {
            const toolName = toText(payload?.name) || 'tool';
            patchAssistant((m) => ({
              ...m,
              tools: mergeFinanceToolEvent(m.tools, {
                id: payload?.id,
                name: toolName,
                index: payload?.index,
                argsChunk: payload?.args,
                status: 'running',
              }),
              status: `正在组装工具参数: ${toolName}`,
            }));
          },
          onToolEnd: (payload) => {
            const toolName = toText(payload?.name) || 'tool';
            patchAssistant((m) => ({
              ...m,
              tools: mergeFinanceToolEvent(m.tools, {
                id: payload?.id,
                name: toolName,
                output: payload?.output,
                status: 'completed',
              }),
              status: `工具已完成: ${toolName}`,
            }));
          },
          onEnd: (payload) => {
            patchAssistant((m) => ({
              ...m,
              content: toText(m.content).trim()
                ? m.content
                : toText(payload?.text).trim() || '(空回复)',
              streaming: false,
              status: payload?.ok === false ? '调用失败' : '已完成',
              toolResults: payload?.tool_results,
            }));
          },
          onError: (payload) => {
            const message = payload?.message || String(payload || '调用失败');
            patchAssistant((m) => ({
              ...m,
              content: toText(m.content).trim()
                ? `${toText(m.content)}\n\n❌ 调用失败:${message}`
                : `❌ 调用失败:${message}`,
              streaming: false,
              status: '调用失败',
            }));
          },
        },
      );
      setFinanceChat((prev) => ({
        ...prev,
        [name]: {
          ...(prev[name] || {}),
          input: '',
          loading: false,
        },
      }));
      await reloadFinanceTransforms().catch(() => undefined);
    } catch (err) {
      setFinanceChat((prev) => ({
        ...prev,
        [name]: {
          messages: [
            ...displayHistory,
            {
              role: 'assistant',
              content: `❌ 调用失败:${err.message || String(err)}`,
            },
          ],
          input: '',
          loading: false,
        },
      }));
    }
  };

  /**
   * @description 保存 transform DSL(name 按当前子 Tab 自动取;前端 JSON.parse,后端再校验)
   * @keyword-en submit finance transform with preset name
   */
  const onSubmitFinanceTransform = async () => {
    const kind =
      FINANCE_KINDS.find((k) => k.id === financeSubTab) || FINANCE_KINDS[0];
    const form = forms.financeBinding;
    let dsl;
    try {
      dsl = JSON.parse(form.dslText || '{}');
    } catch (err) {
      throw new Error('DSL JSON 解析失败:' + err.message);
    }
    const payload = {
      name: kind.id,
      dsl,
      explanation: toText(form.explanation).trim() || undefined,
    };
    const res = await adminApi.upsertFinanceTransform(payload);
    setFinanceTransforms((prev) => ({
      ...prev,
      [res.transform.name]: res.transform,
    }));
    setNotice(`${kind.label} Transform 已保存`);
  };

  /**
   * @description 查询 AI 财务官开通状态(财务系统连不上时只显示错误,不影响推送配置)
   * @keyword-cn AI财务官开通状态
   * @keyword-en refresh finance activation status
   */
  const refreshFinanceActivation = async () => {
    setFinanceActivation((prev) => ({ ...prev, loading: true, error: '' }));
    try {
      const res = await adminApi.getFinanceActivation();
      setFinanceActivation({
        loading: false,
        data: res.activation || null,
        error: '',
      });
    } catch (err) {
      setFinanceActivation({
        loading: false,
        data: null,
        error: err.message || String(err),
      });
    }
  };

  /**
   * @description 授权开通 AI 财务官:回调财务系统建立租户绑定;财务系统新签的推送 Key 已由后端写进推送配置,这里同步表单
   * @keyword-cn 授权开通AI财务官
   * @keyword-en activate finance
   */
  const onActivateFinance = async () => {
    setFinanceActivationPending(true);
    try {
      const res = await adminApi.activateFinance();
      const config = res.config || null;
      setFinancePushConfig(config);
      if (config) {
        setForms((prev) => ({
          ...prev,
          financePush: {
            baseUrl: config.baseUrl || '',
            apiKey: config.apiKey || '',
            externalTenantId: config.externalTenantId || '',
          },
        }));
      }
      const tenantName = res.result?.tenant?.name || '';
      setNotice(
        res.result?.pushConfigUpdated
          ? `AI 财务官已开通(财务租户「${tenantName}」),推送配置已自动更新`
          : `AI 财务官已开通(财务租户「${tenantName}」)`,
      );
      await refreshFinanceActivation();
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setFinanceActivationPending(false);
    }
  };

  /**
   * @description 解除 AI 财务官授权(成员不能再登录财务系统;推送配置与数据推送不受影响)
   * @keyword-cn 解除AI财务官授权
   * @keyword-en revoke finance activation
   */
  const onRevokeFinanceActivation = async () => {
    if (
      !window.confirm(
        '解除后，本租户成员将不能再用指挥官账号登录 AI 财务官（已登录的会话最长 7 天后失效）。数据推送不受影响。确定解除？',
      )
    ) {
      return;
    }
    setFinanceActivationPending(true);
    try {
      await adminApi.revokeFinanceActivation();
      setNotice('已解除 AI 财务官授权');
      await refreshFinanceActivation();
    } catch (err) {
      setError(err.message || String(err));
    } finally {
      setFinanceActivationPending(false);
    }
  };

  /**
   * @description 测试推送 key 有效性(GET /api/v1/me)
   * @keyword-en test finance push connectivity
   */
  const onTestFinancePush = async () => {
    setFinancePushPending((prev) => ({ ...prev, test: true }));
    setFinancePushFeedback(null);
    try {
      const res = await adminApi.testFinancePush();
      setFinancePushFeedback({ kind: 'test', ...(res.result || {}) });
      try {
        const fp = await adminApi.getFinancePushConfig();
        setFinancePushConfig(fp.config || null);
      } catch {
        // ignore
      }
    } catch (err) {
      setFinancePushFeedback({
        kind: 'test',
        status: 'unknown',
        message: err.message || String(err),
      });
    } finally {
      setFinancePushPending((prev) => ({ ...prev, test: false }));
    }
  };

  /**
   * @description 立即推送指定 binding(SSE 流式;每条 log 实时累积到 feedback.logs,前端边推边渲染)
   * @keyword-en run finance push by binding name with streaming logs
   */
  const onRunFinancePush = async (name) => {
    if (!name) return;
    const sd = toText(financePushDateWindow.startDate).trim();
    const ed = toText(financePushDateWindow.endDate).trim();
    const winLabel =
      sd || ed ? `时间窗 [${sd || '不限'} → ${ed || '不限'}]` : '全量';
    if (
      !window.confirm(
        `确认立即推送 binding「${name}」到外部财务系统?\n${winLabel}\n整批拒收语义:任意一行不合规整批被拒。`,
      )
    ) {
      return;
    }
    setFinancePushPending((prev) => ({ ...prev, run: name }));
    // 推送启动即清空旧反馈并初始化空 logs,让"执行日志"区立刻出现并随 SSE 增量更新
    setFinancePushFeedback({ kind: 'run', name, streaming: true, logs: [] });
    try {
      await adminApi.runFinancePushStream(
        name,
        { startDate: sd, endDate: ed },
        {
          onLog: (entry) => {
            if (!entry || typeof entry !== 'object') return;
            setFinancePushFeedback((prev) => {
              if (!prev || prev.kind !== 'run') return prev;
              return { ...prev, logs: [...(prev.logs || []), entry] };
            });
          },
          onResult: (result) => {
            if (!result || typeof result !== 'object') return;
            setFinancePushFeedback((prev) => {
              const prevLogs = prev?.logs || [];
              // 后端 result.logs 是完整的最终列表,可能比流式累积的更全(末尾几条);优先用 result.logs
              return {
                kind: 'run',
                ...result,
                logs:
                  Array.isArray(result.logs) &&
                  result.logs.length >= prevLogs.length
                    ? result.logs
                    : prevLogs,
                streaming: false,
              };
            });
          },
          onError: (err) => {
            setFinancePushFeedback((prev) => ({
              ...(prev || { kind: 'run', name }),
              kind: 'run',
              name,
              error: err?.message || String(err) || '推送失败',
              streaming: false,
            }));
          },
        },
      );
      try {
        const fp = await adminApi.getFinancePushConfig();
        setFinancePushConfig(fp.config || null);
      } catch {
        // ignore
      }
    } catch (err) {
      setFinancePushFeedback((prev) => ({
        ...(prev || {}),
        kind: 'run',
        name,
        error: err.message || String(err),
        streaming: false,
      }));
    } finally {
      setFinancePushPending((prev) => ({ ...prev, run: '' }));
    }
  };

  /**
   * @description 把推送失败详情格式化成 Markdown(HTTP/错误信息/对方原始响应/前 3 条 payload),给 Agent 排错用
   * @keyword-en format push failure as markdown for agent
   */
  const formatPushFailureMarkdown = (feedback) => {
    if (!feedback || feedback.kind !== 'run') return '';
    const fb = feedback.failedBatch;
    const lines = [];
    lines.push(`# 推送失败,请帮我修 Transform DSL`);
    lines.push('');
    lines.push(`- binding: **${feedback.name}**`);
    if (feedback.startDate || feedback.endDate) {
      lines.push(
        `- 时间窗: [${feedback.startDate || '不限'} → ${feedback.endDate || '不限'}]`,
      );
    }
    lines.push(
      `- 源拉取 ${feedback.totalRows};transform 输出 ${feedback.transformedRows};filter ${feedback.filteredRows};transform 错 ${feedback.transformErrors}` +
        (feedback.dateFilteredRows > 0
          ? `;时间窗滤掉 ${feedback.dateFilteredRows}`
          : ''),
    );
    if (feedback.error) {
      lines.push('');
      lines.push(`## 错误`);
      lines.push('```');
      lines.push(String(feedback.error));
      lines.push('```');
      return lines.join('\n');
    }
    if (!fb) return lines.join('\n');
    lines.push(
      `- 失败批次: #${fb.index + 1} · HTTP ${fb.httpStatus}${fb.code ? ` · ${fb.code}` : ''}${fb.contentType ? ` · ${fb.contentType}` : ''}`,
    );
    lines.push('');
    lines.push(`## 错误信息(对方返回)`);
    lines.push('```');
    lines.push(typeof fb.message === 'string' ? fb.message : '(无)');
    lines.push('```');
    if (fb.rawResponseBody !== undefined && fb.rawResponseBody !== null) {
      const rawStr =
        typeof fb.rawResponseBody === 'string'
          ? fb.rawResponseBody
          : JSON.stringify(fb.rawResponseBody, null, 2);
      // message 可能就等于 rawString,避免重复
      if (rawStr && rawStr !== fb.message) {
        lines.push('');
        lines.push(`## 对方原始响应 body`);
        lines.push('```');
        lines.push(rawStr);
        lines.push('```');
      }
    }
    if (Array.isArray(fb.payloadAll) && fb.payloadAll.length > 0) {
      lines.push('');
      lines.push(
        `## 推送过去的 payload(共 ${fb.payloadAll.length} 条,以下前 3 条)`,
      );
      lines.push('```json');
      lines.push(JSON.stringify(fb.payloadAll.slice(0, 3), null, 2));
      lines.push('```');
    }
    lines.push('');
    lines.push(
      `请先调 finance_get_transform 拿当前 DSL,定位是哪几个字段不合 schema(对照 financial_event 的必填字段与枚举),心算出预期 DSL 用 finance_dry_run_transform 试跑确认,再用 finance_patch_transform 走最窄路径的 ops 局部修补(不要根 replace、不要把整份 DSL 塞进 ops)。`,
    );
    return lines.join('\n');
  };

  /**
   * @description 复制推送失败详情到剪贴板(给 Agent 排错用)
   * @keyword-en copy push failure to clipboard
   */
  const onCopyPushFailure = async (feedback) => {
    const md = formatPushFailureMarkdown(feedback);
    if (!md) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
      setNotice('失败详情已复制到剪贴板');
    } else {
      throw new Error('浏览器不支持剪贴板,请改用"发给 Agent"按钮');
    }
  };

  /**
   * @description 把推送失败详情塞进 Agent 输入框(用户点击发送即可让 Agent 修 DSL)
   * @keyword-en send push failure to agent chat composer
   */
  const onSendPushFailureToAgent = (name, feedback) => {
    if (!name) return;
    const md = formatPushFailureMarkdown(feedback);
    if (!md) return;
    setFinanceChat((prev) => ({
      ...prev,
      [name]: {
        ...(prev[name] || { messages: [] }),
        input: md,
        loading: false,
      },
    }));
    setNotice('已塞入 Agent 输入框,在右侧检查后点发送');
  };

  /**
   * @description 提交 Claw 配置（创建/更新）
   * @keyword-en submit claw config
   * @returns {Promise<void>}
   */
  const onSubmitClawConfig = async () => {
    const payload = {
      name: toText(forms.clawConfig.name).trim(),
      description: toText(forms.clawConfig.description).trim() || undefined,
      token: toText(forms.clawConfig.token).trim(),
      serviceUrl: toText(forms.clawConfig.serviceUrl).trim(),
    };
    if (editingClawConfigId) {
      const res = await adminApi.updateClawConfig(editingClawConfigId, payload);
      setClawConfigs((prev) =>
        prev.map((item) =>
          item._id === editingClawConfigId ? res.clawConfig : item,
        ),
      );
      setNotice('Claw配置已更新');
    } else {
      const res = await adminApi.createClawConfig(payload);
      setClawConfigs((prev) => [res.clawConfig, ...prev]);
      setEditingClawConfigId(toText(res.clawConfig._id));
      setNotice('Claw配置已创建');
    }
  };

  /**
   * @description 删除 Claw 配置
   * @keyword-en delete claw config
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onDeleteClawConfig = async (id) => {
    await adminApi.deleteClawConfig(id);
    setClawConfigs((prev) => prev.filter((item) => item._id !== id));
    if (editingClawConfigId === id) setEditingClawConfigId('');
    setNotice('Claw配置已删除');
  };

  /**
   * @description 测试 Claw 连通性
   * @keyword-en ping claw config, test connectivity
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onPingClawConfig = async (id) => {
    setPingLoadingId(id);
    try {
      const res = await adminApi.pingClawConfig(id);
      setClawConfigs((prev) =>
        prev.map((item) =>
          item._id === id
            ? {
                ...item,
                connectStatus: res.status,
                connectCheckedAt: new Date().toISOString(),
              }
            : item,
        ),
      );
      const label =
        res.status === 'full'
          ? '完全通畅'
          : res.status === 'api_only'
            ? '接口通畅, skill未接'
            : '连接失败';
      setNotice(`连通测试完成：${label}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setPingLoadingId('');
    }
  };

  /**
   * @description 刷新平台 SuperClaw 节点和容量状态
   * @keyword-cn 刷新节点, 容量状态
   * @keyword-en reload-super-claws, capacity-status
   * @returns {Promise<void>}
   */
  const reloadSuperClaws = async () => {
    const res = await adminApi.listSuperClaws();
    setSuperClaws(res.superClaws || []);
  };

  /**
   * @description 创建或更新 SuperClaw 节点
   * @keyword-cn 提交节点, 总容量
   * @keyword-en submit-super-claw, total-capacity
   * @returns {Promise<void>}
   */
  const onSubmitSuperClaw = async () => {
    const capacity = Number(forms.superClaw.capacity);
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error('总容量必须是大于 0 的整数');
    }
    const payload = {
      name: toText(forms.superClaw.name).trim(),
      description: toText(forms.superClaw.description).trim() || undefined,
      capacity,
    };
    if (editingSuperClawId) {
      const res = await adminApi.updateSuperClaw(editingSuperClawId, payload);
      setSuperClaws((prev) =>
        prev.map((item) =>
          item._id === editingSuperClawId ? res.superClaw : item,
        ),
      );
      setNotice('SuperClaw 已更新');
      return;
    }
    const res = await adminApi.createSuperClaw(payload);
    setSuperClaws((prev) => [res.superClaw, ...prev]);
    setEditingSuperClawId(toText(res.superClaw?._id));
    setSuperClawSecret(toText(res.token));
    setNotice('SuperClaw 已创建，请立即保存一次性 Token');
  };

  /**
   * @description 删除没有租户分配的 SuperClaw
   * @keyword-cn 删除节点, 占用保护
   * @keyword-en delete-super-claw, allocation-guard
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onDeleteSuperClaw = async (id) => {
    await adminApi.deleteSuperClaw(id);
    setSuperClaws((prev) => prev.filter((item) => item._id !== id));
    if (editingSuperClawId === id) setEditingSuperClawId('');
    setNotice('SuperClaw 已删除');
  };

  /**
   * @description 轮换 SuperClaw Token 并展示一次性新密钥
   * @keyword-cn 轮换密钥, 一次性令牌
   * @keyword-en rotate-super-claw-token, one-time-token
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onRotateSuperClawToken = async (id) => {
    if (!window.confirm('轮换后旧 Token 会立即失效，确认继续？')) return;
    const res = await adminApi.rotateSuperClawToken(id);
    setSuperClaws((prev) =>
      prev.map((item) => (item._id === id ? res.superClaw : item)),
    );
    setSuperClawSecret(toText(res.token));
    setNotice('Token 已轮换，请立即保存新 Token');
  };

  /**
   * @description 复制当前一次性 SuperClaw Token
   * @keyword-cn 复制密钥, 一次性展示
   * @keyword-en copy-super-claw-token, one-time-display
   * @returns {Promise<void>}
   */
  const onCopySuperClawToken = async () => {
    if (!superClawSecret) return;
    await navigator.clipboard.writeText(superClawSecret);
    setNotice('SuperClaw Token 已复制');
  };

  /**
   * @description 提交 Agent 配置（创建/更新）
   * @keyword-en submit agent config
   * @returns {Promise<void>}
   */
  const onSubmitAgentConfig = async () => {
    const payload = {
      name: toText(forms.agentConfig.name).trim(),
      module: toText(forms.agentConfig.module).trim(),
      clawConfigId: toText(forms.agentConfig.clawConfigId).trim() || undefined,
      clawAgentId: toText(forms.agentConfig.clawAgentId).trim() || undefined,
      prompt: toText(forms.agentConfig.prompt) || undefined,
      enabled: Boolean(forms.agentConfig.enabled),
    };
    if (editingAgentConfigId) {
      const res = await adminApi.updateAgentConfig(
        editingAgentConfigId,
        payload,
      );
      setAgentConfigs((prev) =>
        prev.map((item) =>
          item._id === editingAgentConfigId ? res.agentConfig : item,
        ),
      );
      setNotice('Agent配置已更新');
    } else {
      const res = await adminApi.createAgentConfig(payload);
      setAgentConfigs((prev) => [res.agentConfig, ...prev]);
      setEditingAgentConfigId(toText(res.agentConfig._id));
      setNotice('Agent配置已创建');
    }
  };

  /**
   * @description 删除 Agent 配置
   * @keyword-en delete agent config
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onDeleteAgentConfig = async (id) => {
    await adminApi.deleteAgentConfig(id);
    setAgentConfigs((prev) => prev.filter((item) => item._id !== id));
    if (editingAgentConfigId === id) setEditingAgentConfigId('');
    setNotice('Agent配置已删除');
  };

  /**
   * @description 提交小红书账号（创建/更新）
   * @keyword-en submit xhs account create update
   * @returns {Promise<void>}
   */
  const onSubmitXhsAccount = async () => {
    const payload = {
      username: toText(forms.xhsAccount.username).trim(),
      adspowerId: toText(forms.xhsAccount.adspowerId).trim() || undefined,
      clawConfigId: toText(forms.xhsAccount.clawConfigId).trim() || undefined,
      clawAgentId: toText(forms.xhsAccount.clawAgentId).trim() || undefined,
      notes: toText(forms.xhsAccount.notes).trim() || undefined,
    };
    if (!payload.username) throw new Error('账号名称不能为空');
    if (editingXhsAccountId) {
      const res = await adminApi.updateXhsAccount(editingXhsAccountId, payload);
      setXhsAccounts((prev) =>
        prev.map((item) =>
          toText(item._id) === editingXhsAccountId ? res.account : item,
        ),
      );
      setNotice('小红书账号已更新');
    } else {
      const res = await adminApi.createXhsAccount(payload);
      setXhsAccounts((prev) => [res.account, ...prev]);
      setEditingXhsAccountId(toText(res.account._id));
      setNotice('小红书账号已创建');
    }
  };

  /**
   * @description 删除小红书账号
   * @keyword-en delete xhs account
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onDeleteXhsAccount = async (id) => {
    await adminApi.deleteXhsAccount(id);
    setXhsAccounts((prev) => prev.filter((item) => toText(item._id) !== id));
    if (editingXhsAccountId === id) setEditingXhsAccountId('');
    setNotice('小红书账号已删除');
  };

  /**
   * @description 测试登录小红书账号（触发 Claw 登录流程）
   * @keyword-en test login xhs account, claw login
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onTestLoginXhsAccount = async (id) => {
    setTestLoginLoadingId(id);
    try {
      const res = await adminApi.testLoginXhsAccount(id);
      setXhsAccounts((prev) =>
        prev.map((item) =>
          toText(item._id) === id
            ? {
                ...item,
                loginStatus: res.loginStatus,
                lastLoginAt: new Date().toISOString(),
              }
            : item,
        ),
      );
      const statusLabel =
        { online: '在线', offline: '离线', error: '异常', unknown: '未知' }[
          res.loginStatus
        ] ?? res.loginStatus;
      setNotice(
        `登录测试完成：${statusLabel}${res.message ? `（${res.message}）` : ''}`,
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setTestLoginLoadingId('');
    }
  };

  const onLogout = async () => {
    try {
      await adminApi.logout();
    } catch {
      undefined;
    }
    clearAdminToken();
    window.location.href = resolveLoginPageHref({
      from: 'admin',
      next: 'admin',
    });
  };

  /** 超管正处于「添加已有账号」新增方式 | @keyword-cn 新增用户方式 @keyword-en user-create-mode */
  const isAddingExistingAccount =
    isSuperAdmin(currentRole) && !editingUserId && userCreateMode === 'existing';

  /**
   * @description 切换超管新增用户方式，切到已有账号时把超管角色回退为操作员
   * @keyword-cn 切换新增方式, 新增用户方式
   * @keyword-en switch-user-create-mode, user-create-mode
   */
  const onSwitchUserCreateMode = (mode) => {
    setUserCreateMode(mode);
    if (mode === 'existing' && forms.user.role === 'super_admin') {
      updateForm('user', 'role', 'operator');
    }
  };

  /**
   * @description 超管按手机号把已注册账号加入指定租户，同一账号可加入多个租户
   * @keyword-cn 已有账号加入租户, 一人多租户
   * @keyword-en add-existing-account-to-tenant, multi-tenant-membership
   */
  const onAddExistingAccountToTenant = async () => {
    const phone = forms.user.phone.trim();
    if (!phone) throw new Error('请输入已注册用户手机号');
    if (!forms.user.tenantId) throw new Error('请选择要加入的租户');
    const res = await adminApi.createUser({
      phone,
      role: forms.user.role,
      tenantId: forms.user.tenantId,
    });
    const tenantName = tenants.find((tenant) => tenant._id === forms.user.tenantId)?.name;
    setUsers((prev) => [res.user, ...prev]);
    setNotice(tenantName ? `已将该账号加入租户「${tenantName}」` : '已将该账号加入租户');
  };

  /**
   * @description 超管维护完整用户资料，租户管理员仅新增或更新本租户成员关系
   * @keyword-cn 用户成员关系, 租户资料只读
   * @keyword-en user-membership, tenant-profile-readonly
   */
  const onSubmitUser = async () => {
    if (!isSuperAdmin(currentRole)) {
      const res = editingUserId
        ? await adminApi.updateUser(editingUserId, {
            role: forms.user.role,
            enabled: forms.user.enabled,
          })
        : await adminApi.createUser({
            phone: forms.user.phone.trim(),
            role: forms.user.role,
          });
      if (editingUserId) {
        setUsers((prev) =>
          prev.map((item) => (item.id === editingUserId ? res.user : item)),
        );
        setEditingUserId('');
        setNotice('成员关系已更新');
      } else {
        setUsers((prev) => [res.user, ...prev]);
        setNotice('成员已添加');
      }
      return;
    }
    if (isAddingExistingAccount) {
      await onAddExistingAccountToTenant();
      return;
    }
    const payload = {
      displayName: forms.user.displayName.trim(),
      role: forms.user.role,
      tenantId: forms.user.tenantId || undefined,
      enabled: forms.user.enabled,
      password: forms.user.password,
    };
    if (editingUserId) {
      if (!payload.password) delete payload.password;
      const res = await adminApi.updateUser(editingUserId, payload);
      setUsers((prev) =>
        prev.map((item) => (item.id === editingUserId ? res.user : item)),
      );
      setEditingUserId('');
      setNotice('用户已更新');
      return;
    }
    const res = await adminApi.createUser({
      username: forms.user.username.trim(),
      displayName: payload.displayName,
      password: payload.password,
      role: payload.role,
      tenantId: payload.tenantId,
    });
    setUsers((prev) => [res.user, ...prev]);
    setNotice('用户已创建');
  };

  /**
   * @description 超管删除用户，租户管理员仅从本租户移除成员关系
   * @keyword-cn 移除租户成员, 删除平台用户
   * @keyword-en remove-tenant-member, delete-platform-user
   */
  const onDeleteUser = async (id) => {
    await adminApi.deleteUser(id);
    setUsers((prev) => prev.filter((item) => item.id !== id));
    setNotice(isSuperAdmin(currentRole) ? '用户已删除' : '成员已从本租户移除');
  };

  const onSubmitProvider = async () => {
    const payload = {
      providerCode: forms.provider.providerCode.trim(),
      name: forms.provider.name.trim(),
      baseUrl: forms.provider.baseUrl.trim() || undefined,
      modelCategory: forms.provider.modelCategory,
      model: forms.provider.model.trim() || undefined,
      apiKey: forms.provider.apiKey.trim() || undefined,
      enabled: forms.provider.enabled,
      isDefault: forms.provider.isDefault,
      tokensPerCredit:
        Number(forms.provider.tokensPerCredit) > 0
          ? Number(forms.provider.tokensPerCredit)
          : undefined,
      fixedTokensPerCall:
        Number(forms.provider.fixedTokensPerCall) >= 0 &&
        forms.provider.fixedTokensPerCall !== ''
          ? Number(forms.provider.fixedTokensPerCall)
          : undefined,
      imageQuality:
        forms.provider.modelCategory === 'image'
          ? forms.provider.imageQuality || 'medium'
          : undefined,
    };
    if (editingProviderId) {
      const res = await adminApi.updateProvider(editingProviderId, payload);
      setProviders((prev) =>
        prev.map((item) =>
          item._id === editingProviderId ? res.provider : item,
        ),
      );
      setEditingProviderId('');
      setNotice('AI提供商已更新');
      return;
    }
    const res = await adminApi.saveProvider(payload);
    setProviders((prev) => [res.provider, ...prev]);
    setEditingProviderId(res.provider._id);
    setForms((prev) => ({
      ...prev,
      provider: { ...res.provider },
    }));
    setNotice('AI提供商已创建');
  };

  const onDeleteProvider = async (id) => {
    await adminApi.deleteProvider(id);
    setProviders((prev) => prev.filter((item) => item._id !== id));
    setNotice('AI提供商已删除');
  };

  /**
   * @description 保存代码内固定服务的 Credit 消耗点数并刷新该行。
   * @keyword-cn 保存服务点数, 服务管理
   * @keyword-en save-service-credit, service-management
   */
  const onSaveAiServiceCredit = async (service) => {
    const creditCost = Number(service.creditCost);
    if (!Number.isFinite(creditCost) || creditCost < 0) {
      throw new Error('Credit 点数必须是大于或等于 0 的数字');
    }
    setSavingServiceCode(service.code);
    try {
      const res = await adminApi.updateAiServiceCredit(
        service.code,
        creditCost,
      );
      setAiServices((prev) =>
        prev.map((item) => (item.code === service.code ? res.service : item)),
      );
      setNotice(`${service.name}点数已更新`);
    } finally {
      setSavingServiceCode('');
    }
  };

  const [testingProviderId, setTestingProviderId] = useState('');
  const onTestProvider = async (id) => {
    setTestingProviderId(id);
    try {
      const res = await adminApi.testProvider(id);
      const head = res.ok
        ? `✓ 连通 ${res.status} · ${res.latencyMs}ms`
        : `✗ 失败 ${res.status || '-'} · ${res.latencyMs}ms`;
      const modelInfo =
        typeof res.modelCount === 'number'
          ? ` · 模型${res.modelCount}个${
              Array.isArray(res.sample) && res.sample.length > 0
                ? `(${res.sample.slice(0, 3).join(', ')}${res.sample.length > 3 ? '…' : ''})`
                : ''
            }`
          : '';
      const tail = res.ok ? '' : `\n${res.message || ''}`;
      const endpointInfo = res.endpoint ? `\nendpoint=${res.endpoint}` : '';
      if (res.ok) {
        setNotice(`${head}${modelInfo}${endpointInfo}`);
      } else {
        setError(`${head}${modelInfo}${endpointInfo}${tail}`);
      }
    } finally {
      setTestingProviderId('');
    }
  };

  /**
   * @description 创建或更新租户，并把该租户工作区归属到所选 SuperClaw
   * @keyword-cn 提交租户, 工作区归属
   * @keyword-en submit-tenant, workspace-node-assignment
   * @returns {Promise<void>}
   */
  const onSubmitTenant = async () => {
    const payload = {
      name: forms.tenant.name.trim(),
      description: forms.tenant.description.trim() || undefined,
      xhsArticleConcurrencyLimit:
        Number(forms.tenant.xhsArticleConcurrencyLimit) || 2,
      douyinGenerationConcurrencyLimit:
        Number(forms.tenant.douyinGenerationConcurrencyLimit) || 3,
      ...(!editingTenantId
        ? { credit: Math.max(0, Number(forms.tenant.initialCredit) || 0) }
        : {}),
    };
    const superClawId = toText(forms.tenant.superClawId).trim();
    if (editingTenantId) {
      await adminApi.assignTenantSuperClaw(editingTenantId, {
        superClawId: superClawId || null,
      });
      const res = await adminApi.updateTenant(editingTenantId, payload);
      setTenants((prev) =>
        prev.map((item) => (item._id === editingTenantId ? res.tenant : item)),
      );
      setEditingTenantId('');
      await reloadSuperClaws();
      setNotice('租户已更新');
      return;
    }
    const res = await adminApi.createTenant(payload);
    let tenant = res.tenant;
    setTenants((prev) => [tenant, ...prev]);
    if (superClawId) {
      try {
        tenant = (
          await adminApi.assignTenantSuperClaw(res.tenant._id, {
            superClawId,
          })
        ).tenant;
        setTenants((prev) =>
          prev.map((item) => (item._id === tenant._id ? tenant : item)),
        );
      } catch (err) {
        throw new Error(
          `租户已创建，但 SuperClaw 分配失败：${err.message || String(err)}`,
        );
      }
    }
    await reloadSuperClaws();
    setNotice('租户已创建');
  };

  /**
   * @description 打开租户 Credit 账户弹窗并读取最新余额和流水。
   * @keyword-cn 打开充值流水, Credit账户
   * @keyword-en open-credit-ledger, credit-account
   */
  const onOpenCreditAccount = async (tenant) => {
    setCreditAccountDialog((prev) => ({
      ...prev,
      open: true,
      tenant,
      transactions: [],
      loading: true,
      amount: '',
      reason: '',
      referenceId: '',
    }));
    try {
      const account = await adminApi.getTenantCreditAccount(tenant._id, {
        limit: 100,
      });
      setCreditAccountDialog((prev) => ({
        ...prev,
        tenant: account.tenant,
        transactions: account.transactions || [],
      }));
    } finally {
      setCreditAccountDialog((prev) => ({ ...prev, loading: false }));
    }
  };

  /**
   * @description 追加充值或人工调账流水，并用接口返回余额刷新租户列表。
   * @keyword-cn 提交充值调账, 余额刷新
   * @keyword-en submit-credit-change, balance-refresh
   */
  const onSubmitCreditChange = async () => {
    const tenantId = creditAccountDialog.tenant?._id;
    const amount = Number(creditAccountDialog.amount);
    const reason = toText(creditAccountDialog.reason).trim();
    if (!tenantId) throw new Error('租户不存在');
    if (!Number.isFinite(amount) || amount === 0) {
      throw new Error('请输入非零 Credit 数量');
    }
    if (creditAccountDialog.mode === 'recharge' && amount <= 0) {
      throw new Error('充值数量必须大于 0');
    }
    if (reason.length < 2) throw new Error('请填写至少 2 个字的原因');
    const payload = {
      amount,
      reason,
      referenceId: toText(creditAccountDialog.referenceId).trim() || undefined,
    };
    setCreditAccountDialog((prev) => ({ ...prev, submitting: true }));
    try {
      const result =
        creditAccountDialog.mode === 'recharge'
          ? await adminApi.rechargeTenantCredit(tenantId, payload)
          : await adminApi.adjustTenantCredit(tenantId, payload);
      setTenants((prev) =>
        prev.map((item) => (item._id === tenantId ? result.tenant : item)),
      );
      setCreditAccountDialog((prev) => ({
        ...prev,
        tenant: result.tenant,
        transactions: [result.transaction, ...prev.transactions],
        amount: '',
        reason: '',
        referenceId: '',
      }));
      setNotice(
        creditAccountDialog.mode === 'recharge'
          ? 'Credit 充值已入账'
          : 'Credit 调账已入账',
      );
    } finally {
      setCreditAccountDialog((prev) => ({ ...prev, submitting: false }));
    }
  };

  /**
   * @description 删除未分配 SuperClaw 的租户
   * @keyword-cn 删除租户, 分配保护
   * @keyword-en delete-tenant, allocation-protection
   * @param {string} id
   * @returns {Promise<void>}
   */
  const onDeleteTenant = async (id) => {
    await adminApi.deleteTenant(id);
    setTenants((prev) => prev.filter((item) => item._id !== id));
    setNotice('租户已删除');
  };

  const onSubmitKey = async () => {
    if (editingKeyId) {
      const payload = {
        name: forms.key.name.trim() || undefined,
        expiresAt: forms.key.expiresAt.trim() || undefined,
        revokedAt: forms.key.revokedAt.trim() || undefined,
      };
      const res = await adminApi.updateKey(editingKeyId, payload);
      setKeys((prev) =>
        prev.map((item) => (item._id === editingKeyId ? res.key : item)),
      );
      setEditingKeyId('');
      setNotice('Key已更新');
      return;
    }
    const payload = {
      tenantId: forms.key.tenantId,
      name: forms.key.name.trim(),
      expireDays: Number(forms.key.expireDays || 365),
    };
    const res = await adminApi.createKey(payload);
    setNotice(`Key创建成功：${res.secret}`);
    const listRes = await adminApi.listKeys();
    setKeys(listRes.keys || []);
  };

  const onRevokeKey = async (id) => {
    await adminApi.revokeKey(id);
    const listRes = await adminApi.listKeys();
    setKeys(listRes.keys || []);
    setNotice('Key已撤销');
  };

  const onDeleteKey = async (id) => {
    await adminApi.deleteKey(id);
    setKeys((prev) => prev.filter((item) => item._id !== id));
    setNotice('Key已删除');
  };

  const onSubmitSource = async () => {
    const payload = {
      code: forms.source.code.trim(),
      name: forms.source.name.trim(),
      description: forms.source.description.trim(),
      moduleRef: forms.source.moduleRef.trim(),
      status: forms.source.status,
    };
    if (editingSourceCode) {
      const res = await adminApi.updateDataSource(editingSourceCode, {
        name: payload.name,
        description: payload.description,
        moduleRef: payload.moduleRef,
        status: payload.status,
      });
      setSources((prev) =>
        prev.map((item) =>
          item.code === editingSourceCode ? res.source : item,
        ),
      );
      setEditingSourceCode('');
      setNotice('数据源已更新');
      return;
    }
    const res = await adminApi.createDataSource(payload);
    setSources((prev) => [res.source, ...prev]);
    setNotice('数据源已创建');
  };

  const onToggleSourceStatus = async (code, status) => {
    const res = await adminApi.updateDataSource(code, {
      status: status === 'active' ? 'inactive' : 'active',
    });
    setSources((prev) =>
      prev.map((item) => (item.code === code ? res.source : item)),
    );
    setNotice('数据源状态已更新');
  };

  const onDeleteSource = async (code) => {
    await adminApi.deleteDataSource(code);
    setSources((prev) => prev.filter((item) => item.code !== code));
    setNotice('数据源已删除');
  };

  const filteredUsers = users.filter((item) => {
    const keyword = toLower(filters.users.keyword.trim());
    const hitKeyword =
      !keyword ||
      toLower(item.username).includes(keyword) ||
      toLower(item.phone).includes(keyword) ||
      toLower(item.email).includes(keyword) ||
      toLower(item.displayName).includes(keyword);
    const hitTenant =
      !filters.users.tenantId ||
      toText(item.tenantId) === filters.users.tenantId;
    return hitKeyword && hitTenant;
  });
  const filteredProviders = providers.filter((item) => {
    const keyword = toLower(filters.providers.keyword.trim());
    const hitKeyword =
      !keyword ||
      toLower(item.providerCode).includes(keyword) ||
      toLower(item.name).includes(keyword);
    return hitKeyword;
  });
  const filteredTenants = tenants.filter((item) => {
    const keyword = toLower(filters.tenants.keyword.trim());
    if (!keyword) return true;
    return (
      toLower(item.name).includes(keyword) ||
      toLower(item.description).includes(keyword)
    );
  });
  const filteredKeys = keys.filter((item) => {
    const keyword = toLower(filters.keys.keyword.trim());
    const hitKeyword =
      !keyword ||
      toLower(item.name).includes(keyword) ||
      toLower(item.tokenPreview).includes(keyword);
    const hitTenant =
      !filters.keys.tenantId || item.tenantId === filters.keys.tenantId;
    return hitKeyword && hitTenant;
  });
  const filteredSources = sources.filter((item) => {
    const keyword = toLower(filters.sources.keyword.trim());
    const hitKeyword =
      !keyword ||
      toLower(item.code).includes(keyword) ||
      toLower(item.name).includes(keyword) ||
      toLower(item.moduleRef).includes(keyword);
    const hitStatus =
      !filters.sources.status || item.status === filters.sources.status;
    return hitKeyword && hitStatus;
  });

  const filteredDashboardConfigs = dashboardConfigs.filter((item) => {
    const keyword = toLower(filters.dashboardConfigs.keyword.trim());
    const hitKeyword =
      !keyword ||
      toLower(item.dashboardCode).includes(keyword) ||
      toLower(item.filePath).includes(keyword);
    const tenantFilter = toText(filters.dashboardConfigs.tenantId).trim();
    if (!tenantFilter) return hitKeyword;
    const isPlatform = !item.tenantId;
    if (tenantFilter === '__platform__') return hitKeyword && isPlatform;
    return hitKeyword && item.tenantId === tenantFilter;
  });

  const filteredClawConfigs = clawConfigs.filter((item) => {
    const keyword = toLower(filters.clawConfigs.keyword.trim());
    if (!keyword) return true;
    return (
      toLower(item.name).includes(keyword) ||
      toLower(item.description ?? '').includes(keyword) ||
      toLower(item.serviceUrl).includes(keyword)
    );
  });

  const filteredSuperClaws = superClaws.filter((item) => {
    const keyword = toLower(filters.superClaws.keyword.trim());
    if (!keyword) return true;
    return (
      toLower(item.name).includes(keyword) ||
      toLower(item.description ?? '').includes(keyword) ||
      toLower(item.instanceId ?? '').includes(keyword)
    );
  });

  const filteredAgentConfigs = agentConfigs.filter((item) => {
    const keyword = toLower(filters.agentConfigs.keyword.trim());
    if (!keyword) return true;
    return (
      toLower(item.name).includes(keyword) ||
      toLower(item.module).includes(keyword)
    );
  });

  const filteredXhsAccounts = xhsAccounts.filter((item) => {
    const keyword = toLower(filters.xhsAccounts.keyword.trim());
    if (!keyword) return true;
    return (
      toLower(item.username).includes(keyword) ||
      toLower(item.adspowerId ?? '').includes(keyword) ||
      toLower(item.notes ?? '').includes(keyword)
    );
  });

  const pagedUsers = buildPagedRows(filteredUsers, pages.users);
  const pagedProviders = buildPagedRows(filteredProviders, pages.providers);
  const pagedTenants = buildPagedRows(filteredTenants, pages.tenants);
  const pagedKeys = buildPagedRows(filteredKeys, pages.keys);
  const pagedSources = buildPagedRows(filteredSources, pages.sources);
  const pagedDashboardConfigs = buildPagedRows(
    filteredDashboardConfigs,
    pages.dashboardConfigs,
  );
  const pagedClawConfigs = buildPagedRows(
    filteredClawConfigs,
    pages.clawConfigs,
  );
  const pagedSuperClaws = buildPagedRows(filteredSuperClaws, pages.superClaws);
  const pagedAgentConfigs = buildPagedRows(
    filteredAgentConfigs,
    pages.agentConfigs,
  );
  const pagedXhsAccounts = buildPagedRows(
    filteredXhsAccounts,
    pages.xhsAccounts,
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 animate-fade-in">
        {/* 顶栏骨架，和加载完成后的布局对齐，避免内容出现时跳动 */}
        <div className="bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between">
            <div className="skeleton-shimmer animate-shimmer h-5 w-32 rounded-md" />
            <div className="skeleton-shimmer animate-shimmer h-8 w-24 rounded-lg" />
          </div>
        </div>
        <div className="max-w-7xl mx-auto px-4 py-6">
          <div className="flex gap-2 mb-6 flex-wrap">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="skeleton-shimmer animate-shimmer h-9 w-24 rounded-lg"
              />
            ))}
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="skeleton-shimmer animate-shimmer h-11 w-full rounded-lg"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 animate-fade-in">
      <div className="bg-white border-b border-slate-200 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between">
          <div className="text-sm text-slate-700">
            {me?.displayName || '后台'} · {getRoleLabel(me?.role)}
          </div>
          <button
            onClick={onLogout}
            className="text-xs px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700"
          >
            退出登录
          </button>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 pt-4">
        <div className="flex flex-wrap gap-2 mb-4">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`text-sm px-3 py-1.5 rounded-lg border ${
                activeTab === tab.id
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {error ? (
          <div className="mb-4 text-sm text-rose-600 bg-rose-50 border border-rose-200 rounded-lg p-3">
            {error}
          </div>
        ) : null}
        {notice ? (
          <div className="mb-4 text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
            {notice}
          </div>
        ) : null}

        {activeTab === 'users' ? (
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingUserId
                  ? isSuperAdmin(currentRole)
                    ? '编辑用户'
                    : '编辑成员关系'
                  : isSuperAdmin(currentRole)
                    ? '新增用户'
                    : '按手机号添加已注册用户'}
              </h2>
              {!isSuperAdmin(currentRole) ? (
                <p className="text-xs text-slate-500 rounded-lg bg-slate-50 p-3">
                  用户资料（昵称、密码）归平台账号所有，租户只能管理成员的角色、启用状态与移除。
                </p>
              ) : null}
              {isSuperAdmin(currentRole) && !editingUserId ? (
                <div className="flex gap-2">
                  {[
                    { id: 'new', label: '新建用户' },
                    { id: 'existing', label: '添加已有账号' },
                  ].map((mode) => (
                    <button
                      key={mode.id}
                      onClick={() => onSwitchUserCreateMode(mode.id)}
                      className={`text-xs px-3 py-1.5 rounded-lg border ${
                        userCreateMode === mode.id
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              ) : null}
              {isAddingExistingAccount ? (
                <p className="text-xs text-slate-500 rounded-lg bg-slate-50 p-3">
                  按手机号把已注册账号加入所选租户，账号原有的租户身份保留，登录时可选择进入哪个租户。
                </p>
              ) : null}
              {isSuperAdmin(currentRole) && !isAddingExistingAccount ? (
                <>
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入用户账号（3-60字符）"
                    value={forms.user.username}
                    disabled={Boolean(editingUserId)}
                    onChange={(e) => updateForm('user', 'username', e.target.value)}
                  />
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入用户显示名称"
                    value={forms.user.displayName}
                    onChange={(e) => updateForm('user', 'displayName', e.target.value)}
                  />
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder={editingUserId ? '不修改密码可留空' : '请输入登录密码（至少6位）'}
                    type="password"
                    value={forms.user.password}
                    onChange={(e) => updateForm('user', 'password', e.target.value)}
                  />
                </>
              ) : !editingUserId ? (
                <input
                  className="w-full border rounded px-3 py-2 text-sm"
                  type="tel"
                  placeholder="请输入已注册用户手机号"
                  value={forms.user.phone}
                  onChange={(e) => updateForm('user', 'phone', e.target.value.replace(/\D/g, ''))}
                />
              ) : (
                <div className="text-sm text-slate-600 border rounded px-3 py-2">
                  {forms.user.displayName || forms.user.username} · {forms.user.phone || forms.user.username}
                </div>
              )}
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.user.role}
                onChange={(e) => updateForm('user', 'role', e.target.value)}
              >
                {ROLE_OPTIONS.filter(
                  (roleItem) =>
                    roleItem.value !== 'super_admin' ||
                    (isSuperAdmin(currentRole) && !isAddingExistingAccount),
                ).map((roleItem) => (
                  <option key={roleItem.value} value={roleItem.value}>
                    {roleItem.label}
                  </option>
                ))}
              </select>
              {isSuperAdmin(currentRole) ? (
                <select
                  className="w-full border rounded px-3 py-2 text-sm"
                  value={forms.user.tenantId}
                  onChange={(e) => updateForm('user', 'tenantId', e.target.value)}
                >
                  <option value="">
                    {isAddingExistingAccount ? '请选择要加入的租户' : '不绑定租户（平台级）'}
                  </option>
                  {tenants.map((tenant) => (
                    <option key={tenant._id} value={tenant._id}>{tenant.name}</option>
                  ))}
                </select>
              ) : null}
              {(isSuperAdmin(currentRole) && !isAddingExistingAccount) || editingUserId ? (
                <select
                  className="w-full border rounded px-3 py-2 text-sm"
                  value={forms.user.enabled ? '1' : '0'}
                  onChange={(e) => updateForm('user', 'enabled', e.target.value === '1')}
                >
                  <option value="1">启用</option>
                  <option value="0">禁用</option>
                </select>
              ) : null}
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitUser().catch((err) => setError(formatUserMutationError(err.message)))
                  }
                  className="px-3 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingUserId
                    ? '保存'
                    : isAddingExistingAccount
                      ? '加入租户'
                      : isSuperAdmin(currentRole)
                        ? '创建用户'
                        : '添加成员'}
                </button>
                {editingUserId ? (
                  <button
                    onClick={() => setEditingUserId('')}
                    className="px-3 py-2 bg-white border text-sm rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <h2 className="font-semibold text-slate-900 mb-2">用户列表</h2>
              <div className="grid grid-cols-2 gap-2 mb-3">
                <input
                  className="border rounded px-3 py-2 text-sm"
                  placeholder="按账号、手机号、邮箱或名称搜索"
                  value={filters.users.keyword}
                  onChange={(e) =>
                    updateFilter('users', 'keyword', e.target.value)
                  }
                />
                <select
                  className="border rounded px-3 py-2 text-sm"
                  value={filters.users.tenantId}
                  onChange={(e) =>
                    updateFilter('users', 'tenantId', e.target.value)
                  }
                >
                  <option value="">全部租户</option>
                  {tenants.map((tenant) => (
                    <option key={tenant._id} value={tenant._id}>
                      {tenant.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2 text-sm">
                {pagedUsers.rows.map((item) => (
                  <div
                    key={item.id}
                    className="border rounded-lg p-3 flex justify-between"
                  >
                    <div>
                      <div className="font-medium">{item.displayName}</div>
                      <div className="text-slate-500">{item.username}</div>
                      <div className="text-xs text-slate-500">手机号：{item.phone || item.username || '—'}</div>
                      <div className="text-xs text-slate-500">邮箱：{item.email || '—'}</div>
                      <div className="text-xs text-slate-500">
                        {getRoleLabel(item.role)}
                      </div>
                      <div className="text-xs text-slate-500">
                        {item.tenantId || '平台级(空租户)'}
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => {
                          setEditingUserId(item.id);
                          setForms((prev) => ({
                            ...prev,
                            user: {
                              ...prev.user,
                              username: item.username || '',
                              phone: item.phone || item.username || '',
                              displayName: item.displayName || '',
                              password: '',
                              role: item.role || 'operator',
                              tenantId: item.tenantId || '',
                              enabled: Boolean(item.enabled),
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onDeleteUser(item.id).catch((err) =>
                            setError(formatUserMutationError(err.message)),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-rose-300 text-rose-600"
                      >
                        {isSuperAdmin(currentRole) ? '删除' : '移除'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedUsers,
                () => gotoPage('users', pages.users - 1),
                () => gotoPage('users', pages.users + 1),
              )}
            </div>
          </div>
        ) : null}

        {activeTab === 'providers' ? (
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingProviderId ? '编辑AI提供商' : '新增AI提供商'}
              </h2>
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.provider.providerCode}
                onChange={(e) => {
                  updateForm('provider', 'providerCode', e.target.value);
                  // PixMax 只用于生图 / 生视频，选中时把默认的文本 / 向量类别切到生视频，避免存成文本类别
                  if (
                    e.target.value === 'pixmax' &&
                    !['image', 'video'].includes(forms.provider.modelCategory)
                  ) {
                    updateForm('provider', 'modelCategory', 'video');
                  }
                  // 自建 MiniMax-H3 视频服务只能生视频
                  if (
                    e.target.value === 'opensource-video' &&
                    forms.provider.modelCategory !== 'video'
                  ) {
                    updateForm('provider', 'modelCategory', 'video');
                  }
                  // 阿里云百炼在这里主要用于探店音色克隆与配音，默认切到音色类别（也可改回文本类别接通义千问）
                  if (
                    e.target.value === 'dashscope' &&
                    forms.provider.modelCategory !== 'audio'
                  ) {
                    updateForm('provider', 'modelCategory', 'audio');
                  }
                }}
              >
                <option value="">请选择提供商编码</option>
                {PROVIDER_CODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
                {RETIRED_PROVIDER_CODE_LABELS[forms.provider.providerCode] ? (
                  <option value={forms.provider.providerCode} disabled>
                    {RETIRED_PROVIDER_CODE_LABELS[forms.provider.providerCode]}
                  </option>
                ) : null}
              </select>
              {forms.provider.providerCode === 'shuyan' ? (
                <p className="rounded bg-sky-50 px-3 py-2 text-xs leading-5 text-sky-700">
                  数眼智能是 OpenAI 兼容中转，一个 Key 下同时有文本 / 生图 /
                  生视频 / 向量多类模型，按类别分别建一条（API Key
                  可以相同）。服务地址留空默认
                  https://platform.shuyanai.com/v1（备用节点
                  https://cloud.shuyanai.com/v1）；API Key 填控制台生成的 sk-
                  开头原始串，不要带 Bearer。这里的模型只作为该类别的默认值，
                  到「工作流节点模型」里会按节点类型实时列出这个 Key
                  可用的模型供挑选。
                </p>
              ) : null}
              {forms.provider.providerCode === 'pixmax' ? (
                <p className="rounded bg-violet-50 px-3 py-2 text-xs leading-5 text-violet-700">
                  PixMax
                  按类别分别添加：生视频、生图各建一条（类别选「生视频模型」/「生图模型」），API
                  Key 可以相同；服务地址留空默认
                  https://app.pixmax.cn；模型可留空，到「工作流节点模型」里为每个节点从账号可用模型中选择。目前业务侧接入了
                  PixMax 生视频。
                </p>
              ) : null}
              {forms.provider.providerCode === 'opensource-video' ? (
                <p className="rounded bg-teal-50 px-3 py-2 text-xs leading-5 text-teal-700">
                  自建 MiniMax-H3 视频服务（opensource-video 项目部署在 GPU
                  服务器上的接口）：类别选「生视频模型」；服务地址必填，填 GPU
                  平台给 6006 端口的映射地址（换实例后地址会变，记得回来改）；API
                  Key 填服务器 .env 里的 VIDEO_API_KEY（本机 api.env
                  里也有）。模型填 minimax-h3-turbo（默认），到「工作流节点模型」里还可改选
                  minimax-h3-fast / minimax-h3-quality。可用于抖音「分镜视频」「整片视频」与探店「探店画面视频」「探店人物对口型」节点（探店走参考生视频：场景图、人物照与参考音色，不支持实拍视频素材），单段
                  1～15 秒，清晰度 544P / 672P。
                </p>
              ) : null}
              {forms.provider.providerCode === 'dashscope' ? (
                <p className="rounded bg-emerald-50 px-3 py-2 text-xs leading-5 text-emerald-700">
                  抖音探店模式的音色克隆与画外音配音用它（CosyVoice）。类别选「音色模型」，到「工作流节点模型 · 抖音视频制作 · 音色克隆与配音」选这条。
                  API Key 填百炼控制台的 sk- 开头原始串，不要带 Bearer；服务地址留空默认
                  https://dashscope.aliyuncs.com/compatible-mode/v1（北京地域，「测试」按它的 /models 探活，配音接口只取域名），业务空间专属域名直接填对应地址。
                  模型填 cosyvoice-v3.5-plus：录音克隆出的音色只能用克隆时的模型配音；系统音色固定用 cosyvoice-v3-flash，不用另建。
                  录音克隆需要先配好视频库的 OSS（录音要临时传到公网给百炼取，克隆完即删）。
                </p>
              ) : null}
              {forms.provider.providerCode === 'digital-human' ? (
                <p className="rounded bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700">
                  通用数字人服务已下线，工作流节点里不会再出现这条记录。探店模式改为：「音色克隆与配音」选阿里云百炼，「探店画面视频」选数眼智能（Seedance / MiniMax-H3 型号）。这条旧记录可以删除。
                </p>
              ) : null}
              {forms.provider.providerCode === 'pixmax' &&
              !['image', 'video'].includes(forms.provider.modelCategory) ? (
                <p className="rounded bg-red-50 px-3 py-2 text-xs leading-5 text-red-600">
                  PixMax 请选择「生视频模型」或「生图模型」类别；选文本 /
                  向量类别时，工作流节点里不会出现这条提供商。
                </p>
              ) : null}
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入提供商名称"
                value={forms.provider.name}
                onChange={(e) => updateForm('provider', 'name', e.target.value)}
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入服务地址（可选）"
                value={forms.provider.baseUrl}
                onChange={(e) =>
                  updateForm('provider', 'baseUrl', e.target.value)
                }
              />
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.provider.modelCategory}
                onChange={(e) =>
                  updateForm('provider', 'modelCategory', e.target.value)
                }
              >
                <option value="llm">类别: 非EM模型（LLM/关键词/任务）</option>
                <option value="em">类别: EM模型（向量计算）</option>
                <option value="image">类别: 生图模型（Image）</option>
                <option value="video">类别: 生视频模型（Video）</option>
                <option value="audio">类别: 音色模型（克隆 / 设计，Audio）</option>
              </select>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder={
                  forms.provider.modelCategory === 'em'
                    ? '请输入EM模型（向量模型）'
                    : forms.provider.modelCategory === 'image'
                      ? '请输入生图模型（Image模型）'
                      : forms.provider.modelCategory === 'video'
                        ? '请输入默认生视频模型（如 SEEDANCE_2_0 或 doubao-seedance-2-5-oinone）'
                        : forms.provider.modelCategory === 'audio'
                          ? '请输入默认音色模型（克隆 / 设计节点可分别指定模型）'
                          : '请输入非EM模型（LLM模型）'
                }
                value={forms.provider.model}
                onChange={(e) =>
                  updateForm('provider', 'model', e.target.value)
                }
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入API Key（可修改）"
                value={forms.provider.apiKey}
                onChange={(e) =>
                  updateForm('provider', 'apiKey', e.target.value)
                }
              />
              <input
                type="number"
                min="1"
                step="1"
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="1 Credit 对应 Token 数"
                value={forms.provider.tokensPerCredit}
                onChange={(e) =>
                  updateForm('provider', 'tokensPerCredit', e.target.value)
                }
              />
              <input
                type="number"
                min="0"
                step="1"
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="每次固定 Token（非流式/生图有限额度必填）"
                value={forms.provider.fixedTokensPerCall}
                onChange={(e) =>
                  updateForm('provider', 'fixedTokensPerCall', e.target.value)
                }
              />
              {forms.provider.modelCategory === 'image' ? (
                <label className="block text-xs text-slate-500">
                  生图质量（目前只对 OpenAI gpt-image 生效，越高单张越贵）
                  <select
                    className="mt-1 w-full border rounded px-3 py-2 text-sm text-slate-900"
                    value={forms.provider.imageQuality || 'medium'}
                    onChange={(e) =>
                      updateForm('provider', 'imageQuality', e.target.value)
                    }
                  >
                    <option value="low">低（最便宜）</option>
                    <option value="medium">中（默认）</option>
                    <option value="high">高（最贵）</option>
                    <option value="auto">自动（不传参数，同改前，常按高质量）</option>
                  </select>
                </label>
              ) : null}
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.provider.enabled ? '1' : '0'}
                onChange={(e) =>
                  updateForm('provider', 'enabled', e.target.value === '1')
                }
              >
                <option value="1">启用</option>
                <option value="0">禁用</option>
              </select>
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.provider.isDefault ? '1' : '0'}
                onChange={(e) =>
                  updateForm('provider', 'isDefault', e.target.value === '1')
                }
              >
                <option value="0">非默认（当前类别）</option>
                <option value="1">设为默认（当前类别）</option>
              </select>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitProvider().catch((err) => setError(err.message))
                  }
                  className="px-3 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingProviderId ? '保存提供商' : '创建提供商'}
                </button>
                {editingProviderId ? (
                  <button
                    onClick={() => setEditingProviderId('')}
                    className="px-3 py-2 bg-white border text-sm rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <h2 className="font-semibold text-slate-900 mb-2">提供商列表</h2>
              <div className="grid grid-cols-1 gap-2 mb-3">
                <input
                  className="border rounded px-3 py-2 text-sm"
                  placeholder="按编码或名称搜索"
                  value={filters.providers.keyword}
                  onChange={(e) =>
                    updateFilter('providers', 'keyword', e.target.value)
                  }
                />
              </div>
              <div className="space-y-2 text-sm">
                {pagedProviders.rows.map((item) => (
                  <div
                    key={item._id}
                    className="border rounded-lg p-3 flex justify-between"
                  >
                    <div>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-slate-500">{item.providerCode}</div>
                      <div className="text-xs text-slate-500">
                        类别：
                        {item.modelCategory === 'em'
                          ? 'EM模型'
                          : item.modelCategory === 'image'
                            ? '生图模型'
                            : item.modelCategory === 'video'
                              ? '生视频模型'
                              : item.modelCategory === 'audio'
                                ? '音色模型'
                                : '非EM模型'}
                      </div>
                      <div className="text-xs text-slate-500">
                        模型：{item.model || '-'}
                      </div>
                      <div className="text-xs text-slate-500">
                        兑换：1 Credit = {item.tokensPerCredit || '未配置'}{' '}
                        Token
                      </div>
                      <div className="text-xs text-slate-500">
                        计费：
                        {item.fixedTokensPerCall
                          ? `每次固定 ${item.fixedTokensPerCall} Token`
                          : '按真实 Token'}
                      </div>
                      {item.modelCategory === 'image' ? (
                        <div className="text-xs text-slate-500">
                          生图质量：
                          {{
                            low: '低',
                            medium: '中',
                            high: '高',
                            auto: '自动',
                          }[item.imageQuality] || '中（默认）'}
                        </div>
                      ) : null}
                      <div className="text-xs text-slate-500">
                        {item.isDefault
                          ? `${item.modelCategory === 'em' ? 'EM' : item.modelCategory === 'image' ? '生图' : item.modelCategory === 'video' ? '生视频' : item.modelCategory === 'audio' ? '音色' : '非EM'}默认`
                          : '候选提供商'}
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => {
                          setEditingProviderId(item._id);
                          setForms((prev) => ({
                            ...prev,
                            provider: {
                              ...prev.provider,
                              providerCode: item.providerCode || '',
                              name: item.name || '',
                              baseUrl: item.baseUrl || '',
                              modelCategory: item.modelCategory || 'llm',
                              model: item.model || '',
                              apiKey: item.apiKey || '',
                              enabled: Boolean(item.enabled),
                              isDefault: Boolean(item.isDefault),
                              tokensPerCredit: item.tokensPerCredit || '',
                              fixedTokensPerCall: item.fixedTokensPerCall || '',
                              imageQuality: item.imageQuality || 'medium',
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onTestProvider(item._id).catch((err) =>
                            setError(err.message),
                          )
                        }
                        disabled={testingProviderId === item._id}
                        className="text-xs px-2 py-1 h-fit rounded border border-emerald-300 text-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {testingProviderId === item._id
                          ? '测试中…'
                          : '测试连接'}
                      </button>
                      <button
                        onClick={() =>
                          onDeleteProvider(item._id).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-rose-300 text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedProviders,
                () => gotoPage('providers', pages.providers - 1),
                () => gotoPage('providers', pages.providers + 1),
              )}
            </div>
          </div>
        ) : null}

        {activeTab === 'ai_services' ? (
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <div className="mb-4">
              <h2 className="font-semibold text-slate-900">服务管理</h2>
              <p className="mt-1 text-sm text-slate-500">
                服务编码和名称固定在代码中，后台仅可修改每次调用消耗的 Credit
                点数。
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-slate-500">
                    <th className="px-3 py-2 font-medium">英文编码</th>
                    <th className="px-3 py-2 font-medium">服务名</th>
                    <th className="px-3 py-2 font-medium">消耗 Credit</th>
                    <th className="px-3 py-2 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {aiServices.map((service) => (
                    <tr
                      key={service.code}
                      className="border-b border-slate-100"
                    >
                      <td className="px-3 py-3 font-mono text-xs text-slate-700">
                        {service.code}
                      </td>
                      <td className="px-3 py-3 text-slate-900">
                        {service.name}
                      </td>
                      <td className="px-3 py-3">
                        <input
                          type="number"
                          min="0"
                          max="1000000"
                          step="0.000001"
                          className="w-40 border rounded px-3 py-2 text-sm"
                          value={service.creditCost}
                          onChange={(event) =>
                            setAiServices((prev) =>
                              prev.map((item) =>
                                item.code === service.code
                                  ? { ...item, creditCost: event.target.value }
                                  : item,
                              ),
                            )
                          }
                        />
                      </td>
                      <td className="px-3 py-3">
                        <button
                          onClick={() =>
                            onSaveAiServiceCredit(service).catch((err) =>
                              setError(err.message),
                            )
                          }
                          disabled={savingServiceCode === service.code}
                          className="px-3 py-2 bg-slate-900 text-white text-xs rounded disabled:opacity-60"
                        >
                          {savingServiceCode === service.code
                            ? '保存中…'
                            : '保存点数'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {activeTab === 'tenants' ? (
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingTenantId ? '编辑租户' : '新增租户'}
              </h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入租户名称"
                value={forms.tenant.name}
                onChange={(e) => updateForm('tenant', 'name', e.target.value)}
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入租户描述（可选）"
                value={forms.tenant.description}
                onChange={(e) =>
                  updateForm('tenant', 'description', e.target.value)
                }
              />
              <label className="block text-xs text-slate-600">
                文章生成并发上限
                <input
                  type="number"
                  min="1"
                  max="50"
                  className="mt-1 w-full border rounded px-3 py-2 text-sm"
                  value={forms.tenant.xhsArticleConcurrencyLimit}
                  onChange={(e) =>
                    updateForm(
                      'tenant',
                      'xhsArticleConcurrencyLimit',
                      e.target.value,
                    )
                  }
                />
              </label>
              <label className="block text-xs text-slate-600">
                抖音生成并发上限（候选脚本与分镜）
                <input
                  type="number"
                  min="1"
                  max="50"
                  className="mt-1 w-full border rounded px-3 py-2 text-sm"
                  value={forms.tenant.douyinGenerationConcurrencyLimit}
                  onChange={(e) =>
                    updateForm(
                      'tenant',
                      'douyinGenerationConcurrencyLimit',
                      e.target.value,
                    )
                  }
                />
              </label>
              {!editingTenantId ? (
                <label className="block text-xs text-slate-600">
                  初始 Credit（创建后请通过充值或调账变更）
                  <input
                    type="number"
                    min="0"
                    step="0.000001"
                    className="mt-1 w-full border rounded px-3 py-2 text-sm"
                    value={forms.tenant.initialCredit}
                    onChange={(e) =>
                      updateForm('tenant', 'initialCredit', e.target.value)
                    }
                  />
                </label>
              ) : (
                <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Credit 余额不允许直接覆盖，请在租户列表中点击“充值/流水”。
                </div>
              )}
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.tenant.superClawId}
                onChange={(e) =>
                  updateForm('tenant', 'superClawId', e.target.value)
                }
              >
                <option value="">不分配 SuperClaw</option>
                {superClaws.map((item) => (
                  <option key={item._id} value={item._id}>
                    {item.name}（剩余工作区槽位 {item.remainingCapacity}/
                    {item.capacity}）
                  </option>
                ))}
              </select>
              <div className="text-xs text-slate-500">
                SuperClaw 容量按工作区槽位计数；每个工作区占用 1 个槽位。
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitTenant().catch((err) => setError(err.message))
                  }
                  className="px-3 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingTenantId ? '保存租户' : '创建租户'}
                </button>
                {editingTenantId ? (
                  <button
                    onClick={() => {
                      setEditingTenantId('');
                      setForms((prev) => ({
                        ...prev,
                        tenant: {
                          name: '',
                          description: '',
                          superClawId: '',
                          xhsArticleConcurrencyLimit: 2,
                          douyinGenerationConcurrencyLimit: 3,
                          initialCredit: 0,
                        },
                      }));
                    }}
                    className="px-3 py-2 bg-white border text-sm rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <h2 className="font-semibold text-slate-900 mb-2">租户列表</h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm mb-3"
                placeholder="按租户名称搜索"
                value={filters.tenants.keyword}
                onChange={(e) =>
                  updateFilter('tenants', 'keyword', e.target.value)
                }
              />
              <div className="space-y-2 text-sm">
                {pagedTenants.rows.map((item) => (
                  <div
                    key={item._id}
                    className="border rounded-lg p-3 flex justify-between"
                  >
                    <div>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-xs text-slate-500">{item._id}</div>
                      <div className="text-xs text-slate-500">
                        SuperClaw：
                        {superClaws.find(
                          (node) => node._id === item.superClawId,
                        )?.name || '未分配'}
                      </div>
                      <div className="text-xs text-slate-500">
                        文章并发：{item.xhsArticleConcurrencyLimit || 2}
                        {' · '}抖音并发：
                        {item.douyinGenerationConcurrencyLimit || 3}
                      </div>
                      <div className="text-xs text-slate-500">
                        Credit：
                        {item.credit === -1 ? '∞' : (item.credit ?? -1)}
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() =>
                          onOpenCreditAccount(item).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-emerald-300 text-emerald-700"
                      >
                        充值/流水
                      </button>
                      <button
                        onClick={() => {
                          setEditingTenantId(item._id);
                          setForms((prev) => ({
                            ...prev,
                            tenant: {
                              ...prev.tenant,
                              name: item.name || '',
                              description: item.description || '',
                              superClawId: item.superClawId || '',
                              xhsArticleConcurrencyLimit:
                                item.xhsArticleConcurrencyLimit || 2,
                              douyinGenerationConcurrencyLimit:
                                item.douyinGenerationConcurrencyLimit || 3,
                              initialCredit: 0,
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onDeleteTenant(item._id).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-rose-300 text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedTenants,
                () => gotoPage('tenants', pages.tenants - 1),
                () => gotoPage('tenants', pages.tenants + 1),
              )}
            </div>
          </div>
        ) : null}

        {creditAccountDialog.open ? (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
            <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl bg-white shadow-xl">
              <div className="sticky top-0 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-4">
                <div>
                  <h2 className="font-semibold text-slate-900">
                    {creditAccountDialog.tenant?.name || '租户'} · Credit 账户
                  </h2>
                  <div className="mt-1 text-sm text-slate-500">
                    当前余额：
                    <span className="font-semibold text-slate-900">
                      {creditAccountDialog.tenant?.credit === -1
                        ? '∞'
                        : (creditAccountDialog.tenant?.credit ?? '-')}
                    </span>
                  </div>
                </div>
                <button
                  onClick={() =>
                    setCreditAccountDialog((prev) => ({
                      ...prev,
                      open: false,
                    }))
                  }
                  className="rounded border border-slate-300 px-3 py-1.5 text-sm text-slate-600"
                >
                  关闭
                </button>
              </div>

              <div className="grid gap-4 p-5 lg:grid-cols-[280px_1fr]">
                <div className="h-fit space-y-3 rounded-lg border border-slate-200 p-4">
                  <div className="flex rounded-lg bg-slate-100 p-1 text-sm">
                    {[
                      { id: 'recharge', label: '充值' },
                      { id: 'adjust', label: '人工调账' },
                    ].map((mode) => (
                      <button
                        key={mode.id}
                        onClick={() =>
                          setCreditAccountDialog((prev) => ({
                            ...prev,
                            mode: mode.id,
                            amount: '',
                          }))
                        }
                        className={`flex-1 rounded px-2 py-1.5 ${
                          creditAccountDialog.mode === mode.id
                            ? 'bg-white font-medium text-slate-900 shadow-sm'
                            : 'text-slate-500'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                  {creditAccountDialog.tenant?.credit === -1 ? (
                    // 服务端对无限额度租户入账时直接把余额置为本次数量，之后按余额计费，这里提前说清楚
                    <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700">
                      当前是无限额度（∞）。入账后会切换为按余额计费，余额等于本次填写的数量；无限额度下不能扣减。
                    </div>
                  ) : null}
                  {creditAccountDialog.tenant?.creditMode === 'allocated' ? (
                    // 分配模式下租户余额只是待分配额度，成员要靠「成员 Credit」Tab 分到额度才能用
                    <div className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-700">
                      该租户是分配模式：这里入账的是待分配额度，成员不能直接用，需要在「成员 Credit」里分给成员，或用于新成员赠送。
                    </div>
                  ) : null}
                  <label className="block text-xs text-slate-600">
                    {creditAccountDialog.mode === 'recharge'
                      ? '充值 Credit'
                      : '变动 Credit（负数为扣减）'}
                    <input
                      type="number"
                      min={
                        creditAccountDialog.mode === 'recharge'
                          ? '0.000001'
                          : undefined
                      }
                      step="0.000001"
                      value={creditAccountDialog.amount}
                      onChange={(event) =>
                        setCreditAccountDialog((prev) => ({
                          ...prev,
                          amount: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded border px-3 py-2 text-sm"
                    />
                  </label>
                  <label className="block text-xs text-slate-600">
                    原因（必填）
                    <textarea
                      value={creditAccountDialog.reason}
                      onChange={(event) =>
                        setCreditAccountDialog((prev) => ({
                          ...prev,
                          reason: event.target.value,
                        }))
                      }
                      rows={3}
                      className="mt-1 w-full rounded border px-3 py-2 text-sm"
                      placeholder="例如：线下付款充值"
                    />
                  </label>
                  <label className="block text-xs text-slate-600">
                    外部单号（可选）
                    <input
                      value={creditAccountDialog.referenceId}
                      onChange={(event) =>
                        setCreditAccountDialog((prev) => ({
                          ...prev,
                          referenceId: event.target.value,
                        }))
                      }
                      className="mt-1 w-full rounded border px-3 py-2 text-sm"
                      placeholder="支付单号或内部审批号"
                    />
                  </label>
                  <button
                    onClick={() =>
                      onSubmitCreditChange().catch((err) =>
                        setError(err.message),
                      )
                    }
                    disabled={creditAccountDialog.submitting}
                    className="w-full rounded bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-60"
                  >
                    {creditAccountDialog.submitting
                      ? '入账中…'
                      : creditAccountDialog.mode === 'recharge'
                        ? '确认充值'
                        : '确认调账'}
                  </button>
                </div>

                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <div className="border-b border-slate-200 px-4 py-3 font-medium text-slate-900">
                    Credit 流水
                  </div>
                  {creditAccountDialog.loading ? (
                    <div className="p-6 text-center text-sm text-slate-500">
                      加载中…
                    </div>
                  ) : creditAccountDialog.transactions.length === 0 ? (
                    <div className="p-6 text-center text-sm text-slate-500">
                      暂无流水
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {creditAccountDialog.transactions.map((transaction) => (
                        <div key={transaction.transactionId} className="p-4">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="text-sm font-medium text-slate-900">
                                {CREDIT_TRANSACTION_LABELS[transaction.type] ||
                                  transaction.type}
                              </div>
                              <div className="mt-1 text-xs text-slate-500">
                                {transaction.reason}
                              </div>
                            </div>
                            <div
                              className={`font-mono text-sm font-semibold ${
                                transaction.amount >= 0
                                  ? 'text-emerald-600'
                                  : 'text-rose-600'
                              }`}
                            >
                              {transaction.amount >= 0 ? '+' : ''}
                              {transaction.amount}
                            </div>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                            <span>
                              余额：{transaction.balanceBefore} →{' '}
                              {transaction.balanceAfter}
                            </span>
                            <span>
                              {new Date(transaction.createdAt).toLocaleString()}
                            </span>
                            <span>
                              操作人：
                              {transaction.operatorName ||
                                (transaction.operatorType === 'system'
                                  ? '系统'
                                  : '-')}
                            </span>
                            {transaction.referenceId ? (
                              <span>单号：{transaction.referenceId}</span>
                            ) : null}
                            {transaction.serviceName ? (
                              <span>服务：{transaction.serviceName}</span>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {activeTab === 'keys' ? (
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingKeyId ? '编辑Key' : '创建Key'}
              </h2>
              {!editingKeyId ? (
                <>
                  <select
                    className="w-full border rounded px-3 py-2 text-sm"
                    value={forms.key.tenantId}
                    onChange={(e) =>
                      updateForm('key', 'tenantId', e.target.value)
                    }
                  >
                    <option value="">请选择租户</option>
                    {tenants.map((tenant) => (
                      <option key={tenant._id} value={tenant._id}>
                        {tenant.name}
                      </option>
                    ))}
                  </select>
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入Key名称"
                    value={forms.key.name}
                    onChange={(e) => updateForm('key', 'name', e.target.value)}
                  />
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入有效天数（如365）"
                    value={forms.key.expireDays}
                    onChange={(e) =>
                      updateForm('key', 'expireDays', e.target.value)
                    }
                  />
                </>
              ) : (
                <>
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入Key名称"
                    value={forms.key.name}
                    onChange={(e) => updateForm('key', 'name', e.target.value)}
                  />
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入过期时间（ISO格式，可空）"
                    value={forms.key.expiresAt}
                    onChange={(e) =>
                      updateForm('key', 'expiresAt', e.target.value)
                    }
                  />
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="请输入撤销时间（ISO格式，可空）"
                    value={forms.key.revokedAt}
                    onChange={(e) =>
                      updateForm('key', 'revokedAt', e.target.value)
                    }
                  />
                </>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitKey().catch((err) => setError(err.message))
                  }
                  className="px-3 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingKeyId ? '保存Key' : '创建Key'}
                </button>
                {editingKeyId ? (
                  <button
                    onClick={() => setEditingKeyId('')}
                    className="px-3 py-2 bg-white border text-sm rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <h2 className="font-semibold text-slate-900 mb-2">Key列表</h2>
              <div className="grid grid-cols-2 gap-2 mb-3">
                <input
                  className="border rounded px-3 py-2 text-sm"
                  placeholder="按名称或预览值搜索"
                  value={filters.keys.keyword}
                  onChange={(e) =>
                    updateFilter('keys', 'keyword', e.target.value)
                  }
                />
                <select
                  className="border rounded px-3 py-2 text-sm"
                  value={filters.keys.tenantId}
                  onChange={(e) =>
                    updateFilter('keys', 'tenantId', e.target.value)
                  }
                >
                  <option value="">全部租户</option>
                  {tenants.map((tenant) => (
                    <option key={tenant._id} value={tenant._id}>
                      {tenant.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2 text-sm">
                {pagedKeys.rows.map((item) => (
                  <div
                    key={item._id}
                    className="border rounded-lg p-3 flex justify-between"
                  >
                    <div>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-xs text-slate-500">
                        {item.tokenPreview}
                      </div>
                      <div className="text-xs text-slate-500">
                        {item.tenantId}
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => {
                          setEditingKeyId(item._id);
                          setForms((prev) => ({
                            ...prev,
                            key: {
                              ...prev.key,
                              name: item.name || '',
                              expiresAt: toDateInput(item.expiresAt),
                              revokedAt: toDateInput(item.revokedAt),
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onRevokeKey(item._id).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-amber-300 text-amber-700"
                      >
                        撤销
                      </button>
                      <button
                        onClick={() =>
                          onDeleteKey(item._id).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-rose-300 text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedKeys,
                () => gotoPage('keys', pages.keys - 1),
                () => gotoPage('keys', pages.keys + 1),
              )}
            </div>
          </div>
        ) : null}

        {activeTab === 'sources' ? (
          <div className="grid lg:grid-cols-2 gap-4 pb-8">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingSourceCode ? '编辑数据源' : '新增数据源'}
              </h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入数据源编码（唯一）"
                value={forms.source.code}
                disabled={Boolean(editingSourceCode)}
                onChange={(e) => updateForm('source', 'code', e.target.value)}
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入数据源名称"
                value={forms.source.name}
                onChange={(e) => updateForm('source', 'name', e.target.value)}
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入数据源描述"
                value={forms.source.description}
                onChange={(e) =>
                  updateForm('source', 'description', e.target.value)
                }
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="请输入模块引用路径（如sources/mongo）"
                value={forms.source.moduleRef}
                onChange={(e) =>
                  updateForm('source', 'moduleRef', e.target.value)
                }
              />
              <select
                className="w-full border rounded px-3 py-2 text-sm"
                value={forms.source.status}
                onChange={(e) => updateForm('source', 'status', e.target.value)}
              >
                <option value="active">active</option>
                <option value="inactive">inactive</option>
              </select>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitSource().catch((err) => setError(err.message))
                  }
                  className="px-3 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingSourceCode ? '保存数据源' : '创建数据源'}
                </button>
                {editingSourceCode ? (
                  <button
                    onClick={() => setEditingSourceCode('')}
                    className="px-3 py-2 bg-white border text-sm rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <h2 className="font-semibold text-slate-900 mb-2">数据源列表</h2>
              <div className="grid grid-cols-2 gap-2 mb-3">
                <input
                  className="border rounded px-3 py-2 text-sm"
                  placeholder="按编码、名称或路径搜索"
                  value={filters.sources.keyword}
                  onChange={(e) =>
                    updateFilter('sources', 'keyword', e.target.value)
                  }
                />
                <select
                  className="border rounded px-3 py-2 text-sm"
                  value={filters.sources.status}
                  onChange={(e) =>
                    updateFilter('sources', 'status', e.target.value)
                  }
                >
                  <option value="">全部状态</option>
                  <option value="active">active</option>
                  <option value="inactive">inactive</option>
                </select>
              </div>
              <div className="space-y-2 text-sm">
                {pagedSources.rows.map((item) => (
                  <div
                    key={item.code}
                    className="border rounded-lg p-3 flex justify-between"
                  >
                    <div>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-xs text-slate-500">{item.code}</div>
                      <div className="text-xs text-slate-500">
                        {item.moduleRef}
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => {
                          setEditingSourceCode(item.code);
                          setForms((prev) => ({
                            ...prev,
                            source: {
                              ...prev.source,
                              code: item.code || '',
                              name: item.name || '',
                              description: item.description || '',
                              moduleRef: item.moduleRef || '',
                              status: item.status || 'active',
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onToggleSourceStatus(item.code, item.status).catch(
                            (err) => setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        切换状态
                      </button>
                      <button
                        onClick={() =>
                          onDeleteSource(item.code).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-rose-300 text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedSources,
                () => gotoPage('sources', pages.sources - 1),
                () => gotoPage('sources', pages.sources + 1),
              )}
            </div>
          </div>
        ) : null}

        {/* Claw管理 | @keyword-en claw config management */}
        {activeTab === 'claw_configs' ? (
          <div className="grid lg:grid-cols-2 gap-4 pb-8">
            {/* Claw 配置表单区域 | @keyword-en claw config form area */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingClawConfigId ? '编辑 Claw 配置' : '新增 Claw 配置'}
              </h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="名称（必填）"
                value={forms.clawConfig.name}
                onChange={(e) =>
                  updateForm('clawConfig', 'name', e.target.value)
                }
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="描述（选填）"
                value={forms.clawConfig.description}
                onChange={(e) =>
                  updateForm('clawConfig', 'description', e.target.value)
                }
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm font-mono"
                placeholder="Service URL（如 http://127.0.0.1:18789）"
                value={forms.clawConfig.serviceUrl}
                onChange={(e) =>
                  updateForm('clawConfig', 'serviceUrl', e.target.value)
                }
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm font-mono"
                placeholder="Token（Bearer 令牌，必填）"
                type="password"
                value={forms.clawConfig.token}
                onChange={(e) =>
                  updateForm('clawConfig', 'token', e.target.value)
                }
              />
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitClawConfig().catch((err) => setError(err.message))
                  }
                  className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingClawConfigId ? '更新' : '创建'}
                </button>
                {editingClawConfigId ? (
                  <button
                    onClick={() => {
                      setEditingClawConfigId('');
                      setForms((prev) => ({
                        ...prev,
                        clawConfig: {
                          name: '',
                          description: '',
                          token: '',
                          serviceUrl: '',
                        },
                      }));
                    }}
                    className="px-3 py-2 text-sm border rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            {/* Claw 配置列表区域 | @keyword-en claw config list area */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-slate-900">Claw 配置列表</h2>
                <span className="text-xs text-slate-400">
                  {filteredClawConfigs.length} 条
                </span>
              </div>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="搜索..."
                value={filters.clawConfigs.keyword}
                onChange={(e) =>
                  updateFilter('clawConfigs', 'keyword', e.target.value)
                }
              />
              {pagedClawConfigs.rows.map((item) => (
                <div
                  key={item._id}
                  className={`p-3 border rounded-lg text-sm space-y-1 cursor-pointer ${
                    editingClawConfigId === item._id
                      ? 'border-slate-900 bg-slate-50'
                      : 'border-slate-200'
                  }`}
                  onClick={() => {
                    setEditingClawConfigId(toText(item._id));
                    setForms((prev) => ({
                      ...prev,
                      clawConfig: {
                        name: item.name || '',
                        description: item.description || '',
                        token: item.token || '',
                        serviceUrl: item.serviceUrl || '',
                      },
                    }));
                  }}
                >
                  <div className="font-medium text-slate-900">{item.name}</div>
                  {item.description ? (
                    <div className="text-slate-500 text-xs">
                      {item.description}
                    </div>
                  ) : null}
                  <div className="text-slate-400 text-xs font-mono truncate">
                    {item.serviceUrl}
                  </div>
                  {/* 连通状态 | @keyword-en connect status badge */}
                  {item.connectStatus ? (
                    <div
                      className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded border ${
                        item.connectStatus === 'full'
                          ? 'text-emerald-600 border-emerald-200 bg-emerald-50'
                          : item.connectStatus === 'api_only'
                            ? 'text-amber-600 border-amber-200 bg-amber-50'
                            : 'text-rose-500 border-rose-200 bg-rose-50'
                      }`}
                    >
                      {item.connectStatus === 'full' && '完全通畅'}
                      {item.connectStatus === 'api_only' &&
                        '接口通畅, skill未接'}
                      {item.connectStatus === 'error' && '连接失败'}
                    </div>
                  ) : null}
                  {/* 操作按钮区域 | @keyword-en action buttons */}
                  <div className="flex gap-2">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onPingClawConfig(toText(item._id)).catch((err) =>
                          setError(err.message),
                        );
                      }}
                      disabled={pingLoadingId === toText(item._id)}
                      className="text-xs text-blue-600 px-2 py-1 border border-blue-200 rounded disabled:opacity-50"
                    >
                      {pingLoadingId === toText(item._id)
                        ? '测试中...'
                        : '测试连接'}
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!window.confirm('确认删除该 Claw 配置？')) return;
                        onDeleteClawConfig(toText(item._id)).catch((err) =>
                          setError(err.message),
                        );
                      }}
                      className="text-xs text-rose-500 px-2 py-1 border border-rose-200 rounded"
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
              {renderPager(
                pagedClawConfigs,
                () => gotoPage('clawConfigs', pages.clawConfigs - 1),
                () => gotoPage('clawConfigs', pages.clawConfigs + 1),
              )}
            </div>
          </div>
        ) : null}

        {/* SuperClaw 平台节点管理 | @keyword-en super-claw platform node management */}
        {activeTab === 'super_claws' ? (
          <div className="grid lg:grid-cols-2 gap-4 pb-8">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <h2 className="font-semibold text-slate-900">
                {editingSuperClawId ? '编辑 SuperClaw' : '新增 SuperClaw'}
              </h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="节点名称"
                value={forms.superClaw.name}
                onChange={(e) =>
                  updateForm('superClaw', 'name', e.target.value)
                }
              />
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="节点描述（可选）"
                value={forms.superClaw.description}
                onChange={(e) =>
                  updateForm('superClaw', 'description', e.target.value)
                }
              />
              <div>
                <label className="block text-xs text-slate-500 mb-1">
                  可承载工作区总数
                </label>
                <input
                  className="w-full border rounded px-3 py-2 text-sm"
                  type="number"
                  min="1"
                  step="1"
                  value={forms.superClaw.capacity}
                  onChange={(e) =>
                    updateForm('superClaw', 'capacity', e.target.value)
                  }
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitSuperClaw().catch((err) => setError(err.message))
                  }
                  className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingSuperClawId ? '保存节点' : '创建并生成 Token'}
                </button>
                {editingSuperClawId ? (
                  <button
                    onClick={() => {
                      setEditingSuperClawId('');
                      setSuperClawSecret('');
                      setForms((prev) => ({
                        ...prev,
                        superClaw: { name: '', description: '', capacity: 1 },
                      }));
                    }}
                    className="px-3 py-2 text-sm border rounded"
                  >
                    新建
                  </button>
                ) : null}
              </div>

              {superClawSecret ? (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2">
                  <div className="text-sm font-medium text-amber-800">
                    Token 仅显示这一次，请立即保存
                  </div>
                  <div className="font-mono text-xs break-all text-slate-700">
                    {superClawSecret}
                  </div>
                  <button
                    onClick={() =>
                      onCopySuperClawToken().catch((err) =>
                        setError(err.message),
                      )
                    }
                    className="px-2 py-1 text-xs rounded border border-amber-400 text-amber-800"
                  >
                    复制 Token
                  </button>
                </div>
              ) : null}

              <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600 space-y-1">
                <div>gRPC 服务：superclaw.v1.SuperClawGateway</div>
                <div>方法：Register / Heartbeat</div>
                <div>metadata：authorization: Bearer &lt;token&gt;</div>
                <div>默认监听：0.0.0.0:50051</div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-slate-900">SuperClaw 节点</h2>
                <span className="text-xs text-slate-400">
                  {filteredSuperClaws.length} 个
                </span>
              </div>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="按名称、描述或实例 ID 搜索"
                value={filters.superClaws.keyword}
                onChange={(e) =>
                  updateFilter('superClaws', 'keyword', e.target.value)
                }
              />
              <div className="space-y-2">
                {pagedSuperClaws.rows.map((item) => (
                  <div
                    key={item._id}
                    className={`border rounded-lg p-3 text-sm space-y-2 ${
                      editingSuperClawId === item._id
                        ? 'border-slate-900 bg-slate-50'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900">
                          {item.name}
                        </div>
                        <div className="text-xs text-slate-500">
                          {item.description || item.instanceId || '尚未注册'}
                        </div>
                      </div>
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full ${
                          item.status === 'online'
                            ? 'bg-emerald-100 text-emerald-700'
                            : item.status === 'offline'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        {item.status === 'online'
                          ? '在线'
                          : item.status === 'offline'
                            ? '离线'
                            : '待注册'}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600">
                      工作区槽位 {item.allocatedCapacity}/{item.capacity} · 剩余{' '}
                      {item.remainingCapacity}
                    </div>
                    <div className="text-xs text-slate-400 font-mono">
                      Token：{item.tokenPrefix}…
                    </div>
                    {item.lastHeartbeatAt ? (
                      <div className="text-xs text-slate-400">
                        最后心跳：
                        {new Date(item.lastHeartbeatAt).toLocaleString()}
                      </div>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => {
                          setEditingSuperClawId(toText(item._id));
                          setSuperClawSecret('');
                          setForms((prev) => ({
                            ...prev,
                            superClaw: {
                              name: item.name || '',
                              description: item.description || '',
                              capacity: item.capacity || 1,
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 rounded border border-slate-300"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onRotateSuperClawToken(toText(item._id)).catch(
                            (err) => setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 rounded border border-amber-300 text-amber-700"
                      >
                        轮换 Token
                      </button>
                      <button
                        onClick={() => {
                          if (!window.confirm('确认删除该 SuperClaw？')) return;
                          onDeleteSuperClaw(toText(item._id)).catch((err) =>
                            setError(err.message),
                          );
                        }}
                        className="text-xs px-2 py-1 rounded border border-rose-300 text-rose-600"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedSuperClaws,
                () => gotoPage('superClaws', pages.superClaws - 1),
                () => gotoPage('superClaws', pages.superClaws + 1),
              )}
            </div>
          </div>
        ) : null}

        {/* Agent管理 | @keyword-en agent config management */}
        {activeTab === 'agent_configs' ? (
          <div className="grid lg:grid-cols-2 gap-4 pb-8">
            {/* Agent 配置表单区域 | @keyword-en agent config form area */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingAgentConfigId ? '编辑 Agent 配置' : '新增 Agent 配置'}
              </h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="Agent 名称（必填）"
                value={forms.agentConfig.name}
                onChange={(e) =>
                  updateForm('agentConfig', 'name', e.target.value)
                }
              />
              {/* Agent 所属模块选择 | @keyword-en agent module select */}
              <div>
                <label className="block text-xs text-slate-500 mb-1">
                  所属模块（来自 auto-task-robot）
                </label>
                <select
                  className="w-full border rounded px-3 py-2 text-sm"
                  value={forms.agentConfig.module}
                  onChange={(e) =>
                    updateForm('agentConfig', 'module', e.target.value)
                  }
                >
                  <option value="xhs_publisher">
                    小红书发布机（xhs_publisher）
                  </option>
                  <option value="claw">OpenClaw 智能体（claw）</option>
                </select>
              </div>
              {/* Claw 配置选择（仅当 module=claw 时显示）| @keyword-en claw config selector when module is claw */}
              {forms.agentConfig.module === 'claw' ? (
                <>
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">
                      选择 Claw 配置
                    </label>
                    <select
                      className="w-full border rounded px-3 py-2 text-sm"
                      value={forms.agentConfig.clawConfigId}
                      onChange={(e) =>
                        updateForm(
                          'agentConfig',
                          'clawConfigId',
                          e.target.value,
                        )
                      }
                    >
                      <option value="">-- 请选择 --</option>
                      {clawConfigs.map((cc) => (
                        <option key={cc._id} value={cc._id}>
                          {cc.name} ({cc.serviceUrl})
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="Claw Agent ID（默认 main）"
                    value={forms.agentConfig.clawAgentId}
                    onChange={(e) =>
                      updateForm('agentConfig', 'clawAgentId', e.target.value)
                    }
                  />
                </>
              ) : null}
              {/* Agent 启用状态 | @keyword-en agent enabled toggle */}
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(forms.agentConfig.enabled)}
                  onChange={(e) =>
                    updateForm('agentConfig', 'enabled', e.target.checked)
                  }
                />
                启用
              </label>
              {/* Agent 提示词编辑区域（Markdown）| @keyword-en agent prompt markdown editor */}
              <div>
                <label className="block text-xs text-slate-500 mb-1">
                  Agent 提示词（Markdown）
                </label>
                <div className="w-full" data-color-mode="light">
                  <MDEditor
                    height={300}
                    value={forms.agentConfig.prompt}
                    onChange={(val) =>
                      updateForm('agentConfig', 'prompt', val || '')
                    }
                    preview="edit"
                    textareaProps={{
                      placeholder: '在这里输入 Agent 的系统提示词...',
                    }}
                  />
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitAgentConfig().catch((err) => setError(err.message))
                  }
                  className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingAgentConfigId ? '更新' : '创建'}
                </button>
                {editingAgentConfigId ? (
                  <button
                    onClick={() => {
                      setEditingAgentConfigId('');
                      setForms((prev) => ({
                        ...prev,
                        agentConfig: {
                          name: '',
                          module: 'xhs_publisher',
                          clawConfigId: '',
                          clawAgentId: 'main',
                          prompt: '',
                          enabled: true,
                        },
                      }));
                    }}
                    className="px-3 py-2 text-sm border rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
            </div>
            {/* Agent 配置列表区域 | @keyword-en agent config list area */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-slate-900">Agent 配置列表</h2>
                <span className="text-xs text-slate-400">
                  {filteredAgentConfigs.length} 条
                </span>
              </div>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="搜索..."
                value={filters.agentConfigs.keyword}
                onChange={(e) =>
                  updateFilter('agentConfigs', 'keyword', e.target.value)
                }
              />
              {pagedAgentConfigs.rows.map((item) => (
                <div
                  key={item._id}
                  className={`p-3 border rounded-lg text-sm space-y-1 cursor-pointer ${
                    editingAgentConfigId === item._id
                      ? 'border-slate-900 bg-slate-50'
                      : 'border-slate-200'
                  }`}
                  onClick={() => {
                    setEditingAgentConfigId(toText(item._id));
                    setForms((prev) => ({
                      ...prev,
                      agentConfig: {
                        name: item.name || '',
                        module: item.module || 'xhs_publisher',
                        clawConfigId: item.clawConfigId || '',
                        clawAgentId: item.clawAgentId || 'main',
                        prompt: item.prompt || '',
                        enabled: item.enabled !== false,
                      },
                    }));
                  }}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-900">
                      {item.name}
                    </span>
                    <span
                      className={`text-xs px-1.5 py-0.5 rounded border ${item.enabled ? 'text-emerald-600 border-emerald-200 bg-emerald-50' : 'text-slate-400 border-slate-200 bg-slate-50'}`}
                    >
                      {item.enabled ? '启用' : '停用'}
                    </span>
                  </div>
                  <div className="text-slate-400 text-xs">
                    模块：{item.module}
                    {item.clawConfigId ? (
                      <span className="ml-2">
                        · Claw：
                        {clawConfigs.find((c) => c._id === item.clawConfigId)
                          ?.name || item.clawConfigId}
                      </span>
                    ) : null}
                  </div>
                  {item.prompt ? (
                    <div className="text-slate-500 text-xs line-clamp-2">
                      {item.prompt.slice(0, 100)}
                    </div>
                  ) : null}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!window.confirm('确认删除该 Agent 配置？')) return;
                      onDeleteAgentConfig(toText(item._id)).catch((err) =>
                        setError(err.message),
                      );
                    }}
                    className="text-xs text-rose-500 px-2 py-1 border border-rose-200 rounded"
                  >
                    删除
                  </button>
                </div>
              ))}
              {renderPager(
                pagedAgentConfigs,
                () => gotoPage('agentConfigs', pages.agentConfigs - 1),
                () => gotoPage('agentConfigs', pages.agentConfigs + 1),
              )}
            </div>
          </div>
        ) : null}

        {/* 自媒体账号管理 | @keyword-en social media account management */}
        {activeTab === 'social_accounts' ? (
          <div className="space-y-4 pb-8">
            {/* 平台子 Tab 导航 | @keyword-en platform sub tab nav */}
            <div className="flex gap-1 border-b border-slate-200">
              {[{ id: 'xhs', label: '小红书' }].map((p) => (
                <button
                  key={p.id}
                  onClick={() => setSocialAccountSubTab(p.id)}
                  className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                    socialAccountSubTab === p.id
                      ? 'border-slate-900 text-slate-900'
                      : 'border-transparent text-slate-400 hover:text-slate-600'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {socialAccountSubTab === 'xhs' ? (
              <div className="grid lg:grid-cols-2 gap-4">
                {/* 小红书账号表单区域 | @keyword-en xhs account form area */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                  <h2 className="font-semibold text-slate-900">
                    {editingXhsAccountId ? '编辑小红书账号' : '新增小红书账号'}
                  </h2>
                  {/* 账号名称输入 | @keyword-en username input */}
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="账号名称（必填，如小红书昵称）"
                    value={forms.xhsAccount.username}
                    onChange={(e) =>
                      updateForm('xhsAccount', 'username', e.target.value)
                    }
                  />
                  {/* AdsPower 环境 ID | @keyword-en adspowerid input */}
                  <input
                    className="w-full border rounded px-3 py-2 text-sm font-mono"
                    placeholder="AdsPower 环境 ID（选填）"
                    value={forms.xhsAccount.adspowerId}
                    onChange={(e) =>
                      updateForm('xhsAccount', 'adspowerId', e.target.value)
                    }
                  />
                  {/* Claw 配置选择 | @keyword-en claw config selector */}
                  <div>
                    <label className="block text-xs text-slate-500 mb-1">
                      关联 Claw 配置（选填）
                    </label>
                    <select
                      className="w-full border rounded px-3 py-2 text-sm"
                      value={forms.xhsAccount.clawConfigId}
                      onChange={(e) =>
                        updateForm('xhsAccount', 'clawConfigId', e.target.value)
                      }
                    >
                      <option value="">-- 不关联 --</option>
                      {clawConfigs.map((cc) => (
                        <option key={toText(cc._id)} value={toText(cc._id)}>
                          {cc.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {/* Claw Agent ID | @keyword-en claw agent id input */}
                  <input
                    className="w-full border rounded px-3 py-2 text-sm font-mono"
                    placeholder="Claw Agent ID（选填，如 main）"
                    value={forms.xhsAccount.clawAgentId}
                    onChange={(e) =>
                      updateForm('xhsAccount', 'clawAgentId', e.target.value)
                    }
                  />
                  {/* 备注 | @keyword-en notes textarea */}
                  <textarea
                    className="w-full border rounded px-3 py-2 text-sm resize-none"
                    rows={2}
                    placeholder="备注（选填）"
                    value={forms.xhsAccount.notes}
                    onChange={(e) =>
                      updateForm('xhsAccount', 'notes', e.target.value)
                    }
                  />
                  {/* 操作按钮区域 | @keyword-en form action buttons */}
                  <div className="flex gap-2">
                    <button
                      onClick={() =>
                        onSubmitXhsAccount().catch((err) =>
                          setError(err.message),
                        )
                      }
                      className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                    >
                      {editingXhsAccountId ? '更新' : '创建'}
                    </button>
                    {editingXhsAccountId ? (
                      <button
                        onClick={() => {
                          setEditingXhsAccountId('');
                          setForms((prev) => ({
                            ...prev,
                            xhsAccount: {
                              username: '',
                              adspowerId: '',
                              clawConfigId: '',
                              clawAgentId: '',
                              notes: '',
                            },
                          }));
                        }}
                        className="px-3 py-2 text-sm border rounded"
                      >
                        取消编辑
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* 小红书账号列表区域 | @keyword-en xhs account list area */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="font-semibold text-slate-900">账号列表</h2>
                    <span className="text-xs text-slate-400">
                      {filteredXhsAccounts.length} 条
                    </span>
                  </div>
                  {/* 账号搜索框 | @keyword-en xhs account search input */}
                  <input
                    className="w-full border rounded px-3 py-2 text-sm"
                    placeholder="搜索账号..."
                    value={filters.xhsAccounts.keyword}
                    onChange={(e) =>
                      updateFilter('xhsAccounts', 'keyword', e.target.value)
                    }
                  />
                  {pagedXhsAccounts.rows.map((item) => {
                    const statusStyle =
                      {
                        online:
                          'text-emerald-600 border-emerald-200 bg-emerald-50',
                        offline: 'text-slate-500 border-slate-200 bg-slate-50',
                        error: 'text-rose-500 border-rose-200 bg-rose-50',
                        unknown: 'text-slate-400 border-slate-200 bg-slate-50',
                      }[item.loginStatus ?? 'unknown'] ??
                      'text-slate-400 border-slate-200 bg-slate-50';
                    const statusText =
                      {
                        online: '在线',
                        offline: '离线',
                        error: '异常',
                        unknown: '未知',
                      }[item.loginStatus ?? 'unknown'] ?? '未知';
                    const linkedClaw = clawConfigs.find(
                      (cc) => toText(cc._id) === toText(item.clawConfigId),
                    );
                    return (
                      /* 单个账号卡片 | @keyword-en xhs account card */
                      <div
                        key={toText(item._id)}
                        className={`p-3 border rounded-lg text-sm space-y-1 cursor-pointer ${
                          editingXhsAccountId === toText(item._id)
                            ? 'border-slate-900 bg-slate-50'
                            : 'border-slate-200'
                        }`}
                        onClick={() => {
                          setEditingXhsAccountId(toText(item._id));
                          setForms((prev) => ({
                            ...prev,
                            xhsAccount: {
                              username: item.username || '',
                              adspowerId: item.adspowerId || '',
                              clawConfigId: toText(item.clawConfigId) || '',
                              clawAgentId: item.clawAgentId || '',
                              notes: item.notes || '',
                            },
                          }));
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          {/* 账号名 | @keyword-en account username */}
                          <span className="font-medium text-slate-900 truncate">
                            {item.username}
                          </span>
                          {/* 登录状态徽章 | @keyword-en login status badge */}
                          <span
                            className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded border ${statusStyle}`}
                          >
                            {statusText}
                          </span>
                        </div>
                        {item.adspowerId ? (
                          <div className="text-xs text-slate-400 font-mono">
                            AdsPower: {item.adspowerId}
                          </div>
                        ) : null}
                        {linkedClaw ? (
                          <div className="text-xs text-slate-500">
                            Claw: {linkedClaw.name}
                            {item.clawAgentId ? ` / ${item.clawAgentId}` : ''}
                          </div>
                        ) : null}
                        {item.notes ? (
                          <div className="text-xs text-slate-400 truncate">
                            {item.notes}
                          </div>
                        ) : null}
                        {/* 账号操作按钮 | @keyword-en account action buttons */}
                        <div className="flex gap-2 pt-1">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onTestLoginXhsAccount(toText(item._id)).catch(
                                (err) => setError(err.message),
                              );
                            }}
                            disabled={testLoginLoadingId === toText(item._id)}
                            className="text-xs text-blue-600 px-2 py-1 border border-blue-200 rounded disabled:opacity-50"
                          >
                            {testLoginLoadingId === toText(item._id)
                              ? '测试中...'
                              : '测试登录'}
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!window.confirm('确认删除该小红书账号？'))
                                return;
                              onDeleteXhsAccount(toText(item._id)).catch(
                                (err) => setError(err.message),
                              );
                            }}
                            className="text-xs text-rose-500 px-2 py-1 border border-rose-200 rounded"
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {renderPager(
                    pagedXhsAccounts,
                    () => gotoPage('xhsAccounts', pages.xhsAccounts - 1),
                    () => gotoPage('xhsAccounts', pages.xhsAccounts + 1),
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {activeTab === 'dashboard_configs' ? (
          <div className="grid lg:grid-cols-2 gap-4 pb-8">
            {/* 看板配置映射编辑区域 | @keyword-en dashboard config mapping editor */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-semibold text-slate-900">
                {editingDashboardConfigId
                  ? '编辑看板配置映射'
                  : '新增看板配置映射'}
              </h2>
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="dashboardCode（默认 ai-commander）"
                value={forms.dashboardConfig.dashboardCode}
                onChange={(e) =>
                  updateForm('dashboardConfig', 'dashboardCode', e.target.value)
                }
              />
              {/* 租户管理员锁定 tenantId，平台管理员可选 */}
              {isSuperAdmin(me?.role) ? (
                <select
                  className="w-full border rounded px-3 py-2 text-sm"
                  value={forms.dashboardConfig.tenantId}
                  onChange={(e) =>
                    updateForm('dashboardConfig', 'tenantId', e.target.value)
                  }
                >
                  <option value="">母平台（空租户）</option>
                  {tenants.map((tenant) => (
                    <option key={tenant._id} value={tenant._id}>
                      {tenant.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="w-full border rounded px-3 py-2 text-sm text-slate-500 bg-slate-50">
                  租户：
                  {tenants.find((t) => t._id === me?.tenantId)?.name ||
                    me?.tenantId ||
                    '当前租户'}
                </div>
              )}
              <input
                className="w-full border rounded px-3 py-2 text-sm"
                placeholder="配置文件路径（相对项目根，如 config/dashboards/xxx.json）"
                value={forms.dashboardConfig.filePath}
                onChange={(e) =>
                  updateForm('dashboardConfig', 'filePath', e.target.value)
                }
              />
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={Boolean(forms.dashboardConfig.enabled)}
                  onChange={(e) =>
                    updateForm('dashboardConfig', 'enabled', e.target.checked)
                  }
                />
                启用
              </label>
              <div className="flex gap-2">
                <button
                  onClick={() =>
                    onSubmitDashboardConfig().catch((err) =>
                      setError(err.message),
                    )
                  }
                  className="px-3 py-2 bg-slate-900 text-white text-sm rounded"
                >
                  {editingDashboardConfigId ? '保存映射' : '创建映射'}
                </button>
                {editingDashboardConfigId ? (
                  <button
                    onClick={() => {
                      setEditingDashboardConfigId('');
                      setForms((prev) => ({
                        ...prev,
                        dashboardConfig: {
                          dashboardCode: 'ai-commander',
                          tenantId: '',
                          filePath: 'config/dashboards/platform.dashboard.json',
                          enabled: true,
                        },
                      }));
                    }}
                    className="px-3 py-2 bg-white border text-sm rounded"
                  >
                    取消编辑
                  </button>
                ) : null}
              </div>
              <div className="text-xs text-slate-500">
                配置文件仅允许在{' '}
                <span className="font-mono">config/dashboards/</span> 目录下。
              </div>
            </div>

            {/* 看板配置映射列表区域 | @keyword-en dashboard config mapping list */}
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <h2 className="font-semibold text-slate-900 mb-2">映射列表</h2>
              <div className="grid grid-cols-2 gap-2 mb-3">
                <input
                  className="border rounded px-3 py-2 text-sm"
                  placeholder="按 dashboardCode 或 filePath 搜索"
                  value={filters.dashboardConfigs.keyword}
                  onChange={(e) =>
                    updateFilter('dashboardConfigs', 'keyword', e.target.value)
                  }
                />
                <select
                  className="border rounded px-3 py-2 text-sm"
                  value={filters.dashboardConfigs.tenantId}
                  onChange={(e) =>
                    updateFilter('dashboardConfigs', 'tenantId', e.target.value)
                  }
                >
                  <option value="">全部租户</option>
                  <option value="__platform__">母平台（空租户）</option>
                  {tenants.map((tenant) => (
                    <option key={tenant._id} value={tenant._id}>
                      {tenant.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2 text-sm">
                {pagedDashboardConfigs.rows.map((item) => (
                  <div
                    key={item._id}
                    className="border rounded-lg p-3 flex justify-between"
                  >
                    <div>
                      <div className="font-medium">
                        {item.dashboardCode || 'ai-commander'}
                      </div>
                      <div className="text-xs text-slate-500">
                        {item.tenantId ? item.tenantId : '母平台(空租户)'}
                      </div>
                      <div className="text-xs text-slate-500">
                        {item.filePath}
                      </div>
                      <div className="text-xs text-slate-500">
                        {item.enabled ? 'enabled' : 'disabled'}
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <button
                        onClick={() => {
                          setEditingDashboardConfigId(item._id);
                          setForms((prev) => ({
                            ...prev,
                            dashboardConfig: {
                              dashboardCode:
                                item.dashboardCode || 'ai-commander',
                              tenantId: item.tenantId || '',
                              filePath: item.filePath || '',
                              enabled: Boolean(item.enabled),
                            },
                          }));
                        }}
                        className="text-xs px-2 py-1 h-fit rounded border border-slate-300 text-slate-700"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() =>
                          onDeleteDashboardConfig(item._id).catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-rose-300 text-rose-600"
                      >
                        删除
                      </button>
                      {/* 重置 AI 修改按钮：清除 customConfig 回退到文件配置 | @keyword-en reset ai custom config */}
                      <button
                        onClick={() =>
                          onResetDashboardCustomConfig(
                            item.dashboardCode,
                          ).catch((err) => setError(err.message))
                        }
                        className="text-xs px-2 py-1 h-fit rounded border border-amber-300 text-amber-700"
                        title="清除 AI 修改的自定义配置，回退到文件配置"
                      >
                        重置配置
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {renderPager(
                pagedDashboardConfigs,
                () => gotoPage('dashboardConfigs', pages.dashboardConfigs - 1),
                () => gotoPage('dashboardConfigs', pages.dashboardConfigs + 1),
              )}
            </div>
          </div>
        ) : null}

        {/* 飞书凭证（仅本租户） | @keyword-en feishu credentials current tenant only */}
        {activeTab === 'feishu_credentials'
          ? (() => {
              const ownCredential = feishuCredentials[0] || null;
              return (
                <div className="grid lg:grid-cols-1 gap-4 pb-8">
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                    {/* 头部说明 + 保存 | @keyword-en feishu credential header */}
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="font-semibold text-slate-900">
                          飞书 appId / appSecret
                        </h2>
                        <p className="text-xs text-slate-500 mt-1">
                          本租户专属凭证，财务多维表 /
                          审批读取共用；同一租户只保留一份，重新提交即覆盖。
                        </p>
                      </div>
                      <div className="flex gap-2">
                        {ownCredential ? (
                          <button
                            onClick={() =>
                              onDeleteFeishuCredential(ownCredential._id).catch(
                                (err) => setError(err.message),
                              )
                            }
                            className="px-3 py-2 border border-red-300 text-red-600 text-sm rounded"
                          >
                            删除凭证
                          </button>
                        ) : null}
                        <button
                          onClick={() =>
                            onSubmitFeishuCredential().catch((err) =>
                              setError(err.message),
                            )
                          }
                          className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                        >
                          保存凭证
                        </button>
                      </div>
                    </div>
                    {/* 表单区域 | @keyword-en feishu credential form area */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <label className="text-xs text-slate-600 space-y-1">
                        <div>appId</div>
                        <input
                          className="w-full border border-slate-300 rounded px-2 py-1 text-sm"
                          value={forms.feishuCredential.appId}
                          onChange={(e) =>
                            updateForm(
                              'feishuCredential',
                              'appId',
                              e.target.value,
                            )
                          }
                          placeholder="cli_xxxxxx"
                        />
                      </label>
                      <label className="text-xs text-slate-600 space-y-1">
                        <div>appSecret</div>
                        <input
                          className="w-full border border-slate-300 rounded px-2 py-1 text-sm"
                          value={forms.feishuCredential.appSecret}
                          onChange={(e) =>
                            updateForm(
                              'feishuCredential',
                              'appSecret',
                              e.target.value,
                            )
                          }
                          placeholder="xxxxxxxxxxxx"
                          type="password"
                        />
                      </label>
                      <label className="text-xs text-slate-600 space-y-1 md:col-span-2">
                        <div>备注</div>
                        <input
                          className="w-full border border-slate-300 rounded px-2 py-1 text-sm"
                          value={forms.feishuCredential.remark}
                          onChange={(e) =>
                            updateForm(
                              'feishuCredential',
                              'remark',
                              e.target.value,
                            )
                          }
                        />
                      </label>
                    </div>
                    {/* 状态信息 | @keyword-en feishu credential status info */}
                    <div className="text-xs text-slate-400">
                      {ownCredential
                        ? `上次更新：${new Date(ownCredential.updatedAt).toLocaleString()}`
                        : '当前租户尚未配置凭证，填写后点击保存。'}
                    </div>
                  </div>
                </div>
              );
            })()
          : null}

        {/* 小红书采集（渠道切换 + 抓取频率 + TikHub 凭证） | @keyword-en xhs crawl settings tab */}
        {activeTab === 'xhs_crawl'
          ? (() => {
              const form = forms.xhsCrawl;
              const tikhub = xhsCrawlSettings?.tikhub || null;
              const collector = xhsCrawlSettings?.collector || null;
              const isTikhub = form.channel === 'tikhub';
              return (
                <div className="grid lg:grid-cols-1 gap-4 pb-8">
                  <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
                    {/* 头部说明 + 保存 | @keyword-en xhs crawl settings header */}
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="font-semibold text-slate-900">
                          小红书数据采集
                        </h2>
                        <p className="text-xs text-slate-500 mt-1">
                          决定已发布笔记的互动数据由谁来采。切换只影响之后新建的抓取任务，在途任务仍按原渠道跑完。
                        </p>
                      </div>
                      <button
                        onClick={() =>
                          onSubmitXhsCrawlSettings().catch((err) =>
                            setError(err.message),
                          )
                        }
                        className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                      >
                        保存设置
                      </button>
                    </div>

                    {/* 采集渠道 | @keyword-en crawl channel selector */}
                    <div className="space-y-2">
                      <div className="text-xs text-slate-600">采集渠道</div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {XHS_CRAWL_CHANNELS.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            onClick={() =>
                              updateForm('xhsCrawl', 'channel', option.id)
                            }
                            className={`text-left border rounded-lg p-3 transition ${
                              form.channel === option.id
                                ? 'border-slate-900 bg-slate-50'
                                : 'border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-3 h-3 rounded-full border ${
                                  form.channel === option.id
                                    ? 'bg-slate-900 border-slate-900'
                                    : 'border-slate-300'
                                }`}
                              />
                              <span className="text-sm font-medium text-slate-900">
                                {option.label}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                              {option.hint}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 每日抓取时刻 | @keyword-en daily crawl time input */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <label className="text-xs text-slate-600 space-y-1">
                        <div>每日抓取时刻</div>
                        <input
                          className="w-full border border-slate-300 rounded px-2 py-1 text-sm"
                          type="time"
                          step="60"
                          value={form.dailyCrawlAt}
                          onChange={(e) =>
                            updateForm(
                              'xhsCrawl',
                              'dailyCrawlAt',
                              e.target.value,
                            )
                          }
                        />
                        <div className="text-slate-400">
                          每天固定在这个时刻抓一次（服务器本地时区），默认{' '}
                          {XHS_CRAWL_DEFAULT_AT} 取当日收盘数据；两条渠道共用。
                          发布、恢复抓取、改采集区间都不会即时开抓，一律排到下一个定点；
                          要马上拿一次数据，用数据页的「立即抓取」。
                        </div>
                      </label>
                    </div>

                    {/* TikHub 凭证 | @keyword-en tikhub credential form */}
                    <div
                      className={`border rounded-lg p-3 space-y-3 ${
                        isTikhub
                          ? 'border-slate-300 bg-white'
                          : 'border-slate-200 bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="text-sm font-medium text-slate-900">
                          TikHub 凭证
                          {!isTikhub ? (
                            <span className="ml-2 text-xs font-normal text-slate-400">
                              当前渠道未使用，仍可预先配置
                            </span>
                          ) : null}
                        </div>
                        <div className="flex gap-2">
                          {tikhub?.apiKeySource === 'config' ? (
                            <button
                              onClick={() =>
                                onClearTikhubApiKey().catch((err) =>
                                  setError(err.message),
                                )
                              }
                              className="px-3 py-1.5 border border-red-300 text-red-600 text-xs rounded"
                            >
                              清空 Key
                            </button>
                          ) : null}
                          <button
                            onClick={() => void onTestTikhubConnection()}
                            disabled={Boolean(tikhubProbe?.testing)}
                            className="px-3 py-1.5 border border-slate-300 text-slate-700 text-xs rounded disabled:opacity-50"
                          >
                            {tikhubProbe?.testing ? '测试中…' : '测试连接'}
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <label className="text-xs text-slate-600 space-y-1">
                          <div>API Key</div>
                          <input
                            className="w-full border border-slate-300 rounded px-2 py-1 text-sm"
                            type="password"
                            autoComplete="new-password"
                            value={form.tikhubApiKey}
                            onChange={(e) =>
                              updateForm(
                                'xhsCrawl',
                                'tikhubApiKey',
                                e.target.value,
                              )
                            }
                            placeholder={
                              tikhub?.hasApiKey
                                ? `已配置 ${tikhub.apiKeyMasked}，留空即保持不变`
                                : '在 TikHub 控制台生成后粘贴到这里'
                            }
                          />
                          <div className="text-slate-400">
                            出于安全考虑不回显已保存的 Key，留空即保持不变。
                          </div>
                        </label>
                        <label className="text-xs text-slate-600 space-y-1">
                          <div>API 域名</div>
                          <select
                            className="w-full border border-slate-300 rounded px-2 py-1 text-sm bg-white"
                            value={form.tikhubBaseUrl}
                            onChange={(e) =>
                              updateForm(
                                'xhsCrawl',
                                'tikhubBaseUrl',
                                e.target.value,
                              )
                            }
                          >
                            {TIKHUB_BASE_URLS.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <div className="text-slate-400">
                            国内服务器直连选 api.tikhub.dev，无需代理。
                          </div>
                        </label>
                      </div>
                      {/* 自检结果 | @keyword-en tikhub probe result */}
                      {tikhubProbe && !tikhubProbe.testing ? (
                        <div
                          className={`text-xs rounded px-2 py-1.5 ${
                            tikhubProbe.ok
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-red-50 text-red-600'
                          }`}
                        >
                          {tikhubProbe.ok
                            ? `连接正常${
                                typeof tikhubProbe.balance === 'number'
                                  ? `，账户余额 ${tikhubProbe.balance}`
                                  : ''
                              }`
                            : `连接失败：${tikhubProbe.message || '未知错误'}`}
                        </div>
                      ) : null}
                    </div>

                    {/* 当前状态 | @keyword-en collector availability status */}
                    <div className="text-xs text-slate-500 space-y-1">
                      <div>
                        当前生效渠道：
                        <span className="text-slate-900 font-medium">
                          {XHS_CRAWL_CHANNELS.find(
                            (c) => c.id === xhsCrawlSettings?.channel,
                          )?.label || '未加载'}
                        </span>
                      </div>
                      {collector ? (
                        <div
                          className={
                            collector.available
                              ? 'text-emerald-600'
                              : 'text-amber-600'
                          }
                        >
                          {collector.available
                            ? '采集端就绪，调度器可以正常创建抓取任务。'
                            : `采集端不可用：${collector.reason || '未知原因'}，调度器建不出任务。`}
                        </div>
                      ) : null}
                      {tikhub?.apiKeySource === 'env' ? (
                        <div className="text-slate-400">
                          当前使用环境变量 TIKHUB_API_KEY
                          兜底；在此填写后以本页配置为准。
                        </div>
                      ) : null}
                      {tikhub?.updatedAt ? (
                        <div className="text-slate-400">
                          TikHub 配置上次更新：
                          {new Date(tikhub.updatedAt).toLocaleString()}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })()
          : null}

        {/* 热点采集榜（采集规则管理 + 是否可用自检 + 采集 + AI 归类标签 + 母选题推荐） | @keyword-en hot topic board tab */}
        {activeTab === 'hot_topic' ? (
          <HotTopicPanel onNotice={setNotice} onError={setError} />
        ) : null}

        {activeTab === 'tenant_mcp' ? (
          <TenantMcpPanel currentRole={currentRole} tenants={tenants} onNotice={setNotice} onError={setError} />
        ) : null}

        {/* Amber（原团队网盘：笔记、成员目录、标签、容量与用量管理） | @keyword-en team memory tab, team drive tab */}
        {activeTab === 'amber' ? <DrivePanel currentRole={currentRole} tenants={tenants} /> : null}

        {/* 抖音预设人物（人设 / 音色 / AI 三视图形象图，供工作台按脚本选用） | @keyword-en douyin persona tab */}
        {activeTab === 'douyin_personas' ? (
          <DouyinPersonaPanel
            isPlatform={isSuperAdmin(currentRole)}
            onNotice={setNotice}
            onError={setError}
          />
        ) : null}

        {/* 背景音乐曲库（维护已授权曲目，供工作台成片选用） | @keyword-en douyin-music-tab */}
        {activeTab === 'douyin_music' ? (
          <DouyinMusicPanel
            isPlatform={isSuperAdmin(currentRole)}
            onNotice={setNotice}
            onError={setError}
          />
        ) : null}

        {/* 入驻审批与邀请链接（仅超管和租户管理员） | @keyword-en tenant-join-admin-tab */}
        {activeTab === 'tenant_join' ? (
          <TenantJoinPanel
            currentRole={currentRole}
            tenants={tenants}
            onNotice={setNotice}
            onError={setError}
          />
        ) : null}

        {/* 成员 Credit 分配、新成员赠送、旧余额迁移与个人额度（仅超管和租户管理员） | @keyword-en member-credit-admin-tab */}
        {activeTab === 'member_credits' ? (
          <MemberCreditPanel
            currentRole={currentRole}
            tenants={tenants}
            onNotice={setNotice}
            onError={setError}
          />
        ) : null}

        {/* 运维上报查询与处理（仅超管和租户管理员） | @keyword-en ops-report-admin-tab */}
        {activeTab === 'ops_reports' ? (
          <OpsReportPanel
            currentRole={currentRole}
            tenants={tenants}
            onNotice={setNotice}
            onError={setError}
          />
        ) : null}

        {/* 工作流节点模型（为预设工作流的每个节点指定提供商与模型，仅超管） | @keyword-en workflow node model tab */}
        {activeTab === 'workflow_models' ? (
          <WorkflowModelPanel onNotice={setNotice} onError={setError} />
        ) : null}

        {/* 短信验证码（阿里云 AccessKey / 签名 / 模板 + 测试发送，仅超管） | @keyword-en sms verification setting tab */}
        {activeTab === 'aliyun_settings' ? (
          <AliyunSettingPanel onNotice={setNotice} onError={setError} />
        ) : null}

        {/* 发信邮箱（SMTP 配置与测试发信，仅超管） | @keyword-en mail-setting-tab */}
        {activeTab === 'mail_settings' ? (
          <MailSettingPanel onNotice={setNotice} onError={setError} />
        ) : null}

        {/* 财务（内含 支出 / 应付 / 推送配置 三个子 Tab） | @keyword-en finance tab with category and push sub tabs */}
        {/* 财务 Tab(回归"支出/应付"子 Tab,name 由 FINANCE_KINDS 自动注入,用户不感知) | @keyword-en finance tab simplified preset kinds */}
        {activeTab === 'finance'
          ? (() => {
              const currentKind =
                FINANCE_KINDS.find((k) => k.id === financeSubTab) ||
                FINANCE_KINDS[0];
              const bindingForm = forms.financeBinding;
              const currentBinding = financeBindings.find(
                (b) => b.name === currentKind.id,
              );
              const currentTransform = financeTransforms[currentKind.id];
              const chatState = financeChat[currentKind.id] || {
                messages: [],
                input: '',
                loading: false,
              };
              const pushConfig = financePushConfig;
              const canTest = !!pushConfig?.apiKeyReady;
              const isRunning = financePushPending.run === currentKind.id;
              const canRun =
                !!pushConfig &&
                (bindingForm.sources?.length || 0) > 0 &&
                !!currentTransform?.dsl;
              const testStatusBadge =
                financePushFeedback && financePushFeedback.kind === 'test'
                  ? {
                      status: financePushFeedback.status,
                      message: financePushFeedback.message,
                      code: financePushFeedback.code,
                      httpStatus: financePushFeedback.httpStatus,
                    }
                  : pushConfig?.lastTestStatus
                    ? {
                        status: pushConfig.lastTestStatus,
                        message: pushConfig.lastTestMessage,
                        at: pushConfig.lastTestedAt,
                      }
                    : null;
              return (
                <>
                  <div className="space-y-4 pb-8">
                    {/* AI 财务官授权开通(本租户 ↔ 财务租户绑定;只对具体租户显示) | @keyword-cn AI财务官授权开通 | @keyword-en finance activation card */}
                    {me?.tenantId
                      ? (() => {
                          const activation = financeActivation.data;
                          const state = financeActivation.loading
                            ? 'loading'
                            : financeActivation.error
                              ? 'error'
                              : activation?.status || 'none';
                          const canManage = hasAdminFullAccess(me?.role);
                          const badge = {
                            loading: ['查询中…', 'bg-slate-100 text-slate-500'],
                            error: ['状态未知', 'bg-amber-50 text-amber-700'],
                            none: ['未开通', 'bg-slate-100 text-slate-600'],
                            active: [
                              '已开通',
                              'bg-emerald-50 text-emerald-700',
                            ],
                            revoked: ['已解除授权', 'bg-rose-50 text-rose-700'],
                          }[state] || ['未开通', 'bg-slate-100 text-slate-600'];
                          let description = '';
                          if (state === 'loading') {
                            description = '正在向财务系统查询开通状态…';
                          } else if (state === 'error') {
                            description = financeActivation.error;
                          } else if (state === 'active') {
                            const t = activation?.tenant;
                            const when = activation?.updatedAt
                              ? new Date(activation.updatedAt).toLocaleString()
                              : '';
                            description = `已绑定财务租户「${t?.name || '-'}」(${t?.id || '-'})${
                              activation?.boundByName
                                ? ` · ${activation.boundByName}${when ? ` 于 ${when}` : ''} 授权`
                                : ''
                            }。本租户成员可以用指挥官账号登录 AI 财务官。${
                              activation?.serviceTokenReady === false
                                ? '财务系统还没领到同步令牌,点「同步」暂时用不了:用租户管理员账号登录一次 AI 财务官即可自动补领。'
                                : ''
                            }`;
                          } else if (state === 'revoked') {
                            description =
                              '成员已不能登录 AI 财务官;重新开通会恢复原来的财务租户。数据推送不受影响。';
                          } else {
                            description = pushConfig?.apiKeyReady
                              ? '开通后本租户成员可以用指挥官账号登录 AI 财务官。已有推送配置,开通时会核对其中的 API Key 并沿用对应的财务租户。'
                              : '开通后本租户成员可以用指挥官账号登录 AI 财务官。会为本租户新开一个财务租户,并自动配好数据推送。';
                          }
                          return (
                            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-semibold text-slate-900">
                                    AI 财务官
                                  </span>
                                  <span
                                    className={
                                      'text-xs px-2 py-0.5 rounded ' + badge[1]
                                    }
                                  >
                                    {badge[0]}
                                  </span>
                                </div>
                                <p className="text-xs text-slate-500 break-all">
                                  {description}
                                </p>
                              </div>
                              <div className="flex items-center gap-2">
                                {state === 'error' ? (
                                  <button
                                    type="button"
                                    onClick={() => refreshFinanceActivation()}
                                    className="px-3 py-1.5 border border-slate-300 text-slate-700 text-xs rounded"
                                  >
                                    重试
                                  </button>
                                ) : null}
                                {!canManage && state !== 'loading' ? (
                                  <span className="text-xs text-slate-400">
                                    需要租户管理员操作
                                  </span>
                                ) : null}
                                {canManage &&
                                (state === 'none' || state === 'revoked') ? (
                                  <button
                                    type="button"
                                    onClick={() => onActivateFinance()}
                                    disabled={financeActivationPending}
                                    className="px-3 py-1.5 bg-slate-900 text-white text-xs rounded disabled:bg-slate-300"
                                  >
                                    {financeActivationPending
                                      ? '开通中…'
                                      : state === 'revoked'
                                        ? '重新开通'
                                        : '授权开通'}
                                  </button>
                                ) : null}
                                {canManage && state === 'active' ? (
                                  <button
                                    type="button"
                                    onClick={() => onRevokeFinanceActivation()}
                                    disabled={financeActivationPending}
                                    className="px-3 py-1.5 border border-slate-300 text-slate-600 text-xs rounded hover:border-rose-300 hover:text-rose-600 disabled:text-slate-300"
                                  >
                                    {financeActivationPending
                                      ? '处理中…'
                                      : '解除授权'}
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })()
                      : null}

                    {/* 顶部:推送配置卡片(默认折叠,显示状态摘要) | @keyword-en collapsible push config */}
                    <div className="bg-white border border-slate-200 rounded-xl">
                      <button
                        type="button"
                        onClick={() => setFinancePushCollapsed((v) => !v)}
                        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left"
                      >
                        <div className="min-w-0 flex items-center gap-3 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900">
                            推送配置
                          </span>
                          {pushConfig ? (
                            <span className="text-xs text-slate-500 truncate font-mono">
                              {pushConfig.baseUrl}
                              {pushConfig.externalTenantId
                                ? ` · ${pushConfig.externalTenantId}`
                                : ''}
                            </span>
                          ) : (
                            <span className="text-xs text-amber-600">
                              未配置
                            </span>
                          )}
                          {testStatusBadge ? (
                            <span
                              className={
                                'text-xs px-2 py-0.5 rounded ' +
                                (PUSH_STATUS_COLOR[testStatusBadge.status] ||
                                  PUSH_STATUS_COLOR.unknown)
                              }
                            >
                              {PUSH_STATUS_LABEL[testStatusBadge.status] ||
                                testStatusBadge.status}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-xs text-slate-400">
                          {financePushCollapsed ? '展开 ▾' : '收起 ▴'}
                        </span>
                      </button>
                      {!financePushCollapsed ? (
                        <div className="px-4 pb-4 space-y-3 border-t border-slate-100 pt-3">
                          <p className="text-xs text-slate-500">
                            由上方「授权开通」自动配置:财务系统地址取服务端设置,推送
                            Key 由财务系统签发并只保存在服务端;财务系统里点「同步」也会直接通知这里推数据,不用再填
                            webhook。统一推到{' '}
                            <code className="text-slate-700">
                              /events/upsert
                            </code>
                            ,探活打 <code className="text-slate-700">/me</code>
                            。
                          </p>
                          {pushConfig ? (
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-slate-600">
                              <div className="space-y-1 min-w-0">
                                <div>财务系统地址</div>
                                <div className="font-mono text-slate-800 break-all">
                                  {pushConfig.baseUrl}
                                </div>
                              </div>
                              <div className="space-y-1">
                                <div>推送 Key</div>
                                <div
                                  className={
                                    pushConfig.apiKeyReady
                                      ? 'text-emerald-700'
                                      : 'text-amber-600'
                                  }
                                >
                                  {pushConfig.apiKeyReady
                                    ? '已签发'
                                    : '缺失,请重新授权开通'}
                                </div>
                              </div>
                              <div className="space-y-1 min-w-0">
                                <div>财务租户</div>
                                <div className="font-mono text-slate-800 break-all">
                                  {pushConfig.externalTenantId || '—'}
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="text-xs text-amber-600">
                              还没有推送配置:请先在上方授权开通 AI 财务官。
                            </div>
                          )}
                          <div className="flex gap-2 flex-wrap">
                            <button
                              onClick={() => onTestFinancePush()}
                              disabled={
                                !canTest ||
                                financePushPending.test ||
                                !pushConfig
                              }
                              title={!pushConfig ? '请先在上方授权开通' : ''}
                              className="px-3 py-1.5 border border-slate-300 text-slate-700 text-xs rounded disabled:bg-slate-100 disabled:text-slate-400"
                            >
                              {financePushPending.test
                                ? '测试中…'
                                : '测试连通性'}
                            </button>
                          </div>
                          {testStatusBadge?.message ? (
                            <div className="text-xs text-slate-500 truncate">
                              {testStatusBadge.message}
                              {testStatusBadge.at ? (
                                <span className="ml-2 text-slate-400">
                                  {new Date(
                                    testStatusBadge.at,
                                  ).toLocaleString()}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {/* 推送结果反馈 + 执行日志(全宽) | @keyword-en push run feedback with logs */}
                    {financePushFeedback &&
                    financePushFeedback.kind === 'run' ? (
                      <div className="space-y-2">
                        {financePushFeedback.streaming ? (
                          <div className="text-xs bg-sky-50 border border-sky-200 text-sky-700 rounded p-2 flex items-center gap-2">
                            <span className="inline-block w-2 h-2 rounded-full bg-sky-500 animate-pulse" />
                            推送中… binding「{financePushFeedback.name}」
                            {Array.isArray(financePushFeedback.logs) &&
                            financePushFeedback.logs.length > 0
                              ? ` · ${financePushFeedback.logs[financePushFeedback.logs.length - 1].msg}`
                              : ''}
                          </div>
                        ) : financePushFeedback.error ? (
                          <div className="text-xs bg-red-50 border border-red-200 text-red-700 rounded p-2">
                            ❌ 推送失败:{financePushFeedback.error}
                          </div>
                        ) : financePushFeedback.failedBatch ? (
                          <div className="text-xs bg-red-50 border border-red-200 rounded p-2 space-y-2">
                            <div className="flex flex-wrap gap-2 items-start justify-between">
                              <div className="font-semibold text-red-700">
                                ❌ binding「{financePushFeedback.name}」批次 #
                                {financePushFeedback.failedBatch.index + 1}{' '}
                                整批拒收 · HTTP{' '}
                                {financePushFeedback.failedBatch.httpStatus}
                                {financePushFeedback.failedBatch.code
                                  ? ` · ${financePushFeedback.failedBatch.code}`
                                  : ''}
                              </div>
                              <div className="flex gap-1 shrink-0">
                                <button
                                  onClick={() =>
                                    onCopyPushFailure(
                                      financePushFeedback,
                                    ).catch((err) => setError(err.message))
                                  }
                                  className="px-2 py-0.5 border border-slate-300 text-slate-700 text-xs rounded bg-white hover:bg-slate-50"
                                  title="复制完整失败详情(HTTP / 错误信息 / 推送 payload / 对方原始响应)到剪贴板"
                                >
                                  复制详情
                                </button>
                                <button
                                  onClick={() =>
                                    onSendPushFailureToAgent(
                                      currentKind.id,
                                      financePushFeedback,
                                    )
                                  }
                                  className="px-2 py-0.5 bg-slate-900 text-white text-xs rounded"
                                  title="把失败详情塞进右侧 Agent 输入框,让 Agent 修 DSL"
                                >
                                  发给 Agent
                                </button>
                              </div>
                            </div>
                            <div className="text-slate-600">
                              成功 {financePushFeedback.successCount} / 共{' '}
                              {financePushFeedback.transformedRows} 条; 源拉取{' '}
                              {financePushFeedback.totalRows}(filter{' '}
                              {financePushFeedback.filteredRows},transform 错{' '}
                              {financePushFeedback.transformErrors}
                              {financePushFeedback.dateFilteredRows > 0
                                ? `,时间窗滤掉 ${financePushFeedback.dateFilteredRows}`
                                : ''}
                              )
                            </div>
                            <details open>
                              <summary className="cursor-pointer text-slate-700 font-semibold">
                                错误信息(完整)
                                {financePushFeedback.failedBatch.contentType
                                  ? ` · ${financePushFeedback.failedBatch.contentType}`
                                  : ''}
                              </summary>
                              <pre className="mt-1 bg-white border border-slate-200 rounded p-2 overflow-auto max-h-72 font-mono text-red-700 whitespace-pre-wrap break-all">
                                {financePushFeedback.failedBatch.message ||
                                  '(无 message 字段)'}
                              </pre>
                            </details>
                            {financePushFeedback.failedBatch.rawResponseBody !==
                              undefined &&
                            financePushFeedback.failedBatch.rawResponseBody !==
                              null ? (
                              <details>
                                <summary className="cursor-pointer text-slate-500">
                                  对方原始响应 body(完整)
                                </summary>
                                <pre className="mt-1 bg-white border border-slate-200 rounded p-2 overflow-auto max-h-72 font-mono whitespace-pre-wrap break-all">
                                  {typeof financePushFeedback.failedBatch
                                    .rawResponseBody === 'string'
                                    ? financePushFeedback.failedBatch
                                        .rawResponseBody
                                    : JSON.stringify(
                                        financePushFeedback.failedBatch
                                          .rawResponseBody,
                                        null,
                                        2,
                                      )}
                                </pre>
                              </details>
                            ) : null}
                            {Array.isArray(
                              financePushFeedback.failedBatch.payloadAll,
                            ) &&
                            financePushFeedback.failedBatch.payloadAll.length >
                              0 ? (
                              <details>
                                <summary className="cursor-pointer text-slate-500">
                                  该批推送 payload(共{' '}
                                  {
                                    financePushFeedback.failedBatch.payloadAll
                                      .length
                                  }{' '}
                                  条;展示首 3 条)
                                </summary>
                                <pre className="mt-1 bg-white border border-slate-200 rounded p-2 overflow-auto max-h-72 font-mono">
                                  {JSON.stringify(
                                    financePushFeedback.failedBatch.payloadAll.slice(
                                      0,
                                      3,
                                    ),
                                    null,
                                    2,
                                  )}
                                </pre>
                              </details>
                            ) : null}
                          </div>
                        ) : (
                          <div className="text-xs bg-emerald-50 border border-emerald-200 text-emerald-700 rounded p-2">
                            ✅ 全部成功 · {financePushFeedback.successCount} 条
                            / {financePushFeedback.batches} 批 (源拉取{' '}
                            {financePushFeedback.totalRows},filter{' '}
                            {financePushFeedback.filteredRows},transform 错{' '}
                            {financePushFeedback.transformErrors}
                            {financePushFeedback.dateFilteredRows > 0
                              ? `,时间窗滤掉 ${financePushFeedback.dateFilteredRows}`
                              : ''}
                            )
                          </div>
                        )}
                        {/* 执行日志(后端累积的关键步骤) | @keyword-en push run logs */}
                        {Array.isArray(financePushFeedback.logs) &&
                        financePushFeedback.logs.length > 0 ? (
                          <details
                            className="text-xs bg-slate-50 border border-slate-200 rounded"
                            open
                          >
                            <summary className="cursor-pointer px-3 py-1.5 select-none text-slate-700">
                              执行日志 · {financePushFeedback.logs.length} 条
                            </summary>
                            <div className="px-3 py-2 max-h-64 overflow-y-auto space-y-0.5 font-mono">
                              {financePushFeedback.logs.map((entry, i) => (
                                <div
                                  key={i}
                                  className={
                                    entry.level === 'error'
                                      ? 'text-red-600'
                                      : entry.level === 'warn'
                                        ? 'text-amber-600'
                                        : 'text-slate-600'
                                  }
                                >
                                  <span className="text-slate-400">
                                    {new Date(entry.at).toLocaleTimeString()}
                                  </span>{' '}
                                  <span className="text-slate-400">
                                    [{entry.level}]
                                  </span>{' '}
                                  {entry.msg}
                                </div>
                              ))}
                            </div>
                          </details>
                        ) : null}
                      </div>
                    ) : null}

                    {/* 子 Tab(支出 / 应付) | @keyword-en finance sub tab bar */}
                    <div className="flex gap-2 border-b border-slate-200 pb-2">
                      {FINANCE_KINDS.map((k) => (
                        <button
                          key={k.id}
                          onClick={() => setFinanceSubTab(k.id)}
                          className={
                            'px-4 py-1.5 text-sm rounded ' +
                            (financeSubTab === k.id
                              ? 'bg-slate-900 text-white'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200')
                          }
                        >
                          {k.label}
                        </button>
                      ))}
                    </div>

                    {/* 主体:左 binding 编辑 | 右 Agent | @keyword-en finance editor and agent */}
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      <div className="lg:col-span-2 space-y-4">
                        {/* 源绑定 + 备注 + 保存/推送 | @keyword-en source binding card */}
                        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div className="min-w-0">
                              <h2 className="font-semibold text-slate-900">
                                {currentKind.label}
                              </h2>
                              <p className="text-xs text-slate-500 mt-1">
                                {currentKind.hint}。可同时绑定多个多维表 /
                                审批,自动归类为{' '}
                                {currentKind.flowDefault === 'out'
                                  ? '支出'
                                  : '收入'}
                                。
                              </p>
                            </div>
                            <div className="flex gap-2 flex-wrap shrink-0">
                              <button
                                onClick={onAddBitableSource}
                                className="px-3 py-1.5 bg-slate-100 text-slate-700 text-xs rounded whitespace-nowrap"
                              >
                                + 多维表
                              </button>
                              <button
                                onClick={onAddApprovalSource}
                                className="px-3 py-1.5 bg-slate-100 text-slate-700 text-xs rounded whitespace-nowrap"
                              >
                                + 审批
                              </button>
                              <button
                                onClick={() =>
                                  onSubmitFinanceBinding().catch((err) =>
                                    setError(err.message),
                                  )
                                }
                                className="px-4 py-1.5 bg-slate-900 text-white text-xs rounded whitespace-nowrap"
                              >
                                保存
                              </button>
                              <button
                                onClick={() => onRunFinancePush(currentKind.id)}
                                disabled={!canRun || isRunning}
                                title={
                                  !pushConfig
                                    ? '先在顶部授权开通 AI 财务官(会自动配好推送)'
                                    : (bindingForm.sources?.length || 0) === 0
                                      ? '请先绑定数据源'
                                      : !currentTransform?.dsl
                                        ? '请先让 Agent 生成 / 手填 Transform DSL'
                                        : ''
                                }
                                className="px-4 py-1.5 bg-emerald-600 text-white text-xs rounded whitespace-nowrap disabled:bg-slate-300"
                              >
                                {isRunning ? '推送中…' : '立即推送'}
                              </button>
                            </div>
                          </div>
                          {/* 推送时间窗(按 occurredAt 过滤;空=全量) | @keyword-en push date window inputs */}
                          <div className="flex flex-wrap items-end gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded px-3 py-2">
                            <span className="text-slate-500">
                              推送时间窗(按 occurredAt 过滤,留空=全量):
                            </span>
                            <label className="space-y-0.5">
                              <div className="text-slate-400">起</div>
                              <input
                                type="date"
                                className="border border-slate-300 rounded px-2 py-1 text-xs"
                                value={financePushDateWindow.startDate}
                                onChange={(e) =>
                                  setFinancePushDateWindow((p) => ({
                                    ...p,
                                    startDate: e.target.value,
                                  }))
                                }
                              />
                            </label>
                            <label className="space-y-0.5">
                              <div className="text-slate-400">止</div>
                              <input
                                type="date"
                                className="border border-slate-300 rounded px-2 py-1 text-xs"
                                value={financePushDateWindow.endDate}
                                onChange={(e) =>
                                  setFinancePushDateWindow((p) => ({
                                    ...p,
                                    endDate: e.target.value,
                                  }))
                                }
                              />
                            </label>
                            {financePushDateWindow.startDate ||
                            financePushDateWindow.endDate ? (
                              <button
                                onClick={() =>
                                  setFinancePushDateWindow({
                                    startDate: '',
                                    endDate: '',
                                  })
                                }
                                className="text-slate-500 underline"
                              >
                                清空
                              </button>
                            ) : null}
                          </div>

                          {bindingForm.sources.length === 0 ? (
                            <div className="text-center text-slate-400 text-sm py-4 border border-dashed border-slate-200 rounded">
                              未绑定任何源,请用上方"+ 多维表"或"+ 审批"添加
                            </div>
                          ) : (
                            <div className="space-y-2">
                              {bindingForm.sources.map((s, idx) => (
                                <div
                                  key={idx}
                                  className="border border-slate-200 rounded p-2 space-y-2"
                                >
                                  <div className="flex items-start gap-2">
                                    <span className="text-xs px-2 py-1 rounded bg-slate-100 text-slate-700 mt-1">
                                      {s.type === 'bitable' ? '多维表' : '审批'}
                                    </span>
                                    <div className="flex-1 grid grid-cols-1 md:grid-cols-3 gap-2">
                                      {s.type === 'bitable' ? (
                                        <>
                                          <input
                                            className="border border-slate-300 rounded px-2 py-1 text-xs"
                                            placeholder="appToken"
                                            value={s.appToken || ''}
                                            onChange={(e) =>
                                              onUpdateSourceField(
                                                idx,
                                                'appToken',
                                                e.target.value,
                                              )
                                            }
                                          />
                                          <input
                                            className="border border-slate-300 rounded px-2 py-1 text-xs"
                                            placeholder="tableId"
                                            value={s.tableId || ''}
                                            onChange={(e) =>
                                              onUpdateSourceField(
                                                idx,
                                                'tableId',
                                                e.target.value,
                                              )
                                            }
                                          />
                                        </>
                                      ) : (
                                        <input
                                          className="md:col-span-2 border border-slate-300 rounded px-2 py-1 text-xs"
                                          placeholder="approvalCode"
                                          value={s.approvalCode || ''}
                                          onChange={(e) =>
                                            onUpdateSourceField(
                                              idx,
                                              'approvalCode',
                                              e.target.value,
                                            )
                                          }
                                        />
                                      )}
                                      <input
                                        className="border border-slate-300 rounded px-2 py-1 text-xs"
                                        placeholder="别名(可选)"
                                        value={s.alias || ''}
                                        onChange={(e) =>
                                          onUpdateSourceField(
                                            idx,
                                            'alias',
                                            e.target.value,
                                          )
                                        }
                                      />
                                    </div>
                                    <button
                                      onClick={() => onRemoveSource(idx)}
                                      className="text-red-500 text-xs px-2 py-1"
                                    >
                                      移除
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                          <div className="text-xs text-slate-400 bg-slate-50 border border-slate-200 rounded px-3 py-2">
                            💡 表的语义就是「别名」(如"云境上海银行流水")。Agent
                            会把别名当作表定义读懂归属/银行/业务,然后用 lookup
                            等手段产出 storeId / companyId / bankAccount
                            等字段。
                          </div>
                          <label className="block text-xs text-slate-600 space-y-1">
                            <div>备注</div>
                            <input
                              className="w-full border border-slate-300 rounded px-2 py-1 text-sm"
                              value={bindingForm.remark}
                              onChange={(e) =>
                                updateForm(
                                  'financeBinding',
                                  'remark',
                                  e.target.value,
                                )
                              }
                            />
                          </label>
                          <div className="text-xs text-slate-400 flex flex-wrap gap-3">
                            {currentBinding?.updatedAt ? (
                              <span>
                                绑定上次更新:
                                {new Date(
                                  currentBinding.updatedAt,
                                ).toLocaleString()}
                              </span>
                            ) : null}
                            {currentTransform?.updatedAt ? (
                              <span className={'text-emerald-600'}>
                                DSL 已就绪 ·{' '}
                                {new Date(
                                  currentTransform.updatedAt,
                                ).toLocaleString()}
                              </span>
                            ) : (
                              <span className="text-amber-600">
                                DSL 尚未就绪 — 请用右侧 Agent 生成
                              </span>
                            )}
                          </div>
                        </div>

                        {/* 高级:Transform DSL(默认折叠) | @keyword-en transform dsl collapsed advanced */}
                        <details className="bg-white border border-slate-200 rounded-xl">
                          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900 select-none">
                            高级:Transform DSL(可让 Agent 生成,通常无需手编)
                          </summary>
                          <div className="px-4 pb-4 space-y-3 border-t border-slate-100 pt-3">
                            <textarea
                              className="w-full border border-slate-300 rounded p-2 text-xs font-mono"
                              rows={14}
                              value={bindingForm.dslText}
                              onChange={(e) =>
                                updateForm(
                                  'financeBinding',
                                  'dslText',
                                  e.target.value,
                                )
                              }
                              placeholder={
                                '// 让 Agent 在右侧自动生成,或手填后点保存'
                              }
                            />
                            <label className="block text-xs text-slate-600 space-y-1">
                              <div>解读说明</div>
                              <textarea
                                className="w-full border border-slate-300 rounded p-2 text-xs"
                                rows={2}
                                value={bindingForm.explanation}
                                onChange={(e) =>
                                  updateForm(
                                    'financeBinding',
                                    'explanation',
                                    e.target.value,
                                  )
                                }
                              />
                            </label>
                            <button
                              onClick={() =>
                                onSubmitFinanceTransform().catch((err) =>
                                  setError(err.message),
                                )
                              }
                              className="px-4 py-1.5 bg-slate-900 text-white text-xs rounded"
                            >
                              保存 DSL
                            </button>
                          </div>
                        </details>
                      </div>

                      {/* 右栏:Agent 对话 | @keyword-en finance agent chat right column */}
                      <div className="space-y-4">
                        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col h-full lg:sticky lg:top-4 lg:max-h-[calc(100vh-6rem)]">
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between mb-3">
                            <div className="min-w-0">
                              <h2 className="font-semibold text-slate-900">
                                {currentKind.label} - Agent
                              </h2>
                              <p className="text-xs text-slate-500 mt-1">
                                让 AI 读飞书字段、自动生成
                                DSL。说"读字段"/"按下面方案存"等即可。
                              </p>
                            </div>
                            <button
                              onClick={() => onClearFinanceChat(currentKind.id)}
                              className="text-xs text-slate-500 hover:text-slate-800 whitespace-nowrap shrink-0"
                            >
                              清空
                            </button>
                          </div>
                          <div className="flex-1 min-h-[20rem] border border-slate-200 rounded p-3 overflow-y-auto space-y-3 bg-slate-50">
                            {chatState.messages.length === 0 ? (
                              <div className="text-xs text-slate-400 text-center py-6">
                                发起对话:"读一下当前绑定源的字段,给我一个 DSL
                                方案"
                              </div>
                            ) : (
                              chatState.messages.map((m, i) => (
                                <div key={i} className="text-sm">
                                  <div
                                    className={
                                      'text-xs font-semibold mb-1 ' +
                                      (m.role === 'user'
                                        ? 'text-slate-700'
                                        : 'text-blue-700')
                                    }
                                  >
                                    {m.role === 'user' ? '你' : 'Finance Agent'}
                                  </div>
                                  <div
                                    className="bg-white rounded p-2 border border-slate-200 overflow-hidden break-words finance-chat-bubble"
                                    data-color-mode="light"
                                  >
                                    <MDEditor.Markdown
                                      source={toText(m.content)}
                                      style={{
                                        background: 'transparent',
                                        fontSize: 13,
                                      }}
                                    />
                                    {Array.isArray(m.tools) &&
                                    m.tools.length > 0 ? (
                                      <div className="mt-2 space-y-2">
                                        {m.tools.map((tool, toolIndex) => {
                                          const argsText =
                                            formatFinanceToolValue(
                                              tool.argsText || tool.input,
                                            );
                                          const outputText =
                                            formatFinanceToolValue(tool.output);
                                          const isDone =
                                            tool.status === 'completed';
                                          return (
                                            <div
                                              key={
                                                tool.id ||
                                                `${tool.name}-${toolIndex}`
                                              }
                                              className="rounded border border-blue-100 bg-blue-50/70 px-2 py-1.5 text-xs text-slate-700"
                                            >
                                              <div className="flex items-center justify-between gap-2">
                                                <span className="font-semibold text-blue-700">
                                                  Tool: {tool.name || 'tool'}
                                                </span>
                                                <span
                                                  className={
                                                    'rounded px-1.5 py-0.5 ' +
                                                    (isDone
                                                      ? 'bg-emerald-100 text-emerald-700'
                                                      : 'bg-amber-100 text-amber-700')
                                                  }
                                                >
                                                  {isDone ? '完成' : '运行中'}
                                                </span>
                                              </div>
                                              {argsText ? (
                                                <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-white/70 p-1 font-mono text-[11px] text-slate-600">
                                                  {argsText}
                                                </pre>
                                              ) : null}
                                              {outputText ? (
                                                <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap rounded bg-white p-1 font-mono text-[11px] text-slate-600">
                                                  {outputText}
                                                </pre>
                                              ) : null}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    ) : null}
                                    {m.role !== 'user' && m.status ? (
                                      <div className="mt-2 text-xs text-slate-500">
                                        {m.status}
                                      </div>
                                    ) : null}
                                  </div>
                                </div>
                              ))
                            )}
                            {chatState.loading ? (
                              <div className="text-xs text-slate-500 italic">
                                Agent 思考中(可能十几秒,期间会读字段 / 试跑
                                DSL)...
                              </div>
                            ) : null}
                          </div>
                          <div className="flex gap-2 mt-3">
                            <textarea
                              className="flex-1 border border-slate-300 rounded p-2 text-sm"
                              rows={2}
                              placeholder="输入消息,回车发送"
                              value={chatState.input}
                              onChange={(e) =>
                                onUpdateFinanceChatInput(
                                  currentKind.id,
                                  e.target.value,
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  if (!chatState.loading) {
                                    onSendFinanceChat(currentKind.id).catch(
                                      (err) => setError(err.message),
                                    );
                                  }
                                }
                              }}
                              disabled={chatState.loading}
                            />
                            <button
                              onClick={() =>
                                onSendFinanceChat(currentKind.id).catch((err) =>
                                  setError(err.message),
                                )
                              }
                              disabled={
                                chatState.loading ||
                                !toText(chatState.input).trim()
                              }
                              className="px-4 py-2 bg-slate-900 text-white text-sm rounded disabled:bg-slate-300"
                            >
                              发送
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 多维表批量添加弹窗 | @keyword-en bitable batch picker modal */}
                  {bitableModal.open ? (
                    <div
                      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
                      onClick={onCloseBitableModal}
                    >
                      <div
                        className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
                          <div>
                            <div className="font-semibold text-slate-900">
                              添加飞书多维表 → {currentKind.label}
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5">
                              填入 appToken
                              加载该多维表下所有数据表,勾选后批量绑定。
                            </div>
                          </div>
                          <button
                            onClick={onCloseBitableModal}
                            className="text-slate-400 hover:text-slate-700 text-lg leading-none"
                          >
                            ×
                          </button>
                        </div>
                        <div className="px-5 py-3 border-b border-slate-200 flex gap-2">
                          <input
                            className="flex-1 border border-slate-300 rounded px-2 py-1.5 text-sm font-mono"
                            placeholder="appToken(多维表 URL 中的 base/xxxx 部分)"
                            value={bitableModal.appToken}
                            onChange={(e) =>
                              setBitableModal((prev) => ({
                                ...prev,
                                appToken: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !bitableModal.loading) {
                                e.preventDefault();
                                onLoadBitableTables();
                              }
                            }}
                          />
                          <button
                            onClick={onLoadBitableTables}
                            disabled={bitableModal.loading}
                            className="px-4 py-1.5 bg-slate-900 text-white text-sm rounded disabled:bg-slate-300 whitespace-nowrap"
                          >
                            {bitableModal.loading ? '加载中…' : '加载数据表'}
                          </button>
                        </div>
                        <div className="flex-1 overflow-y-auto px-5 py-3 min-h-[200px]">
                          {bitableModal.error ? (
                            <div className="text-xs text-red-500 mb-2">
                              {bitableModal.error}
                            </div>
                          ) : null}
                          {bitableModal.tables.length === 0 ? (
                            <div className="text-center text-slate-400 text-sm py-8">
                              {bitableModal.loading
                                ? '加载中…'
                                : '尚未加载,输入 appToken 后点击右上方按钮'}
                            </div>
                          ) : (
                            (() => {
                              const existed = new Set(
                                (forms.financeBinding.sources || [])
                                  .filter((s) => s.type === 'bitable')
                                  .map(
                                    (s) =>
                                      `${toText(s.appToken).trim()}::${toText(s.tableId).trim()}`,
                                  ),
                              );
                              const token = toText(
                                bitableModal.appToken,
                              ).trim();
                              return (
                                <div className="space-y-1">
                                  {bitableModal.tables.map((t) => {
                                    const isExisted = existed.has(
                                      `${token}::${t.tableId}`,
                                    );
                                    const checked =
                                      !!bitableModal.selected[t.tableId];
                                    return (
                                      <label
                                        key={t.tableId}
                                        className={
                                          'flex items-center gap-2 px-2 py-1.5 rounded text-sm cursor-pointer ' +
                                          (isExisted
                                            ? 'bg-slate-50 text-slate-400'
                                            : 'hover:bg-slate-50')
                                        }
                                      >
                                        <input
                                          type="checkbox"
                                          checked={isExisted || checked}
                                          disabled={isExisted}
                                          onChange={() =>
                                            onToggleBitableTable(t.tableId)
                                          }
                                        />
                                        <span className="flex-1 truncate">
                                          {t.name}
                                        </span>
                                        <span className="text-xs font-mono text-slate-400">
                                          {t.tableId}
                                        </span>
                                        {isExisted ? (
                                          <span className="text-xs text-slate-400">
                                            已绑定
                                          </span>
                                        ) : null}
                                      </label>
                                    );
                                  })}
                                </div>
                              );
                            })()
                          )}
                        </div>
                        <div className="px-5 py-3 border-t border-slate-200 flex justify-end gap-2">
                          <button
                            onClick={onCloseBitableModal}
                            className="px-4 py-1.5 border border-slate-300 text-slate-700 text-sm rounded"
                          >
                            取消
                          </button>
                          <button
                            onClick={onConfirmBitableModal}
                            disabled={Object.values(
                              bitableModal.selected,
                            ).every((v) => !v)}
                            className="px-4 py-1.5 bg-slate-900 text-white text-sm rounded disabled:bg-slate-300"
                          >
                            添加{' '}
                            {
                              Object.values(bitableModal.selected).filter(
                                Boolean,
                              ).length
                            }{' '}
                            张表
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </>
              );
            })()
          : null}

        {/* 平台AI配置 | @keyword-en platform info management */}
        {activeTab === 'platform_info' ? (
          <div className="grid lg:grid-cols-1 gap-4 pb-8">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-semibold text-slate-900">
                    平台AI补充说明
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    此处的配置将作为AI补充提示，在所有LLM调用时自动注入，让AI更好地适应本平台的使用习惯。
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() =>
                      onSubmitPlatformInfo().catch((err) =>
                        setError(err.message),
                      )
                    }
                    className="px-4 py-2 bg-slate-900 text-white text-sm rounded"
                  >
                    保存配置
                  </button>
                </div>
              </div>
              {/* Markdown编辑器区域 | @keyword-en markdown editor area */}
              <div className="w-full" data-color-mode="light">
                {/* AI封面开关区域 | @keyword-en ai cover toggle area */}
                <div className="mb-3 rounded-lg border border-slate-200 p-3 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium text-slate-800">
                      是否开启AI封面
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      开启后，生成图文/图组时会优先走生图模型生成封面并入图库。
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={Boolean(forms.platformInfo.enableAiCover)}
                      onChange={(e) =>
                        setForms((prev) => ({
                          ...prev,
                          platformInfo: {
                            ...prev.platformInfo,
                            enableAiCover: e.target.checked,
                          },
                        }))
                      }
                    />
                    <span>
                      {forms.platformInfo.enableAiCover ? '已开启' : '已关闭'}
                    </span>
                  </label>
                </div>
                {isSuperAdmin(currentRole) ? (
                  <label className="mb-3 block rounded-lg border border-slate-200 p-3 text-sm text-slate-800">
                    全平台文章生成总并发上限
                    <input
                      type="number"
                      min="1"
                      max="100"
                      className="mt-2 w-full border rounded px-3 py-2 text-sm"
                      value={
                        forms.platformInfo.xhsArticleGlobalConcurrencyLimit
                      }
                      onChange={(e) =>
                        updateForm(
                          'platformInfo',
                          'xhsArticleGlobalConcurrencyLimit',
                          e.target.value,
                        )
                      }
                    />
                    <span className="mt-1 block text-xs text-slate-500">
                      所有租户正在执行的文章任务合计不会超过此值，超出的任务进入等待队列。
                    </span>
                  </label>
                ) : null}
                {isSuperAdmin(currentRole) ? (
                  <label className="mb-3 block rounded-lg border border-slate-200 p-3 text-sm text-slate-800">
                    全平台抖音生成总并发上限
                    <input
                      type="number"
                      min="1"
                      max="100"
                      className="mt-2 w-full border rounded px-3 py-2 text-sm"
                      value={
                        forms.platformInfo
                          .douyinGenerationGlobalConcurrencyLimit
                      }
                      onChange={(e) =>
                        updateForm(
                          'platformInfo',
                          'douyinGenerationGlobalConcurrencyLimit',
                          e.target.value,
                        )
                      }
                    />
                    <span className="mt-1 block text-xs text-slate-500">
                      所有租户正在执行的抖音候选脚本与分镜任务合计不会超过此值，超出的任务进入等待队列；与文章生成各算各的。
                    </span>
                  </label>
                ) : null}
                {/* 注册页业务员二维码 | @keyword-en sales wechat qrcode setting */}
                {isSuperAdmin(currentRole) ? (
                  <div className="mb-3 rounded-lg border border-slate-200 p-3 text-sm text-slate-800 space-y-2">
                    <div>
                      <div className="font-medium">注册页业务员微信二维码</div>
                      <div className="text-xs text-slate-500 mt-1">
                        用户自助注册时，填写的租户名称未入驻，注册接口直接返回此二维码与提示语。
                      </div>
                    </div>
                    <input
                      className="w-full border rounded px-3 py-2 text-sm"
                      placeholder={
                        forms.platformInfo.salesWechatQrCodeUrl.startsWith(
                          'data:',
                        )
                          ? '已上传本地图片（填写地址将覆盖）'
                          : '二维码图片地址 https://...'
                      }
                      value={
                        forms.platformInfo.salesWechatQrCodeUrl.startsWith(
                          'data:',
                        )
                          ? ''
                          : forms.platformInfo.salesWechatQrCodeUrl
                      }
                      onChange={(e) =>
                        updateForm(
                          'platformInfo',
                          'salesWechatQrCodeUrl',
                          e.target.value,
                        )
                      }
                    />
                    <div className="flex items-center gap-3">
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="text-xs"
                        onChange={(e) => {
                          onPickSalesQrCode(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                      {forms.platformInfo.salesWechatQrCodeUrl ? (
                        <button
                          type="button"
                          className="text-xs text-red-600"
                          onClick={() =>
                            updateForm(
                              'platformInfo',
                              'salesWechatQrCodeUrl',
                              '',
                            )
                          }
                        >
                          清除二维码
                        </button>
                      ) : null}
                    </div>
                    {forms.platformInfo.salesWechatQrCodeUrl ? (
                      <img
                        src={forms.platformInfo.salesWechatQrCodeUrl}
                        alt="业务员微信二维码预览"
                        className="h-32 w-32 object-contain border rounded"
                      />
                    ) : null}
                    <input
                      className="w-full border rounded px-3 py-2 text-sm"
                      maxLength={200}
                      placeholder="提示语，例如：贵公司尚未入驻，请扫码添加业务员微信"
                      value={forms.platformInfo.salesContactTip}
                      onChange={(e) =>
                        updateForm(
                          'platformInfo',
                          'salesContactTip',
                          e.target.value,
                        )
                      }
                    />
                  </div>
                ) : null}
                <MDEditor
                  height={500}
                  value={forms.platformInfo.aiPromptSupplement}
                  onChange={(val) =>
                    setForms((prev) => ({
                      ...prev,
                      platformInfo: {
                        ...prev.platformInfo,
                        aiPromptSupplement: val || '',
                      },
                    }))
                  }
                  preview="edit"
                  textareaProps={{
                    placeholder:
                      '# 平台AI补充说明\n\n在这里填写适合本平台的AI使用习惯和补充提示，支持Markdown格式：\n\n- 使用简洁的中文回复\n- 适当使用Emoji增加可读性\n- ...',
                  }}
                />
              </div>
              {platformInfo?.updatedAt ? (
                <div className="text-xs text-slate-400">
                  上次更新：{new Date(platformInfo.updatedAt).toLocaleString()}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default AdminApp;
