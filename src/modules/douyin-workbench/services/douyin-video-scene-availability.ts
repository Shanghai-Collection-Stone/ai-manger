import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  DOUYIN_SCENE_STYLES,
  type DouyinSceneStyle,
} from '../entities/douyin-workbench.entity.js';

/** 启用清单的文件名：下划线开头，不会被当成模板读 */
const ENABLED_FILE = '_enabled.json';

/**
 * @description 现在启用的版式：预设模板 ID（按顺序，第一个是默认模板；`undefined` 表示全部启用）与内置风格。没列出的保留在代码和目录里，只是不用。
 * @keyword-cn 版式启用清单, 默认模板
 * @keyword-en scene-availability, default-template
 */
export interface DouyinSceneAvailability {
  templates?: readonly string[];
  styles: readonly DouyinSceneStyle[];
}

/**
 * @description 预设模板文件所在目录：源码与编译产物里模块目录下的 `scene-templates/`，找不到时按工作目录找（打包脚本、预览）。
 * @keyword-cn 模板目录, 预设文件位置
 * @keyword-en template-dir, preset-files
 * @returns 第一个存在的目录，都不存在时为 undefined。
 */
export function resolveSceneTemplateDir(): string | undefined {
  const candidates = [
    join(__dirname, '..', 'scene-templates'),
    join(
      process.cwd(),
      'src',
      'modules',
      'douyin-workbench',
      'scene-templates',
    ),
    join(
      process.cwd(),
      'dist',
      'modules',
      'douyin-workbench',
      'scene-templates',
    ),
  ];
  return candidates.find((dir) => existsSync(dir));
}

let cached: { signature: string; value: DouyinSceneAvailability } | null = null;

/**
 * @description 读启用清单 `scene-templates/_enabled.json`：`templates` 是启用的预设模板 ID，`styles` 是启用的内置风格，某一项没写就是那一类全部启用；
 *   没有这个文件或写坏了时全部启用。按修改时间缓存，改了不用重启。
 * @keyword-cn 读启用清单, 停用模板
 * @keyword-en read-scene-availability, disabled-templates
 * @param dir 模板目录（缺省按 `resolveSceneTemplateDir`）。
 * @returns 启用的模板与风格。
 */
export function sceneAvailability(
  dir = resolveSceneTemplateDir(),
): DouyinSceneAvailability {
  const everything: DouyinSceneAvailability = { styles: DOUYIN_SCENE_STYLES };
  if (!dir) return everything;
  const file = join(dir, ENABLED_FILE);
  try {
    const signature = `${file}:${statSync(file).mtimeMs}`;
    if (cached?.signature === signature) return cached.value;
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<
      string,
      unknown
    >;
    const value: DouyinSceneAvailability = {
      ...(Array.isArray(raw?.templates)
        ? {
            templates: raw.templates.filter(
              (id): id is string => typeof id === 'string',
            ),
          }
        : {}),
      styles: Array.isArray(raw?.styles)
        ? DOUYIN_SCENE_STYLES.filter((style) =>
            (raw.styles as unknown[]).includes(style),
          )
        : DOUYIN_SCENE_STYLES,
    };
    cached = { signature, value };
    return value;
  } catch {
    return everything;
  }
}
