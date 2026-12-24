<p align="center">
  <img src="plugin/icons/wf-brand.png" width="96" alt="WF 美工助手">
</p>

# WF 美工助手

面向电商修图的 Photoshop UXP 插件。把 AI 工作流、服装批量调色、白底成片质检和衣物蒙版编辑放进同一个面板。

**[下载最新 Windows 安装包](https://github.com/xiaoche097/WF-Art-Designer/releases/latest)** · [版本记录](https://github.com/xiaoche097/WF-Art-Designer/releases) · [衣物美化验收记录](docs/cloth-retouch-acceptance.md)

## 安装

支持 Windows 上的 Photoshop 26.0 及更新版本。本地面板依赖 UXP 8 和 Edge WebView2 Runtime。

1. 打开 [最新发布页](https://github.com/xiaoche097/WF-Art-Designer/releases/latest)，在 **Assets** 下载 `WfArtAssistant-<版本>-Installer.exe`。
2. 保存文档，退出 Photoshop，运行 EXE 安装。
3. 重新打开 Photoshop，从 **增效工具 → WF美工助手** 打开面板。

安装后，双击桌面上的 **WF美工助手** 可打开状态启动器。开始菜单和安装完成页也提供入口。启动器会显示插件安装及 UXP 启用状态、Photoshop 版本，以及面板是否已在本次 Photoshop 会话中成功加载。打开 Photoshop 中的「增效工具 → WF美工助手」后，启动器会自动刷新。

如果插件未安装，点击 **安装插件**。已有安装文件时，可点击 **重新安装插件**。请先保存文档并退出 Photoshop。启动器会下载并校验它所对应版本的官方安装包，再打开安装向导。

## 功能

| 板块 | 主要用途 |
| --- | --- |
| PS 工具 | 从顶栏直接打开 Photoshop 工具。 |
| 创意中心 | 套图、花型、模特、素材库和提示词库。 |
| 织影 | 配置自己的 API 地址和密钥，拉取并选择模型。支持 Gemini 和 OpenAI Images 兼容接口。 |
| Comfy UI | 连接自己的 ComfyUI，选择并运行工作流。 |
| 提效工具 | 批量调色、白底成片质检、衣物分割与蒙版编辑、自动推边和尺码表生成。 |
| 设置 | 检查 GitHub 最新稳定版，下载更新或当前版本安装包。 |

织影拉取模型时只显示可识别的图像生成和编辑模型。供应商使用无法识别的别名时，可手动填写图像模型 ID。选好模型后，可在「参数设置」里选择该模型的分辨率和比例。供应商返回的选项优先，标准模型可使用其公开规格。未提供可用选项时使用供应商默认值。

### 尺码表生成

在工作框中上传第一张底图，第二张默认使用线稿参考图，可切换替换。选品类和测量部位后核对提示词。「生成」提交所有工作框，「单独重生成」只提交当前框。点选结果缩略图可用作尺码表款式图，也可以跳过生成直接上传款式图。

线稿生成沿用原工具的本机织影桥（3210）。自动品类识别、ERP 取码都在插件内完成，不再依赖本机 3211/3212/3213 服务（LibTV 3220 已下线）。连接后按模型提供的参数显示选项。旧版织影桥会忽略思考强度、Google 搜索和图片工具的选择。仓库中的 [织影桥兼容补丁](docs/zhiying-size-chart.patch) 仅供维护独立服务时使用，插件不会自动修改服务。补丁应用前请在服务副本中用 `git apply --check` 检查版本，更新后需重启对应服务。撤销时可用 `git apply -R` 反向应用同一补丁。

织影桥 3210 可用 [`scripts/zhiying-bridge`](scripts/zhiying-bridge) 保持常驻：`ensure-bridge.ps1` 检测端口并在未监听时用本机 node 拉起 `server.js`，`register-task.ps1` 注册每 5 分钟巡检的计划任务（登录后自动恢复）。桥目录默认读 `E:\织影LibTV-安装包\服务\ZhiYingBridge`，换机器时用环境变量 `ZHIYING_BRIDGE_DIR`、`ZHIYING_NODE_EXE` 指定。

在 **提效工具 → 尺码表生成** 粘贴 Excel 表格（首列尺码，每行一个尺码），或按款号直接从 ERP 取码：插件宿主直连 `erp.gzwfkj.com`，不需要本机取码桥。套装上下表需使用相同的尺码顺序。可选款式图和身高体重推荐，选择电脑端或手机端后生成预览并导出可编辑的分层 PSB。输出单位为英寸。

首次点「ERP 登录」有三种方式，任选其一：

- **扫码（推荐）**：点「① 打开 ERP 登录页」在浏览器完成钉钉扫码并保持登录，再点「② 我已扫码，同步登录态」，插件会把浏览器里的登录态同步进来，全程不用复制令牌。
- **账号密码**：填账号、密码和图形验证码直接登录。
- **粘贴令牌**：展开「用浏览器令牌登录」粘贴 ERP 的 `access_token`（免验证码）。

扫码同步依赖本机小服务 `scripts/zhiying-bridge/erp-token-agent.cjs`（仅监听 127.0.0.1:3215）：它读取浏览器缓存里的 ERP 令牌，逐条向 ERP 校验，只返回真正可用的那条，所以不会把失效令牌写进插件。该服务已纳入 `ensure-bridge.ps1` 一起守护。若提示「同步服务未启动」，运行一次 `register-task.ps1` 即可。

登录返回的令牌与账号保存在插件数据目录 `wf-erp/erp-state.json`，令牌失效时再次登录即可。取码后可以跳转自检数据和前台在售尺码，点击尺码或表头调整导出范围。空表中的占位符不能导出。

上传款式图后，插件用安装包内置的衣物分割模型（`schp-atr-18-int8-static.onnx`）自动判品类（上衣/裤子/裙子/套装），判不出时保留手动选择。

插件内选择「在 PS 中打开电脑端」或「在 PS 中打开手机端」，尺码表会以独立的分层 PSD 文档打开。文件位于临时目录，请用「另存为」保存到工作目录。网页版对应按钮下载 PSD。两端均可单独导出 PSB。

文字图层默认使用 Arial（PostScript 名为 ArialMT），预览也优先使用 Arial。接收方需要安装该字体。建议使用英文部位名，中文或特殊符号可能需要其他字体。Photoshop 若提示更新文字图层，请选择「更新」并核对排版。

### 批量调色

在 Photoshop 给服装图层组添加像素蒙版，组的混合模式保持「穿透」。在 **提效工具 → 批量调色** 读取蒙版组，加入最多 40 张 SKU 参考图。可自动取色、手动框选修正和逐款预览。写入后，每个 SKU 都有一组可编辑的 Photoshop 原生调整层。

### 成片质检

在 **提效工具 → 成片质检** 检查白底商品图的尺寸、背景、主体越界、边缘溢色、曝光和清晰度。批量调色与质检均在本地运行，支持 1200 万像素以内的文档。相关算法参考 [Life-ai 商业精修](https://github.com/xiaoche0907/Life-ai/tree/005d77b)。

### 衣物美化

在 **提效工具 → 衣物美化** 导入图片或读取当前 Photoshop 文档。本地模型识别上装、裤子、裙子和连衣裙。上下装可以联动，也可以分别调整总强度、细褶和粗褶。用「擦回原图」在预览上恢复局部细节，或打开大图分屏核对原图和效果。Photoshop 选区、图层蒙版和画笔都会受衣物识别范围约束，识别边缘向内收缩后才允许写入。结果写入独立可见图层，处理范围之外的结果像素保持透明。

「局部修复 · AI」提供去毛球与灰尘、去汗渍、衣缘修整、衣物精修、裙子蓬松、裙摆平整及独立鞋面去污。需要在织影账户管理中配置图片编辑模型，并确认发送。只发送授权区域内的像素。生成后可比较原图、调节效果强度，再写入新图层。衣缘和裙摆的修饰限于原轮廓内。

穿着照在本机同时识别衣物和皮肤、头发、配件。平铺衣物先在 Photoshop 框选，或者在「高级 · 蒙版」中选取像素蒙版。常见非 sRGB 和 16 位文档会自动准备 8 位 sRGB 工作副本，原文档保留原格式。美化主要减弱可见的褶皱明暗，适合适度修饰。通过源码构建时，首次构建会下载并校验随包附带的识别模型。[衣物美化验收记录](docs/cloth-retouch-acceptance.md)

## 提示词库与 Skills Wiki

「提示词库」位于 Comfy UI 旁边。任务与风格按分类浏览，搜索可查当前库的全部分类。收录整套换装、仅换上装或下装、图 1 印花迁移到图 2、风格复刻及场景复刻。点「使用」会打开织影，并把所选内容追加到提示词框。

场景复刻模板使用 5S，从主体、风格、镜头与构图、场景环境、光照与影调读取参考，并明确两张参考图各自的作用。[5S 提示法公开教程](https://www.bilibili.com/video/BV112pg6cEeP/)

推荐先选任务提示词，再按需叠加一项风格。使用参考图做局部编辑时，写清目标和保留内容，例如只换商品颜色，同时保留轮廓、材质与标识。适合复用的版本可在库内保存。

## 创意中心

在「工具库」右侧进入「创意中心」。

- **套图**。按项目保存商品事实、参考图和分镜稿。使用内置方案或从最多八张参考图反推新方案，逐张编辑与生成。审核通过的成片可导出 ZIP，随包附有分镜顺序、生成提示词与审核记录。
- **花型**。从商品图提取印花，按主题起稿、用 AI 改色或生成衍生款。「本地改色」可从图中取色，按颜色范围替换并即时对比。图案可以继续验缝、导出 300 DPI 平铺 PNG，或根据图案和已知事实生成跨境 Listing。
- **模特**。用导入或库存的模特参考图生成不同机位的定妆照。
- **素材库**。分类保存商品、套图、花型和模特图片，用作参考或置入 Photoshop 独立图层。

生成使用织影当前配置的图像模型。套图反推需要单独填写同一供应商支持的视觉理解模型 ID。流程参考 [EcomGen](https://github.com/linbei0/EcomGen/tree/894e7fb62d50eb8f1f79959cadba97bb791bdc03)，验缝算法的许可证随包提供。

**智能条纹重构（Stripe Control）**。在创意中心可导入图片、直接读取 PSD / PSB 保存的合成图，或读取 Photoshop 当前画布、图层和选区。框出单块平整面料后，分析周期、方向、色组和宽度。滑杆、数值和颜色设置在本地更新原始与目标纹理，支持导出一个完整周期的无缝 PNG，以及将重构指令追加到织影。当前交付为 P0/P1 条纹取样与纹理参考，自动衣片分割、服装曲面贴合、成片输出和自动质检待实现。

## 检测更新

打开 **设置 → 插件与更新**。v2.3.3 起，进入设置会立即查询，停留在设置时每 5 分钟复查，也可以随时点击「检测更新」。每次查询直接读取 GitHub 的最新正式 Release。发现新版后，下载 EXE、运行安装器，再重启 Photoshop。需要修复当前安装时，使用「重新安装插件」下载当前版本的 EXE。

## 网页预览与开发

```sh
npm ci
npm run build:web
npm run serve:web
```

在浏览器打开 `http://127.0.0.1:4173/`。使用 `npm run watch:web` 持续构建，刷新网页查看改动。网页与插件共用 React 界面，Photoshop 文档、图层、任务提交及插件缓存操作在 Photoshop 面板中完成。

- `src/` 是 React 界面，`plugin/host/` 是 UXP 宿主桥接，`local-engine/` 是本地 SAM 服务。
- `npm run build:prod` 生成插件目录 `dist/`。
- `npm run release:plain` 生成 Windows EXE 和 CCX。可以通过 `ISCC` 环境变量指定 Inno Setup 编译器。

### 面板启动失败

先核对 Photoshop 版本和 Windows 中的 Microsoft Edge WebView2 Runtime。面板显示「未能启动」时，可点「重试加载」。报障时附上面板中的错误代码、Photoshop 版本和插件版本。升级后仍加载到旧版时，检查系统和用户 UXP 目录有无同 ID 的旧副本，以及两个登记的版本能否对应到磁盘文件。 [Adobe WebView 版本要求](https://developer.adobe.com/photoshop/uxp/2022/uxp-api/reference-js/global-members/html-elements/html-web-view-element) · [Microsoft WebView2 Runtime 检测说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution#detect-if-a-webview2-runtime-is-already-installed)

### 发布新版

1. 同步更新 `plugin/manifest.json`、`package.json` 和锁文件的版本，构建并校验安装包。
2. 推送源码，在本仓库创建正式 Release，使用 `vX.Y.Z` 标签，附上 `WfArtAssistant-X.Y.Z-Installer.exe` 和对应 SHA-256 文件。发布时设置为最新稳定版。
3. 同一个安装包同步到美工一组共享盘：`npm run release:share`（构建 + 打包 + 生成 SHA-256 + 复制到 `\\172.21.11.221\后期部\美工一组\美工助手\<版本>` + 写 `最新版-<版本>.txt`）。换共享盘位置时用环境变量 `WF_SHARE_DIR` 指定。
4. 核对 [最新发布页](https://github.com/xiaoche097/WF-Art-Designer/releases/latest) 可以匿名下载，再用前一版插件的「检测更新」检查新版本。保留已发布的 EXE，以便对应版本重装。

插件追踪的是 GitHub 的正式 Release。源码提交、草稿和预发布不会触发稳定版更新提示。[GitHub Releases API](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
