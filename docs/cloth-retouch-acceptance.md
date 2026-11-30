# 衣物美化 P0 / P1 验收记录

## v2.4.28 多样片复测

额外跑了五张公开样片，覆盖远景侧身风衣与白裤、牛仔外套与黑色长裙、镂空连衣裙、黑外套与牛仔裤、户外叠穿。修正前，远景侧身图会被整体拒绝，黑色长裙和黑外套被第二个模型大片判为背景。新版结合衣物模型与已确认衣料的连通性恢复深色区域，并支持画面中占比更小的远景人物。五张均识别出主要衣物。远景的右侧白裤腿、镂空裙边和局部衣料褶缝仍有漏选。图片没有人工标注，不能据此推算全量识别准确率。

样片来源为 [风衣和白裤](https://www.pexels.com/photo/a-female-model-in-a-beige-coat-and-white-jeans-14330785/)、[牛仔外套和黑裙](https://www.pexels.com/photo/woman-in-jean-jacket-and-dress-23338670/)、[镂空连衣裙](https://www.pexels.com/photo/woman-in-brown-long-sleeve-dress-standing-beside-the-concrete-wall-9638153/)、[黑外套和牛仔裤](https://www.pexels.com/photo/woman-in-jeans-and-coat-11738318/) 和 [户外叠穿](https://www.pexels.com/photo/brunette-woman-in-denim-jacket-and-black-dress-posing-on-sidewalk-21390391/)。

## v2.4.27 衣物蒙版校验

使用同一张粉色露肩上衣配黑短裤的原图，以及前一轮白衬衫样片。校正 SCHP 输入通道顺序后，用第二个本地模型识别皮肤、头发和配件。两份结果结合后对蒙版边缘留安全像素，最后与 Photoshop 选区、图层蒙版和原图 Alpha 取交集。深色下装根据与确认衣物区域的连通性恢复覆盖，避免单独采信任一模型。

在打包后的面板中运行真实模型，并用 Photoshop 宿主的蒙版约束函数核对 20 个采样点。粉衣的肩膀、前臂、手、大腿、头发和背景采样点权重均为 0，领口、袖子和两条裤腿的采样点均有覆盖。白衬衫的衣领、胸口及袖子采样有覆盖，手、手指、手表、皮带及领口皮肤的采样点权重为 0。白衬衫画面底部有一截深色裤子，叠色中仍能看到覆盖不连续。

平铺样片未检测到可信的人体皮肤范围，要求使用 Photoshop 选区或像素蒙版限定范围。双模型推理全程本地运行。[SCHP](https://github.com/PeikeLi/Self-Correction-Human-Parsing) · [MediaPipe Selfie Multiclass](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter)

## v2.4.26 去褶效果对照

在本机像素蛋糕中分别记录原图、仅细褶、仅粗褶和两项同时启用的预览。两项同时启用时，条纹衫的总强度为 99，白衬衫为 100。条纹衫保留了黑白反差、下摆线迹和大部分条纹弯曲。白衬衫的袖褶阴影变浅，领口、口袋和横过胸口的主阴影仍可辨认。样片来源为 [Inga Munsinger Cotton 的条纹衫](https://commons.wikimedia.org/wiki/File:Marini%C3%A8re.jpg) 和 [Pexels 的白衬衫](https://www.pexels.com/photo/man-wearing-white-dress-shirt-with-arms-crossed-2294492/)。

使用对齐的屏幕预览和同一份手工衣物范围比较 WF 两个版本。下表记录粗细褶同时启用时，相对像素蛋糕预览的平均绝对亮度差，按 0–255 计。屏幕预览含渲染和缩放影响。样本限定为两张图，手工范围用于控制分割变量。

| 测量区域 | 原图 | WF v2.4.25 | WF v2.4.26 |
| --- | ---: | ---: | ---: |
| 条纹衫上胸 | 1.43 | 22.46 | 1.34 |
| 条纹衫下半衣身 | 1.01 | 27.57 | 1.00 |
| 白衬衫上臂采样区 | 3.01 | 17.19 | 2.74 |
| 白衬衫前臂采样区 | 4.37 | 21.94 | 3.09 |

本地算法根据像素明度、颜色边界和密集重复边缘限制平滑，保留纹理层，只从两个空间尺度提取需要减弱的褶皱明暗。它在两张样片上减少了条纹污染和大面积光晕。新版条纹衫处理仍偏保守，白衬衫最深折痕的减弱幅度也低于像素蛋糕预览。稳定性测试覆盖条纹反差、同色褶皱、细纹理、区域隔离和 Alpha。[边缘感知递归滤波参考](https://doi.org/10.1145/2010324.1964964)

版本 v2.3.2，Windows，2026-11-24。

## 仓库审计

- WF 的 React 网页和 Photoshop 面板共用界面，宿主通过 UXP 消息处理器访问 Photoshop。衣物工具使用该桥接，SAM 只接收来自宿主的本机请求。
- PRD §6 中的 `wrinkle.html` 和 `wrinkle.host.js` 位于 Life-ai 参考仓库。核实了前者引用缺失的 `pShadow`，后者在写回时把 Alpha 固定成 255。WF 不包含这条旧功能路径，本次改动落在 WF 的新桥接。Life-ai 工作树未被更改。
- WF 现有 RunningHub、织影、Comfy UI、批量调色、成片质检继续使用原入口。插件维护卡放在顶层「设置」，平台自己的配置入口继续保留。

## P0 验收

| 项目 | 结果与证据 |
| --- | --- |
| Alpha 与蒙版外字节 | Node 单测通过。包含 Alpha 0、117、250、255，验证透明像素的隐含 RGB、蒙版外 RGBA 和内部 Alpha 按字节保留。 |
| 原尺寸与坐标 | 模拟 UXP 测试通过。8 × 8 捕获范围位于文档偏移 (3, 5)，16 个像素的图层蒙版与 Photoshop 选区取交集，写回时偏移保持 (3, 5)。 |
| 写回隔离 | 模拟 UXP 测试通过。图层与蒙版独立创建，结果默认隐藏。蒙版写失败时取消事务，成功时提交一个历史步骤。历史状态变化和重复提交被拒绝。 |
| 位深与色彩 | 接受 8 位 sRGB，其他类型会提示先转换文档副本。16 位及其他配置的无损往返待验收。 |

## P1 验收

| 项目 | 结果与证据 |
| --- | --- |
| 本地 SAM 2.1 Tiny | 真实 CPU 推理通过。Intel i7-11800H，Python 3.12.14，PyTorch 2.7.1+cpu。256 × 256 合成上衣，权重加载 12.70 秒，正点首次 HTTP 推理 2.13 秒，复用同图特征后的正负点推理 0.15 秒。通过点内、点外及软边断言。错误配对码返回 HTTP 401。 |
| 画笔与预览 | Chromium 模拟 UXP 测试通过。覆盖独立设置、PS 蒙版导入、画笔、撤销及重做、正负点、叠色预览、100% 原像素查看和写回请求。测试宽度 320、350、768 px。 |
| 蒙版边缘 | SAM 输出使用向内羽化。P1 推理和画笔工作图的长边上限为 640 px，写回按原尺寸映射并应用原尺寸 Photoshop 约束。只有直接使用 Photoshop 蒙版且未编辑时，才逐像素使用原蒙版结果。 |
| 工具回归与构建 | 模拟 UXP 批量调色回归通过，覆盖两张 SKU 自动分析、预览、调整层配方和质检结果。网页、插件、EXE 均构建成功。实际联网生图本次未提交。 |
| 真实 Photoshop 验收 | 待安装 v2.3.2 后，按以下步骤核对 Adobe 宿主的实际结果。此次验证包含真实模型、本机 HTTP 和模拟 UXP 三个环节。 |

合成上衣指标只用于复现单次功能测试。真实服装 IoU、商业自然度、GPU、2K/3K/4K 延迟分位未统计。可选 Grounding DINO、P2 去褶与 P3 训练未纳入此次实现。官方权重由启动脚本下载，按固定 SHA-256 校验。[Meta SAM 2 模型和许可](https://github.com/facebookresearch/sam2#license)

[350 px 模拟 UXP 面板截图](assets/cloth-p1-panel.png)

## v2.3.9 文档兼容性复测

- Photoshop 2026 原生脚本验证：16 位 Adobe RGB 测试文档保留原格式和活动选区，转换后的副本是 8 位 sRGB，两层结构保留。原生「复制文档」没有带上活动选区，因此插件在复制前读取选区像素，在转换后按原坐标恢复到副本。
- 模拟 UXP 验证：扫描报告模式、位深和配置。覆盖无色彩配置、16 位 CMYK、32 位提示、转换失败清理、文档切换拦截及软选区恢复。350 px Chromium 面板验证了从扫描 16 位文档到创建副本、预览 Photoshop 蒙版和请求写入独立图层的流程。
- 本机 SAM 2.1 Tiny CPU 推理通过。测试图为 256 × 256 合成上衣，首次 HTTP 推理 1.59 秒，复用同图特征后正负点推理 0.06 秒。错误配对码返回 HTTP 401。
- Windows 安装包新增「WF美工助手 · 启动本地 SAM」开始菜单入口。通过真实 Photoshop 面板完成分割与回写仍待实点验收。

v2.3.10 修复了 Windows PowerShell 5.1 在模块未加载时无法运行权重校验的问题。脚本使用 .NET SHA-256 流式校验，继续使用相同的官方权重哈希。

## 复现

```powershell
node --test scripts/cloth-host.test.cjs
npm run build:web
npm run build:prod
$engine = Join-Path $env:LOCALAPPDATA 'WF-Art-Designer/cloth-engine'
$env:PYTHONDONTWRITEBYTECODE = '1'
& "$engine/venv/Scripts/python.exe" scripts/cloth-sam-smoke.py "$engine/sam2.1_hiera_tiny.pt"
```

真实 Photoshop 验收用独立的 8 位 sRGB 测试文档，包含透明像素、半透明衣物边缘及与衣物交叉的软选区。安装包完成后重启 Photoshop，先在断开本地服务的情况下用 PS 蒙版写出分割副本，再启服务用正负点复测。检查背景、Alpha、图层坐标、原层和选区。确认只新增隐藏的结果层及其像素蒙版，且一步撤销可清除。最后读取原图后切换文档或执行一个历史操作，验证写回被阻止。[Adobe Photoshop Imaging API](https://developer.adobe.com/photoshop/uxp/2022/ps-reference/media/imaging)
