# YSUMC 官网飞书 CMS 接入方案

> 文档版本：4.1
> 更新日期：2026-12-02  
> 方案状态：技术设计 / 待 PoC 验证  
> 技术范围：飞书 Wiki、飞书 Docx OpenAPI、Node.js、Nuxt Content v3、Vue 3、GitHub Actions、GitHub Releases、腾讯云 COS

---

## 1. 方案结论

### 1.1 推荐架构：Nuxt Content Custom Source 直接读取飞书

不再设置独立的 `sync-feishu.ts` 前置命令，也不先把飞书内容写入仓库的 `content/` 目录。将飞书 API 读取集成到 Nuxt Content v3 的自定义 Collection Source 中：Nuxt Content 在构建并索引 Collection 时调用 `prepare()`，由它完成缓存恢复、Wiki 目录读取、Docx Block 获取、资源处理和内容标准化；随后 `getKeys()` 与 `getItem()` 向 Nuxt Content 提供虚拟 JSON/YAML 内容。

```text
GitHub Actions
    │
    ├── pnpm install
    ├── pnpm typecheck
    └── pnpm generate
           │
           ▼
      Nuxt Content v3
           │
           ▼
      defineCollectionSource()
           │
           ├── prepare()
           │     ├── 恢复 GitHub Release 中的逐文档缓存
           │     ├── 读取飞书 Wiki 发布区目录树
           │     ├── 比较 Wiki 节点 obj_edit_time 与逐文档缓存
           │     ├── 只获取新增或变化文档的 Docx Blocks
           │     ├── 规范化 Block 数据、校验 Schema
           │     ├── 下载新增媒体、计算 SHA-256、上传 COS
           │     └── 形成内存快照和候选缓存
           │
           ├── getKeys()
           │     └── 返回 Page / Data Collection 的虚拟文件路径
           │
           └── getItem(key)
                 └── 从准备好的快照返回 JSON/YAML 字符串
                        │
                        ▼
                 Nuxt Content Parser / Schema
                        │
                        ▼
                 Nuxt Content 数据库
                        │
                        ▼
                 Vue 页面 + Block Renderer
                        │
                        ▼
                 Nuxt Generate → Verify → COS/CDN
                        │
                        ▼
                 部署成功后，GitHub Actions 发布新缓存 Release
```

这里的 `prepare()` 是 Nuxt Content Collection Source 的构建期准备生命周期，不是 Nitro 运行时 API 路由，也不是网站访客请求时触发。飞书 API 只在内容被构建/索引时调用；最终网站仍是纯静态产物，访客不连接飞书。

### 1.2 核心原则：复用框架，只写适配

| 能力 | 优先使用 | 需要自行实现的部分 |
|---|---|---|
| 飞书认证与 API | 官方 `@larksuiteoapi/node-sdk` | 业务权限、错误诊断、少量接口适配 |
| 飞书目录与文档读取 | Wiki / Docx / Drive OpenAPI | 发布根节点遍历、分页完整性检查 |
| 构建期远程内容源 | Nuxt Content `defineCollectionSource()` | `prepare/getKeys/getItem` 的业务实现 |
| 内容索引与查询 | Nuxt Content JSON `page` / `data` Collection | Collection Schema 和字段约定 |
| 页面导航 | `queryCollectionNavigation()`、`.navigation.yml` | Wiki 层级到虚拟路径的映射 |
| Block 呈现 | Vue 3 动态组件、递归组件 | 支持 Block 到现有 Vue 组件的映射 |
| 数据校验 | Nuxt Content Schema / Zod | 官网字段与 Block 子集 Schema |
| SHA-256 | Node.js `node:crypto` | 资源索引和 COS Key 规则 |
| GitHub Release | GitHub REST API / `gh` CLI / 可选 `@octokit/rest` | 快照格式与保留策略 |
| 媒体持久化 | 现有 COS / COSCLI | 哈希命名、去重、引用管理 |
| 构建部署 | GitHub Actions | 编排顺序与失败门禁 |

### 1.3 明确不建设的东西

- 不开发独立 CMS、后台管理界面或审批系统；内容编辑和审核留在飞书。
- 不开发独立的飞书同步命令/前置脚本；飞书读取由 Nuxt Content Custom Source 在构建期触发。
- 不把飞书内容先生成真实的 `content/**/*.json` 文件；通过虚拟 Source Key 交给 Nuxt Content 解析。Release 缓存和临时快照不属于网站内容目录。
- 不开发通用 Markdown/MDC 转换器；飞书 Docx Block 是主要输入格式。
- 不开发通用 AST 框架；只定义官网需要的轻量 Block 规范化结构。
- 不重写内容数据库、Collection、SQL 查询、路由和导航；使用 Nuxt Content。
- 不引入第三方 Vue Renderer 框架；使用 Vue 3 原生动态组件和递归组件。
- 不在第一阶段实现实时 Webhook 发布、媒体垃圾回收、全文搜索和在线预览后台。
- 不把媒体二进制放入 GitHub Release；媒体由同一个主站 COS Bucket 下的持久化前缀管理。
- 不使用全局同步时间水位；默认使用 Wiki 节点列表返回的 `obj_edit_time` 与逐文档缓存比较，只有确认发生变化时才读取 Docx Blocks。

## 2. 飞书知识库结构与发布流程

### 2.1 知识空间建议结构

建立一个专门用于官网的知识空间，只同步明确指定的“网站发布区”。

```text
YSUMC 官网内容库
│
├── 00-编辑区                         # 不参与正式构建
│   ├── 草稿
│   └── 待审核
│
└── 01-网站发布区                     # 正式构建的数据入口
    ├── 项目
    │   ├── 工程项目
    │   ├── 活动
    │   ├── 工作流
    │   └── 多人游戏与工作平台
    │
    ├── 文档
    │   ├── Minecraft 教程
    │   │   ├── 基础知识
    │   │   ├── 游戏内编辑
    │   │   └── 服务端管理
    │   └── 社团制度
    │       ├── 档案管理办法
    │       └── 视觉识别标准
    │
    ├── 动态
    │   ├── 社团新闻
    │   └── 活动公告
    │
    └── 画廊
        ├── 2026
        ├── 2025
        └── 历史作品
```

同步配置至少需要：

- `FEISHU_SPACE_ID`：知识空间 ID。
- `FEISHU_PUBLISHED_ROOT_NODE_TOKEN`：发布区根节点 Token。

Custom Source 的 `prepare()` 从指定根节点开始递归，不扫描其他编辑区内容。

### 2.2 节点、目录和文档不是同一个概念

Wiki 中的节点（Node）是知识库树上的挂载点；节点可以关联不同类型的云文档资源。不能假设每个节点都是一篇 Docx，也不能假设每个节点都有正文。

常用标识：

| 字段 | 含义 | 用途 |
|---|---|---|
| `space_id` | 知识空间 ID | 指定知识库 |
| `node_token` | Wiki 节点 ID | 节点身份、父子关系、Manifest 主键 |
| `parent_node_token` | 父节点 ID | 还原目录树 |
| `obj_token` | 节点关联的实际资源 Token | 获取对应 Docx/文件等资源 |
| `obj_type` | 实际资源类型 | 判断节点关联的资源类型 |
| `node_type` | 节点类型，例如实体节点或快捷方式 | 区分原始节点和快捷方式 |
| `has_child` | 是否有子节点 | 决定是否继续读取子节点 |
| `title` | 节点标题 | 导航和页面标题 |
| `obj_edit_time` | 关联资源最近编辑时间（若接口返回） | 快速变化检测 |

Wiki API 的通用概述列举了 `doc`、`sheet`、`bitable`、`file`、`folder` 等资源类型；具体租户和新版文档场景应以当前 API 响应中的 `obj_type` 为准。不要在未验证时将某个固定字符串（例如 `docx`）视为唯一合法类型。

只有确认节点关联的是新版 Docx 后，才将其 `obj_token` 作为 Docx API 的 `document_id` 使用。不要将 `node_token` 直接传给 Docx API。

### 2.3 空目录节点

分类节点可以没有可展示正文。实现时需要区分：

- Wiki 的目录/文件夹节点：只承担树结构。
- 关联了空白 Docx 的页面节点：有标题和 Docx 对象，但没有有效正文 Block。
- 有正文且有子节点的页面：既可以有介绍页，也可以是分类节点。

不能只根据 `has_child` 判定节点类型。应结合 `obj_type`、`node_type`、是否有有效正文、发布根节点的目录约定判断。

推荐规则：

| 情况 | 网站角色 | 网站处理 |
|---|---|---|
| 纯目录/文件夹节点 | `section` | 生成导航目录，不生成文章详情 |
| 空白 Docx 且有子节点 | `section` | 生成导航目录；不渲染空正文 |
| 有正文且有子节点 | `section_page` | 生成正文页面，同时挂载子目录 |
| 有正文且无子节点 | 按父级内容类型判断 | 项目/文档/动态页面或画廊条目 |
| 无正文且无子节点 | `empty` | 默认跳过并给出警告，避免生成空页面 |
| 快捷方式节点 | `shortcut` | 第一阶段不复制内容；可忽略或转为原节点链接 |

空白目录节点在 Wiki API 中的实际 `obj_type`、Token 组合和子节点行为必须通过 PoC 验证。Custom Source 应允许目录节点没有 Docx 对象。

### 2.4 审核与发布

建议用目录位置表达发布状态：

1. 部员在 `00-编辑区/草稿` 新建内容。
2. 完成后将节点移动到 `00-编辑区/待审核`。
3. 管理层在飞书文档中查看正文、批注并退回修改。
4. 审核通过后，由有发布权限的管理层将节点移动到 `01-网站发布区` 的目标分类。
5. Nuxt Content Custom Source 只读取发布区，内容进入当前这次构建。

目录位置不是安全意义上的审批系统。必须通过知识库权限限制发布区写入权限：普通部员不应拥有绕过审核直接修改已发布内容的权限。若空间权限继承无法满足要求，可将编辑区和发布区放在不同知识空间，由管理层执行跨空间移动/复制。

应用可用范围与知识库资源访问权限是不同概念。前者不替代后者。

### 2.5 排序规则

优先验证 Wiki API 返回节点顺序是否与飞书界面手动排序一致。如果一致，可在 Custom Source 生成虚拟 Key 时保留该顺序；如果不一致，采用明确的排序策略。

推荐将 Wiki 子节点顺序映射为 Nuxt Content 识别的数字前缀：

```text
feishu-pages/document/
├── 01.minecraft/
│   ├── 01.beginner.json
│   ├── 02.game-editing.json
│   └── 03.server.json
└── 02.rules/
    ├── 01.archive.json
    └── 02.visual-identity.json
```

Nuxt Content 支持通过目录/文件名前缀排序，数字前缀和路径分隔格式需要遵循官方规则（数字与文件名之间使用 `.`）。Custom Source 可以在虚拟 Key 中生成排序前缀，同时用独立 slug 维护可读 URL。不要同时维护标题序号、多个 sortOrder 字段和硬编码顺序。

### 2.6 Wiki 节点与网站内容类型映射

| 官网内容 | Wiki 结构 | Nuxt Content 类型 | 是否有独立详情页 |
|---|---|---|---|
| 项目 | 项目分类下一个 Docx 一个节点 | `page` | 是 |
| 文档 | 按技术文档体系组织的树 | `page` | 是 |
| 动态/普通文章 | 动态分类下一个 Docx 一个节点 | `page` | 是 |
| 画廊 | 画廊目录下一个作品一个 Docx 节点 | `data` | 否 |
| 项目列表/文档目录/画廊列表 | 不额外创建文章 | Vue 页面 + Collection 查询 | 列表页有固定 URL |
| 首页/地图等独立页面 | 不放入内容树 | Vue Page | 是 |

分类、内容类型和页面模板必须分开：分类描述归属，内容类型描述字段/路由，页面模板描述视觉表现。

---

## 3. 官方能力与第三方组件选型

### 3.1 应当直接复用的官方能力

| 能力 | 现成能力 | 用法 | 是否需要自研 |
|---|---|---|---|
| 飞书服务端 API 客户端 | `@larksuiteoapi/node-sdk` | Token、API 语义方法、请求封装、部分分页迭代器和文件流处理 | 否；仅做业务封装 |
| Wiki 目录 | Wiki v2 OpenAPI | 读取知识空间子节点、节点详情 | 否；写少量遍历代码 |
| Docx 文档与 Block | Docx v1 OpenAPI | 读取文档元数据和 Block 列表 | 否；不重写 API Client |
| 媒体下载 | Drive v1 OpenAPI | 下载文档图片/附件 | 否；只封装存储流程 |
| 内容文件索引 | Nuxt Content v3 | JSON `page` / `data` Collection | 否 |
| 内容查询 | Nuxt Content v3 | `queryCollection()` | 否 |
| 目录导航 | Nuxt Content v3 | `queryCollectionNavigation()`、目录级 `.navigation.yml` | 大部分不需要 |
| 数据校验 | Zod / Nuxt Content Schema | 运行期和构建期校验 | 否；只定义业务 Schema |
| Vue 组件动态分发 | Vue 3 | `<component :is>`、递归组件、Props | 不需要第三方 Renderer |
| 哈希 | Node.js `node:crypto` | SHA-256 | 否 |
| GitHub Release 管理 | GitHub CLI `gh` / GitHub REST API | 上传、下载、删除 Release Asset | 通常不需要再写 API Client |
| 同步缓存 | GitHub Actions Cache / Release Assets | 缓存恢复和回写 | 仅需选择策略 |
| 静态部署 | 现有 COSCLI | 上传静态产物和媒体 | 不需要增加存储服务 |

### 3.2 飞书官方 Node.js SDK

推荐使用：[`@larksuiteoapi/node-sdk`](https://github.com/larksuite/node-sdk) / [npm](https://www.npmjs.com/package/@larksuiteoapi/node-sdk)。

安装：

```bash
pnpm add @larksuiteoapi/node-sdk
```

初始化示例：

```ts
import * as lark from '@larksuiteoapi/node-sdk'

export const feishu = new lark.Client({
  appId: process.env.FEISHU_APP_ID!,
  appSecret: process.env.FEISHU_APP_SECRET!,
  appType: lark.AppType.SelfBuild,
  domain: lark.Domain.Feishu,
})
```

官方 SDK 提供语义化 API 方法和类型提示；部分分页 API 有 `WithIterator` 形式；文件流 API 可通过 `writeFile()` 或 `getReadableStream()` 消费。对当前 SDK 版本尚未生成语义化方法的 API，可以使用 `client.request()`，不必为了单个接口退回手写 Token 维护、Axios 拦截器和全部鉴权逻辑。

注意：

- SDK 的具体 API 方法名称以锁定版本中的 TypeScript 声明为准，不要凭猜测拼接方法名。
- 不是每一个分页接口都必然生成了 `WithIterator`，需要检查；没有时按 `page_token` 手动翻页。
- 官方 SDK 的方法封装不改变飞书权限、接口限流和月度调用额度。
- 将 SDK 版本写入 `pnpm-lock.yaml`，避免 CI 中不受控升级。

截至本方案核对时，npm 页面显示 `@larksuiteoapi/node-sdk` 为 1.77.0；实际项目以安装时可用版本和锁文件为准。

### 3.3 Nuxt Content v3：Custom Source 是本方案的关键

Nuxt Content 官方提供 `defineCollectionSource()`，用于将远程 API 等非文件系统数据源接入 Collection。官方文档：<https://content.nuxt.com/docs/advanced/custom-source>。

自定义数据源的核心接口：

| 方法 | 作用 | 本方案中的职责 |
|---|---|---|
| `prepare()` | 在读取内容项前准备数据源（Nuxt Content v3.16.0 类型中为可选方法） | 恢复缓存、读取飞书、获取变化文档、处理媒体、完成校验并准备快照 |
| `getKeys()` | 返回数据源中全部虚拟内容路径 | 返回 `.json` / `.navigation.yml` 虚拟路径 |
| `getItem(key)` | 根据 Key 返回内容 | 从 `prepare()` 完成的内存/临时缓存中返回 JSON/YAML 字符串，不再请求飞书 |

**重要版本细节：** 当前项目锁文件使用 Nuxt Content `3.16.0`。该版本 `CustomCollectionSource` 类型定义中 `getItem(path)` 返回 `Promise<string>`，Nuxt Content 模块会把这个字符串作为待解析内容。因此本方案按锁定版本返回 `JSON.stringify(item)` / YAML 字符串，不要直接返回普通对象。Nuxt Content 后续版本的文档示例/类型可能调整，升级时应检查实际类型定义和 parser 行为。

- v3.16.0 类型定义：<https://github.com/nuxt/content/blob/v3.16.0/src/types/collection.ts>
- v3.16.0 构建读取流程：<https://github.com/nuxt/content/blob/v3.16.0/src/module.ts>

Nuxt Content v3.16.0 的构建流程会在读取 Collection Source 时先调用 `prepare()`，然后调用 `getKeys()`，再并发读取 `getItem()`。源码中 `getItem()` / parser 的异常会被捕获并记录警告，失败内容项可能被忽略，而不一定使整个构建立即失败。**因此，飞书认证、Wiki 分页、Docx 请求、Block 标准化和必要 Schema 检查应尽量在 `prepare()` 中全部完成并明确抛错；`getItem()` 只负责返回已经准备好的内容，不承担网络请求或可能失败的转换。**

推荐数据流：

```text
prepare()
  ├── loadCache()
  ├── fetchWikiTree()
  ├── fetchChangedDocuments()
  ├── normalizeBlocks()
  ├── validateSnapshot()
  ├── syncAssetsToCos()
  └── buildSnapshot()

getKeys()       → snapshot 中的虚拟文件路径
getItem(key)    → JSON.stringify(snapshot.items[key])
```

Nuxt Content 的其他原生能力：

- `page`：一份内容对应一个网站详情路由。
- `data`：结构化数据，不自动对应独立详情页，适合画廊条目。
- `queryCollection()`：查询已索引的 Collection。
- `queryCollectionNavigation()`：从 Page Collection 路径结构生成导航。
- `.navigation.yml`：目录级导航元数据，可用于表达 Wiki 中没有正文的目录节点（需在 Custom Source 虚拟 Key 场景下 PoC 验证）。
- Zod Schema：验证内容结构。

限制：`<ContentRenderer>` 用于 Markdown 内容，不能直接把 JSON 的 `blocks` 字段当成 Markdown 渲染。JSON 页面由 Vue 页面查询，再交给自己的 Block Renderer。

### 3.4 第三方 npm / GitHub 项目评估

以下是可复用或可参考的项目，不代表全部都应安装。

| 项目 | 能力 | 与本方案的匹配度 | 建议 |
|---|---|---|---|
| [`@pange/feishu-docx`](https://www.npmjs.com/package/@pange/feishu-docx) | 将飞书 Docx Block 数据转换为 Markdown/HTML；支持标题、列表、代码、表格、Callout、分栏、附件等部分类型 | 适合 Markdown/HTML 输出；不是 Nuxt JSON Page/Data，也不是 Vue JSON Renderer | 不作为主链路依赖；可用于对照 Block 类型、测试样例或评估 Markdown 备用方案 |
| [`@pange/feishu-pages`](https://www.npmjs.com/package/@pange/feishu-pages) / [源码](https://github.com/yangzupan/feishu-pages) | Wiki 导出、目录结构、Markdown 文件、媒体下载、缓存和导航文件 | 与本方案的 Wiki 遍历、缓存、媒体处理有较大重合，但输出目标是 Markdown 静态文档站 | 先阅读源码复用思路；不建议直接作为 JSON AST 主链路的核心依赖 |
| [`@octokit/rest`](https://github.com/octokit/rest.js) | GitHub REST API 的 TypeScript/JavaScript 客户端 | 可管理 Release、Release Asset | 若全部缓存操作放在 Node 脚本中，可选用；否则直接用 `gh` CLI 更简单 |
| [GitHub CLI `gh`](https://cli.github.com/manual/gh_release) | GitHub Release 创建、查看、上传、下载和删除 Asset | GitHub-hosted runner 通常可直接使用，无需新增 npm 依赖 | 优先推荐 |
| [`zod`](https://zod.dev/) | TypeScript-first Schema 校验 | Nuxt Content Schema 使用 Zod 风格定义 | 复用项目中 Nuxt Content 已有的 Zod 依赖，不要另装第二套校验库 |
| [`file-type`](https://github.com/sindresorhus/file-type) | 从文件头判断真实文件类型 | 可辅助验证下载的图片/附件 MIME | 可选；第一阶段可只用 API 元数据和基础文件签名校验 |

#### `@pange/feishu-docx` 的具体边界

该包适合在“飞书 Block → Markdown/HTML”路线中复用。它的 `MarkdownRenderer` 输入是飞书文档 JSON，输出是 Markdown 字符串；包文档列出了对标题、列表、代码、表格、Callout、Grid/分栏、File、Board、Iframe、SyncedBlock 等类型的处理。

但它并不直接输出本方案需要的 Nuxt Content `page`/`data` 文件，也不提供本方案所需的自定义 Vue Renderer。它的 npm 页面显示版本 0.1.4、MIT 许可证、发布约 5 个月（数据为本次核对时的快照），因此应先用真实文档样本做兼容性和维护状态评估，不应仅凭功能列表认定它可以无缝替代自研适配。

#### `@pange/feishu-pages` 的具体边界

这个项目已经实现了知识库导出、目录结构、图片/附件下载、内部链接处理、缓存和 GitHub Actions 集成，值得借鉴。它的主流程是输出 Markdown 文件、`SUMMARY.md` 和缓存目录，目标偏向 VitePress/Docusaurus 等 Markdown 文档站。

如果最终选择 Markdown 路线，可以先尝试它而不是重新开发完整导出器；如果选择 JSON Collection + Vue Renderer，则需要评估其 Wiki/API/媒体部分能否拆分复用，不能直接把它当作 JSON Renderer。

### 3.5 不需要额外引入的库

第一阶段不建议引入：

- Vue 的自定义宿主 Renderer 库：本方案只使用 Vue DOM 组件，不使用 `createRenderer()`。
- 通用 Markdown AST Parser：主流程不转换 Markdown。
- 通用 CMS / ORM：Nuxt Content 已负责内容索引和查询。
- 图片哈希库：Node.js `crypto` 已支持 SHA-256。
- 另一套导航树组件库：Nuxt Content 已能生成导航数据，展示组件可自行编写或沿用现有站点组件。
- 复杂并发/重试框架：先用有界并发和少量退避逻辑；只有遇到真实复杂度再增加 `p-limit`、`p-retry` 等依赖。

---

## 4. 飞书应用、认证与权限

### 4.1 应用类型和能力

创建飞书企业自建应用，服务端/CI 使用应用身份调用 OpenAPI。根据飞书云文档接入要求，使用 `tenant_access_token` 读取应用非自有的文档资源时，需要开启机器人（Bot）能力，并由知识库/文档所有者授予资源权限。

不需要 H5 JS-SDK、网页应用、小组件或多维表格插件。Bot 能力仅用于应用身份和资源授权，不意味着需要开发聊天机器人。

### 4.2 Token

Nuxt Content Custom Source 的 `prepare()` 在 Node.js 构建进程中运行，使用 `tenant_access_token` 调用飞书 API。Token 应由官方 SDK 管理；不得在浏览器端请求飞书 API，也不得在静态文件中暴露 App Secret 或 Token。

### 4.3 API 权限

以下是首批需要核对的只读权限；飞书开放平台可能为接口提供多个可选权限，最终以每个 API 页面当前显示的“权限要求”为准：

| 权限 | 用途 |
|---|---|
| `wiki:wiki:readonly` 或该接口列出的 Wiki 节点只读权限 | 获取知识库节点 |
| `docx:document:readonly` | 获取新版文档信息与 Blocks |
| `drive:drive:readonly` / 媒体接口要求的只读下载权限 | 下载文档图片和附件 |

不要因为使用 Node SDK 就申请写权限。同步应用第一阶段不应创建、编辑、移动或删除飞书内容。

### 4.4 应用可用范围和资源授权

两者是独立控制：

- 应用可用范围：哪些用户在飞书内可见/使用该应用。
- API 权限 Scope：应用被允许调用哪些类别的 API。
- 知识库/文档资源授权：应用是否能读取指定知识空间和文档。

建议应用可用范围只包含应用维护者和知识库管理者；同步应用还必须在目标知识空间或目标文档上获得实际读取权限。应用可用范围包含管理员，不代表自动获得知识库所有内容的访问权。

### 4.5 GitHub Secrets / Variables

```text
FEISHU_APP_ID
FEISHU_APP_SECRET
FEISHU_SPACE_ID
FEISHU_PUBLISHED_ROOT_NODE_TOKEN
COS_SECRET_ID
COS_SECRET_KEY
COS_BUCKET
COS_REGION
```

App Secret、COS Secret 放 GitHub Environment Secrets。空间 ID、发布根节点 Token、Bucket、Region 可放 Variables 或 Secrets。不得使用 `runtimeConfig.public` 保存任何密钥。

---

## 5. 飞书 API 调用设计

### 5.1 Wiki 节点列表

核心接口：

```http
GET /open-apis/wiki/v2/spaces/{space_id}/nodes
```

常用参数：

| 参数 | 作用 |
|---|---|
| `parent_node_token` | 获取指定父节点下的直接子节点 |
| `page_size` | 分页大小，接口文档当前最大值为 50 |
| `page_token` | 下一页分页标记 |

接口返回节点列表及分页信息。根据 `has_more`/`page_token` 继续读取，直到该父节点的所有子节点读取完成。权限过滤场景可能出现当前页 `items` 为空但 `has_more` 仍为 true 的情况，因此不能用 `items.length === 0` 作为遍历结束条件。

建议：

1. 从配置的发布根节点开始，调用节点列表接口获取它的直接子节点。
2. 对每个有子节点的目录节点，以它的 `node_token` 作为下一轮请求的 `parent_node_token`，递归获取其直接子节点。**整个 Wiki 树没有在一次请求中返回的接口；这里是重复使用同一个节点列表接口，逐层遍历目录。**
3. 每个父节点的子节点列表都必须独立完成分页：使用 `page_size` 和 `page_token`，只在 `has_more === false` 时结束当前父节点的分页。不能因为当前页 `items` 为空就停止，也不能把“单个父节点的一页”误认为“整个目录树已读取完成”。
4. 保存节点的 `node_token`、`parent_node_token`、`title`、`obj_token`、`obj_type`、`node_type`、`has_child`、`obj_edit_time` 等接口实际返回字段。
5. 只对 `has_child` 的节点继续读取子节点。
6. 若列表响应已经包含后续流程所需的节点字段，不要再对每个节点额外调用“获取节点详情”。只有缺少必要字段、需要解析快捷方式或做异常校验时，才调用节点详情 API。
7. 访问权限不足、分页中断或请求失败时，整次目录快照标记为不完整；不允许据此推断节点删除。

因此，API 请求量主要取决于发布区的目录节点数量和各目录的分页数，而不是 Docx 文档数量。普通的未变化 Docx 节点只通过 Wiki 列表响应中的 `obj_edit_time` 做缓存判断，不需要逐篇额外请求 Docx 基本信息。

### 5.2 Wiki 节点详情

可用接口：

```http
GET /open-apis/wiki/v2/spaces/get_node
```

只在需要补充节点字段或检查快捷方式目标时调用。不要无差别地对每个节点调用详情接口，以免浪费配额。

### 5.3 Docx 基本信息（按需调用）

```http
GET /open-apis/docx/v1/documents/{document_id}
```

可用于获取：

- `document_id`
- `title`
- `revision_id`
- `cover` 等文档展示信息（接口返回时）

该接口不是常规缓存扫描的必需步骤。默认情况下，已有文档是否变化由 Wiki 节点列表返回的 `obj_edit_time` 判断；只有在 PoC 发现 `obj_edit_time` 无法可靠反映正文修改、需要排查版本一致性，或业务确实需要额外文档元数据时，才调用此接口。不要为了比较缓存而对每篇未变化的 Docx 都额外请求一次基本信息。

`revision_id` 是 Docx 文档版本号，可在获取变化文档 Blocks 时用于记录版本或执行读取前后的一致性检查；它不要求在每轮目录扫描中对所有文档单独查询。

### 5.4 Docx 获取所有 Blocks：优先一次分页读取

核心接口：

```http
GET /open-apis/docx/v1/documents/{document_id}/blocks
```

该接口用于分页获取文档所有 Block。Block 数据包含 `block_id`、`block_type`、`parent_id`、`children` 等结构字段，以及按 Block 类型出现的内容字段。完整读取后，可以根据 `parent_id` 在本地重建父子关系。

**优先使用“获取文档所有 Blocks”接口完整分页，不要默认对每个容器 Block 再发一次 children 请求。** 对整篇文档全量同步，逐容器请求会显著增加 API 调用数。

仅当需要定向读取一个子树、主列表接口未返回某些必要子 Block，或 PoC 发现某些类型必须单独读取时，才使用：

```http
GET /open-apis/docx/v1/documents/{document_id}/blocks/{block_id}/children
```

获取所有 Blocks 的实现要求：

- 按 API 返回的 `has_more` / `page_token` 翻页。
- 使用 `document_revision_id` 查询固定版本时，按接口文档的读取权限要求处理。
- 当前版本读取优先遵循接口默认的最新版本语义。若本次同步已经取得文档 `revision_id`，可在读取前后比较，发现版本变化时重试，避免混合版本；**不要求为了这项检查而在常规缓存扫描中对所有文档额外调用 Docx 基本信息接口**。是否对发生变化的文档启用 Revision 一致性检查，可结合 PoC 的读取行为和接口返回字段决定。
- 将所有分页项合并后，按 `parent_id` 和原始列表顺序还原树。
- 对每个父节点检查 `children` ID 是否都能找到对应 Block；缺失时记录错误，不静默丢失。
- 根 Page Block 的 ID 与 `document_id` 相关联；应通过真实响应确认根节点结构。

Docx Block API 的分页大小、频率限制和字段以当前开放平台接口文档为准。不要将非官方镜像文档中的数值直接写死为长期常量。

### 5.5 Block 树的本地整理

建议 Custom Source 的标准化层只做最少的数据结构转换：

- 保留 Block 的来源 ID 和 `block_type`。
- 按 `parent_id` 组织 `children`。
- 保留 Block 本身的类型 payload。
- 将媒体 Token 替换为网站资源 URL。
- 为网站确实需要的个别类型提取更易读的字段。

这一步不是开发通用 AST 引擎，也不需要重写飞书完整 Block Schema。飞书是目前唯一内容源，直接沿用其 Block 语义可以减少转换层和维护成本。

推荐内部结构示意：

```ts
interface SiteBlock {
  id: string                 // 来源 block_id
  blockType: number          // 飞书 block_type
  data: Record<string, unknown> // 当前 block 的类型 payload
  children: SiteBlock[]      // 由 parent_id / children 整理出来
}
```

这是本项目的轻量渲染数据结构，不是飞书原始 API 类型定义，也不是要扩展为通用内容 AST。正式开发时，优先使用 SDK 类型或基于真实响应定义仅覆盖支持类型的 TypeScript 类型。

### 5.6 媒体下载接口：区分文档素材与云空间文件

Docx 图片等嵌入文档的素材通常使用：

```http
GET /open-apis/drive/v1/medias/{file_token}/download
```

云空间中独立文件资源应使用对应的文件下载接口，不要把文档媒体接口和云空间文件下载接口混为一谈。不同 Block 类型携带的 Token 含义可能不同，应先识别 Block 类型及 Token 来源，再选择正确下载 API。

下载后不要把飞书临时 URL 保存为网站永久资源地址。应将媒体内容转存到自己的 COS。

### 5.7 API 频率和月度额度

需要区分两种限制：

- 单个 API 的 QPS/分钟级频率限制。
- 租户层面的月度 API 调用额度。

具体额度以飞书租户后台和开放平台当前文档为准，不在代码中写死通用额度数字。

实现要求：

- 在 `prepare()` 中使用有界并发；不同接口可设置不同并发上限。
- 遇到 429、飞书频率限制错误或临时服务错误时退避重试。
- 优先复用 SDK 的 Token 缓存和分页能力。
- 只对新增或 revision 变化的文档读取 Docx Blocks。
- Wiki 节点列表中的元数据已经足够时，不再逐个请求节点详情。
- 媒体按 `file_token` 和内容 Hash 去重。
- 记录每次构建的 API 请求总数和按接口分组的统计。

---

## 6. Nuxt Content v3 数据建模

### 6.1 `page` 与 `data` Collection

飞书内容不写入仓库的 `content/` 目录，而由 Custom Source 暴露为虚拟 JSON 文件，交给 Nuxt Content 正常解析、校验和索引。

| Collection 类型 | 用途 | 官网场景 |
|---|---|---|
| `page` | 内容与网站详情页一对一；根据虚拟文件路径生成 `path` | 项目、文档、动态 |
| `data` | 结构化数据，不自动对应独立页面 | 画廊作品条目、卡片数据 |

Nuxt Content 仍负责文件解析、Schema、SQL 索引和查询。差别只是内容来源不是本地 glob 文件，而是 `defineCollectionSource()`。

### 6.2 虚拟文件路径设计

虚拟 Key 的路径结构应与目标网站路由和导航层级一致，例如：

```text
feishu-pages/
├── project/
│   ├── work/pixel-ysu.json
│   └── activity/100min-construct.json
├── document/
│   ├── minecraft/beginner.json
│   ├── minecraft/server.json
│   ├── minecraft/.navigation.yml
│   ├── rules/archive.json
│   └── rules/.navigation.yml
└── articles/news-001.json

feishu-data/
└── gallery/
    ├── work-001.json
    └── work-002.json
```

以上只是虚拟 Key，不要求在仓库中真实创建这些文件。`getKeys()` 返回这些相对路径；`getItem(key)` 返回相应的 JSON 或 YAML 字符串。

Page Collection 的 `source.prefix`、Custom Source Key 与最终 Nuxt Content `path` 的拼接规则必须通过 PoC 验证。不要假设虚拟 Key 的路径一定与 URL 完全相同，验收时需检查 `queryCollection().path()`、导航结果和 `nuxt generate` 输出路由。

### 6.3 空目录导航：优先用 Nuxt Content，不单独维护导航数据库

通过 Page Collection 的虚拟路径层级生成导航，并使用虚拟 `.navigation.yml` Key 为无正文目录提供标题/描述：

```yaml
title: Minecraft 教程
icon: i-lucide-book-open
```

注意这是由 Custom Source 提供给 Nuxt Content Parser 的 YAML 内容，不是要求在 Git 仓库落地文件。需要通过 PoC 验证 v3.16.0 的 Custom Source 对 `.navigation.yml` 的解析和 `queryCollectionNavigation()` 输出。

Wiki 到虚拟文件目录的映射由 Custom Source 的准备逻辑负责；`queryCollectionNavigation()` 负责将 Collection 中已索引的路径和导航元数据转换为前端导航数据。只有 PoC 证明 Nuxt Content 无法表达某种目录特性时，才补充少量自定义字段，不默认建设完整 `navigation.json`。

### 6.4 Collection 配置

```ts
// content.config.ts
import {
  defineCollection,
  defineContentConfig,
  z,
} from '@nuxt/content'

import {
  feishuPageSource,
  feishuDataSource,
} from './server/content-sources/feishu'

const siteBlockSchema = z.object({
  id: z.string(),
  blockType: z.number(),
  data: z.record(z.string(), z.unknown()),
  children: z.array(z.unknown()),
})

export default defineContentConfig({
  collections: {
    feishuPages: defineCollection({
      type: 'page',
      source: feishuPageSource,
      schema: z.object({
        sourceNodeToken: z.string(),
        sourceDocumentId: z.string().optional(),
        revisionId: z.number().optional(),
        description: z.string().optional(),
        contentType: z.enum(['project', 'document', 'article']),
        blocks: z.array(siteBlockSchema),
        categoryPath: z.array(z.string()).default([]),
        sortOrder: z.number().optional(),
        publishedAt: z.string().optional(),
        cover: z.string().optional(),
      }),
    }),

    galleryItems: defineCollection({
      type: 'data',
      source: feishuDataSource,
      schema: z.object({
        sourceNodeToken: z.string(),
        title: z.string(),
        date: z.string().optional(),
        author: z.string().optional(),
        tool: z.string().optional(),
        resolution: z.string().optional(),
        description: z.string(),
        image: z.string(),
        downloads: z.array(z.object({
          label: z.string(),
          url: z.string(),
        })),
        sortOrder: z.number().optional(),
      }),
    }),
  },
})
```

说明：

- `siteBlockSchema` 只是字段示意。正式版本应仅覆盖支持的 Block 类型，使用明确的 TypeScript union / Zod discriminated union；不要长期使用 `unknown`。
- `feishuPageSource` 与 `feishuDataSource` 可共享同一个 `loadFeishuSnapshot()` Promise，确保 Wiki 树和 Docx 数据在一次 Nuxt Content 构建中只拉取一遍。
- `page` Collection 的路径由虚拟文件 Key 生成；`source.prefix`、Key 和实际 `path` 必须验证。
- JSON 中的 `blocks` 不是 Nuxt Content 自带 Markdown `body`，不交给 `<ContentRenderer>`。

### 6.5 Page JSON 示例

```json
{
  "title": "100分钟建筑赛",
  "description": "能力与智谋的较量。",
  "sourceNodeToken": "wik_xxxxx",
  "sourceDocumentId": "doxcn_xxxxx",
  "revisionId": 12,
  "contentType": "project",
  "categoryPath": ["项目", "活动"],
  "sortOrder": 30,
  "publishedAt": "2026-12-01",
  "blocks": [
    {
      "id": "blk-heading-1",
      "blockType": 3,
      "data": {
        "text": {
          "elements": [
            { "text_run": { "content": "活动介绍" } }
          ]
        }
      },
      "children": []
    },
    {
      "id": "blk-text-1",
      "blockType": 2,
      "data": {
        "text": {
          "elements": [
            { "text_run": { "content": "这里是活动介绍。" } }
          ]
        }
      },
      "children": []
    }
  ]
}
```

以上是为了说明字段分层的示例，`data` 内部必须以真实飞书 API 返回字段为准，不应照抄示例值作为 Block 的正式协议。

### 6.6 Data Collection：画廊条目

每个作品一个 JSON 对象，不需要独立详情路由：

```json
{
  "sourceNodeToken": "wik_gallery_001",
  "title": "《我们在》",
  "date": "2023-08-14",
  "author": "秋田同学",
  "tool": "Blender",
  "resolution": "3840px × 2160px",
  "description": "《像素燕大：燕山大学复原计划》与社团部分社员。",
  "image": "/images/content/sha256-example.webp",
  "downloads": [
    {
      "label": "下载原图",
      "url": "/images/content/sha256-original.png"
    }
  ],
  "sortOrder": 10
}
```

画廊字段可以由固定的 Docx 属性表或明确的文档模板提供。Custom Source 的 `prepare()` 校验字段完整性，不应依赖任意段落位置猜测作者、分辨率或下载链接。

### 6.7 官网元数据约定

没有多维表格时，仍然需要稳定的元数据来源。建议在 Docx 开头放置统一的“官网属性”区块，限定字段名称和格式。

| 字段 | 适用类型 | 用途 |
|---|---|---|
| `contentType` | 全部 | `project` / `document` / `article` / `gallery_item` |
| `slug` | 有独立页面的内容 | 网站 URL 的稳定标识；首次发布后不应随标题自动变化 |
| `description` | 全部 | SEO 描述和列表摘要 |
| `cover` | 项目/动态/画廊 | 列表封面 |
| `sortOrder` | 列表内容 | 显式排序；若 Wiki 目录排序足够稳定，可不填 |
| `publishedAt` | 动态/画廊 | 显示日期 |
| `author` | 画廊/项目 | 页面展示作者 |
| `status` / `period` | 项目 | 项目状态和周期 |

元数据的具体承载形式需 PoC 选择：固定表格、首个指定 Callout/代码块、或飞书 Docx 的结构化块。不要在第一阶段同时支持多种格式。

---

## 7. Vue Block Renderer

### 7.1 不需要第三方 Renderer 框架

这里的 Renderer 是普通 Vue 组件组合，不是 Vue 的 `createRenderer()` Custom Renderer API。

核心依赖 Vue 3 已有能力：

- 动态组件：`<component :is="...">`。
- 递归组件：容器 Block 内再次渲染 children。
- Props：将 Block 数据传给具体呈现组件。
- `v-for` 和稳定 `:key`：按文档顺序渲染子节点。
- Slots：只在确实需要组合现有复杂布局时使用。

第一版不引入独立的 `json-renderer`、AST-to-VNode 或自定义宿主 Renderer npm 包。

### 7.2 组件结构建议

```text
app/components/feishu/
├── FeishuDocument.vue           # 文档整体布局：标题、侧栏、正文
├── FeishuBlockRenderer.vue      # Block 分发器
├── FeishuInlineRenderer.vue     # 富文本片段/链接/标记
└── blocks/
    ├── BlockText.vue
    ├── BlockHeading.vue
    ├── BlockImage.vue
    ├── BlockCode.vue
    ├── BlockTable.vue
    ├── BlockColumnSet.vue
    ├── BlockCallout.vue
    └── BlockUnsupported.vue
```

不必机械地做到“一种 Block 一个 Vue 文件”。普通段落、标题、列表、引用、分隔线可以先由一个通用组件或 Renderer 分支处理；图片、代码、表格、分栏等复杂类型再独立封装。

### 7.3 分发方式

```ts
const blockComponentMap = {
  2: BlockText,
  3: BlockHeading,
  4: BlockHeading,
  5: BlockHeading,
  // 其他经过 PoC 确认支持的 Block 类型
}

function resolveBlockComponent(blockType: number) {
  return blockComponentMap[blockType] ?? BlockUnsupported
}
```

上面的数字只作为示意。正式映射应来自飞书官方 BlockType 枚举和真实 API 样本，不要猜测数值。

分发器示例：

```vue
<script setup lang="ts">
const props = defineProps<{ block: SiteBlock }>()
const component = computed(() => resolveBlockComponent(props.block.blockType))
</script>

<template>
  <component :is="component" :block="block" />
</template>
```

容器组件根据自己的布局语义递归使用 `FeishuBlockRenderer`。例如分栏组件应将列 Block 分别渲染到对应列中；表格需要按照行、单元格关系渲染，不能简单平铺所有 children。

### 7.4 行内富文本

飞书 Text/Heading 等 Block 的内容可能由多个 Text Element 组成。行内 Renderer 至少处理：

- 普通文本。
- 加粗、斜体、下划线、删除线。
- 行内代码。
- 超链接。
- 提及或其他特殊文本元素（第一阶段可按明确规则降级）。

对链接做协议白名单，只允许 `https:`、`http:` 和合规站内路径。拒绝 `javascript:`、`data:` 等不安全协议。

### 7.5 第一阶段 Block 支持范围

不要试图覆盖飞书 50 多种 Block。优先支持官网内容真正会用到的类型：

| 内容 | 网站渲染 | 说明 |
|---|---|---|
| 普通文本 | `p` | 富文本行内样式 |
| 标题 1–6（或实际需要层级） | `h1`–`h6` | 生成稳定锚点 |
| 无序/有序列表 | `ul` / `ol` | 保持嵌套层级 |
| 引用 | `blockquote` | 子块递归 |
| 代码块 | `pre` / `code` | 保留语言标识；可复用 Shiki |
| 图片 | `CmsImage` | 使用 COS 哈希 URL |
| 文件附件 | 下载链接 | 显示文件名和类型 |
| 表格 | `table` | 先支持常见表格；合并单元格 PoC |
| 分割线 | `hr` | 原生元素 |
| Callout | 现有内容卡片/提示组件 | 确认 Block 数据结构 |
| Grid / Column | 现有两栏或网格 Vue 组件 | 确认嵌套结构和宽度信息 |
| Todo | 普通列表或只读状态 | 不提供可编辑交互 |
| 复杂嵌入、Jira、OKR、小组件、画板等 | 暂不支持 | 诊断并提示作者调整 |

如果某种 Block 在官网不重要，优先要求作者改用支持的内容形式，而不是为了覆盖率引入大规模实现。

### 7.6 图片和现有组件复用

- 图片 Block 复用站点的图片样式和 `NuxtImg` 能力，但由于历史哈希图片可能只在 COS、不在当前 Runner 的本地目录，第一阶段推荐用普通 `<img>` / `CmsImage.vue`，避免 Nuxt Image 构建期无法解析远程旧资源。
- 图片附注若在飞书原始 Block 结构中有明确字段则直接映射；否则采用固定编辑规范，不自动猜测“图片后的第一段就是注释”。
- 两栏布局映射现有 `TwoColumn.vue` 或同等组件，不把 Tailwind class 写进内容 JSON。
- Hero/封面如有特殊字段，映射到现有 `Hero.vue`，不要要求作者在文档内拼 Vue 组件代码。

### 7.7 安全与错误策略

- 不将飞书文本直接传入 `v-html`。
- 不允许内容指定任意 Vue 组件名；组件映射必须是代码中的白名单。
- 对外链、图片、下载附件进行 URL 和来源校验。
- 限制单文档 Block 数量、嵌套深度和媒体文件大小。
- 未知 Block 保留 `block_id`、`block_type` 和文档链接，产生明确诊断。
- 正式构建默认对未知且可能导致内容缺失的 Block 报错；明确可忽略的 Block 才允许降级。

---

## 8. Nuxt Content Custom Source：飞书 API 的构建期接入

### 8.1 运行边界

飞书 API 不通过独立 `sync:feishu` 前置脚本调用，而是在 `pnpm generate` 触发 Nuxt Content Collection 构建/索引时，由 `defineCollectionSource()` 的 `prepare()` 调用。

这是 Nuxt Content 的构建期数据源生命周期，不是 Nitro 运行时路由，也不是在用户访问页面时动态请求飞书。

**注意开发模式：** Nuxt Content 在开发环境也可能准备/刷新 Collection。建议设置明确的数据源模式：

- `FEISHU_SOURCE_MODE=remote`：CI 正式构建时恢复缓存并访问飞书。
- `FEISHU_SOURCE_MODE=cache`：本地开发只读取已下载的缓存快照，不消耗飞书 API 额度。
- 首次开发者没有缓存时，按需手动触发一次远程构建或提供经过授权的 PoC 缓存。

不要让每次 `nuxt dev` 热更新都无意中重新抓取整个知识库。

### 8.2 Custom Source 的生命周期

Nuxt Content v3.16.0 的自定义数据源类型包含：

```ts
interface CustomCollectionSource {
  prepare?: (opts: { rootDir: string }) => Promise<void>
  getKeys: () => Promise<string[]>
  getItem: (path: string) => Promise<string>
}
```

一次 Collection Source 的处理顺序为：

1. `prepare()`：准备缓存和完整数据快照。
2. `getKeys()`：返回此 Collection 的所有虚拟文件 Key。
3. Nuxt Content 按批次并发调用 `getItem(key)`。
4. Nuxt Content 解析 JSON/YAML，并按 Collection Schema 写入自己的数据库。

### 8.3 推荐实现：共享 Snapshot + 两个 Source

Page 和 Data 是不同 Collection，Nuxt Content 可能分别准备它们的 Source。因此两个 Source 应共享一个模块级 Promise，确保 Wiki 树、缓存和飞书 API 数据只加载一次。

建议目录：

```text
server/content-sources/feishu/
├── feishu-client.ts       # 官方 SDK 客户端
├── feishu-api.ts          # Wiki/Docx/Drive API 的薄封装
├── normalize-blocks.ts    # Block 树还原与支持类型映射
├── snapshot.ts            # 缓存恢复、增量更新、Schema 预校验
├── media.ts               # COS 哈希资源处理
└── index.ts               # defineCollectionSource 注册
```

这些是普通 Node.js 模块，不是独立命令。建议放在 `server/content-sources/feishu/`，避免被误认为 Nuxt Content 的内容文件；无需 `tsx`，也不需要 `scripts/sync-feishu.ts` 主入口。

`server/content-sources/feishu/index.ts` 的结构示意：

```ts
import { defineCollectionSource } from '@nuxt/content'
import { getFeishuSnapshot } from './snapshot'

// 同一进程内 Page/Data 两个 Source 共用一次准备结果。
let snapshotPromise: ReturnType<typeof getFeishuSnapshot> | undefined

function getSnapshot() {
  snapshotPromise ??= getFeishuSnapshot()
  return snapshotPromise
}

export const feishuPageSource = defineCollectionSource({
  async prepare() {
    await getSnapshot()
  },
  async getKeys() {
    const snapshot = await getSnapshot()
    return snapshot.pageKeys
  },
  async getItem(key) {
    const snapshot = await getSnapshot()
    const item = snapshot.pages.get(key)
    if (!item) throw new Error(`Missing Feishu page: ${key}`)
    return JSON.stringify(item)
  },
})

export const feishuDataSource = defineCollectionSource({
  async prepare() {
    await getSnapshot()
  },
  async getKeys() {
    const snapshot = await getSnapshot()
    return snapshot.dataKeys
  },
  async getItem(key) {
    const snapshot = await getSnapshot()
    const item = snapshot.data.get(key)
    if (!item) throw new Error(`Missing Feishu data: ${key}`)
    return JSON.stringify(item)
  },
})
```

以上只展示结构。实际项目还要处理 `.navigation.yml` Key（返回 YAML 字符串）、Key 规范化、source prefix、开发模式、缓存候选快照写出和完整错误类型。

### 8.4 为什么远程 API 请求应集中在 `prepare()`

Nuxt Content v3.16.0 在构建时会分批并发读取 `getItem()`（源码中每批 25 个）。如果每个 `getItem()` 都直接请求飞书，将导致并发不可控、请求重复、错误恢复分散。

更重要的是，v3.16.0 的 `module.ts` 会捕获 `getItem()` / 内容解析异常并记录警告，失败的文件可能被忽略，而不是保证让整个构建失败。因此不能把“抛错”作为 `getItem()` 的唯一完整性保障。

推荐做法：

- 所有飞书认证、Wiki/Docx/Drive API 请求都在 `prepare()` 调用的 `getFeishuSnapshot()` 中完成。
- `prepare()` 对分页完整性、必要 Block 类型、媒体下载、Schema 和 URL 冲突进行显式校验；任一关键失败即抛错终止构建。
- `getKeys()` 只返回已校验快照中的 Key。
- `getItem()` 只从内存或临时缓存读取已准备好的 JSON/YAML 字符串，不再访问网络、不再做复杂转换。
- Nuxt Content Parser / Collection Schema 仍作为第二道校验，不代替 `prepare()` 的完整性检查。

### 8.5 缓存恢复和候选快照

`getFeishuSnapshot()` 负责：

1. 从固定 GitHub Release Asset 恢复上一版内容快照和 Manifest（首次构建时允许不存在）。
2. 验证缓存结构版本、Collection Schema 版本、转换器版本、空间 ID 和发布根节点 Token。
3. 调用飞书 Wiki API 获取当前发布区完整节点树。
4. 对每个 Docx 节点直接比较 Wiki 列表响应中的 `obj_edit_time` 与该节点缓存。
5. 只重新读取新增或发生变化的文档 Blocks；未变化文档直接复用 Release 缓存中的标准化 JSON。
6. 根据变化后的媒体引用下载新素材、计算 Hash 并上传 COS。
7. 对完整快照执行校验，形成供 Nuxt Content 使用的 Map。
8. 将本轮完整快照和新 Manifest 写入 `.content-sync/cache-candidate/` 或压缩包，等待部署成功后由 GitHub Actions 发布为新 Release Asset。

这里没有全局时间水位。判断单位是单篇文档，缓存中每篇文档都有自己的 `obj_edit_time` 和 `contentHash`；如果在读取正文时顺带取得了 `revision_id`，也可以将其作为诊断和版本一致性信息保存。

### 8.6 秘钥与配置

`content.config.ts` 和 Custom Source 运行在构建进程中。App Secret、GitHub Token、COS Secret 仅通过构建环境变量传入，在 `prepare()` 内读取；不要放在 `runtimeConfig.public`、JSON 快照、错误日志或静态文件中。

Nuxt Content 的数据源可能在开发和构建阶段加载，模块初始化时不要立即创建带副作用的飞书请求。把认证和 API 请求放进 `prepare()` 调用的函数中，确保只有选择远程模式时才真正访问外部服务。

### 8.7 package.json 与 GitHub Actions

不再添加 `sync:feishu` 命令。保留常规构建命令：

```json
{
  "scripts": {
    "generate": "nuxt generate && node scripts/clean-content-runtime.mjs",
    "build:site": "pnpm typecheck && pnpm generate && pnpm verify"
  }
}
```

`pnpm generate` 本身会触发 Custom Source 的 `prepare()`，因而完整包含飞书同步。

唯一仍需要在 `deploy` 成功之后运行的独立步骤，是将本轮候选缓存上传为新的 GitHub Release Asset。它不负责读取飞书或构建内容，只负责提交已完成构建的缓存快照。

### 8.8 幂等与确定性

- 同一份飞书内容重复读取，应生成相同的标准化 JSON。
- JSON 属性序列化顺序稳定，时间字段统一 ISO 或 Unix 秒格式。
- Block 顺序以飞书文档结构为准，不按 ID 排序。
- 虚拟 Key / URL 不使用随机数。
- 内容 Hash 对规范化后的 JSON 计算；媒体 Hash 对原始二进制计算。
- 无变化内容复用缓存，不改变其 `contentHash`。
- Page/Data 两个 Source 共享同一个 snapshot Promise，避免同一次构建重复拉取 Wiki/Docx。

## 9. URL、目录和身份映射

### 9.1 稳定身份

`node_token` 用于识别 Wiki 节点；`obj_token` 用于识别实际文档；标题、父节点和路径可能变化，不能用标题作为唯一主键。

建议逐节点 Manifest 保存：

- `node_token`
- `obj_token`
- `obj_type`
- `parent_node_token`
- `title`
- `sitePath`
- 虚拟 Collection Key
- `obj_edit_time`
- `revision_id`（可选；仅在同步时实际取得才保存）
- `contentHash`

### 9.2 URL 选择

第一阶段推荐网站 URL 大体跟随 Wiki 目录层级，便于形成文档站导航。首次发布后将 `node_token → sitePath` 写入 Manifest，防止标题轻微变化导致 URL 随意变化。

需明确一个取舍：如果物理 JSON 文件严格跟随 Wiki 目录移动，Nuxt Content 根据文件路径生成的路由也会变化。若需要“目录移动但 URL 不变”，必须增加稳定 slug 映射和重定向/导航路径映射；这会增加复杂度，建议先不做，除非确认需要。

### 9.3 冲突校验

构建前检查：

- 两个节点是否生成相同 URL。
- 是否与 Vue 自定义页面路由冲突。
- 路径是否包含 `..`、反斜杠或非法字符。
- 大小写差异是否可能在 COS/CDN 目标环境冲突。
- 空分类目录和详情页是否重复占用同一条路径。

发生冲突即停止构建，不允许后写入内容覆盖先写入内容。

---

## 10. 逐文档增量同步与 GitHub Release 缓存

### 10.1 不使用全局时间水位

不在 Release 中只保存一个全局 `lastSyncAt`，也不通过“某篇文章是否晚于上一次全局时间”来判断变化。

采用逐文档 Manifest：每个 Wiki 节点/Docx 文档各自保存上一次成功构建时的 `obj_edit_time`、标准化内容 Hash 和缓存 Key；如果同步时顺带取得 `revision_id`，也可以一并记录。这样比较逻辑与文档一一对应，不依赖构建开始/结束时间窗口，也避免跨文档的全局时间边界。

### 10.2 Manifest 结构

Manifest 与完整标准化内容快照一起保存在一个 Release Asset 中：

```json
{
  "schemaVersion": 1,
  "converterVersion": "1.0.0",
  "spaceId": "SPACE_ID",
  "publishedRootNodeToken": "ROOT_NODE_TOKEN",
  "nodes": {
    "wik_node_001": {
      "objToken": "doxcn_doc_001",
      "objType": "docx",
      "parentNodeToken": "wik_parent_001",
      "title": "新手入门",
      "objEditTime": "1796102400",
      "revisionId": 12,
      "sitePath": "/document/minecraft/beginner/",
      "collection": "feishuPages",
      "contentKey": "document/minecraft/beginner.json",
      "contentHash": "sha256:...",
      "assetHashes": ["sha256:asset1", "sha256:asset2"]
    }
  },
  "assets": {
    "file_token_001": {
      "sha256": "asset1",
      "mimeType": "image/webp",
      "extension": "webp",
      "cosKey": "images/content/asset1.webp",
      "size": 123456
    }
  }
}
```

快照包同时包含：

```text
feishu-content-cache.tar.gz
├── manifest.json
└── documents/
    ├── wik_node_001.json
    ├── wik_node_002.json
    └── ...
```

`documents/*.json` 是上次标准化后的页面/数据内容缓存，不是原始 API 响应，也不是网站 `content/` 目录中的构建源文件。图片/附件二进制不放 Release。Manifest 示例中的 `revisionId` 为可选字段，仅在同步过程中实际取得时保存；常规缓存判断不依赖它。

### 10.3 逐文档变化判断

每次构建仍然完整读取发布区 Wiki 目录树，以发现新增、移动、改名、下架和节点类型变化；但不需要每次重新读取每篇文档的所有 Blocks。

对每个 Docx 节点：

1. 用 `node_token` 查找 Manifest 记录。
2. 对比 `obj_token` / `obj_type`；对象更换时视为变化。
3. 对比 Wiki 节点列表响应中的 `obj_edit_time` 与此节点自己的缓存值。
4. `obj_edit_time` 未变化且缓存 Schema/转换器版本有效时，直接复用对应标准化 JSON；**不调用该文档的 Docx 基本信息接口，也不重新获取 Blocks。**
5. 新增文档、`obj_edit_time` 变化、缓存缺失或缓存版本不匹配时，重新获取该文档所有 Blocks 并标准化。读取变化文档时，如接口响应可提供 `revision_id`，可将其保存到 Manifest，并按需要执行读取前后版本一致性检查。
6. 对标准化 JSON 计算 `contentHash`；Hash 未变则不必重写该缓存项。
7. 目录标题、父节点、排序和 `sitePath` 变化，即使正文未变化，也更新虚拟路径/导航项。

`obj_edit_time` 是 Wiki 节点列表 API 返回的资源编辑时间，当前按秒级时间值处理。它是初版增量判断的主依据；`revision_id` 是 Docx 文档版本号，只作为读取变化文档时可选的版本记录/一致性校验信息，不作为每篇文档每轮扫描都要单独请求的字段。需要通过 PoC 验证：修改 Docx 正文后，Wiki 列表中的 `obj_edit_time` 是否稳定更新，尤其要观察短时间内连续编辑的情况。若验证发现时间字段存在漏检，再有针对性地增加 `revision_id` 查询或定期全量复核，而不是默认对所有文档增加一次 API 请求。

**初版默认策略：** 每次完整遍历发布区 Wiki 目录树；对每个 Docx 节点直接用响应中的 `obj_edit_time` 与逐文档缓存比较；只有新增、编辑时间变化、缓存失效或对象变化的文档才获取完整 Blocks。

### 10.4 转换器 / Schema 版本

Manifest 记录 `converterVersion` 和 `schemaVersion`：

- 只修改 Vue/CSS Renderer：不需要重新拉取飞书 Blocks，也不必改变缓存内容。
- 修改 Block 映射/标准化逻辑：提升 `converterVersion`，必要时重新处理所有缓存中的文档；若没有原始 Block 缓存，可选择重新拉取飞书 Blocks。
- 修改 Nuxt Content Schema：提升 `schemaVersion`，并按新 Schema 验证缓存；不通过时重新拉取/转换或中止构建。
- 修改 URL 映射逻辑：执行路径冲突检查并更新 Manifest 的 `sitePath`，避免无意中改变已发布 URL。

第一阶段只缓存标准化后的 JSON，不额外复制原始 Block API 响应。若后续发现 Converter 升级导致重新拉取的成本不可接受，再增加原始 Block 快照。

### 10.5 新增、移动、下架和删除

- 新节点：拉取文档、标准化、加入 Snapshot。
- 节点移动/改名：更新虚拟 Key、导航元数据和 Manifest；正文无变化时复用缓存内容。
- 对象 Token 变化：视为新资源，重新读取。
- 节点从发布区移除：本轮完整 Wiki Snapshot 确认其不再位于发布区后，从新构建 Collection 中移除。
- Wiki API 分页失败、权限错误、超时或结果不完整：构建失败；不得把不完整结果当作删除依据。
- 空白目录节点：只更新导航元数据，不生成正文文档缓存。

### 10.6 缓存存储选择

| 方式 | 优点 | 缺点 | 建议 |
|---|---|---|---|
| GitHub Actions Cache | 接入简单、命中时下载/恢复方便 | 会被淘汰，且不是持久权威存储 | API 调用少时可选 |
| GitHub Actions Artifact | 同一 Workflow Job 间传输构建数据 | 有保留期限，不适合跨次构建长期缓存 | 仅用于候选快照 Job 间传递 |
| GitHub Release Asset | 持久化、可版本化、可回滚 | 需要管理 Release/Asset、权限和保留策略 | 推荐的逐文档内容缓存 |
| COS | 大文件和媒体资源管理方便 | 要额外维护索引和对象生命周期 | 媒体已在 COS；文本缓存可不再增加一份 |

**推荐：**用一个专用 GitHub Release 保存 Manifest + 全部标准化 JSON 快照；不保存图片/附件二进制。每次 Custom Source `prepare()` 恢复该快照，更新变化文档，形成候选快照；只有正式网站构建、验证和 COS 部署成功后，才由 GitHub Actions 上传新的 Release Asset。

### 10.7 Release Asset 约定

可以使用固定 Tag 的专用 Release，例如 `feishu-cms-cache`，每次上传一个唯一文件名的完整快照：

```text
feishu-cache-20261202T100000Z.tar.gz
feishu-cache-20261203T080000Z.tar.gz
```

流程：

1. Custom Source `prepare()` 通过 GitHub REST API 下载该 Release 最新的完整快照。
2. 校验 Asset SHA-256、压缩包结构、`schemaVersion`、`spaceId` 和发布根节点 Token。
3. 缓存不存在/无效时进行全量飞书同步（若资源权限/接口不可用则构建失败）。
4. 完成构建和正式 COS 部署后，GitHub Actions 将 `.content-sync/cache-candidate/` 打包快照上传到 Release。
5. 检查新 Asset `state === uploaded`、大小与摘要正确后，再删除超出保留数量的旧快照。

Release 只包含已发布内容的 JSON 快照和元数据，不能包含待审核草稿、App Secret、Token、COS 密钥或临时下载链接。公开仓库的已发布 Release Asset 可被公众下载；如果缓存包含不应公开的数据，应另建 Private Repository 或使用私有存储。

GitHub Releases REST API：<https://docs.github.com/en/rest/releases>。上传 Asset 使用 Release 返回的 `upload_url`，请求体是原始二进制；同名 Asset 上传可能返回 `422`，因此应使用唯一文件名或先删除旧附件。

## 11. 图片和附件：同一个 COS Bucket 的持久化目录

### 11.1 目录约定

不额外创建 Bucket，在当前网站 Bucket 根目录下保留专用媒体前缀：

```text
cos://site/
├── index.html
├── _nuxt/
├── image/                       # 现有站点图片
└── images/
    └── content/                 # CMS 管理的持久媒体
        ├── <sha256>.webp
        ├── <sha256>.png
        └── <sha256>.pdf
```

网站引用：

```text
/images/content/<sha256>.<ext>
```

### 11.2 哈希命名

对下载到的真实文件字节计算 SHA-256：

```ts
import { createHash } from 'node:crypto'

const sha256 = createHash('sha256')
  .update(fileBuffer)
  .digest('hex')
```

规则：

- 相同二进制文件产生相同 URL。
- 内容发生变化产生新 URL，不覆盖旧文件。
- 多篇文档引用同一二进制只上传一次。
- 文件名/标题变化但文件二进制不变时，资源 URL 不变。
- MIME/扩展名应基于真实文件类型与安全白名单，不能完全相信扩展名或飞书元数据。

### 11.3 媒体同步

1. 识别 Block 中的媒体 Token 和资源类型。
2. 使用正确的 Drive API 下载。
3. 检查响应状态、文件大小、MIME 类型和文件签名。
4. 计算 SHA-256。
5. 在 Manifest 和 COS 中确认该 Hash 是否已存在。
6. 已存在则复用 URL；不存在才上传。
7. AST/页面 JSON 只保存网站 URL，不保存临时下载 URL。

### 11.4 不将历史媒体放进 Release

GitHub Release 只存文本/JSON 和 Manifest。图片与附件长期留在 COS。恢复 Release 缓存后，历史文章直接引用同一哈希 URL；只有新增或内容变化的媒体需要重新下载并上传。

### 11.5 图片组件

第一阶段使用轻量 `CmsImage.vue` / 普通 `<img>`：

- `src` 指向同源 `/images/content/<hash>`。
- 设置 `alt`、宽高、`loading="lazy"`。
- 不在构建时要求 Nuxt Image 重新下载所有历史远程图片。

如果将来要使用 Nuxt Image 的远程 Provider 或构建期优化，再单独验证远程域名、图片 Provider 和静态生成行为。

### 11.6 COS `sync --delete` 必须保护媒体前缀

现有主站部署若使用根目录 `--delete`，而本地 `.output/public/` 不包含所有历史媒体，就可能将远端历史图片判断为多余文件。

上传新媒体时单独同步且不执行删除：

```bash
coscli sync .content-sync/assets-new/ \
  cos://site/images/content/ \
  --recursive --force
```

主站部署可以尝试排除持久媒体前缀：

```bash
coscli sync .output/public/ cos://site/ \
  --recursive --delete --force \
  --exclude '(^|/)images/content/.*$'
```

**不得未经测试认定 `--exclude` 与 `--delete` 的组合一定保护远端对象。** 腾讯云 COSCLI 的过滤和删除行为应使用正在生产使用的 COSCLI 版本做 sentinel PoC：

1. 在测试前缀创建一个只存在于远端的 `images/content/sentinel.txt`。
2. 本地部署目录不包含该文件。
3. 运行与生产一致的同步命令。
4. 检查 sentinel 是否仍存在，同时检查普通站点过期文件是否按预期删除。

如果不能可靠排除，改用受控前缀部署/独立 stale-object 清理清单，确保媒体目录永远不在普通站点 `--delete` 范围内。

### 11.7 媒体清理

第一阶段不自动删除历史媒体。哈希对象只增不改，避免旧页面、缓存或未完成部署引用失效。后续如资源量明显增长，再增加 dry-run 媒体垃圾回收：根据当前所有发布页面引用 Hash 集合与 COS 对象列表对比，未引用对象经过宽限期后才可删除。

---

## 12. GitHub Actions 工作流

### 12.1 触发方式

第一阶段：

- `push` 到主分支：代码变更时构建。
- `workflow_dispatch`：人工触发。
- `schedule`：定时检查飞书发布区变化。

不要求飞书发布时立即实时部署。若以后需要事件触发，可增加云函数/Webhook，接收飞书事件后调用 GitHub `workflow_dispatch`；第一阶段不部署常驻 Nitro 后端。

### 12.2 执行顺序

```text
Checkout
   ↓
安装 Node / pnpm 依赖
   ↓
pnpm typecheck
   ↓
pnpm generate
   │
   └── Nuxt Content Custom Source.prepare()
        ├── 恢复 Release 缓存
        ├── 读取 Wiki 发布树
        ├── 用 Wiki 列表中的 obj_edit_time 逐文档比较缓存
        ├── 拉取变化文档 Blocks
        ├── 标准化并校验全部内容
        ├── 上传新增 COS 媒体
        ├── 形成 Page/Data 虚拟 Source Snapshot
        └── 写出候选缓存（不发布）
   ↓
Nuxt Content getKeys() / getItem()
   ↓
Nuxt Generate
   ↓
pnpm verify
   ↓
COS 部署（媒体前缀不受站点 --delete 清理）
   ↓
部署成功后上传候选 GitHub Release Asset
   ↓
验证新快照后清理旧 Release Asset
```

注意：`prepare()` / `getKeys()` / `getItem()` 均属于 Nuxt Content 构建期 Source 生命周期。Workflow 不再运行独立 `pnpm sync:feishu` 命令，也不再在 `content/` 目录生成飞书 JSON 文件。

### 12.3 workflow 权限

Custom Source `prepare()` 若需从当前仓库 Release 下载缓存，构建 Job 至少需要 `contents: read`；部署成功后上传/删除 Release Asset 的 Job 需要 `contents: write`。

推荐：构建/部署 Job 使用 `contents: read`，将 `.content-sync/cache-candidate/` 作为临时 Artifact 传给后续缓存发布 Job；缓存发布 Job 单独授予 `contents: write`。若为减少 Job 复杂度而在同一 Job 上传，则该 Job 的权限必须为 `contents: write`，但应意识到整个 Job 都拥有写权限。

若缓存位于另一个仓库，需要额外的 Fine-grained PAT 或 GitHub App Token。`FEISHU_APP_SECRET`、COS 写入凭证只提供给真正需要的构建 Job，不得传给部署后的公开客户端。

### 12.4 并发

同一生产站点的同步、部署和 Manifest 更新不应同时执行。使用 GitHub Actions `concurrency` 保证同组工作流串行执行。避免在 COS 上传和缓存更新过程中随意取消正在运行的工作流；下一轮应能检测和处理未引用的媒体对象。

### 12.5 GitHub CLI 示例

飞书 API 不由 `gh` 调用；Custom Source 使用飞书官方 Node SDK。`gh` 仅用于 Nuxt 构建及 COS 部署成功后发布缓存快照：

```bash
# 查看专用 Release
 gh release view feishu-cms-cache --json assets,isDraft,tagName

# 上传新快照（唯一文件名，避免同名冲突）
 gh release upload feishu-cms-cache \
   .content-sync/cache-candidate/feishu-cache-20261202T100000Z.tar.gz

# 新附件验证成功后，清理超出保留数的旧快照
 gh release delete-asset feishu-cache-20261120T100000Z.tar.gz --yes
```

若 Custom Source 在 `prepare()` 中读取 Release，优先使用 `@octokit/rest` 或 GitHub REST API 下载附件；GitHub Actions 中将 `GITHUB_TOKEN` 作为构建环境变量显式传入。实际读取 Draft Release / Asset 的权限应在 PoC 验证。

## 13. 失败处理、安全和一致性

### 13.1 失败策略

| 失败点 | 处理 |
|---|---|
| 缓存不存在 | 全量同步 |
| 缓存 Hash/Schema 不合法 | 不使用缓存，回退全量同步 |
| Wiki 根节点无权限 | 构建失败，不比较删除 |
| Wiki 分页未完成 | 构建失败，不比较删除 |
| Docx Blocks 读取失败 | 有限重试，失败后中止 |
| 读取期间 Docx revision 变化 | 丢弃本次结果并重试 |
| 不支持的 Block | 输出文档 URL、Block ID/type；默认阻止正式发布 |
| 图片下载失败 | 不生成引用失效图片的页面 |
| COS 上传失败 | 不部署引用该新资源的页面 |
| `prepare()` 飞书读取/完整性校验失败 | `nuxt generate` 失败，不进入正式部署 |
| `getItem()` 或 Nuxt Parser 报错 | 视为异常；`prepare()` 预校验应提前捕获，不依赖 Content 的 warning |
| Nuxt typecheck/generate/verify 失败 | 不部署、不更新成功缓存 |
| COS 部署失败 | 不更新成功缓存 |
| Release Asset 上传失败 | 网站已部署但缓存仍旧；保留旧缓存，下次会重复同步变化文档 |

### 13.2 缓存与部署一致性

- 媒体先上传，页面后部署，避免 HTML 引用尚未上传的文件。
- 网站部署成功后才将本轮候选 Manifest/内容快照上传为新的 Release Asset；不维护全局 `lastSuccessfulDeploymentAt` 水位。
- Release 新快照上传后必须检查 `state === uploaded`、文件大小、SHA-256 和可下载性。
- 任何部分失败都不能将本轮状态标记为成功。

### 13.3 HTML 与链接安全

- 不使用 `v-html` 直接渲染飞书不可信文本。
- 链接协议白名单。
- 图片和附件只允许站点媒体路径或明确白名单域名。
- 文件扩展名、MIME 类型、文件体积均需校验。
- Block 类型映射为固定组件白名单，禁止内容数据指定任意组件名。
- App Secret、Tenant Token、COS Secret、临时下载 URL 不写入页面 JSON、日志或 Release。

---

## 14. 监控和成本

每次同步输出摘要，例如：

```text
Wiki nodes scanned: 86
Docx documents found: 42
New documents: 2
Changed revisions: 3
Unchanged document snapshots reused: 37
Blocks fetched: 1860
New media downloaded: 4
New media uploaded: 4
Media reused by hash: 17
Unsupported blocks: 0
Route conflicts: 0
Feishu API requests: 92
Result: success
```

至少记录：

- Wiki 节点数量、分页次数、完整性。
- Docx 数量、新增/变化/复用数量。
- Blocks 数量、未知 Block 分布。
- API 请求数和各接口错误/重试次数。
- 媒体下载/上传数量和字节数。
- Cache 恢复/上传耗时和文件大小。
- Nuxt Generate、Verify、COS 部署耗时。

月度额度以租户后台为准，需考虑租户下其他应用的调用。先做实际 PoC 统计，再决定定时频率和持久缓存方式。

---

## 15. PoC 验收清单

### 15.1 Wiki

- [ ] 获取指定发布根节点下完整子节点树。
- [ ] 目录含超过一页节点数时能够翻完全部分页。
- [ ] 验证空白目录节点、空白 Docx、普通 Docx 和有正文且有子节点的节点。
- [ ] 验证 Wiki API 返回的 `obj_type` / `node_type` 实际取值。
- [ ] 验证快捷方式节点及原节点 Token。
- [ ] 在飞书 UI 调整目录顺序，对比 API 返回顺序。
- [ ] 模拟无权限目录，验证不会把它误判为删除。

### 15.2 Docx Blocks

准备包含以下内容的真实测试文档：

- [ ] 多级标题。
- [ ] 中文/英文混排、粗体、斜体、下划线、删除线、行内代码。
- [ ] 内外部链接。
- [ ] 有序/无序嵌套列表。
- [ ] 引用、代码块、分割线、Todo。
- [ ] 图片、图片说明和文件附件。
- [ ] 常规表格、合并单元格。
- [ ] Callout。
- [ ] 分栏/多列。
- [ ] 多层嵌套容器。
- [ ] 超过一个 API 分页的 Block 数量。

验收：全部分页完整，`parent_id`/`children` 可还原原文顺序；不支持的类型有明确诊断；没有静默漏内容。

### 15.3 Nuxt Content

- [ ] Custom Source 在 `prepare()` 中完成远程读取，`getKeys()` 返回虚拟 JSON Key，`getItem()` 返回 JSON 字符串。
- [ ] Page Collection 可以读取虚拟 JSON 页面并生成预期 `path`。
- [ ] Data Collection 可以通过 Custom Source 查询虚拟画廊 JSON 对象。
- [ ] Page/Data 两个 Source 共享 snapshot，单次构建不会重复读取 Wiki/Docx。
- [ ] `prepare()` 失败会中止构建；`getItem()` 不进行网络请求且不会静默缺项。
- [ ] JSON 页面自定义 `blocks` 字段通过 Schema 校验。
- [ ] `queryCollection()` 查询命中正确页面。
- [ ] `queryCollectionNavigation()` 能生成页面目录树。
- [ ] 目录级 `.navigation.yml` 能补出无正文页面的目录节点。
- [ ] `ContentRenderer` 没有被用于渲染 JSON Block。
- [ ] `nuxt generate` 生成预期静态路由。

### 15.4 Vue Renderer

- [ ] 文本行内格式正确。
- [ ] Heading 生成稳定 anchor 和目录。
- [ ] 列表嵌套正确。
- [ ] 图片 URL 正确并可在 COS/CDN 打开。
- [ ] 表格、Callout、分栏在桌面和移动端正确。
- [ ] 代码语言标识正确，代码高亮可复用现有 Shiki/Nuxt Content 能力或选择简单方案。
- [ ] 未知 Block 显示诊断或阻止构建。
- [ ] 外链、下载链接和图片 URL 通过安全校验。

### 15.5 缓存与增量

- [ ] 首次 `nuxt generate` 触发 Custom Source，全量读取并形成候选快照。
- [ ] 不修改文档再次 `nuxt generate`，验证逐文档缓存命中且 Blocks 请求显著减少。
- [ ] 修改标题、正文、目录位置，分别验证行为。
- [ ] 修改图片内容但保留原文件名，验证生成新 Hash。
- [ ] 让 API 分页失败，验证不执行删除判断。
- [ ] 模拟缓存损坏，验证全量同步回退。
- [ ] 修改 Normalizer/Schema 版本，验证正确重建。
- [ ] 不存在全局时间水位；每个文档独立比较 Wiki 列表中的 `obj_edit_time`，未变化文档不额外调用 Docx 基本信息接口。

### 15.6 COS

- [ ] 新资源上传到 `/images/content/`。
- [ ] 已有 Hash 资源不重复上传。
- [ ] 普通站点部署不会删除远端仅存在的媒体 sentinel。
- [ ] CDN 可正常访问哈希 URL。
- [ ] 普通网站过期文件仍按预期处理。

### 15.7 GitHub Release（若最终采用）

- [ ] 能读取指定 Draft Release 和资产列表。
- [ ] 能下载并验证 SHA-256。
- [ ] 能上传新的时间戳 Asset。
- [ ] 新 Asset 完整验证后才清理旧 Asset。
- [ ] 缓存不含媒体二进制、Secret、待审核草稿。
- [ ] 缓存候选只在网站部署成功后上传为新的 Release Asset。

---

## 16. 实施顺序

| 阶段 | 工作 | 产出 |
|---|---|---|
| P0 | 企业自建应用、Bot、只读 Scope、知识库授权 | Node SDK 能读取目标知识空间 |
| P1 | Wiki 目录 PoC | 完整树、节点类型、分页和空目录规则 |
| P2 | Docx Block PoC | 原始响应样本、所有 Blocks 分页和父子关系 |
| P3 | Block 支持子集与 Vue Renderer | 能渲染官网最常用的 8–12 种类型 |
| P4 | Nuxt Content Custom Source + JSON Page/Data | Nuxt Content 构建时直连飞书，虚拟 JSON 页面、画廊数据和导航可静态生成 |
| P5 | 媒体哈希与 COS 上传 | 新资源上传、历史资源复用 |
| P6 | 逐文档 Manifest / Release 快照 | 未变化文档复用标准化 JSON，不重复拉取 Blocks |
| P7 | Custom Source + Release 缓存联调 | `prepare()` 恢复/更新快照，部署后发布候选缓存 |
| P8 | GitHub Actions 全流程 | Nuxt Content 构建期同步 → 验证 → COS → Release 缓存回写 |
| P9 | 内容迁移 | 项目、文档、动态、画廊分批迁移 |

第一个试点选择一篇包含标题、列表、图片、表格和两栏的项目文档；第二个试点选择一条画廊内容，验证 Data Collection 和无详情页场景。

---

## 17. 尚待验证的关键事项

| 事项 | 为什么需要验证 | 验收标准 |
|---|---|---|
| 空白 Wiki 目录节点的 API 表现 | 节点可能关联不同资源类型，不能只凭 UI 推断 | 获取实际 `obj_type`、`obj_token`、子节点关系 |
| Wiki 子节点顺序 | 手动排序是否稳定出现在 API 响应中 | 多次调整并比较 API 顺序 |
| Wiki 权限过滤 | 空 `items` 可能仍有后续分页，且权限不足不代表删除 | 分页完成标记与权限不足能区分 |
| Docx `/blocks` 是否完整返回嵌套 Block | 决定是否需要额外 children API | 对照 API 返回 Block 数、parent_id 和 children |
| `obj_edit_time` 的变化语义 | 正文、标题、短时间连续编辑是否都能稳定更新 | 用标题、正文及短时间连续编辑操作对照 |
| `revision_id` 的变化语义（按需） | 不同编辑/评论是否都改变版本 | 仅在需要版本一致性校验时对照 |
| 图片/附件 Token 与下载 API 对应 | 文档媒体和云空间文件接口不同 | 对每种资源类型下载真实样本 |
| Nuxt Content JSON Page 路径 | 文件名、prefix、目录决定生成 URL | `queryCollection().path()` 和 generate 输出一致 |
| 空目录 `.navigation.yml` | 用于避免自建导航树 | 空目录能出现在 `queryCollectionNavigation()` 结果中 |
| COS `--exclude` + `--delete` | 错误组合可能删除历史图片 | 生产同版本 COSCLI sentinel 测试通过 |
| Draft Release 自动化权限 | Draft 列表只对有 Push 权限用户返回 | GitHub Actions 中读取/写入验证通过 |
| 月度 API 调用量 | 影响同步频率和是否需要持久缓存 | 记录全量/增量真实请求统计 |

---

## 18. 参考资料

### 18.1 飞书官方文档

- [云文档概述与资源授权流程](https://open.feishu.cn/document/server-docs/docs/docs-overview?lang=zh-CN)
- [Wiki 概述](https://open.feishu.cn/document/server-docs/docs/wiki-v2/wiki-overview)
- [Wiki：获取知识空间子节点列表](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/list)
- [Wiki：获取节点信息](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node)
- [Docx：获取文档基本信息](https://open.feishu.cn/document/server-docs/docs/docx-v1/document/get)
- [Docx：获取文档所有 Blocks](https://open.feishu.cn/document/server-docs/docs/docx-v1/document-block/list)
- [Docx：获取 Block 的子节点](https://open.feishu.cn/document/server-docs/docs/docx-v1/document-block/list-children)
- [Docx：Block 数据结构](https://open.feishu.cn/document/server-docs/docs/docx-v1/data-structure/block)
- [Drive：下载文档素材](https://open.feishu.cn/document/server-docs/docs/drive-v1/media/download)
- [飞书 Node.js SDK GitHub](https://github.com/larksuite/node-sdk)
- [飞书 Node.js SDK npm](https://www.npmjs.com/package/@larksuiteoapi/node-sdk)

### 18.2 Nuxt Content 官方文档

- [Custom Source：defineCollectionSource](https://content.nuxt.com/docs/advanced/custom-source)
- [Nuxt Content v3.16.0 CustomCollectionSource 类型定义](https://github.com/nuxt/content/blob/v3.16.0/src/types/collection.ts)
- [Nuxt Content v3.16.0 构建期 Source 加载实现](https://github.com/nuxt/content/blob/v3.16.0/src/module.ts)
- [Collection Types：page / data](https://content.nuxt.com/docs/collections/types)
- [JSON 文件](https://content.nuxt.com/docs/files/json)
- [queryCollection](https://content.nuxt.com/docs/utils/query-collection)
- [queryCollectionNavigation](https://content.nuxt.com/docs/utils/query-collection-navigation)
- [ContentRenderer（仅支持 Markdown）](https://content.nuxt.com/docs/components/content-renderer)

### 18.3 Vue 官方文档

- [组件基础](https://vuejs.org/guide/essentials/component-basics.html)
- [动态组件](https://vuejs.org/guide/essentials/component-basics.html#dynamic-components)
- [插槽](https://vuejs.org/guide/components/slots.html)
- [列表渲染](https://vuejs.org/guide/essentials/list.html)
- [Render Functions & JSX](https://vuejs.org/guide/extras/render-function.html)
- [Custom Renderer API（本方案不使用）](https://vuejs.org/api/custom-renderer.html)

### 18.4 第三方项目

- [`@pange/feishu-docx` npm](https://www.npmjs.com/package/@pange/feishu-docx)
- [`@pange/feishu-docx` 源码与文档](https://github.com/yangzupan/feishu-pages/tree/main/packages/feishu-docx)
- [`@pange/feishu-pages` npm](https://www.npmjs.com/package/@pange/feishu-pages)
- [`feishu-pages` GitHub](https://github.com/yangzupan/feishu-pages)
- [`@octokit/rest`](https://github.com/octokit/rest.js)
- [`file-type`](https://github.com/sindresorhus/file-type)
- [Zod](https://zod.dev/)

### 18.5 GitHub 官方文档

- [REST API：Releases](https://docs.github.com/en/rest/releases/releases)
- [REST API：Release Assets](https://docs.github.com/en/rest/releases/assets)
- [About Releases：附件数量和大小限制](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
- [GitHub Actions：Dependency Caching](https://docs.github.com/en/actions/concepts/workflows-and-actions/dependency-caching)
- [GitHub Actions：Store and share workflow artifacts](https://docs.github.com/en/actions/how-tos/writing-workflows/choosing-what-your-workflow-does/storing-and-sharing-data-from-a-workflow)
- [GitHub CLI：Release 命令](https://cli.github.com/manual/gh_release)
- [GitHub CLI：Release 下载](https://cli.github.com/manual/gh_release_download)

### 18.6 腾讯云

- [COSCLI sync 同步命令](https://cloud.tencent.com/document/product/436/63670)

> API Scope、节点字段、Block 枚举、分页参数、接口限流、SDK 方法和 npm 版本可能变化。正式开发应以飞书开放平台当前接口文档、锁定的 SDK 版本 TypeScript 声明、Nuxt Content 当前版本文档和实际 PoC 结果为准。

---

## 19. 最终职责分工

| 层 | 技术/产品 | 职责 |
|---|---|---|
| 内容组织 | 飞书 Wiki | 分类层级、内容目录、发布区边界 |
| 内容编辑 | 飞书 Docx | 文章正文、富文本、图片、表格、协作和审核 |
| 服务端 API | 飞书官方 Node SDK + OpenAPI | 认证、节点/文档/媒体读取 |
| 构建期适配层 | Nuxt Content Custom Source + 少量 Node.js 模块 | `prepare()` 中目录遍历、Block 父子树、字段映射、资源 Hash、逐文档 Manifest |
| 内容索引 | Nuxt Content v3 | JSON Page/Data Collection、Schema、查询、导航 |
| 视觉渲染 | Vue 3 | Block 映射、现有 Vue 组件复用、页面布局 |
| 缓存 | GitHub Release Asset | 保存逐文档 Manifest 和标准化 JSON 快照；不保存图片二进制 |
| 媒体 | 同一个腾讯云 COS Bucket | `/images/content/` 哈希资源持久化 |
| 构建发布 | GitHub Actions + COSCLI | 同步、生成、验证、上传静态站点 |

**最终原则：复用飞书的内容结构和 API、Nuxt Content 的 Custom Source / Collection / 查询 / 导航、Vue 的动态组件和递归组件、GitHub Release 的版本化快照能力、COS 的对象存储。飞书 API 在 Nuxt Content 构建期 `prepare()` 中直接调用；自己只维护必要的业务适配、Block 呈现映射、逐文档增量判断和资源引用管理。**
