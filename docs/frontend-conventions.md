# 前端约定

`src/` 的目录、依赖方向和状态归属。界面规则在 [DESIGN.md](../DESIGN.md)，NSH 的通用规则以官方 Design Guides 和 Coding Guides 为准，这里只写本项目自己的决定。

## 目录和依赖

```
App.tsx               入口：选主题，挂根组件
Gallery.tsx           组件总览，只在开发时用，不进安装包
src/app/              根组件、导航、启动时把各个状态接起来
src/<业务>/           library viewer transfer camera remote stats
src/domain/           照片、标记、筛选、统计、格式化：纯函数
src/ui/               应用自己的组件
src/theme/ src/lib/   主题和动效 token；触感、常亮、存盘
src/settings.ts       偏好
ext/                  Rust 扩展
```

- `domain`、`ui`、`lib`、`theme` 不引用任何业务目录。
- 业务之间引用的是对方的状态和动作（`library/library.ts`、`transfer/transfers.ts` 导出的函数），不引用对方的屏。
- 需要跨业务接线的事（连上相机后开始读照片、传输接着跑）写在 `app/boot.ts`，业务自己不互相订阅。
- 不留转发用的 re-export，移动文件就改调用方。

新文件放哪，按顺序问：换掉界面还要吗？要就是 `domain`。几个业务都用的样子？`ui`。都不是，放进它所属的业务目录。

## 状态

- 一份状态只有一个文件能写。文件里的 `signal` 不导出，对外只给读取函数和动作：`photos()`、`setRating(photo, 4)`。
- 能算出来的不存，用 `computed`。比如「存过没有」是从传输记录里算的。
- 组件里只留自己的临时状态：展开没有、正在拖。
- 异步结果回来时先确认还有没有用。连接和读列表都带一个号，号变了就丢掉结果。
- 相机照片和演示照片走同一个 `CameraLink` 接口，界面不判断来源。

## 组件

- 屏幕只用 `src/ui` 的组件和主题里的名字，不写颜色值、字号和圆角数字，也不直接用 `nsh/base` 的控件。缺什么先加进 `src/ui`。
- 组件的每种状态都摆在 `Gallery.tsx` 里（`nsh run Gallery.tsx --target ios`）。改组件先在那里把浅色深色各看一遍，再看用到它的屏。
- 两端不同的样子放在 `src/ui` 里分，业务屏里出现平台判断，先想能不能收进组件。
- 图标按钮必须给读屏名字；点得到的东西 iOS 至少 44，Android 至少 48。
- 长列表用 `List`，行类型用 `rowType` 区分，行里的状态从 id 读，不存在行组件里。

## 文案

- 全部在 `locales/app.yml`，中英文一起加，`nsh check` 会检查键名。
- 每种语言单独一行，不写成行内 `{ zh-Hans: …, en: … }`。
- 英文里带数量的句子写成单复数都通顺的（`Saved 3 to your library`），NSH 的国际化没有复数规则。
- 用词表在 `DESIGN.md` 末尾。

## 测试

- 测试和被测文件放在一起，`*.test.ts` / `*.test.tsx`。只断言用户看得到的结果。
- `src/domain` 的规则都要有测试。界面测试走完整流程，用演示照片，不需要相机。
- 协议的测试在 `ext/nikon-link`，连的是同一个假相机。

```bash
nsh check                                   # 类型、文案键、主题 class
nsh test                                    # 界面和逻辑
cargo test --manifest-path ext/nikon-link/Cargo.toml
cargo test --manifest-path ext/device-kit/Cargo.toml
```

没有相机时，在电脑上起一个假的，手机或模拟器里把相机地址改成电脑的地址：

```bash
cargo run --manifest-path ext/nikon-link/Cargo.toml --example fake-camera -- --photos ~/Pictures/samples --count 240
```
