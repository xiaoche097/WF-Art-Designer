import { templates } from "./nanoBanana3Templates.js";

const autoFrame = "上衣采用上半身且头部可见，裤子或短裙采用腹部至脚部且不露头，连衣裙、套装采用全身且头部可见，其他按商品完整展示取景";
export const nanoFields = [
    { key: "target", label: "主体" },
    { key: "ratio", label: "比例", options: ["2:3", "3:4", "1:1", "4:5", "16:9", "9:16", "21:9"] },
    { key: "frame", label: "景别", options: ["根据产品自动取景", "上半身，头部可见", "腹部至脚部，不露头", "全身，头部可见", "细节特写"] },
    { key: "factor", label: "倍率" },
];

export function renderNanoPrompt(template, values = {}) {
    const vars = {
        主体: values.target?.trim() || template.target || "指定主体",
        比例: values.ratio || "2:3",
        景别: !values.frame || values.frame === "根据产品自动取景" ? autoFrame : values.frame,
        倍率: Math.min(10, Math.max(0.1, Number(values.factor) || 0.7)),
    };
    return template.body.replace(/{{(主体|比例|景别|倍率)}}/g, (_, key) => vars[key]);
}

export const nanoPrompts = templates.map(template => ({
    id: "nb3-" + template.id, category: template.cat, name: template.title,
    tag: template.desc, text: renderNanoPrompt(template), template,
}));
