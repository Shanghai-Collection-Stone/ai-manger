# 预设版式模板

探店视频（从门店开始、从脚本开始都用）的版式模板。每个 `.json` 文件定义一套版式，文件名就是模板 ID，只能用小写字母、数字和短横线，例如 `cream-journal.json`。加模板只需要新增文件，不用改代码。

- **现在启用哪些**：看 `_enabled.json`，没列出的模板文件照样留在目录里，只是不用（不出现在下拉框里，AI 也挑不到）。
  - `templates`：启用的模板 ID，第一个是默认模板。现在只有 `top-bottom`（上下模板）。
  - `styles`：启用的内置风格（`white` `brand` `overlay` `cinema` `film` `vlog` `scrapbook` `pop`），现在全部停用。
  - 想恢复哪一套，把它的 ID 加回对应的列表即可，不用改代码、不用重启。**新加的模板也要列进来才会用**。某一项整个删掉，就是那一类全部启用。
  - 已经按停用的模板排过的视频，下次拼接成片时自动换成默认模板；已经拼好的成片不受影响。
  - 只启用一套模板时，没有可挑的，AI 写脚本时不再挑模板。
- **AI 怎么用**：写脚本时（批量生成候选，或在工作区点「AI 写脚本」），AI 会读到每份模板的名字、适合的题材和描述，只在某份模板明显合适时才选用（存进 `storeVisit.sceneTemplate`）：从门店开始看门店的品类与氛围，从脚本开始看脚本题材。已经定了模板或排过版的脚本，重写时不再换。之后排版按这份模板排，导演会按 `scriptHint` 写标题和小字。
- **用户怎么换**：在视频制作页的「风格」下拉框里选另一份预设模板，或选一种内置风格。手动选的优先级最高。
- **改了什么时候生效**：模板按文件修改时间缓存，文件一改，下次读取就生效，不用重启。已经排过版的视频，下次排版时会按新内容重排。
- **不想让 AI 选到的草稿**：文件名以 `_` 开头即可（例如 `_draft.json`），不会被读取。
- **会动的写法**：底图 `live`、标题 `cascade`、贴纸 `pop` 由桌面端合成时做，要新版桌面端；旧版不认，照旧只有入场、之后静止。
- **写错了会怎样**：`_enabled.json` 不存在或写坏了，当作全部启用。缺 `name` 或 `description`、JSON 解析失败、ID 不合规的文件会被跳过。数字超出范围会被压到允许范围内；颜色和选项值认不出时用默认值。
- **自查**：`npx jest douyin-video-scene-template` 会检查目录下每份模板都能读取，并且杂志页、满屏章节、出镜人、宫格四种版式都排得出来。

画布是 1080×1920，坐标单位是像素。字幕区从 y=1536 开始。文字元素（`page`、`tag` 等）的下边缘不会压进字幕区，左右也不会出画布；装饰没有这条限制，按写的位置摆。

## 顶层字段

| 字段 | 说明 |
| --- | --- |
| `name` | **必填**。名字，最多 12 字，显示在下拉框和脚本草稿上 |
| `description` | **必填**。气质描述，最多 120 字，AI 靠它判断合不合适 |
| `suits` | 适合的题材，最多 10 个，例如 `["咖啡", "甜品"]` |
| `scriptHint` | 标题和小字该怎么写，会交给导演 |
| `order` | 在列表里的排序，越小越靠前，默认 100 |
| `base` | 最接近的内置风格：`white` `brand` `overlay` `cinema` `film` `vlog` `scrapbook` `pop`。用来决定宫格段的布局，模板文件被删时也按它兜底 |
| `tone` | 字幕色调：`dark`（深色字，适合浅底）或 `light`（浅色字，适合深底） |
| `pageOnly` | `true` 时每段都排成同一种页面（标题 + 视频窗口 + 小字），不用满屏互切和宫格，导演也只写标题和小字；人物讲解段照旧整段满屏 |
| `transition` | 段与段之间的转场：`{ "type": "slideup" \| "fadeblack" \| "fade", "duration": 0.2～1.2 }` |
| `colors` | 给颜色起名字，最多 12 个，例如 `{ "paper": "#F7F0E6" }`，其他地方就能写 `"paper"`。名字不能和内置颜色词重名（`ink`、`white`、`black`、`accent` 系列），重名的会被忽略 |
| `background` | 页面底，见下文 |
| `window` | 照片窗口，见下文 |
| `title` | 大标题，见下文 |
| `page` | 杂志页上的文字元素，最多 8 个 |
| `decorations` | 装饰，最多 16 个 |
| `tag` | 满屏段（照片铺满整屏的段落）左上角的章节标签 |
| `presenter` | 出镜人标签 |
| `label` | 宫格格子上的地点标签 |

## 颜色写法

颜色字段都可以写成下面任意一种：

- `#RRGGBB`
- `colors` 里起的名字
- `ink`：深色字
- `white`、`black`
- 按照片主色推出来的颜色：`accent`（主色）、`accent-deep`（深）、`accent-paper`（浅纸色）、`accent-sticker`（贴纸色）、`accent-pop`（跳色）

用 `accent-*` 时，模板会跟着每家店的照片变色；全用固定色时，所有店都是同一套配色。

## 字体

所有 `font` 字段都可以用这些值：

| 值 | 字体 |
| --- | --- |
| `bold` | 思源黑体粗 |
| `medium` | 思源黑体中 |
| `serif` | 思源宋体 |
| `kai` | 霞鹜文楷 |
| `brush` | 马善政毛笔 |
| `hand` | 站酷快乐体 |
| `chunky` | 站酷庆科黄油体 |

`brush` 和 `chunky` 没有「·」字形，排版时会自动换成「•」。

## background

```json
"background": { "color": "paper", "pattern": "grid", "patternColor": "cocoa", "patternAlpha": 0.07, "gap": 44 }
```

- `pattern`：纸纹，可选 `none` `dots` `grid` `lines`
- `gap`：纹路间距，16～120
- `photo`：写了就用这段照片模糊后做底，例如 `"photo": { "blur": 60, "brightness": 0.35 }`。适合想要沉浸感的暗色版式。再加 `"live": true`，成片里换成正在播放的视频自己的模糊画面并缓慢漂移（有纸纹或相纸时不生效）

## window

照片窗口放在标题块下方。

- `side`：左右留白
- `gap`：离标题多远，可以是负数，让照片压到标题下面
- `bottom`：窗口最多到哪一行
- `fit`：`fit` 按照片比例放，`fill` 铺满整个窗口区
- `maxRatio`：横图最扁到多少（宽÷高），防止横图被压成一条
- `minRatio`：竖图最窄到多少（宽÷高），更窄的裁掉上下
- `center`：`true` 时在空间里竖向居中
- `reveal`：`false` 时窗口不做从上往下展开的入场，视频从第一帧就在（旧版桌面端不认这一项，照旧展开）
- `card`：相纸边框，例如 `{ "color": "white", "inset": 22, "foot": 104, "shadow": true }`
  - `inset`：相纸边宽
  - `foot`：相纸下沿额外加高，像拍立得
  - `backing`：在后面斜垫一张纸，例如 `{ "color": "blush", "tilt": -4, "dx": -28, "dy": 12 }`

## title

- `font`：字体
- `max`：最大字号，40～200。字太长时会自动缩小
- `top`：第一行位置
- `step`：行距
- `side`：左右边距
- `align`：`left` 或 `center`
- `fill`：字色
- `stroke` / `strokeWidth`：描边颜色和粗细
- `shadow`：硬投影，例如 `{ "dx": 6, "dy": 8, "color": "black", "alpha": 0.35 }`
- `tilt`：整体倾斜，-12～12 度
- `stagger`：第二行向右错开多少
- `spacing`：字间距
- `motion`：`cascade` 时标题逐字弹入，之后每 3 秒左右起一次波浪；有描边、荧光笔底或倾斜的标题不生效
- `hug`：`true` 时标题贴着照片窗口往上排，`top` 变成两行标题时的最高位置；窗口中心固定，不随标题行数和画面比例跳动
- `highlight`：荧光笔底色，例如 `{ "color": "butter", "alpha": 0.95, "height": 0.42 }`，`height` 是占字高的比例

## 文字元素（page / tag / presenter / label）

```json
{ "kind": "pin", "text": "{caption}", "font": "hand", "size": 32, "color": "cocoa", "fill": "white",
  "stroke": "cocoa", "strokeWidth": 3, "tilt": -3, "maxWidth": 520,
  "at": "card-bottom-left", "align": "top-left", "dx": -30, "dy": -64, "delay": 0.8, "enter": "rise" }
```

| 字段 | 说明 |
| --- | --- |
| `kind` | `text` 纯文字、`sticker` 胶囊贴纸、`pin` 带定位针的贴纸、`bubble` 对话气泡 |
| `text` | 文字内容，可以用占位，见下文 |
| `size` / `color` / `fill` | 字号（16～140）、字色、底色（`text` 类型没有底色） |
| `stroke` / `strokeWidth` | 贴纸描边 |
| `alpha` / `spacing` / `radius` | 透明度、字间距、圆角 |
| `tilt` | 倾斜，-20～20 度 |
| `maxWidth` | 最宽多少，超出会缩小字号 |
| `at` / `align` / `dx` / `dy` | 摆放位置，见下文 |
| `delay` / `enter` | 第几秒出现，以及出现方式：`fade` 淡入或 `rise` 上浮 |
| `motion` | `pop` 时从中心弹出来，之后隔几秒轻轻跳两下 |

占位符会换成这段的内容：

- `{brand}`：店名
- `{no}`：段号
- `{label}`：地点短名
- `{caption}`：图下小字
- `{en}`：英文小字
- `{presenter}`：出镜人

用到 `{caption}`、`{en}` 或 `{presenter}` 而这段没有这项内容时，整个元素不排。

## 装饰（decorations）

| `kind` | 是什么 | 常用字段 |
| --- | --- | --- |
| `sparkle` | 四角闪光 | `size` `color`，`ink` 和 `strokeWidth` 是轮廓 |
| `star` | 五角星 | 同上 |
| `sun` | 小太阳 | 同上 |
| `tape` | 胶带 | `size` 是长度，`height` 是宽度，`alpha` 半透明 |
| `pin` | 定位针 | `size` `color` |
| `squiggle` | 波浪线 | `size` 是长度，`strokeWidth` |
| `splatter` | 颜料点 | `size` `count` |
| `stripes` | 斜纹块 | `size` `height` `color` |
| `heart` | 爱心 | `size` `color` `ink` |
| `circle` | 圆点；写 `strokeWidth` 就是圆环 | `size` `color` |
| `line` | 细线 | `size` 是长度，`height` 是粗细 |
| `word` | 一个大字或一个词，可以半透明 | `text`（必填，最多 16 字）、`font` `size` `alpha` |

所有装饰都可以写 `tilt`、`at`、`align`、`dx`、`dy`、`delay`、`enter`。

## 摆放：at + align + dx / dy

`at` 是锚点，可选：

- 画布四角：`canvas-top-left` `canvas-top-right` `canvas-bottom-left` `canvas-bottom-right`
- 画布上下边中点：`canvas-top-center` `canvas-bottom-center`（居中排版用，例如居中的店名）
- 照片窗口四角：`window-top-left` `window-top-right` `window-bottom-left` `window-bottom-right`
- 照片窗口上下边中点：`window-top-center` `window-bottom-center`
- 相纸下沿两角与中点：`card-bottom-left` `card-bottom-right` `card-bottom-center`（没有相纸时用窗口的）
- `title-end`：标题第一行末尾
- `title-above`：标题块上方
- `title-below`：标题块下方
- `brand-end`：店名贴纸后面（需要 `page` 里有写 `{brand}` 的元素）

`align` 决定元素的哪个角落在锚点上，可选 `top-left` `top-center` `top-right` `center` `bottom-left` `bottom-center` `bottom-right`。

不写 `align` 时按锚点推断：

- 锚点在右边，元素右对齐
- 锚点在下边，元素下对齐
- 锚点在边的中点，元素水平居中
- 标题居中时，`title-below` 居中对齐

`dx` / `dy` 是在对齐之后再挪的距离。

## 怎么加一套新模板

1. 复制一份最接近的现有模板，改文件名作为新 ID。
2. 先改 `name`、`description`、`suits` 和 `scriptHint`。AI 只看这几项来决定选不选，要写清楚气质和适合的题材，跟其他模板拉开区别。
3. 再调颜色、窗口、标题和装饰。
4. 跑 `npx jest douyin-video-scene-template` 确认能读、能排。
5. 把 ID 加进 `_enabled.json` 的 `templates`。
6. 生成一条探店视频看实际效果。也可以在视频制作页的「风格」下拉框里手动选这份模板，重排已有的视频来看。

现有模板（只有 `top-bottom` 启用，其余保留备用）：

| 文件 | 名字 | 气质 |
| --- | --- | --- |
| `top-bottom` | 上下模板 | 视频满宽放中间，上方店名和大标题，下方一行卖点，背景是视频自己的模糊画面，标题和卖点会动，干净直接 |
| `cream-journal` | 奶油手帐 | 方格纸、白边相片垫粉纸、手写标题配荧光笔和胶带，温柔日常 |
| `city-magazine` | 城市画报 | 米色纸面、细线刊头、宋体大标题和英文副标，克制有格调 |
| `night-neon` | 夜色霓虹 | 深紫网格底、霓虹粉相框、胖字标题带描边和光晕，夜生活 |
| `picnic-green` | 草地野餐 | 浅草绿点格底、居中楷体标题、带投影的白边相框，户外清新 |
| `bold-poster` | 撞色海报 | 柠檬黄底、照片铺满加黑粗边、胖字标题带描边和硬投影，热闹抢眼 |
| `vintage-newspaper` | 复古报纸 | 米黄新闻纸、双线报头、加粗宋体头条、红色圆章，怀旧有故事 |
| `film-diary` | 胶片日记 | 暗房深棕底、奶白边胶片照、琥珀色帧号，安静有情绪 |
| `chinese-red` | 国潮红金 | 朱红底金点纹、居中毛笔金字、描金相框和印章，喜庆有中国味 |
| `black-gold` | 黑金质感 | 纯黑底、细金线相框、象牙白宋体居中，高级有仪式感 |
| `tech-hud` | 科技取景框 | 深蓝黑网格、青色取景框四角、REC 与机位号，酷、科技 |
| `retro-vhs` | 复古录像带 | 扫描线暗底、4:3 画幅、红青错位重影标题、PLAY 与频道号，复古好玩 |
| `comic-pop` | 漫画分镜 | 白底网点、黑粗框配红色错位投影、荧光底胖字标题和对话气泡，搞笑有梗 |
| `travel-postcard` | 旅行明信片 | 信纸横线底、白边照片、楷体标题、邮票与邮戳，像旅途寄回的明信片 |
| `chalk-menu` | 黑板菜单 | 墨绿黑板、粉笔手写标题、木框照片和黄色价签，餐厅今日推荐 |
| `summer-soda` | 夏日汽水 | 汽水蓝气泡底、蓝描边白胖字、柠檬黄垫纸、小太阳和胶带，清爽夏天 |
| `japanese-minimal` | 日系留白 | 米白大留白、小号宋体居中、抹茶绿圆点与细竖线，安静克制 |
