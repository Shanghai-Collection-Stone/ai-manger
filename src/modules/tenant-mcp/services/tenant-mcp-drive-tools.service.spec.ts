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
    read: jest.fn(),
    search: jest.fn().mockResolvedValue({ items: [] }),
    noteHistory: jest.fn().mockResolvedValue({ items: [] }),
    noteVersion: jest.fn().mockResolvedValue({ version: 2 }),
    editNote: jest.fn().mockResolvedValue({ version: 3 }),
  };
  const data = {
    resolveMany: jest.fn().mockResolvedValue([{ ref: 'douyin-topic/12' }]),
  };
  const service = new TenantMcpDriveToolsService(drive as never, data as never);
  const caller: TenantMcpPrincipal = {
    tenantId: 't1',
    endpointId: 'e1',
    keyId: 'k1',
    permissions: Object.keys(TENANT_MCP_TOOLS),
    userId: 'creator',
    username: 'creator',
    ...principal,
  };
  return { service, drive, data, actor, caller };
}

describe('团队记忆 MCP 工具分发', () => {
  it('团队记忆工具共 22 个，旧 drive_ 工具全部下线', () => {
    expect(
      Object.keys(TENANT_MCP_TOOLS).filter((name) =>
        name.startsWith('memory_'),
      ),
    ).toHaveLength(22);
    expect(
      Object.keys(TENANT_MCP_TOOLS).filter((name) => name.startsWith('drive_')),
    ).toHaveLength(0);
  });

  it('身份取密钥上的网盘身份，没有时用创建人', async () => {
    const bound = fixture({ driveMemberId: 'member' });
    await bound.service.execute(bound.caller, 'memory_overview', {});
    expect(bound.drive.resolveActor).toHaveBeenCalledWith(
      't1',
      'member',
      'mcp',
    );
    const plain = fixture();
    await plain.service.execute(plain.caller, 'memory_overview', {});
    expect(plain.drive.resolveActor).toHaveBeenCalledWith(
      't1',
      'creator',
      'mcp',
    );
  });

  it('memory_data 按密钥身份的租户解析业务数据引用', async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.caller, 'memory_data', {
        refs: ['douyin-topic/12'],
      }),
    ).resolves.toEqual({ items: [{ ref: 'douyin-topic/12' }] });
    expect(f.data.resolveMany).toHaveBeenCalledWith('t1', ['douyin-topic/12']);
    await expect(
      f.service.execute(f.caller, 'memory_data', { refs: [] }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('参数严格校验，不能夹带租户或用户', async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.caller, 'memory_search', {
        tags: ['方案'],
        tenantId: 'other',
      }),
    ).rejects.toBeInstanceOf(ZodError);
    await f.service.execute(f.caller, 'memory_search', { tags: ['方案'] });
    expect(f.drive.search).toHaveBeenCalledWith(
      f.actor,
      expect.objectContaining({ tags: ['方案'], match: 'all', limit: 30 }),
    );
  });

  it('base64 上传先严格解码并限制大小，再交给网盘服务', async () => {
    const f = fixture();
    await f.service.execute(f.caller, 'memory_attach_base64', {
      path: '/成员/张三/a.txt',
      base64: Buffer.from('hello').toString('base64'),
      tags: ['方案'],
    });
    const input = f.drive.writeBinary.mock.calls[0][1];
    expect(input.data.toString()).toBe('hello');
    expect(input).not.toHaveProperty('base64');
    await expect(
      f.service.execute(f.caller, 'memory_attach_base64', {
        path: '/a.bin',
        base64: Buffer.alloc(32).toString('base64'),
      }),
    ).rejects.toThrow('INVALID_UPLOAD_SIZE_OR_BASE64');
  });

  it('读图片时缩略图走图片内容块，文本结果里只留尺寸', async () => {
    const f = fixture();
    f.drive.read.mockResolvedValue({
      file: { path: '/a.png' },
      image: { data: 'QUJD', mimeType: 'image/jpeg', width: 10, height: 5 },
      hint: 'x',
    });
    const result = await f.service.execute(f.caller, 'memory_read', {
      path: '/a.png',
    });
    expect(result).toBeInstanceOf(McpRichToolResult);
    const rich = result as McpRichToolResult;
    expect(rich.images).toEqual([{ data: 'QUJD', mimeType: 'image/jpeg' }]);
    expect(JSON.stringify(rich.data)).not.toContain('QUJD');
    expect(rich.data).toMatchObject({ image: { width: 10, height: 5 } });
  });

  it('memory_history 带 version 时读那一版全文，否则列历史', async () => {
    const f = fixture();
    await f.service.execute(f.caller, 'memory_history', { path: '/a.md' });
    expect(f.drive.noteHistory).toHaveBeenCalledWith(
      f.actor,
      expect.objectContaining({ path: '/a.md' }),
    );
    await f.service.execute(f.caller, 'memory_history', {
      path: '/a.md',
      version: 2,
    });
    expect(f.drive.noteVersion).toHaveBeenCalledWith(f.actor, {
      path: '/a.md',
      version: 2,
    });
  });

  it('memory_edit 校验替换列表后交给笔记服务', async () => {
    const f = fixture();
    await expect(
      f.service.execute(f.caller, 'memory_edit', { path: '/a.md', edits: [] }),
    ).rejects.toBeInstanceOf(ZodError);
    await f.service.execute(f.caller, 'memory_edit', {
      path: '/a.md',
      edits: [{ oldText: 'a', newText: 'b' }],
    });
    expect(f.drive.editNote).toHaveBeenCalledWith(
      f.actor,
      expect.objectContaining({ path: '/a.md' }),
    );
  });
});
