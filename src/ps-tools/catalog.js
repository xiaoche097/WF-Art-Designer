export const PS_SCRIPTS = Object.freeze([
    { id: "white-check", name: "白底检验", description: "用 RGB 曲线突出偏灰、偏色区域，纯白保持白色。再次运行可切换显隐，导出前请关闭检验层。" },
    { id: "batch-stamp", name: "批量盖印", description: "逐组生成盖印图层，标红并移到顶部。原组会隐藏。" },
    { id: "replace-color-suffix", name: "调色后缀替换", description: "替换或追加所选图层组的数字后缀。" },
    { id: "rename-from-list", name: "批量按列表重命名", description: "粘贴名称列表，按图层面板顺序从上到下匹配所选组。" },
]);
