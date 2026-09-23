# 前端目录结构与依赖规范（第一期）

## 背景

`src/features/photos/` 平铺 41 个文件，混着连接诊断、预览流水线、舞台缩放、
评分、导出、复盘六件事；`src/features/app/` 16 个文件既是外壳又是共享 UI 库，
导致 `photos/ExportPanel` 反向 import `../app`。`docs/frontend-conventions.md`
只约定了「单个文件放什么」，没有约定「目录怎么组织、谁能依赖谁」。

TODO P0 要接入「本地文件夹」作为第二个照片来源，现有结构里相机与照片混在一个
feature，接入时还得再搬一次。

## 目标

1. 按领域归位，目录名即职责。
2. 预留 source 边界：相机相关代码集中在 `sources/camera/`，以后新增
   `sources/local/` 时 `features/*` 不动。
3. 依赖方向单向，并由 ESLint 强制，而不是只写在文档里。

**非目标（第二期）**：拆分 `useCameraSession`（412 行，连接/照片流/预览缓存/
评分/导出五件事）、`CameraPhoto` 改名为与来源无关的名字。第一期只搬位置、
拆混合文件，不改任何运行逻辑。

## 目录布局

```
src/
  main.tsx  i18n.ts  index.css
  app/                  外壳：装配与跨领域编排
  sources/camera/       相机来源：Tauri 相机边界、连接、照片流、诊断
  features/
    catalog/            照片数据底座：类型、目录、筛选排序、评分
    preview/            预览队列/调度/窗口化/缩放、照片舞台
    export/             导出
    review/             拍摄复盘、照片详情
    settings/           设置、应用更新
    performance/        帧率与内存采样（当前未接入界面，保留）
  shared/ui/            跨领域纯样式
  lib/                  Tauri 应用边界 + 通用工具
```

## 文件去向

整文件搬迁（测试同名文件随行）：

| 原位置 | 新位置 |
| --- | --- |
| `App.tsx` | `app/App.tsx` |
| `features/app/{WorkspacePanel,AppDialogs,useReviewState,useReviewKeyboard,useGlobalErrorLog}` | `app/` |
| `features/photos/keyboard` | `app/keyboard` |
| `lib/cameraApi` | `sources/camera/cameraApi` |
| `features/app/{useCameraSession,useDiagnosticActions,StatusDot}` | `sources/camera/` |
| `features/photos/{photoStream,connectionDiagnostics,ConnectionPanels,ConnectionDiagnosticDialog}` | `sources/camera/` |
| `features/photos/{catalog,localRatings,ReviewControls,StarRating}` | `features/catalog/` |
| `features/photos/{previewQueue,previewScheduler,previewSwap,windowing,zoom,PhotoStage,PhotoQuickInfo}` | `features/preview/` |
| `features/photos/{ExportPanel,exportPlan}` | `features/export/` |
| `features/photos/{shootingReview,ShootingReviewPanel,PhotoDetails}` | `features/review/` |
| `features/app/useAppUpdates` | `features/settings/` |
| `features/app/{buttonStyles,formStyles}` | `shared/ui/` |

按符号拆开的混合文件（拆完删除原文件，不留转发层）：

| 原文件 | 符号 → 新文件 |
| --- | --- |
| `photos/types.ts` | `CameraDevice` `CameraConnectionState` → `sources/camera/types.ts`；其余 → `features/catalog/types.ts` |
| `photos/labels.ts` | 筛选/排序 → `features/catalog/labels.ts`；导出 → `features/export/labels.ts`；连接/诊断 → `sources/camera/labels.ts` |
| `app/statusStyles.ts` | `exportStatusClass` → `features/export/styles.ts`；`diagnostic*` `connectionKickerClass` → `sources/camera/styles.ts`；`updateMessageClass` → `features/settings/styles.ts` |
| `photos/photoStyles.ts` | `starButtonClass` → `features/catalog/styles.ts`；其余 → `features/preview/styles.ts`；共用的 `interactive` → `shared/ui/buttonStyles.ts` 的 `interactiveClass` |
| `app/uiTypes.ts` | `ThemeMode` `LogStatus` `UpdateStatus` → `features/settings/types.ts`；`ExportStatus` `ExportControls` → `features/export/types.ts`；`CatalogControls` `LibraryStats` → `app/types.ts` |

删除：`features/app/SidePanel.tsx`（零引用）。

评分不单建 `rating/`：评分是照片属性，且 `PhotoStage` 要嵌入 `StarRating`，
单建会让 preview 依赖另一个 feature。

## 依赖规则

```
app → sources/* → features/* → features/catalog → shared / lib / i18n
```

| 位置 | 可以 import |
| --- | --- |
| `app/` | 任意 |
| `sources/<x>/` | `features/*`、`shared`、`lib`、`i18n`、同目录 |
| `features/<x>/` | `features/catalog`、`shared`、`lib`、`i18n`、同目录 |
| `features/catalog/` | `shared`、`lib`、`i18n`、同目录 |
| `shared/`、`lib/` | `i18n`、同目录 |
| `i18n.ts` | 无 |

- 跨目录一律 `@/…` 别名（`tsconfig` `paths` + vite `resolve.alias`），同目录 `./…`，
  禁止 `../`。
- 在 `eslint.config.js` 按目录 glob 配 `no-restricted-imports`，不引入新依赖。

## 实施步骤

1. `tsconfig.json` 加 `paths`，`vite.config.ts` 加 `resolve.alias`。
2. 手写五个混合文件拆出的新文件。
3. 用一次性脚本按上表搬迁整文件，并把全部 import 改写为新路径（拆分文件按
   导入的符号分别指向新文件）。
4. 删除原混合文件与 `SidePanel.tsx`。
5. `eslint.config.js` 加依赖规则。
6. 不处理 `WorkspacePanel.test.tsx` 的既有问题：`5f43e1a` 新增了两条「快捷键
   提示」测试并传入 `initialShortcutsVisible`，但组件从未实现该功能，导致 1 条
   `tsc` 错误与 2 条测试失败。补实现还是删测试属于产品决定，本期保持原样。
7. 更新 `docs/frontend-conventions.md`（新增「目录与依赖」章，删 `SidePanel` 等
   过时描述）与 `docs/architecture.md` 中的路径。

## 验收

- `tsc --noEmit` 只剩上述 1 条既有错误。
- `eslint .` 零错误；在各层临时写违规 import 均能被报出，合法依赖不误报。
- `vitest run` 与搬迁前一致：195 通过，2 条既有失败。
- 副作用 import（`import "./x.css"`）不在脚本改写范围内，需人工确认。
- vite dev（浏览器 mock 模式）真实打开页面：工作区、胶片条、星级、设置弹窗可交互。
- 原目录 `features/photos`、`features/app` 不再存在；`rg '\.\./' src` 无 import 命中。

## 第二期：拆分 `useCameraSession`、`CameraPhoto` → `Photo`

### 拆分结果

| Hook | 位置 | 职责 |
| --- | --- | --- |
| `useCameraSession` | `sources/camera` | 相机扫描与连接态、`scanError`、照片流订阅（带本地评级/精选合并后写入目录）、状态栏 `status` |
| `usePreviewCache` | `features/preview` | 预览调度器（140ms 防抖）、在途 key、代次作废、`flushPreviewBatch`、`rebuildPreviewQueue` |
| `usePhotoRatings` | `features/catalog` | 评级乐观更新与回滚、精选标记、本地存储写入、`ratingError` |
| `usePhotoExport` | `features/export` | 导出状态与导出调用 |
| `usePhotoCatalog` | `features/catalog` | 目录状态 `catalog` / `setCatalog` |
| `useCameraWorkspace` | `app` | 组合以上 hook，注入相机来源调用 |

### 目录归属

目录状态放在 `features/catalog/usePhotoCatalog`，由 app 层（`useCameraWorkspace`）创建，
`setCatalog`（类型 `SetPhotoCatalog`）作为参数分发给来源与各 feature hook。

- 不放在来源里：本地文件夹来源要写同一份目录；目录留在相机来源里，feature 要么
  依赖 `sources/camera`（违反依赖规则），要么每个来源各持一份。
- 不放在 `App.tsx`：目录不是本地 UI 状态，且 `App.tsx` 不得 import `sources/*/…Api`，
  而注入相机调用必须 import `cameraApi`；因此组合放在 app 层的 `useCameraWorkspace`。
- 状态栏 `status` 暂留相机来源：初值「正在扫描」与主要文案都来自相机；feature hook
  通过 `onStatusMessage` 写它。接入第二个来源时再考虑上移到 app 层。

### 来源调用注入

feature 自己声明所需调用的普通函数类型：`CachePhotoPreviews`（preview）、
`WritePhotoRating`（catalog）、`ExportPhotosFromSource`（export），`useCameraWorkspace`
直接传入 `cameraApi` 的 `cachePhotoPreviews` / `setPhotoRating` / `exportPhotos`。
当前来源以 `{ id: string } | null` 传入（即 `activeCamera` 本身），保留拆分前
「对象身份变化即重建 `rebuildPreviewQueue`」的依赖语义。不引入统一的
`PhotoSource` 接口：目前只有一个来源，没有第二个消费者。

### 行为保持

逐段对比拆分前后代码：除标识符替换（`activeCamera` → `source`、`setStatus` →
`onStatusMessage`、`cachePhotoPreviews` → 注入参数）与 useCallback 依赖补上注入的
稳定引用外，Tauri 调用、顺序、条件、状态文案与防抖时长均未改。effect 注册顺序
（相机：重置折叠器 → 首次扫描 → 卸载撤订阅；预览：建调度器 → 按来源 id 作废）不变。
精选文案的三元链改为 `pickStatusMessageKey` 的 `Record` 映射，映射关系不变。

以下已知前端竞态**原样保留**，不在本期修复：

- 切换语言会让 `runCameraLoad` 换引用，进而触发一次重新扫描。
- 调度器不等上一批完成：新批次可与在途批次重叠（代次作废只丢旧结果、不取消请求；
  新批次的计划会跳过仍在途的 key，而这些 key 的旧结果随后被丢弃）。
- 评级写回失败时回滚到调用时传入的 `photo.rating`，并发两次评级时可能回滚到过时值。
- 照片流句柄在 `await streamPhotos` resolve 之后才写入 ref；期间卸载或再次扫描撤不掉它，
  旧监听可能泄漏、旧批次可能写进目录。

`CameraPhoto` 只改 TS 类型名为 `Photo`，字段（如 `cameraId`）是与 Rust 的线上契约，保持不变，
不保留旧名别名。
