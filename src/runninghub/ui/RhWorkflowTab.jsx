/**
 * RunningHub 工作流子页：填 workflowId → 读取节点参数 → 改参数 / 放图 → 运行 → 看结果。
 * 与「RH 应用」子页并存，走 /task/openapi/create（workflowId + nodeInfoList）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { core, app } from "photoshop";
import { usePersistedState } from "../../hooks/usePersistedState.js";
import { useRhApiKey } from "../hooks/useRhApiKey.js";
import { SettingsCard } from "../../components/settings/SettingsCard.jsx";
import { safeOpenExternal } from "../../utils/safeOpenExternal.js";
import { isInWebView, wfArtAssistantPickImageFileToUploadSession, wfArtAssistantReleaseUploadSession } from "../../bridge/uxpBridge.js";
import { captureAll } from "../../components/ImageUpload/captureUtils.js";
import { RH_DEFAULT_BASE_URL } from "../constants.js";
import { rhUploadBinary } from "../upload.js";
import { formatRhError } from "../rhErrorCodes.js";
import { normalizeRhImageLongEdgeMax } from "../rhImageLongEdge.js";
import {
    RH_PS_CAPTURE_JPEG_QUALITY,
    rhCaptureFileName,
    stripBase64FromDataUrl,
} from "./wfaRhWorkPanelLogic.js";
import { RhImagePreviewField } from "./RhImagePreviewField.jsx";
import { getTempResultFolder, saveImageWithBounds } from "../../utils/imageSaver.js";
import { performAutoPlace } from "../../utils/autoPlace.js";
import { notifyResultFilesChanged } from "../../utils/resultFilesSync.js";
import { readAutoReturnEnabled } from "../../utils/sharedInteractionSettings.js";
import {
    buildWorkflowNodeInfoList,
    fetchRhWorkflowInputs,
    initialWorkflowValues,
    isWorkflowImageRow,
    runRhWorkflowAndWait,
    workflowRowKey,
} from "../rhWorkflowApi.js";

const WORKFLOW_ID_KEY = "rh_workflow_id";
const WORKFLOW_OPTIONS_KEY = "rh_workflow_options";

const INSTANCE_TYPES = [
    { id: "", label: "默认 24G" },
    { id: "plus", label: "plus 48G" },
    { id: "ultra", label: "ultra 84G" },
];

/** 常用工作流：固定两个，点一下直接读取参数，不用每次手输 ID（名字取 RunningHub 工作流列表里的真实名称） */
const PRESET_WORKFLOWS = [
    {
        id: "2127232398504062978",
        name: "KandinSky SR 2.0 极速图片高清放大｜4倍放大",
        hint: "7 个节点 · 4 倍高清放大",
    },
    {
        id: "2119673245753499649",
        name: "flux2-klein-TTP分块-胶片级高清修复放大-640",
        hint: "38 个节点 · 胶片级修复放大",
    },
];

function shortValue(value, max = 40) {
    const text = String(value == null ? "" : value);
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
        reader.readAsDataURL(file);
    });
}

/** 抓 PS 当前画布：和本地 ComfyUI 完全同一条链路（captureAll + 保留 uploadSession 直接喂上传） */
async function capturePsCanvas(longEdgeMax, uploadImageFormat) {
    const opts = {
        longEdgeMax: normalizeRhImageLongEdgeMax(longEdgeMax),
        uploadEncodeFormat: uploadImageFormat || "png",
        jpegQuality: RH_PS_CAPTURE_JPEG_QUALITY,
        __retainUploadSession: true,
    };
    if (isInWebView()) return captureAll("canvas", opts);
    let res;
    await core.executeAsModal(async (executionContext) => {
        const docId = app.activeDocument?.id;
        if (!docId) throw new Error("[NO_DOC]请先打开一个文档");
        const suspensionID = await executionContext.hostControl.suspendHistory({ documentID: docId, name: "RH 工作流截取" });
        try {
            res = await captureAll("canvas", opts);
        } finally {
            await executionContext.hostControl.resumeHistory(suspensionID);
        }
    }, { commandName: "RH 工作流截取" });
    return res;
}

export function RhWorkflowTab({ active = true, sharedSettings = {} }) {
    const { pushStatus } = sharedSettings;
    const { apiKey } = useRhApiKey();
    const apiKeyTrim = (apiKey || "").trim();

    const [workflowId, setWorkflowId] = usePersistedState(WORKFLOW_ID_KEY, "");
    const [options, setOptions] = usePersistedState(WORKFLOW_OPTIONS_KEY, { instanceType: "", retainSeconds: "", accessPassword: "" });
    const [rows, setRows] = useState([]);
    const [values, setValues] = useState({});
    const [images, setImages] = useState({});
    const [imageBusy, setImageBusy] = useState("");
    const [schemaFor, setSchemaFor] = useState("");
    const [loadError, setLoadError] = useState("");
    const [runError, setRunError] = useState("");
    const [loading, setLoading] = useState(false);
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState("");
    const [taskId, setTaskId] = useState("");
    const [results, setResults] = useState([]);
    const [placeNote, setPlaceNote] = useState("");
    const [placeContext, setPlaceContext] = useState(null);
    const [placeToken, setPlaceToken] = useState("");
    const [filter, setFilter] = useState("");
    const abortRef = useRef(null);
    const fileInputRef = useRef(null);
    const fileTargetRef = useRef(null);

    useEffect(() => () => {
        if (abortRef.current) abortRef.current.abort();
    }, []);

    const workflowIdTrim = workflowId.trim();
    const schemaLoaded = schemaFor === workflowIdTrim && rows.length > 0;

    const imageRows = useMemo(() => rows.filter((row) => isWorkflowImageRow(row)), [rows]);
    const paramRows = useMemo(() => rows.filter((row) => !isWorkflowImageRow(row)), [rows]);

    const changedRows = useMemo(() => buildWorkflowNodeInfoList(rows, values, images), [rows, values, images]);
    const changedParamCount = useMemo(() => buildWorkflowNodeInfoList(rows, values).length, [rows, values]);
    const filledImageCount = useMemo(
        () => imageRows.filter((row) => images[workflowRowKey(row)]?.fileName).length,
        [imageRows, images]
    );

    const visibleRows = useMemo(() => {
        const keyword = filter.trim().toLowerCase();
        if (!keyword) return paramRows;
        return paramRows.filter((row) =>
            `${row.nodeId} ${row.classType} ${row.fieldName}`.toLowerCase().includes(keyword)
        );
    }, [paramRows, filter]);

    const loadSchema = useCallback(async (targetId) => {
        const id = String(targetId || workflowIdTrim || "").trim();
        setLoadError("");
        setRunError("");
        setResults([]);
        setTaskId("");
        if (!apiKeyTrim) {
            setLoadError("请先在「RunningHub 账户」卡片里填写 API Key");
            return;
        }
        if (!id) {
            setLoadError("请填写工作流 ID，或直接点上面的常用工作流");
            return;
        }
        setLoading(true);
        try {
            const { rows: nextRows } = await fetchRhWorkflowInputs(RH_DEFAULT_BASE_URL, apiKeyTrim, id);
            setRows(nextRows);
            setValues(initialWorkflowValues(nextRows));
            setImages({});
            setSchemaFor(id);
            const imageCount = nextRows.filter((row) => isWorkflowImageRow(row)).length;
            pushStatus?.(`已读取 ${nextRows.length - imageCount} 个参数${imageCount ? `、${imageCount} 个图位` : ""}`, 3000);
        } catch (error) {
            setRows([]);
            setValues({});
            setImages({});
            setSchemaFor("");
            setLoadError(formatRhError({ message: error?.message, status: error?.status }));
        } finally {
            setLoading(false);
        }
    }, [apiKeyTrim, workflowIdTrim, pushStatus]);

    const loadPreset = useCallback((preset) => {
        setWorkflowId(preset.id);
        void loadSchema(preset.id);
    }, [loadSchema, setWorkflowId]);

    const updateValue = useCallback((row, nextValue) => {
        setValues((prev) => ({ ...prev, [workflowRowKey(row)]: nextValue }));
    }, []);

    /** 打开子页时自动把上次用的工作流参数读出来，省得每次手点 */
    const autoLoadedRef = useRef(false);
    useEffect(() => {
        if (autoLoadedRef.current) return;
        if (!active || !apiKeyTrim || !workflowIdTrim || loading) return;
        autoLoadedRef.current = true;
        void loadSchema();
    }, [active, apiKeyTrim, workflowIdTrim, loading, loadSchema]);

    const resetValues = useCallback(() => {
        setValues(initialWorkflowValues(rows));
        pushStatus?.("参数已还原为工作流默认值", 2500);
    }, [rows, pushStatus]);

    /** 图位：UXP 里走宿主文件选择 + RunningHub 上传；网页预览里退回 <input type=file> */
    const putImage = useCallback((row, asset) => {
        const key = workflowRowKey(row);
        setImages((prev) => ({ ...prev, [key]: asset }));
    }, []);

    const clearImage = useCallback((row) => {
        const key = workflowRowKey(row);
        setImages((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
        });
    }, []);

    /** 点图位：PS 里抓当前画布 → 上传 RunningHub；网页预览没有画布，退回选本机文件 */
    const captureToSlot = useCallback(async (row) => {
        if (!apiKeyTrim) {
            setRunError("请先在「RunningHub 账户」卡片里填写 API Key");
            return;
        }
        const key = workflowRowKey(row);
        setImageBusy(key);
        setRunError("");
        try {
            const capture = await capturePsCanvas(sharedSettings.uploadLongEdgeMax, sharedSettings.uploadImageFormat);
            if (!capture) throw new Error("抓取画布失败，请确认已打开文档");
            const sessionId = String(capture.uploadSessionId || "").trim();
            const base64 = sessionId ? "" : stripBase64FromDataUrl(capture.uploadBase64);
            if (!sessionId && !base64) throw new Error("画布为空，没取到图像");
            const mimeType = capture.mimeType || "image/png";
            const asset = await rhUploadBinary(
                RH_DEFAULT_BASE_URL,
                apiKeyTrim,
                base64,
                rhCaptureFileName("rh_workflow", mimeType),
                mimeType,
                { uploadSessionId: sessionId }
            );
            putImage(row, {
                fileName: asset.fileName,
                mimeType,
                pending: {
                    previewBase64: capture.previewBase64,
                    aspectRatio: capture.uploadWidth && capture.uploadHeight ? capture.uploadWidth / capture.uploadHeight : null,
                },
            });
            setPlaceContext({ bounds: capture.bounds || null, docId: capture.docId ?? null });
            pushStatus?.(`已抓取画布并上传：${shortValue(asset.fileName, 36)}`, 3000);
            if (sessionId) wfArtAssistantReleaseUploadSession(sessionId).catch(() => {});
        } catch (error) {
            setRunError(formatRhError({ message: error?.message, status: error?.status, rawBody: error?.rawBody }));
        } finally {
            setImageBusy("");
        }
    }, [apiKeyTrim, putImage, pushStatus, sharedSettings.uploadImageFormat, sharedSettings.uploadLongEdgeMax]);

    /** 备用通道：从本机选一张图（UXP 走宿主文件选择器，网页预览走 input[type=file]） */
    const pickImageFromFile = useCallback(async (row) => {
        if (!apiKeyTrim) {
            setRunError("请先在「RunningHub 账户」卡片里填写 API Key");
            return;
        }
        if (!isInWebView()) {
            fileTargetRef.current = row;
            fileInputRef.current?.click();
            return;
        }
        const key = workflowRowKey(row);
        setImageBusy(key);
        setRunError("");
        try {
            const picked = await wfArtAssistantPickImageFileToUploadSession({ previewMaxEdge: 512 });
            if (picked?.cancelled) return;
            if (!picked?.ok) throw new Error(picked?.message || "选择图片失败");
            const asset = await rhUploadBinary(
                RH_DEFAULT_BASE_URL,
                apiKeyTrim,
                "",
                picked.fileName,
                picked.mimeType || "image/png",
                { uploadSessionId: picked.uploadSessionId }
            );
            putImage(row, {
                fileName: asset.fileName,
                mimeType: picked.mimeType || "image/png",
                pending: {
                    previewBase64: picked.previewBase64,
                    aspectRatio: picked.uploadWidth && picked.uploadHeight ? picked.uploadWidth / picked.uploadHeight : null,
                },
            });
            pushStatus?.(`已上传图片：${shortValue(asset.fileName, 36)}`, 3000);
            wfArtAssistantReleaseUploadSession(picked.uploadSessionId).catch(() => {});
        } catch (error) {
            setRunError(formatRhError({ message: error?.message, status: error?.status, rawBody: error?.rawBody }));
        } finally {
            setImageBusy("");
        }
    }, [apiKeyTrim, putImage, pushStatus]);

    const pickImage = useCallback((row) => {
        if (!isInWebView()) return pickImageFromFile(row);
        return captureToSlot(row);
    }, [captureToSlot, pickImageFromFile]);

    const onFileChosen = useCallback(async (event) => {
        const file = event.target.files && event.target.files[0];
        event.target.value = "";
        const row = fileTargetRef.current;
        if (!file || !row) return;
        const key = workflowRowKey(row);
        setImageBusy(key);
        setRunError("");
        try {
            const dataUrl = await readFileAsDataUrl(file);
            const base64 = dataUrl.split(",")[1] || "";
            const asset = await rhUploadBinary(RH_DEFAULT_BASE_URL, apiKeyTrim, base64, file.name, file.type || "image/png");
            putImage(row, {
                fileName: asset.fileName,
                mimeType: file.type || "image/png",
                pending: { previewBase64: dataUrl, aspectRatio: null },
            });
        } catch (error) {
            setRunError(formatRhError({ message: error?.message, status: error?.status, rawBody: error?.rawBody }));
        } finally {
            setImageBusy("");
        }
    }, [apiKeyTrim, putImage]);

    /** 结果回传：存进回图缓存 → 自动贴回画布（和本地 ComfyUI 一致），失败才退回给链接 */
    const bringResultsBack = useCallback(async (urls) => {
        setPlaceNote("");
        let folder = null;
        try {
            folder = await getTempResultFolder();
        } catch (error) {
            setPlaceNote(`回图缓存不可用：${error?.message || String(error)}`);
            setProgress("完成");
            return;
        }
        const token = folder?.token || "";
        if (!token) {
            setPlaceNote("回图缓存不可用，先用链接打开结果");
            setProgress("完成");
            return;
        }
        const next = [];
        for (let i = 0; i < urls.length; i += 1) {
            try {
                const saved = await saveImageWithBounds(folder, urls[i], i + 1, {
                    bounds: placeContext?.bounds ?? null,
                    docId: placeContext?.docId ?? null,
                    runningHubAppName: "RH 工作流",
                    fileNameSuffix: `rh_${Date.now()}_${i + 1}`,
                });
                next.push({ url: urls[i], fileName: saved.fileName, placed: false });
            } catch (error) {
                next.push({ url: urls[i], fileName: "", placed: false, error: error?.message || String(error) });
            }
        }
        setResults(next);
        setPlaceToken(token);
        notifyResultFilesChanged({ folderToken: token });
        const names = next.filter((item) => item.fileName).map((item) => item.fileName);
        if (!names.length) {
            setPlaceNote("结果下载失败，请检查网络或点链接打开");
            setProgress("完成");
            return;
        }
        try {
            await performAutoPlace(names, "RH 工作流 生成", placeContext?.bounds ?? null, token, placeContext?.docId ?? null, {
                force: true,
                group: true,
                fallbackToActive: true,
            });
            setResults(next.map((item) => (item.fileName ? { ...item, placed: true } : item)));
            const autoOn = readAutoReturnEnabled();
            const countText = names.length > 1 ? `已贴回画布（${names.length} 张成组）` : "已贴回画布";
            setPlaceNote(autoOn ? countText : `${countText} · 全局自动贴回是关的，这里按运行结果直接贴`);
            pushStatus?.("生成结果已贴回画布", 4000);
        } catch (error) {
            setPlaceNote(`已保存，但贴回失败：${error?.reason || error?.message || String(error)}`);
        }
        setProgress("完成");
    }, [placeContext, pushStatus]);

    const handlePlaceNow = useCallback(async () => {
        const names = results.filter((item) => item.fileName).map((item) => item.fileName);
        if (!names.length || !placeToken) {
            setPlaceNote("没有可贴回的结果");
            return;
        }
        try {
            await performAutoPlace(names, "RH 工作流 生成", placeContext?.bounds ?? null, placeToken, placeContext?.docId ?? null, {
                force: true,
                group: true,
                fallbackToActive: true,
            });
            setResults((prev) => prev.map((item) => (item.fileName ? { ...item, placed: true } : item)));
            setPlaceNote(names.length > 1 ? `已贴回画布（${names.length} 张成组）` : "已贴回画布");
        } catch (error) {
            setPlaceNote(`贴回失败：${error?.reason || error?.message || String(error)}`);
        }
    }, [placeContext, placeToken, results]);

    const handleRun = useCallback(async () => {
        setRunError("");
        if (!apiKeyTrim) {
            setRunError("请先在「RunningHub 账户」卡片里填写 API Key");
            return;
        }
        if (!schemaLoaded) {
            setRunError("请先读取工作流参数");
            return;
        }
        setRunning(true);
        setProgress("提交任务…");
        setResults([]);
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        abortRef.current = controller;
        try {
            const res = await runRhWorkflowAndWait(
                RH_DEFAULT_BASE_URL,
                apiKeyTrim,
                {
                    workflowId: workflowIdTrim,
                    nodeInfoList: changedRows,
                    instanceType: options.instanceType,
                    retainSeconds: options.retainSeconds,
                    accessPassword: options.accessPassword,
                },
                {
                    signal: controller?.signal,
                    onProgress: (message) => setProgress(message || ""),
                }
            );
            if (res.taskId) setTaskId(res.taskId);
            if (res.success) {
                const urls = res.fileUrls || [];
                setResults(urls.map((url) => ({ url, fileName: "", placed: false })));
                setPlaceNote("");
                setProgress(res.message || "完成");
                pushStatus?.(res.message || "完成", 5000);
                /* 和本地 ComfyUI 一样：先把结果存进回图缓存，再自动贴回画布 */
                if (urls.length) {
                    setProgress("回传图片…");
                    await bringResultsBack(urls);
                }
            } else {
                setProgress("");
                setRunError(res.message || "任务失败");
                pushStatus?.(res.message || "任务失败", 6000);
            }
        } catch (error) {
            setProgress("");
            setRunError(formatRhError({ message: error?.message, status: error?.status, rawBody: error?.rawBody }));
        } finally {
            setRunning(false);
            abortRef.current = null;
        }
    }, [apiKeyTrim, schemaLoaded, changedRows, workflowIdTrim, options, pushStatus, bringResultsBack]);

    const handleCancel = useCallback(() => {
        if (abortRef.current) abortRef.current.abort();
    }, []);

    const setOption = useCallback((key, value) => {
        setOptions((prev) => ({ ...(prev || {}), [key]: value }));
    }, [setOptions]);

    return (
        <div className="comfy-rh-workflow">
            <SettingsCard
                icon={<span className="comfy-rh-badge">WF</span>}
                title="RH 工作流"
                defaultOpen
            >
                <div className="comfy-rh-wf-presets">
                    {PRESET_WORKFLOWS.map((preset) => {
                        const activePreset = workflowIdTrim === preset.id;
                        return (
                            <button
                                key={preset.id}
                                type="button"
                                className={`comfy-rh-wf-preset${activePreset ? " is-active" : ""}`}
                                onClick={() => loadPreset(preset)}
                                disabled={loading || running}
                                title={preset.hint}
                            >
                                <span className="comfy-rh-wf-preset-name">{preset.name}</span>
                                <span className="comfy-rh-wf-preset-hint">{activePreset && schemaLoaded ? "已在用 · 点一下重新读取" : preset.hint}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="comfy-rh-wf-head">
                    <label className="comfy-rh-wf-label" htmlFor="rh-workflow-id">工作流 ID</label>
                    <button type="button" className="comfy-rh-key-btn" onClick={() => loadSchema()} disabled={loading}>
                        {loading ? "读取中…" : schemaLoaded ? "重新读取" : "读取参数"}
                    </button>
                </div>
                <input
                    id="rh-workflow-id"
                    className="comfy-rh-key-input comfy-rh-wf-id"
                    value={workflowId}
                    placeholder="选上面常用的，或手填工作流 ID"
                    onChange={(event) => setWorkflowId(event.target.value.trim())}
                />
                {loadError && <p className="comfy-rh-hint is-error">{loadError}</p>}
                {!schemaLoaded && !loadError && (
                    <p className="comfy-rh-hint">点上面两个常用工作流就能直接读参数、放图、运行；其它工作流填 ID 后点「读取参数」。</p>
                )}

                <div className="comfy-rh-wf-options">
                    <label className="comfy-rh-wf-opt">
                        <span>实例</span>
                        <select
                            className="comfy-rh-key-input"
                            value={options?.instanceType || ""}
                            onChange={(event) => setOption("instanceType", event.target.value)}
                        >
                            {INSTANCE_TYPES.map((item) => (
                                <option key={item.id || "default"} value={item.id}>{item.label}</option>
                            ))}
                        </select>
                    </label>
                    <label className="comfy-rh-wf-opt">
                        <span>保留秒数</span>
                        <input
                            className="comfy-rh-key-input"
                            value={options?.retainSeconds || ""}
                            placeholder="留空不保留"
                            onChange={(event) => setOption("retainSeconds", event.target.value.replace(/[^\d]/g, ""))}
                        />
                    </label>
                    <label className="comfy-rh-wf-opt is-wide">
                        <span>访问密码</span>
                        <input
                            className="comfy-rh-key-input"
                            type="password"
                            value={options?.accessPassword || ""}
                            placeholder="加密工作流才需要"
                            onChange={(event) => setOption("accessPassword", event.target.value)}
                        />
                    </label>
                </div>

                <div className="comfy-rh-wf-run">
                    <button
                        type="button"
                        className="comfy-rh-key-btn is-primary"
                        onClick={running ? handleCancel : handleRun}
                        disabled={!schemaLoaded && !running}
                    >
                        {running ? "取消" : "运行工作流"}
                    </button>
                    <button type="button" className="comfy-rh-key-btn" onClick={resetValues} disabled={!schemaLoaded || running}>
                        还原参数
                    </button>
                    <span className="comfy-rh-wf-count">
                        {schemaLoaded
                            ? `已改 ${changedParamCount} / 共 ${paramRows.length}${imageRows.length ? ` · 图 ${filledImageCount}/${imageRows.length}` : ""}`
                            : "尚未读取参数"}
                    </span>
                </div>
                {runError && <p className="comfy-rh-hint is-error">{runError}</p>}
                {progress && <p className="comfy-rh-hint">{progress}{taskId ? ` · ${taskId}` : ""}</p>}
            </SettingsCard>

            {schemaLoaded && imageRows.length > 0 && (
                <SettingsCard icon={<span className="comfy-rh-badge">图</span>} title="图片输入" defaultOpen>
                    <div className="comfy-rh-wf-images">
                        {imageRows.map((row, index) => {
                            const key = workflowRowKey(row);
                            const slot = images[key];
                            return (
                                <div className="comfy-rh-wf-image-slot" key={key}>
                                    <RhImagePreviewField
                                        label={`图${index + 1} · #${row.nodeId}${row.classType ? ` ${row.classType}` : ""}`}
                                        pending={slot?.pending}
                                        busy={imageBusy === key}
                                        onCapture={() => pickImage(row)}
                                        onClear={() => clearImage(row)}
                                    />
                                    {slot?.fileName && <p className="comfy-rh-wf-image-name">{shortValue(slot.fileName, 48)}</p>}
                                    <button
                                        type="button"
                                        className="comfy-rh-link comfy-rh-wf-image-alt"
                                        disabled={imageBusy === key}
                                        onClick={() => pickImageFromFile(row)}
                                    >
                                        改从本机选图
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                    <p className="comfy-rh-hint">点图位抓取 PS 当前画布，抓完自动上传到 RunningHub；也可以改从本机选图。不放图就用工作流自带默认图。</p>
                </SettingsCard>
            )}

            {schemaLoaded && (
                <SettingsCard icon={<span className="comfy-rh-badge">参</span>} title="节点参数" defaultOpen>
                    <input
                        className="comfy-rh-key-input"
                        value={filter}
                        placeholder="筛选节点 / 字段（如 KSampler、steps、text）"
                        onChange={(event) => setFilter(event.target.value)}
                    />
                    <div className="comfy-rh-wf-fields">
                        {visibleRows.map((row) => {
                            const key = workflowRowKey(row);
                            const value = values[key] ?? "";
                            const edited = String(value) !== String(row.defaultValue ?? "");
                            return (
                                <label key={key} className={`comfy-rh-wf-field${edited ? " is-edited" : ""}`}>
                                    <span className="comfy-rh-wf-field-head">
                                        <span className="comfy-rh-wf-node">#{row.nodeId}</span>
                                        <span className="comfy-rh-wf-name">{row.classType ? `${row.classType} · ` : ""}{row.fieldName}</span>
                                        <span className="comfy-rh-wf-type">{row.fieldType.toLowerCase()}</span>
                                    </span>
                                    {row.multiline ? (
                                        <textarea
                                            className="comfy-rh-key-input comfy-rh-wf-textarea"
                                            value={value}
                                            rows={3}
                                            onChange={(event) => updateValue(row, event.target.value)}
                                        />
                                    ) : (
                                        <input
                                            className="comfy-rh-key-input"
                                            value={value}
                                            onChange={(event) => updateValue(row, event.target.value)}
                                        />
                                    )}
                                    {edited && <span className="comfy-rh-wf-default">默认 {shortValue(row.defaultValue)}</span>}
                                </label>
                            );
                        })}
                        {visibleRows.length === 0 && <p className="comfy-rh-hint">没有匹配的字段</p>}
                    </div>
                </SettingsCard>
            )}

            {results.length > 0 && (
                <SettingsCard icon={<span className="comfy-rh-badge">图</span>} title="输出结果" defaultOpen>
                    {placeNote && <p className={`comfy-rh-wf-place ${results.some((item) => item.placed) ? "is-ok" : ""}`}>{placeNote}</p>}
                    {!results.some((item) => item.placed) && results.some((item) => item.fileName) && placeToken ? (
                        <button type="button" className="comfy-rh-key-btn comfy-rh-wf-place-btn" onClick={handlePlaceNow}>贴回画布</button>
                    ) : null}
                    <ul className="comfy-rh-wf-results">
                        {results.map((item, index) => (
                            <li key={`${item.url}_${index}`}>
                                <span className="comfy-rh-wf-results-main">
                                    {item.placed ? "已贴回画布" : item.fileName ? "已保存" : "仅下载失败"} · 结果 {index + 1}
                                    {item.fileName ? <span className="comfy-rh-wf-url">{shortValue(item.fileName, 40)}</span> : null}
                                </span>
                                <button
                                    type="button"
                                    className="comfy-rh-link"
                                    onClick={() => safeOpenExternal(item.url, { pushStatus })}
                                >
                                    原始链接
                                </button>
                                {item.error ? <span className="comfy-rh-wf-url">{shortValue(item.error, 64)}</span> : null}
                            </li>
                        ))}
                    </ul>
                </SettingsCard>
            )}

            <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={onFileChosen}
            />
        </div>
    );
}
