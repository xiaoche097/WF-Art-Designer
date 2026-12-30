import assert from "node:assert/strict";
import test from "node:test";
import {
    buildSubmitBody,
    buildWorkflowNodeInfoList,
    coerceWorkflowFieldValue,
    describeWorkflowTaskFailure,
    extractWorkflowResultUrls,
    flattenWorkflowInputs,
    initialWorkflowValues,
    isWorkflowImageRow,
    parseWorkflowPrompt,
    workflowRowKey,
} from "./rhWorkflowSchema.js";

const PROMPT = {
    3: { class_type: "KSampler", inputs: { seed: 42, steps: 20, cfg: 7.5, model: ["4", 0] } },
    6: { class_type: "CLIPTextEncode", inputs: { text: "a girl", clip: ["4", 1] } },
    9: { class_type: "SaveImage", inputs: { filename_prefix: "ComfyUI" } },
};

test("describeWorkflowTaskFailure 优先给出 failedReason 的节点与异常", () => {
    const detail = describeWorkflowTaskFailure({
        errorCode: "805",
        errorMessage: "工作流运行失败",
        failedReason: {
            node_id: "998",
            node_name: "ImageScaleToTotalPixelsX",
            exception_type: "prompt_outputs_failed_validation",
            exception_message: "Required input is missing",
        },
    });
    assert.equal(detail, "节点 #998 ImageScaleToTotalPixelsX · Required input is missing");
});

test("describeWorkflowTaskFailure 没有 failedReason 时退回 errorMessage / errorCode", () => {
    assert.equal(describeWorkflowTaskFailure({ errorMessage: "工作流运行失败" }), "工作流运行失败");
    assert.equal(describeWorkflowTaskFailure({ errorCode: "433" }), "433");
    assert.equal(describeWorkflowTaskFailure(null), "");
});

test("parseWorkflowPrompt 支持字符串、prompt 字段与 data 包裹", () => {
    assert.deepEqual(parseWorkflowPrompt({ prompt: JSON.stringify(PROMPT) }), PROMPT);
    assert.deepEqual(parseWorkflowPrompt({ data: { prompt: PROMPT } }), PROMPT);
    assert.deepEqual(parseWorkflowPrompt(PROMPT), PROMPT);
    assert.equal(parseWorkflowPrompt("not json"), null);
});

test("flattenWorkflowInputs 跳过连线数组并按节点号排序", () => {
    const rows = flattenWorkflowInputs(PROMPT);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows.map((r) => r.nodeId), ["3", "3", "3", "6", "9"]);
    assert.ok(rows.every((r) => r.fieldName !== "model" && r.fieldName !== "clip"));
});

test("字段类型与多行判定", () => {
    const rows = flattenWorkflowInputs({
        1: { class_type: "X", inputs: { seed: 1, text: "x".repeat(80), flag: true } },
    });
    const byName = Object.fromEntries(rows.map((r) => [r.fieldName, r]));
    assert.equal(byName.seed.fieldType, "NUMBER");
    assert.equal(byName.flag.fieldType, "BOOLEAN");
    assert.equal(byName.text.multiline, true);
    assert.equal(byName.seed.multiline, false);
});

test("coerceWorkflowFieldValue 按字段类型转换", () => {
    assert.equal(coerceWorkflowFieldValue({ fieldType: "NUMBER" }, "128"), 128);
    assert.equal(coerceWorkflowFieldValue({ fieldType: "NUMBER" }, "abc"), "abc");
    assert.equal(coerceWorkflowFieldValue({ fieldType: "BOOLEAN" }, "true"), true);
    assert.equal(coerceWorkflowFieldValue({ fieldType: "BOOLEAN" }, "否"), false);
    assert.equal(coerceWorkflowFieldValue({ fieldType: "STRING" }, "7"), "7");
});

test("buildWorkflowNodeInfoList 只提交改过的字段", () => {
    const rows = flattenWorkflowInputs(PROMPT);
    const values = initialWorkflowValues(rows);
    assert.deepEqual(buildWorkflowNodeInfoList(rows, values), []);

    values[workflowRowKey({ nodeId: "3", fieldName: "seed" })] = "123";
    values[workflowRowKey({ nodeId: "6", fieldName: "text" })] = "a boy";
    const list = buildWorkflowNodeInfoList(rows, values);
    assert.deepEqual(list, [
        { nodeId: "3", fieldName: "seed", fieldValue: 123 },
        { nodeId: "6", fieldName: "text", fieldValue: "a boy" },
    ]);
});

test("buildSubmitBody 组装 create 接口请求体", () => {
    const body = buildSubmitBody("key", {
        workflowId: " 1904136902449209346 ",
        nodeInfoList: [{ nodeId: "3", fieldName: "seed", fieldValue: 1 }],
        instanceType: "plus",
        retainSeconds: "999",
        accessPassword: "pw",
    });
    assert.equal(body.apiKey, "key");
    assert.equal(body.workflowId, "1904136902449209346");
    assert.equal(body.instanceType, "plus");
    assert.equal(body.retainSeconds, 180);
    assert.equal(body.accessPassword, "pw");
    assert.equal(body.nodeInfoList.length, 1);
});

test("extractWorkflowResultUrls 去重并优先媒体链接", () => {
    const urls = extractWorkflowResultUrls([
        { fileUrl: "https://cdn/x/1.png", fileType: "png" },
        { fileUrl: "https://cdn/x/1.png" },
        { url: "https://cdn/x/2.jpg" },
        { nested: { fileUrl: "https://cdn/x/page" } },
    ]);
    assert.deepEqual(urls, ["https://cdn/x/1.png", "https://cdn/x/2.jpg"]);
});

const IMAGE_PROMPT = {
    4: { class_type: "LoadImage", inputs: { image: "default-uploaded.png", upload: "image" } },
    6: { class_type: "CLIPTextEncode", inputs: { text: "a girl" } },
};

test("isWorkflowImageRow 只把 LoadImage 的图片字段当图位", () => {
    const rows = flattenWorkflowInputs(IMAGE_PROMPT);
    const imageRow = rows.find((row) => row.classType === "LoadImage");
    assert.equal(isWorkflowImageRow(imageRow), true);
    assert.equal(isWorkflowImageRow(rows.find((row) => row.fieldName === "text")), false);
});

test("buildWorkflowNodeInfoList 把图位上传后的文件名并入 nodeInfoList", () => {
    const rows = flattenWorkflowInputs(IMAGE_PROMPT);
    const imageRow = rows.find((row) => row.classType === "LoadImage");
    const values = initialWorkflowValues(rows);
    const key = workflowRowKey(imageRow);
    const list = buildWorkflowNodeInfoList(rows, { ...values, [key]: "default-uploaded.png" }, { [key]: { fileName: "wf_upload_12345.png" } });
    assert.deepEqual(list, [{ nodeId: "4", fieldName: "image", fieldValue: "wf_upload_12345.png" }]);
});

test("未放图时不下发图片字段，交给工作流默认图", () => {
    const rows = flattenWorkflowInputs(IMAGE_PROMPT);
    const values = initialWorkflowValues(rows);
    assert.deepEqual(buildWorkflowNodeInfoList(rows, values, {}), []);
});
