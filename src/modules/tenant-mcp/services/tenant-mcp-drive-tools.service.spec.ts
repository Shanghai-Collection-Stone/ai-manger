import { ZodError } from 'zod';
import type { TenantMcpPrincipal } from '../entities/tenant-mcp.entity.js';
import { McpRichToolResult, TENANT_MCP_TOOLS } from '../tenant-mcp.tools.js';
import { TenantMcpDriveToolsService } from './tenant-mcp-drive-tools.service.js';

jest.mock('../../netdisk/services/drive.service.js', () => ({
  DRIVE_BASE64_MAX_BYTES: 16,
  DriveService: class {},
}));

/** @keyword-en drive-tools-fixture, tool-dispatch */
function fixture(principal: Partial<TenantMcpPrincipal> = {}) {
  const actor = { tenantId: 't1', userId: 'member' };
  const drive = {
    resolveActor: jest.fn().mockResolvedValue(actor),
    overview: jest.fn().mockResolvedValue({ me: {} }),
    writeBinary: jest.fn().mockResolvedValue({ created: true }),
    updateMeta: jest.fn().mockResolvedValue({ updated: [{ tags: [] }] }),
    read: jest.fn(),
    search: jest.fn().mockResolvedValue({ items: [] }),
    noteHistory: jest.fn().mockResolvedValue({ items: [] }),
    noteVersion: jest.fn().mockResolvedValue({ version: 2 }),
    editNote: jest.fn().mockResolvedValue({ version: 3 }),
  };
  const data = {
    resolveMany: jest.fn().mockResolvedValue([{ ref: 'douyin-topic/12' }]),
    searchReferences: jest.fn().mockResolvedValue({
      items: [{ ref: 'article/5', type: 'article', source: '文章库', title: '探店攻略' }],
      hasMore: false,
    }),
  };
  const links = {
    capture: jest.fn().mockResolvedValue({
      ref: 'link/665f00000000000000000001',
      embed: '![[data:link/665f00000000000000000001]]',
      card: { ref: 'link/665f00000000000000000001', found: true, title: '网页' },
      reused: false,
    }),
  };
  const insights = {
    workspaces: jest.fn().mockResolvedValue({ items: [] }),
    start: jest.fn().mockResolvedValue({ id: 'run', status: 'running' }),
    get: jest.fn().mockResolvedValue({ id: 'run', status: 'done' }),
  };
  const service = new TenantMcpDriveToolsService(
    drive as never,
    data as never,
    links as never,
    insights as never,
  );
  const caller: TenantMcpPrincipal = {
    tenantId: 't1',
    endpointId: 'e1',
    keyId: 'k1',
    permissions: Object.keys(TENANT_MCP_TOOLS),
    userId: 'creator',
    username: 'creator',
    ...principal,
  };
  return { service, drive, data, links, insights, actor, caller };
}

describe('Amber MCP 工具分发', () => {
  it('Amber 工具共 27 个，旧 drive_ 与 memory_ 工具全部下线', () => {
    expect(
      Object.keys(TENANT_MCP_TOOLS).filter((name) =>
        name.startsWith('amber_'),
      ),
    ).toHaveLength(27);
    expect(
      Object.keys(TENANT_MCP_TOOLS).filter(
        (name) => name.startsWith('drive_') || name.startsWith('memory_'),
      ),
    ).toHaveLength(0);
  });

  it('身份取密钥上的网盘身份，没有时用创建人', async () => {
    const bound = fixture({ driveMemberId: 'member' });
    await bound.service.execute(bound.caller, 'amber_overview', {});
    expect(bound.drive.resolveActor).toHaveBeenCalledWith(
      't1',
      'member',
      'mcp',
    );
    const plain = fixture();
    await plain.service.execute(plain.caller, 'amber_overview', {});
    expect(plain.drive.resolveActor).toHaveBeenCalledWith(
      't1',
      'creator',
      'mcp',
    );
  });

  it('amber_data 按密钥身份的租户解析业务数据引用', async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.caller, 'amber_data', {
        refs: ['douyin-topic/12'],
      }),
    ).resolves.toEqual({ items: [{ ref: 'douyin-topic/12' }] });
    // AI 读引用要全文
    expect(f.data.resolveMany).toHaveBeenCalledWith('t1', ['douyin-topic/12'], {
      full: true,
    });
    await expect(
      f.service.execute(f.caller, 'amber_data', { refs: [] }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('参数严格校验，不能夹带租户或用户', async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.caller, 'amber_search', {
        tags: ['方案'],
        tenantId: 'other',
      }),
    ).rejects.toBeInstanceOf(ZodError);
    await f.service.execute(f.caller, 'amber_search', { tags: ['方案'] });
    expect(f.drive.search).toHaveBeenCalledWith(
      f.actor,
      expect.objectContaining({ tags: ['方案'], match: 'all', limit: 30 }),
    );
  });

  it('base64 上传先严格解码并限制大小，再交给网盘服务', async () => {
    const f = fixture();
    await f.service.execute(f.caller, 'amber_attach_base64', {
      path: '/成员/张三/a.txt',
      base64: Buffer.from('hello').toString('base64'),
      tags: ['方案'],
    });
    const input = f.drive.writeBinary.mock.calls[0][1];
    expect(input.data.toString()).toBe('hello');
    expect(input.tags).toEqual(['方案']);
    expect(input).not.toHaveProperty('base64');
    await expect(
      f.service.execute(f.caller, 'amber_attach_base64', {
        path: '/a.bin',
        base64: Buffer.alloc(32).toString('base64'),
      }),
    ).rejects.toThrow('INVALID_UPLOAD_SIZE_OR_BASE64');
  });

  it('可以传空数组清空图片的标签', async () => {
    const f = fixture();
    const input = { paths: ['/成员/张三/门店.png'], setTags: [] };
    await expect(
      f.service.execute(f.caller, 'amber_update_meta', input),
    ).resolves.toEqual({ updated: [{ tags: [] }] });
    expect(f.drive.updateMeta).toHaveBeenCalledWith(f.actor, input);
  });

  it('读图片时缩略图走图片内容块，文本结果里只留尺寸', async () => {
    const f = fixture();
    f.drive.read.mockResolvedValue({
      file: { path: '/a.png' },
      image: { data: 'QUJD', mimeType: 'image/jpeg', width: 10, height: 5 },
      hint: 'x',
    });
    const result = await f.service.execute(f.caller, 'amber_read', {
      path: '/a.png',
    });
    expect(result).toBeInstanceOf(McpRichToolResult);
    const rich = result as McpRichToolResult;
    expect(rich.images).toEqual([{ data: 'QUJD', mimeType: 'image/jpeg' }]);
    expect(JSON.stringify(rich.data)).not.toContain('QUJD');
    expect(rich.data).toMatchObject({ image: { width: 10, height: 5 } });
  });

  it('amber_insight_* 用密钥身份列母选题、发起分析与读结果；工作区写法不对直接拒绝', async () => {
    const f = fixture();
    await f.service.execute(f.caller, 'amber_insight_workspaces', {});
    expect(f.insights.workspaces).toHaveBeenCalledWith(f.actor);
    const run = (await f.service.execute(f.caller, 'amber_insight_run', {
      workspace: 'xhs-topic/8',
    })) as { id: string; hint: string };
    expect(run.id).toBe('run');
    expect(run.hint).toContain('amber_insight_get');
    expect(f.insights.start).toHaveBeenCalledWith(f.actor, {
      workspace: 'xhs-topic/8',
    });
    await expect(
      f.service.execute(f.caller, 'amber_insight_run', {
        workspace: 'article/8',
      }),
    ).rejects.toBeInstanceOf(ZodError);
    const id = '665f00000000000000000001';
    await f.service.execute(f.caller, 'amber_insight_get', { id });
    expect(f.insights.get).toHaveBeenCalledWith(f.actor, id);
  });

  it('amber_history 带 version 时读那一版全文，否则列历史', async () => {
    const f = fixture();
    await f.service.execute(f.caller, 'amber_history', { path: '/a.md' });
    expect(f.drive.noteHistory).toHaveBeenCalledWith(
      f.actor,
      expect.objectContaining({ path: '/a.md' }),
    );
    await f.service.execute(f.caller, 'amber_history', {
      path: '/a.md',
      version: 2,
    });
    expect(f.drive.noteVersion).toHaveBeenCalledWith(f.actor, {
      path: '/a.md',
      version: 2,
    });
  });

  it('amber_edit 校验替换列表后交给笔记服务', async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.caller, 'amber_edit', { path: '/a.md', edits: [] }),
    ).rejects.toBeInstanceOf(ZodError);
    await f.service.execute(f.caller, 'amber_edit', {
      path: '/a.md',
      edits: [{ oldText: 'a', newText: 'b' }],
    });
    expect(f.drive.editNote).toHaveBeenCalledWith(
      f.actor,
      expect.objectContaining({ path: '/a.md' }),
    );
  });

  it('amber_ref_search 找图文视频网页，每条带可直接写进笔记的 embed', async () => {
    const f = fixture();
    const result = (await f.service.execute(f.caller, 'amber_ref_search', {
      kind: 'article',
      keyword: '探店',
    })) as { items: Array<{ ref: string; embed: string }> };
    expect(f.data.searchReferences).toHaveBeenCalledWith('t1', {
      kind: 'article',
      keyword: '探店',
      limit: 10,
      offset: 0,
    });
    expect(result.items[0]).toMatchObject({
      ref: 'article/5',
      embed: '![[data:article/5]]',
    });
    await expect(
      f.service.execute(f.caller, 'amber_ref_search', { kind: 'audio' }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('amber_ref_link 用密钥身份抓外网链接，结果带全文；不是链接的参数直接拒绝', async () => {
    const f = fixture();
    const result = (await f.service.execute(f.caller, 'amber_ref_link', {
      url: 'https://example.com/post',
    })) as { embed: string; hint: string };
    expect(f.links.capture).toHaveBeenCalledWith(
      't1',
      'member',
      { url: 'https://example.com/post', refresh: false },
      { full: true },
    );
    expect(result.embed).toBe('![[data:link/665f00000000000000000001]]');
    expect(result.hint).toMatch(/amber_edit/);
    await expect(
      f.service.execute(f.caller, 'amber_ref_link', { url: 'not a url' }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('amber_read 读笔记时附上正文里引用的摘要（不带全文）', async () => {
    const f = fixture();
    f.drive.read.mockResolvedValue({
      file: { path: '/团队知识/探店.md' },
      content: '参考：\n![[data:article/5]]\n`![[data:video/9]]` 是代码不算\n[[data:link/665f00000000000000000001|那篇网页]]',
    });
    f.data.resolveMany.mockResolvedValue([
      { ref: 'article/5', found: true, label: '文章库文章', title: '探店攻略', excerpt: '开头' },
      {
        ref: 'link/665f00000000000000000001',
        found: true,
        label: '网页',
        title: '那篇网页',
        url: 'https://example.com/post',
      },
    ]);
    const result = (await f.service.execute(f.caller, 'amber_read', {
      path: '/团队知识/探店.md',
    })) as { references: Array<Record<string, unknown>> };
    expect(f.data.resolveMany).toHaveBeenCalledWith('t1', [
      'article/5',
      'link/665f00000000000000000001',
    ]);
    expect(result.references).toEqual([
      { ref: 'article/5', found: true, label: '文章库文章', title: '探店攻略', excerpt: '开头' },
      {
        ref: 'link/665f00000000000000000001',
        found: true,
        label: '网页',
        title: '那篇网页',
        url: 'https://example.com/post',
      },
    ]);
    f.drive.read.mockResolvedValue({ file: { path: '/a.md' }, content: '没有引用' });
    f.data.resolveMany.mockClear();
    const plain = (await f.service.execute(f.caller, 'amber_read', {
      path: '/a.md',
    })) as Record<string, unknown>;
    expect(plain.references).toBeUndefined();
    expect(f.data.resolveMany).not.toHaveBeenCalled();
  });
});
