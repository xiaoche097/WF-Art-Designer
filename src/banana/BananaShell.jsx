import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WorkspaceHeader } from "../components/WorkspaceHeader.jsx";
import { WorkspaceSectionHeader } from "../components/shared/WorkspaceSectionHeader.jsx";
import { createPortal } from "react-dom";
import { core, app } from "photoshop";
import { usePersistedState } from "../hooks/usePersistedState.js";
import { TextAssistant, TextChannelSettings, useTextChannel } from "./TextChannel.jsx";
import { PromptRewrite } from "./PromptRewrite.jsx";
import { TaskStrip } from "./TaskPages.jsx";
import { invoke, isInWebView, photoshop, wfArtAssistantImportImagePathToUploadSession, wfArtAssistantPeekUploadSessionRawBase64, wfArtAssistantPickImageFileToUploadSession, wfArtAssistantReleaseUploadSession } from "../bridge/uxpBridge.js";
import { captureAll, computeRhPlaceContextBoundsSync } from "../components/ImageUpload/captureUtils.js";
import { useSquareSelectionWarning } from "../components/ImageUpload/SquareSelectionWarning.jsx";
import { CustomSelect } from "../components/CustomSelect.jsx";
import { TaskPreviewThumb } from "../components/shared/TaskPreviewLightbox.jsx";
import { IconTrash } from "../components/results/WfaResultIcons.jsx";
import { SettingsCard } from "../components/settings/SettingsCard.jsx";
import { RhImagePreviewField } from "../runninghub/ui/RhImagePreviewField.jsx";
import { normalizeRhImageLongEdgeMax } from "../runninghub/rhImageLongEdge.js";
import { RH_PS_CAPTURE_JPEG_QUALITY, base64ByteLength, normalizeRhUploadImageFormat, rhCaptureFileName, stripBase64FromDataUrl } from "../runninghub/ui/wfaRhWorkPanelLogic.js";
import { RESULT_WORKBENCH_BANANA, getEffectiveResultFolderToken } from "../utils/resultFolderTokens.js";
import { getTempResultFolder, saveImageWithBounds } from "../utils/imageSaver.js";
import { readLayerBundle } from "./layerBundle.js";
import { performAutoPlace } from "../utils/autoPlace.js";
import { getPlaceEdgeFeatherOptsFromStorage } from "../utils/placeEdgeFeatherOpts.js";
import { notifyResultFilesChanged } from "../utils/resultFilesSync.js";
import { playSound, playSoundFail } from "../utils/playSound.js";
import {
    GEN_RESULT_SETTINGS_CHANGED,
    readAutoReturnEnabled,
    readConcurrentReturnGroupEnabled,
    readFailSoundFile,
    readGenResultSettings,
    readLocalUploadEnabled,
    readSuccessSoundFile,
} from "../utils/sharedInteractionSettings.js";
import { folderFromToken, readResultFileAsDataUrl, readResultPlaceSidecar } from "../components/results/wfaResultFiles.js";
import { readCompatLocalStorage } from "../utils/storageKeyCompat.js";
import { pruneCompletedRhRuns } from "../runninghub/hooks/wfaRunQueueRecords.js";
import { ComfySettings } from "../comfy/ComfyShell.jsx";
import { GEMINI_IMAGES, OPENAI_IMAGES, fetchBananaModels, resolveBananaRunConfig, runBananaImageUntilComplete } from "./bananaApi.js";
import { isLocalImageFile, localFileToBananaUpload, pickImagePathFromTransfer, pickLocalImageFile, readClipboardImageFromAgent, uploadRecordFromClipboardImage, uploadRecordFromHostPayload, uploadRecordFromResultImage } from "./localImageUpload.js";

/* 织影中转（设置 → 本地服务 启动的 8791）默认地址：登录态在中转里，插件不需要 API Key */
const LOCAL_RELAY_BASE_URL = "http://127.0.0.1:8791";
import { bananaCancelled, retryBananaOperation } from "./bananaRetry.js";
import { readModelImageOptions, resolveModelImageSelection } from "./imageModelOptions.js";
import { LAYER_PROMPT, isLayerPrompt, IMAGE_TOOL_LABELS, SEARCH_LABELS, THINKING_LABELS, isNanoBanana3, NANO_BANANA_3_ID, nanoBanana3ImageOptions, nanoBanana3Tool } from "./nanoBanana3.js";
import { getLibraryCategory, libraryCatalog, libraryCategories } from "../prompt-library/catalog.js";
import { imageModelKind } from "./imageModelFilter.js";
import { CUSTOM, EMPTY_PROFILE, LIBTV_PROFILE, ZHIYING, ZhiyingAccountSettings } from "./ZhiyingAccountSettings.jsx";
import { LIBTV, LIBTV_REFERENCE_LIMIT } from "./libtvApi.js";
import { BACKGROUND_LABELS, imageBackgroundOptions, seedreamNeedsAlphaInput } from "./imageBackground.js";
import { DEFAULT_BANANA_PROMPT_PRESET_FILES } from "./defaultBananaPromptPresetBundle.js";
import "../components/WorkPanel/WorkPanel.css";
import "../components/ImageUpload/ImageUpload.css";
import "../runninghub/ui/RhWorkPanel.css";
import "../comfy/ComfyShell.css";
import "./BananaShell.css";

const uxpStorage = require("uxp").storage;
const uxpShell = require("uxp").shell;
const uxpFs = uxpStorage.localFileSystem;
const uxpFormats = uxpStorage.formats;
const BANANA_PRESET_FOLDER = "banana_presets";
const BANANA_PROMPT_PRESET_STORAGE_KEY = "banana_prompt_presets";
const BANANA_PRESET_MIGRATION_KEY = "banana_prompt_presets_migrated_to_data_folder_v1";
const BANANA_DEFAULT_PRESETS_APPLIED_KEY = "banana_prompt_default_presets_applied_v1";
const BANANA_PARAM_MENU_Z_INDEX = 100020;
const BANANA_PROMPT_MENU_Z_INDEX = 100030;
const BANANA_PROMPT_HISTORY_LIMIT = 50;
const BANANA_MAIN_IMAGE_SLOT = "main";
const BANANA_DEFAULT_IMAGE_COUNT = 4;
const BANANA_IMAGE_SLOTS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]
    .map((number, index) => ({ key: index === 0 ? BANANA_MAIN_IMAGE_SLOT : `image${index + 1}`, label: `图${number}` }));
const [BANANA_MAIN_SLOT, ...BANANA_REF_IMAGE_SLOTS] = BANANA_IMAGE_SLOTS;

const IconRefresh = ({ className = "" }) => (
    <svg className={className} width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <polyline points="23 4 23 10 17 10" />
        <polyline points="1 20 1 14 7 14" />
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </svg>
);

const IconSettings = () => (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
    </svg>
);

const IconBack = () => (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M19 12H5" /><polyline points="12 19 5 12 12 5" />
    </svg>
);

const IconHelp = () => (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <circle cx="12" cy="12" r="10" />
        <path d="M9.1 9a3 3 0 1 1 4.9 2.3c-.9.7-1.5 1.2-1.5 2.2" />
        <path d="M12 17h.01" />
    </svg>
);

const PlayIcon = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <polygon points="5 3 19 12 5 21 5 3" />
    </svg>
);

function normalizePlaceContext(value) {
    const bounds = value?.bounds;
    return bounds && value?.docId != null && ["left", "top", "right", "bottom"].every((key) => Number.isFinite(bounds[key])) ? { docId: value.docId, bounds } : null;
}

async function captureBananaImage(longEdgeMax, uploadImageFormat) {
    const options = {
        longEdgeMax: normalizeRhImageLongEdgeMax(longEdgeMax),
        uploadEncodeFormat: normalizeRhUploadImageFormat(uploadImageFormat),
        jpegQuality: RH_PS_CAPTURE_JPEG_QUALITY,
        requireSelection: true,
        hostPreviewFromUpload: true,
    };
    if (isInWebView()) return captureAll("canvas", { ...options, __retainUploadSession: true });
    let capture;
    await core.executeAsModal(async (context) => {
        const docId = app.activeDocument?.id;
        if (!docId) throw new Error("请先打开 Photoshop 文档");
        const historyId = await context.hostControl.suspendHistory({ documentID: docId, name: "织影捕获" });
        try { capture = await captureAll("canvas", options); }
        finally { await context.hostControl.resumeHistory(historyId); }
    }, { commandName: "织影捕获" });
    return capture;
}

async function recordPlaceContext() {
    if (isInWebView()) {
        try { return normalizePlaceContext(await photoshop.commands.recordRhRunPlaceContext("canvas")); }
        catch (_) { return null; }
    }
    const box = { value: null };
    try {
        await core.executeAsModal(async () => { box.value = computeRhPlaceContextBoundsSync("canvas"); }, { commandName: "织影记录回图选区" });
    } catch (_) {}
    return normalizePlaceContext(box.value);
}

function uploadFromCapture(capture, previous) {
    const base64 = stripBase64FromDataUrl(capture?.uploadBase64 || "");
    const uploadSessionId = String(capture?.uploadSessionId || "").trim();
    if (!base64 && !uploadSessionId) return null;
    const mimeType = capture.mimeType || previous?.mimeType || "image/png";
    const bounds = capture?.bounds;
    const aspectRatio = bounds && bounds.right > bounds.left && bounds.bottom > bounds.top ? (bounds.right - bounds.left) / (bounds.bottom - bounds.top) : previous?.aspectRatio;
    return {
        fileName: rhCaptureFileName("banana", mimeType),
        mimeType,
        base64,
        uploadSessionId,
        previewBase64: capture.previewBase64 || previous?.previewBase64 || "",
        uploadByteLength: capture.uploadByteLength || base64ByteLength(base64),
        uploadWidth: capture.uploadWidth,
        uploadHeight: capture.uploadHeight,
        aspectRatio,
        docId: capture.docId ?? null,
        docName: capture.docName || "",
        bounds: capture.bounds ?? null,
    };
}

async function materializeUploadRecord(uploadRecord) {
    if (!uploadRecord?.uploadSessionId) return uploadRecord;
    const res = await wfArtAssistantPeekUploadSessionRawBase64(uploadRecord.uploadSessionId);
    if (!res?.ok || !res.rawBase64) throw new Error(res?.message || "读取图片会话失败");
    const base64 = String(res.rawBase64);
    return { ...uploadRecord, base64, uploadSessionId: "",
        uploadByteLength: uploadRecord.uploadByteLength || base64ByteLength(base64) };
}

function releaseUploadRecord(uploadRecord) {
    const sessionId = String(uploadRecord?.uploadSessionId || "").trim();
    if (sessionId) wfArtAssistantReleaseUploadSession(sessionId).catch(() => {});
}

function hasBananaUpload(uploadRecord) {
    return !!(uploadRecord?.base64 || uploadRecord?.uploadSessionId || uploadRecord?.previewBase64 || uploadRecord?.fileName);
}

function bananaSlotLabel(slotKey) {
    return BANANA_IMAGE_SLOTS.find((slot) => slot.key === slotKey)?.label || "图像";
}

function BananaMultiCapture({ pendingUpload, multiUploads, capturing, submitting, onCapture, onRemove, onSwap, onPickFile, onUseResult, localUploadEnabled = false, onLocalFile, onHoverSlot }) {
    const dragSource = useRef(null);
    const [dropTarget, setDropTarget] = useState(null);
    const [fileTarget, setFileTarget] = useState(null);
    const [slotCount, setSlotCount] = useState(() => {
        const lastOccupied = BANANA_REF_IMAGE_SLOTS.findLastIndex(({ key }) => hasBananaUpload(multiUploads?.[key]));
        return Math.max(BANANA_DEFAULT_IMAGE_COUNT, lastOccupied + 2);
    });
    const locked = !!(capturing || submitting);

    const finishDrag = () => {
        dragSource.current = null;
        setDropTarget(null);
        setFileTarget(null);
    };

    const droppedFile = (event) => {
        const file = pickLocalImageFile(event.dataTransfer?.files);
        if (file) return file;
        /* UXP 有时不给 files，只给 uri-list 路径 */
        const byPath = pickImagePathFromTransfer(event.dataTransfer);
        return byPath ? { nativePath: byPath.path } : null;
    };

    const renderSlot = ({ key, label }, pending, removableSlot = false) => {
        const occupied = hasBananaUpload(pending);
        const canDrag = !locked && occupied;
        const canDrop = () => canDrag && dragSource.current && dragSource.current !== key;
        const removeSlot = () => {
            if (locked) return;
            onRemove(key);
            if (removableSlot) setSlotCount((count) => Math.max(BANANA_DEFAULT_IMAGE_COUNT, count - 1));
        };
        return (
            <div
                key={key}
                className={`banana-image-slot${dropTarget === key ? " is-drop-target" : ""}${fileTarget === key ? " is-file-target" : ""}${!occupied && localUploadEnabled && onPickFile ? " is-pick-target" : ""}`}
                onClick={(event) => {
                    if (occupied || !localUploadEnabled || !onPickFile || locked) return;
                    /* 点空白图位直接开本机选图：UXP 不派发外部拖拽，点击就是拖拽的替代入口 */
                    if (event.target?.closest?.("button")) return;
                    onPickFile(key);
                }}
                onMouseEnter={() => onHoverSlot?.(key)}
                onMouseLeave={() => onHoverSlot?.(null)}
                onDragEnd={finishDrag}
                onDragOver={(event) => {
                    if (localUploadEnabled && !dragSource.current && droppedFile(event)) {
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "copy";
                        setFileTarget(key);
                        return;
                    }
                    if (!canDrop()) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTarget(key);
                }}
                onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) {
                        setDropTarget((target) => target === key ? null : target);
                        setFileTarget((target) => target === key ? null : target);
                    }
                }}
                onDrop={(event) => {
                    if (bananaResultDrag.current) {
                        event.preventDefault();
                        const payload = bananaResultDrag.current;
                        bananaResultDrag.current = null;
                        onUseResult?.(key, payload);
                        return;
                    }
                    const file = localUploadEnabled && !dragSource.current ? droppedFile(event) : null;
                    if (file) {
                        event.preventDefault();
                        onLocalFile?.(key, file);
                        finishDrag();
                        return;
                    }
                    if (!canDrop()) return;
                    event.preventDefault();
                    onSwap(dragSource.current, key);
                    finishDrag();
                }}
            >
                <div className="banana-image-slot-toolbar">
                    <span>{label}</span>
                    {localUploadEnabled && onPickFile && (
                        <button type="button" className="banana-image-slot-pick" disabled={locked}
                            onClick={() => onPickFile(key)} aria-label={`从本机选择${label}`} title={`从本机选择图片填入${label}`}>
                            本机图
                        </button>
                    )}
                    {(occupied || removableSlot) && (
                        <button type="button" className="banana-image-slot-delete" disabled={locked}
                            onClick={removeSlot} aria-label={`删除${label}`} title={`删除${label}`}>
                            <IconTrash />
                        </button>
                    )}
                </div>
                <RhImagePreviewField
                    label={label}
                    pending={pending}
                    busy={capturing === key}
                    showPreviewControls={false}
                    onCapture={() => { if (!locked) onCapture(key); }}
                    onClear={removeSlot}
                    dragHandleProps={canDrag ? {
                        draggable: true,
                        onDragStart: (event) => {
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", label);
                            // The hit area is transparent. Use the entire preview for the drag image.
                            event.dataTransfer.setDragImage(event.currentTarget.parentElement, 24, 16);
                            dragSource.current = key;
                        },
                    } : undefined}
                />
            </div>
        );
    };

    return (
        <div className="banana-multi-capture">
            {renderSlot(BANANA_MAIN_SLOT, pendingUpload)}
            <div className="banana-multi-ref-row">
                {BANANA_REF_IMAGE_SLOTS.slice(0, slotCount - 1).map((slot, index) =>
                    renderSlot(slot, multiUploads?.[slot.key], index + 1 >= BANANA_DEFAULT_IMAGE_COUNT)
                )}
            </div>
            {slotCount < BANANA_IMAGE_SLOTS.length && (
                <button type="button" className="banana-add-image-slot" disabled={locked}
                    onClick={() => setSlotCount((count) => Math.min(count + 1, BANANA_IMAGE_SLOTS.length))}>
                    <span aria-hidden="true">+</span> 添加参考图
                </button>
            )}
        </div>
    );
}

function bananaImageEntries(mainUpload, refUploads, multiImageMode) {
    const entries = [{ key: BANANA_MAIN_IMAGE_SLOT, record: mainUpload }].filter((entry) => hasBananaUpload(entry.record));
    if (!multiImageMode) return entries;
    for (const slot of BANANA_REF_IMAGE_SLOTS) {
        const record = refUploads?.[slot.key];
        if (hasBananaUpload(record)) entries.push({ key: slot.key, record });
    }
    return entries;
}

function bananaPromptWithImageLabels(prompt, entries, multiImageMode) {
    const text = String(prompt || "");
    if (!multiImageMode || !entries?.length) return text;
    const labels = entries.map((entry, index) => `第${index + 1}张图片是${bananaSlotLabel(entry.key)}`).join("；");
    return `${text.trim()}\n\n图片顺序说明：${labels}。用户提到上述图片编号时，按此顺序理解。`.trim();
}

function formatRunStatus(run) {
    if (run.status === "success" && (run.layered || run.singleLayerResult) && !run.placeError) return run.stageText;
    if (run.status === "success") return run.failedCount ? `完成 ${run.doneCount}/${run.total}，失败 ${run.failedCount}` : "已完成";
    if (run.status === "cancelled") return "已取消";
    if (run.status === "error") return "失败";
    return "运行中";
}

function elapsedSeconds(startTime) {
    return startTime ? (Date.now() - startTime) / 1000 : 0;
}

function batchProgressText(run) {
    const total = Number(run?.batchImageTotal || run?.batchTotal || 0);
    return total > 1 ? `返回 ${Number(run?.batchDone || 0)} 张/共 ${total} 张` : "";
}

function safeBananaPresetFileName(value) {
    return (String(value || "").trim() || "preset").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 48);
}

function normalizeBananaPreset(value, fileName) {
    if (!value || typeof value !== "object") return null;
    const name = String(value.name || value.title || "").trim();
    const prompt = String(value.prompt || value.content || "").trim();
    if (!name || !prompt) return null;
    const id = String(value.id || "").trim() || `banana_prompt_${safeBananaPresetFileName(fileName).replace(/\.json$/i, "")}`;
    return { id, name, prompt, updatedAt: Number(value.updatedAt || 0), fileName };
}

function normalizePromptHistory(list) {
    return (Array.isArray(list) ? list : [])
        .map((item) => String(item || "").trim())
        .filter(Boolean)
        .slice(0, BANANA_PROMPT_HISTORY_LIMIT);
}

function addPromptHistoryItem(list, prompt) {
    const text = String(prompt || "").trim();
    if (!text) return normalizePromptHistory(list);
    return [text, ...normalizePromptHistory(list).filter((item) => item !== text)].slice(0, BANANA_PROMPT_HISTORY_LIMIT);
}

function promptHistoryLabel(prompt) {
    const text = String(prompt || "").replace(/\s+/g, " ").trim();
    return text.length > 56 ? `${text.slice(0, 56)}...` : text;
}

async function getBananaPresetFolder() {
    const dataFolder = await uxpFs.getDataFolder();
    try {
        const existing = await dataFolder.getEntry(BANANA_PRESET_FOLDER);
        if (existing?.isFile === false) return existing;
    } catch (_) {}
    return dataFolder.createFolder(BANANA_PRESET_FOLDER);
}

function hasMigratedBananaPromptPresets() {
    try {
        return localStorage.getItem(BANANA_PRESET_MIGRATION_KEY) === "1";
    } catch (_) {
        return false;
    }
}

function markBananaPromptPresetsMigrated() {
    try {
        localStorage.setItem(BANANA_PRESET_MIGRATION_KEY, "1");
    } catch (_) {}
}

function hasAppliedBananaDefaultPresets() {
    try {
        return localStorage.getItem(BANANA_DEFAULT_PRESETS_APPLIED_KEY) === "1";
    } catch (_) {
        return false;
    }
}

function markBananaDefaultPresetsApplied() {
    try {
        localStorage.setItem(BANANA_DEFAULT_PRESETS_APPLIED_KEY, "1");
    } catch (_) {}
}

async function restoreMissingBananaDefaultPresets(targetFolder) {
    const folder = targetFolder || await getBananaPresetFolder();
    const entries = await folder.getEntries();
    const existing = new Set((entries || []).filter((entry) => entry?.isFile !== false).map((entry) => String(entry.name || "")));
    let restored = 0;

    for (const item of DEFAULT_BANANA_PROMPT_PRESET_FILES) {
        const fileName = String(item?.fileName || "").trim();
        if (!fileName || existing.has(fileName)) continue;
        const preset = normalizeBananaPreset(item.preset, fileName);
        if (!preset) continue;
        const file = await folder.createFile(fileName, { overwrite: false });
        await file.write(JSON.stringify(preset, null, 2), { format: uxpFormats.utf8 });
        existing.add(fileName);
        restored += 1;
    }

    return restored;
}

async function ensureBananaDefaultPromptPresets(folder) {
    const restored = await restoreMissingBananaDefaultPresets(folder);
    markBananaDefaultPresetsApplied();
    return restored;
}

async function migrateBananaPromptPresets(folder) {
    if (hasMigratedBananaPromptPresets()) return 0;
    let migrated = 0;
    try {
        const raw = readCompatLocalStorage(BANANA_PROMPT_PRESET_STORAGE_KEY);
        const list = raw ? JSON.parse(raw) : [];
        if (Array.isArray(list)) {
            const existing = new Set(((await folder.getEntries()) || []).map((entry) => String(entry?.name || "")));
            for (const item of list) {
                const preset = normalizeBananaPreset(item, "");
                if (!preset) continue;
                const fileName = `${safeBananaPresetFileName(preset.name || preset.id)}.json`;
                if (existing.has(fileName)) continue;
                const file = await folder.createFile(fileName, { overwrite: false });
                await file.write(JSON.stringify(preset, null, 2), { format: uxpFormats.utf8 });
                existing.add(fileName);
                migrated += 1;
            }
        }
    } catch (_) {}
    markBananaPromptPresetsMigrated();
    return migrated;
}

async function loadBananaPromptPresets() {
    const folder = await getBananaPresetFolder();
    await ensureBananaDefaultPromptPresets(folder);
    await migrateBananaPromptPresets(folder);
    const entries = (await folder.getEntries()).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN"));
    const out = [];
    for (const entry of entries || []) {
        if (entry?.isFile === false || !/\.json$/i.test(entry?.name || "")) continue;
        try {
            const preset = normalizeBananaPreset(JSON.parse(await entry.read({ format: uxpFormats.utf8 })), entry.name);
            if (preset) out.push(preset);
        } catch (_) {}
    }
    return out.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
}

async function saveBananaPromptPresetFile(preset) {
    const folder = await getBananaPresetFolder();
    const file = await folder.createFile(`${safeBananaPresetFileName(preset.name || preset.id)}.json`, { overwrite: true });
    await file.write(JSON.stringify(preset, null, 2), { format: uxpFormats.utf8 });
}

async function deleteBananaPromptPresetFile(preset) {
    const folder = await getBananaPresetFolder();
    const fileName = preset?.fileName || `${safeBananaPresetFileName(preset?.name || preset?.id)}.json`;
    const file = await folder.getEntry(fileName);
    if (file?.isFile !== false) await file.delete();
}

function BananaLatencyToast({ result }) {
    if (!result) return null;
    const label = result.latencyMs != null ? `${Math.max(0, Math.round(result.latencyMs))}ms` : "失败";
    return <div key={result.id} className={`banana-latency-toast ${result.ok ? "is-ok" : "is-bad"}`} title={result.label || ""}>{label}</div>;
}

function Stepper({ label, value, min, max, onChange, suffix = "" }) {
    const next = (delta) => onChange(Math.max(min, Math.min(max, Number(value || min) + delta)));
    return (
        <div className="banana-stepper">
            <span className="banana-stepper-label">{label}</span>
            <div className="banana-stepper-control">
                <button type="button" onClick={() => next(-1)} disabled={value <= min} title={`减少${label}`}>−</button>
                <span>{value}{suffix}</span>
                <button type="button" onClick={() => next(1)} disabled={value >= max} title={`增加${label}`}>+</button>
            </div>
        </div>
    );
}

function bananaParamMenuStyle(anchor) {
    if (!anchor || typeof window === "undefined") return null;
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - rect.width - margin));
    const below = window.innerHeight - rect.bottom - margin - 2;
    const above = rect.top - margin - 2;
    const openUp = below < 220 && above > below;
    const maxHeight = Math.max(72, Math.min(390, openUp ? above : below));
    return {
        position: "fixed",
        left,
        ...(openUp ? { bottom: window.innerHeight - rect.top + 2 } : { top: rect.bottom + 2 }),
        width: rect.width,
        maxHeight,
        zIndex: BANANA_PARAM_MENU_Z_INDEX,
    };
}

function bananaPromptMenuStyle(anchor) {
    if (!anchor || typeof window === "undefined") return null;
    const rect = anchor.getBoundingClientRect();
    const margin = 8;
    const gap = 6;
    const width = Math.min(360, Math.max(260, rect.width + 288));
    const below = window.innerHeight - rect.bottom - margin - gap;
    const above = rect.top - margin - gap;
    const openUp = below < 170 && above > below;
    const style = {
        position: "fixed",
        right: Math.max(margin, Math.min(window.innerWidth - rect.right, window.innerWidth - width - margin)),
        width: Math.min(width, window.innerWidth - margin * 2),
        maxHeight: Math.max(150, Math.min(310, openUp ? above : below)),
        zIndex: BANANA_PROMPT_MENU_Z_INDEX,
    };
    if (openUp) style.bottom = Math.max(margin, window.innerHeight - rect.top + gap);
    else style.top = rect.bottom + gap;
    return style;
}

function bananaPromptPresetButtonStyle(anchor) {
    if (!anchor) return null;
    const rect = anchor.getBoundingClientRect();
    return {
        position: "fixed",
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        zIndex: BANANA_PROMPT_MENU_Z_INDEX,
    };
}

function BananaTopBar({ supplier, loading, onRefresh, isSettingsOpen, onToggleView }) {
    const [helpOpen, setHelpOpen] = useState(false);
    return (
        <>
            <WorkspaceHeader title={isSettingsOpen ? "织影设置" : "织影"} detail={`供应商 · ${supplier}`}
                actions={<>
                    <button type="button" className="icon-btn" onClick={onRefresh} title="连接并刷新模型" aria-label="连接并刷新模型"><IconRefresh className={loading ? "rh-spinning" : ""} /></button>
                    <button type="button" className="icon-btn rh-help-btn" onClick={() => setHelpOpen(true)} title="使用说明" aria-label="使用说明"><IconHelp /></button>
                    <button type="button" className="icon-btn" onClick={onToggleView} title={isSettingsOpen ? "返回主页" : "打开设置"} aria-label={isSettingsOpen ? "返回主页" : "打开设置"}>{isSettingsOpen ? <IconBack /> : <IconSettings />}</button>
                </>}
            />
            {helpOpen && <div className="xl-popup-overlay" onClick={() => setHelpOpen(false)}><div className="xl-popup-dialog rh-help-dialog" role="dialog" aria-modal="true" aria-label="织影使用说明" onClick={(event) => event.stopPropagation()}>
                <div className="xl-popup-icon rh-help-icon">?</div>
                <div className="xl-popup-title">织影使用说明</div>
                <div className="xl-popup-body rh-help-body"><p>插件可在 Photoshop 内快捷调用配置的生图模型。</p><ol className="rh-help-list"><li>在账户管理填写 API Base URL 和 API Key，刷新模型或手动填写模型 ID。</li><li>选择模型后，按可用选项设置分辨率和比例，再填写提示词。</li><li>点击捕获图像，点击开始运行，等待回图。</li></ol></div>
                <div className="xl-popup-actions"><button type="button" className="xl-btn xl-btn-primary" onClick={() => setHelpOpen(false)}>知道了</button></div>
            </div></div>}
        </>
    );
}

function BananaResultCard({ result, onUseResult, slotHint }) {
    const [open, setOpen] = useState(true);
    const [previews, setPreviews] = useState([]);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [selected, setSelected] = useState(0);
    const [zoomed, setZoomed] = useState(false);
    const [zoomScale, setZoomScale] = useState(1);
    const [placeStatus, setPlaceStatus] = useState("");
    const [placing, setPlacing] = useState(false);
    const [settings, setSettings] = useState(() => readGenResultSettings());
    const files = Array.isArray(result?.files) ? result.files : [];
    const signature = result?.id || "";
    useEffect(() => {
        setSettings(readGenResultSettings());
        const onChange = () => setSettings(readGenResultSettings());
        window.addEventListener(GEN_RESULT_SETTINGS_CHANGED, onChange);
        return () => window.removeEventListener(GEN_RESULT_SETTINGS_CHANGED, onChange);
    }, []);
    useEffect(() => {
        let cancelled = false;
        setPreviews([]);
        setSelected(0);
        setPlaceStatus("");
        setLoadError("");
        if (!files.length || !(result?.folder || result?.token)) return;
        setLoading(true);
        (async () => {
            const folder = result.folder || await folderFromToken(result.token);
            if (!folder) throw Error("无法访问回图目录：" + (result.token || "临时目录"));
            const entries = await folder.getEntries();
            const byName = new Map((entries || []).filter(entry => entry?.isFile).map(entry => [entry.name, entry]));
            const out = [];
            const missing = [];
            for (const fileName of files) {
                const entry = byName.get(fileName);
                if (!entry) { missing.push(fileName); continue; }
                try { out.push({ fileName, src: await readResultFileAsDataUrl(entry) }); } catch {}
            }
            if (!cancelled) {
                setPreviews(out);
                if (!out.length) setLoadError("结果文件未找到：" + (missing[0] || files[0] || ""));
            }
        })().catch(error => { if (!cancelled) setLoadError(String(error?.message || error)); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature]);
    if (!settings.showResult || !files.length) return null;
    const picked = previews[selected] || null;
    const placeOne = async () => {
        if (placing || !picked) return;
        if (!settings.placePs) return setPlaceStatus("已在「交互 → 生成结果」里关闭置入 PS");
        setPlacing(true);
        try {
            const folder = result.folder || await folderFromToken(result.token);
            const entries = folder ? await folder.getEntries() : [];
            const file = (entries || []).find(entry => entry?.isFile && entry.name === picked.fileName);
            if (!file) throw Error("结果文件已不存在：" + picked.fileName);
            const placeInfo = await readResultPlaceSidecar(folder, picked.fileName);
            const token = await uxpFs.createSessionToken(file);
            const opts = { ...getPlaceEdgeFeatherOptsFromStorage(), useSavedPlaceContext: true };
            if (placeInfo?.docId != null) await photoshop.commands.placeToDocument(placeInfo.docId, token, placeInfo.bounds, opts);
            else await photoshop.commands.placeFileToCanvas(token, placeInfo?.bounds ?? null, true, opts);
            setPlaceStatus("已置入 Photoshop");
        } catch (error) {
            setPlaceStatus("置入失败：" + (error?.message || error));
        } finally { setPlacing(false); }
    };
    return <div className="wfa-card banana-result-card">
        <WorkspaceSectionHeader title={`生成结果${files.length ? ` · ${files.length}` : ""}`} open={open} onToggle={() => setOpen(value => !value)} />
        <div className={`card-content ${open ? "" : "collapsed"}`}>
            {previews.length === 0 ? <div className="rh-task-empty">{loading ? "正在读取结果…" : (loadError || "暂时读不到结果")}</div> : <>
                <div className="banana-result-grid">
                    {previews.map((item, index) => (
                        <button key={item.fileName} type="button"
                            className={`banana-result-thumb ${index === selected ? "is-selected" : ""}`}
                            title="单击选中，双击放大，拖到图位可当参考图（原图）"
                            draggable
                            onDragStart={(event) => {
                                bananaResultDrag.current = { fileName: item.fileName, src: item.src };
                                try { event.dataTransfer.effectAllowed = "copy"; } catch (_) {}
                                try { event.dataTransfer.setData("text/plain", item.fileName); } catch (_) {}
                            }}
                            onDragEnd={() => { bananaResultDrag.current = null; }}
                            onClick={() => { setSelected(index); setPlaceStatus(""); }}
                            onDoubleClick={() => { setSelected(index); setZoomScale(1); setZoomed(true); }}>
                            <img src={item.src} alt={`结果 ${index + 1}`} draggable={false} />
                            <span className="banana-result-num">{index + 1}</span>
                        </button>
                    ))}
                </div>
                <div className="banana-result-actions">
                    <span className="banana-result-count">{picked ? `第 ${selected + 1} / ${previews.length} 张` : ""}</span>
                    <button type="button" className="banana-result-btn" onClick={() => { setZoomScale(1); setZoomed(true); }} disabled={!picked}>放大查看</button>
                    {settings.placePs && <button type="button" className="banana-result-btn is-primary" onClick={placeOne} disabled={!picked || placing}>{placing ? "置入中…" : "置入 PS"}</button>}
                </div>
                {placeStatus && <div className={`banana-result-status ${/已置入/.test(placeStatus) ? "is-ok" : /失败|关闭/.test(placeStatus) ? "is-err" : ""}`}>{placeStatus}</div>}
            </>}
        </div>
        {zoomed && picked ? createPortal(
            <div className="banana-result-zoom" role="dialog" aria-label="结果大图" onClick={() => setZoomed(false)}
                onWheel={event => {
                    event.stopPropagation();
                    /* UXP 里 deltaY 常为 0，此时不猜方向，改由下方 −/+ 按钮缩放 */
                    if (!Math.abs(Number(event.deltaY) || 0)) return;
                    const step = event.deltaY > 0 ? -0.25 : 0.25;
                    setZoomScale(value => Math.min(8, Math.max(0.2, Number((value + step).toFixed(2)))));
                }}>
                <img src={picked.src} alt={`结果 ${selected + 1}`}
                    style={{ transform: `scale(${zoomScale})` }}
                    draggable
                    onDragStart={(event) => {
                        bananaResultDrag.current = { fileName: picked.fileName, src: picked.src };
                        try { event.dataTransfer.effectAllowed = "copy"; } catch (_) {}
                        try { event.dataTransfer.setData("text/plain", picked.fileName); } catch (_) {}
                    }}
                    onDragEnd={() => { bananaResultDrag.current = null; }}
                    onClick={event => event.stopPropagation()} />
                <div className="banana-result-zoom-controls" onClick={event => event.stopPropagation()}>
                    <button type="button" onClick={() => setZoomScale(value => Math.min(8, Math.max(0.2, Number((value - 0.25).toFixed(2)))))} title="缩小">−</button>
                    <span>{Math.round(zoomScale * 100)}%</span>
                    <button type="button" onClick={() => setZoomScale(value => Math.min(8, Math.max(0.2, Number((value + 0.25).toFixed(2)))))} title="放大">+</button>
                    <button type="button" onClick={() => setZoomScale(1)} title="恢复 100%">100%</button>
                </div>
                <div className="banana-result-zoom-tip">滚轮或下方按钮缩放 · 拖动这张图到图位可当参考图（原图）</div>
                {onUseResult && (
                    <button type="button" className="banana-result-zoom-use" onClick={event => {
                        event.stopPropagation();
                        const hover = slotHint?.hover?.current || null;
                        const empty = slotHint?.multi
                            ? (BANANA_REF_IMAGE_SLOTS.find(({ key }) => !hasBananaUpload(slotHint?.uploads?.[key]))?.key || BANANA_REF_IMAGE_SLOTS[0].key)
                            : BANANA_MAIN_IMAGE_SLOT;
                        onUseResult(hover || empty, { fileName: picked.fileName, src: picked.src });
                        setZoomed(false);
                    }}>作为参考图（原图）</button>
                )}
                <button type="button" className="banana-result-zoom-close" onClick={() => setZoomed(false)}>×</button>
            </div>,
            document.body
        ) : null}
    </div>;
}

function BananaQueueCard({ runs, onDismiss, onRetryPlace, onOpenResultFolder }) {
    const [open, setOpen] = useState(true);
    return <div className={`wfa-card rh-queue-card ${open ? "" : "is-collapsed"}`}>
        <WorkspaceSectionHeader title={`任务队列${runs.length ? ` · ${runs.length}` : ""}`} open={open} onToggle={() => setOpen(value => !value)} />
        <div className={`card-content ${open ? "" : "collapsed"}`}><div className="rh-task-queue">
            {!runs.length ? <div className="rh-task-empty">暂无任务</div> : runs.map((run) => {
                const platform = run.platform || "banana";
                const own = platform === "banana";
                const platformLabel = own ? "织影" : "Comfy UI";
                const name = own ? [run.taskLabel, run.providerName || "织影", run.model].filter(Boolean).join(" · ") : run.presetName || run.workflowName || run.platform;
                const pending = run.placeStatus === "pending";
                const submitTime = new Date(run.startTime);
                const time = `${submitTime.getHours().toString().padStart(2, "0")}:${submitTime.getMinutes().toString().padStart(2, "0")}`;
                const elapsed = run.elapsedSec || (run.completedAt ? (run.completedAt - run.startTime) / 1000 : 0);
                const duration = elapsed < 60 ? `${elapsed.toFixed(1)}秒` : `${Math.floor(elapsed / 60)}分${Math.round(elapsed % 60)}秒`;
                const batch = batchProgressText(run);
                return <div key={run.id} className="rh-task-item">
                    <TaskPreviewThumb src={run.pendingUploads?.main?.previewBase64} title="查看任务大图" />
                    <div className="rh-task-status-wrapper"><div className={`rh-task-status ${run.status === "success" ? "success" : run.status === "running" ? "running" : run.status === "cancelled" ? "warning" : "error"}`} /></div>
                    <div className="rh-task-info"><div className="rh-task-name">{name}</div><div className="rh-task-meta"><span className={`rh-task-platform-badge rh-task-platform-badge--${platform}`}>{platformLabel}</span><span className="rh-task-time">{time} 提交</span><span className="rh-task-duration">{duration}</span></div><div className="rh-task-progress">{pending && own ? "等待贴回" : formatRunStatus(run)}{batch && <span className="rh-task-stage" title={batch}>{batch}</span>}{run.stageText && <span className="rh-task-stage">{run.stageText}</span>}</div></div>
                    <div className="rh-task-actions">
                        {own && run.svgFiles?.length > 0 && <button type="button" className="rh-task-retry" onClick={() => onOpenResultFolder(run.placeToken)} title={run.svgFiles.join("\n")}>SVG</button>}
                        {pending && <button type="button" className="rh-task-retry" onClick={() => onRetryPlace?.(run.platform || "banana", run.id)} title={run.placeError || "贴回图片"}>↗</button>}
                        <button type="button" className="rh-task-close" onClick={() => onDismiss?.(run.platform || "banana", run.id)} title={run.status === "running" && run.platform !== "comfy" ? "取消生成和重试" : "关闭任务"}>×</button>
                    </div>
                </div>;
            })}
        </div></div>
    </div>;
}

const bananaResultDrag = { current: null };
const promptCategoryLabels = Object.fromEntries(libraryCategories.prompt);

function BananaPromptPresetMenu({ presets, personalLibrary, pinned, onPin, presetName, setPresetName, currentPrompt, onSelect, onSave, onDelete }) {
    const [query, setQuery] = useState("");
    const keywords = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const pinOrder = new Map((Array.isArray(pinned) ? pinned : []).map((id, index) => [id, index]));
    const rank = id => pinOrder.get(id) ?? pinOrder.size;
    const listRef = useRef(null);
    const items = [
        ...presets.map(item => ({ ...item, key: "preset:" + item.id })),
        ...libraryCatalog.prompt.map(item => ({ ...item, key: "library:" + item.id, prompt: item.text, fromLibrary: true })),
        ...(Array.isArray(personalLibrary) ? personalLibrary : [])
            .filter(item => item?.kind === "prompt" && item.id && item.name && item.text)
            .map(item => ({ ...item, key: "personal:" + item.id, prompt: item.text, category: "personal", fromLibrary: true })),
    ].filter(item => {
        if (!keywords.length) return !item.fromLibrary || pinOrder.has(item.key);
        const text = [item.name, item.prompt, item.tag, promptCategoryLabels[getLibraryCategory(item)]]
            .join(" ").toLocaleLowerCase();
        return keywords.every(keyword => text.includes(keyword));
    }).sort((a, b) => rank(a.key) - rank(b.key));
    const canSave = String(currentPrompt || "").trim() && String(presetName || "").trim();
    return (
        <div className="banana-prompt-preset-menu banana-prompt-search-menu" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
            <div className="banana-prompt-preset-fields">
                <input className="banana-prompt-preset-search" type="search" value={query}
                    aria-label="搜索预设和提示词库" placeholder="搜索预设和提示词库"
                    onChange={event => setQuery(event.target.value)} />
                <div className="banana-prompt-preset-save">
                    <input value={presetName} onChange={(event) => setPresetName(event.target.value)} aria-label="预设名称" placeholder="预设名称" />
                    <button type="button" disabled={!canSave} onClick={onSave}>保存</button>
                </div>
            </div>
            <div ref={listRef} className="banana-prompt-preset-list">
                {!items.length ? (
                    <div className="banana-prompt-preset-empty" role="status">{keywords.length ? "没有匹配的提示词" : "搜索提示词库，或保存当前提示词。"}</div>
                ) : items.map((item) => (
                    <div key={item.key} className="banana-prompt-preset-item">
                        <button type="button" className="banana-prompt-preset-select" onClick={() => onSelect(item)} title={item.prompt || item.name}>
                            <span>{item.name}</span>
                            {item.fromLibrary && <small>提示词库</small>}
                        </button>
                        <button type="button" className="banana-prompt-preset-pin" aria-label={`置顶 ${item.name}`}
                            aria-pressed={pinOrder.has(item.key)} title={pinOrder.has(item.key) ? "取消置顶" : "置顶"}
                            onClick={() => {
                                onPin(item.key);
                                if (!pinOrder.has(item.key) && listRef.current) listRef.current.scrollTop = 0;
                            }}>
                            <span aria-hidden="true">{pinOrder.has(item.key) ? "♥" : "♡"}</span>
                        </button>
                        {!item.fromLibrary && <button type="button" className="banana-prompt-preset-delete"
                            aria-label={`删除预设 ${item.name}`} title="删除预设" onClick={() => onDelete(item.id)}>×</button>}
                    </div>
                ))}
            </div>
        </div>
    );
}

const cutoutPrompts = libraryCatalog.nano.filter(item => item.category === "透明抠图");

function BananaCutoutMenu({ onSelect, nano3 }) {
    const [query, setQuery] = useState("");
    const items = cutoutPrompts.filter(item => item.name.includes(query.trim()) || item.template.target?.includes(query.trim()));
    if (nano3 && "分层svg".includes(query.replace(/\s/g, "").toLowerCase())) {
        items.unshift({ id: "layer-prompt", name: "分层 SVG", text: LAYER_PROMPT });
    }
    return <div className="banana-prompt-preset-menu banana-prompt-search-menu"
        onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
        <div className="banana-prompt-preset-fields">
            <input className="banana-prompt-preset-search" type="search" value={query}
                placeholder="搜索抠图主体" aria-label="搜索抠图主体" onChange={event => setQuery(event.target.value)} />
        </div>
        <div className="banana-prompt-preset-list banana-cutout-list" role="group" aria-label="抠图提示词">
            {items.map(item => <button key={item.id} type="button" className="banana-prompt-preset-select"
                title={item.text} onClick={() => onSelect(item.text)}>{item.name}</button>)}
            {!items.length && <div className="banana-prompt-preset-empty" role="status">没有匹配的抠图主体</div>}
        </div>
    </div>;
}

function BananaPromptHistoryMenu({ history, onSelect }) {
    const items = normalizePromptHistory(history);
    return (
        <div className="banana-prompt-preset-menu banana-prompt-history-menu" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
            <div className="banana-prompt-preset-list banana-prompt-history-list">
                {!items.length ? (
                    <div className="banana-prompt-preset-empty">暂无历史提示词</div>
                ) : items.map((item, index) => (
                    <div key={`${index}_${item}`} className="banana-prompt-preset-item banana-prompt-history-item">
                        <button type="button" className="banana-prompt-preset-select" onClick={() => onSelect(item)} title={item}>
                            {promptHistoryLabel(item)}
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
}

function BananaHome({ state, actions, libraryUse, connection, textSettings }) {
    const [paramsOpen, setParamsOpen] = useState(false);
    const [cardSettings, setCardSettings] = useState(() => readGenResultSettings());
    useEffect(() => {
        const onChange = () => setCardSettings(readGenResultSettings());
        window.addEventListener(GEN_RESULT_SETTINGS_CHANGED, onChange);
        return () => window.removeEventListener(GEN_RESULT_SETTINGS_CHANGED, onChange);
    }, []);
    const [paramMenuStyle, setParamMenuStyle] = useState(null);
    const [captureOpen, setCaptureOpen] = useState(true);
    const [promptOpen, setPromptOpen] = useState(true);
    const promptInput = useRef(null);
    const [rewrite, setRewrite] = useState(null);
    const rewriteLabels = bananaImageEntries(state.pendingUpload, state.multiUploads, state.multiImageMode)
        .map(({ key }, i) => `第${i + 1}张图片是${bananaSlotLabel(key)}`).join("；");
    const startRewrite = () => {
        setPromptOpen(true);
        setRewrite(previous => ({ id: (previous?.id || 0) + 1, prompt: state.prompt, labels: rewriteLabels }));
    };
    useEffect(() => { setRewrite(null); }, [connection.channel, connection.profile, state.imageTool]);
    useEffect(() => {
        if (!libraryUse) return undefined;
        setPromptOpen(true);
        const frame = requestAnimationFrame(() => {
            const field = promptInput.current;
            field?.focus({ preventScroll: true });
            field?.setSelectionRange(field.value.length, field.value.length);
            field?.scrollIntoView({ block: "nearest" });
        });
        return () => cancelAnimationFrame(frame);
    }, [libraryUse]);
    const [promptMenu, setPromptMenu] = useState(null);
    const promptPresetOpen = promptMenu !== null;
    const cutoutOpen = promptMenu === "cutout";
    const [promptHistoryOpen, setPromptHistoryOpen] = useState(false);
    const [promptPresetMenuStyle, setPromptPresetMenuStyle] = useState(null);
    const [promptHistoryMenuStyle, setPromptHistoryMenuStyle] = useState(null);
    const [promptPresetButtonStyle, setPromptPresetButtonStyle] = useState(null);
    const [promptHistoryButtonStyle, setPromptHistoryButtonStyle] = useState(null);
    const [promptPresetName, setPromptPresetName] = useState("");
    const paramsRef = useRef(null);
    const paramsMenuRef = useRef(null);
    const promptPresetBtnRef = useRef(null);
    const cutoutBtnRef = useRef(null);
    const promptPresetMenuRef = useRef(null);
    const promptHistoryBtnRef = useRef(null);
    const promptHistoryMenuRef = useRef(null);
    const activeModel = state.modelId;
    const modelOptions = Array.from(new Set([activeModel, ...state.models])).filter(Boolean);
    const defaultImageValue = activeModel ? "模型默认" : "请先选择模型";
    const { size, aspectRatio, sizes, ratios, autoSize = true, autoRatio = true } = state.imageSelection;
    const { nano3, imageTool } = state;
    useEffect(() => {
        if (!paramsOpen) return undefined;
        const onMouseDown = (event) => {
            const target = event.target;
            if (paramsRef.current?.contains(target)) return;
            if (paramsMenuRef.current?.contains(target)) return;
            if (target?.closest?.(".wfa-param-select-menu")) return;
            setParamsOpen(false);
        };
        document.addEventListener("mousedown", onMouseDown);
        return () => document.removeEventListener("mousedown", onMouseDown);
    }, [paramsOpen]);
    useEffect(() => {
        if (!promptPresetOpen && !promptHistoryOpen) return undefined;
        const onMouseDown = (event) => {
            const target = event.target;
            if (promptPresetBtnRef.current?.contains(target) || cutoutBtnRef.current?.contains(target)) return;
            if (promptPresetMenuRef.current?.contains(target)) return;
            if (promptHistoryBtnRef.current?.contains(target)) return;
            if (promptHistoryMenuRef.current?.contains(target)) return;
            setPromptMenu(null);
            setPromptHistoryOpen(false);
        };
        document.addEventListener("mousedown", onMouseDown);
        return () => document.removeEventListener("mousedown", onMouseDown);
    }, [promptPresetOpen, promptHistoryOpen]);
    const refreshParamMenuStyle = useCallback(() => {
        setParamMenuStyle(bananaParamMenuStyle(paramsRef.current));
    }, []);
    const refreshPromptPresetMenuStyle = useCallback(() => {
        const anchor = cutoutOpen ? cutoutBtnRef.current : promptPresetBtnRef.current;
        setPromptPresetMenuStyle(bananaPromptMenuStyle(anchor));
        setPromptPresetButtonStyle(bananaPromptPresetButtonStyle(anchor));
    }, [cutoutOpen]);
    const refreshPromptHistoryMenuStyle = useCallback(() => {
        setPromptHistoryMenuStyle(bananaPromptMenuStyle(promptHistoryBtnRef.current));
        setPromptHistoryButtonStyle(bananaPromptPresetButtonStyle(promptHistoryBtnRef.current));
    }, []);
    useLayoutEffect(() => {
        if (!paramsOpen) {
            setParamMenuStyle(null);
            return undefined;
        }
        refreshParamMenuStyle();
        window.addEventListener("scroll", refreshParamMenuStyle, true);
        window.addEventListener("resize", refreshParamMenuStyle);
        return () => {
            window.removeEventListener("scroll", refreshParamMenuStyle, true);
            window.removeEventListener("resize", refreshParamMenuStyle);
        };
    }, [paramsOpen, refreshParamMenuStyle]);
    useLayoutEffect(() => {
        if (!promptPresetOpen) {
            setPromptPresetMenuStyle(null);
            setPromptPresetButtonStyle(null);
            return undefined;
        }
        refreshPromptPresetMenuStyle();
        window.addEventListener("scroll", refreshPromptPresetMenuStyle, true);
        window.addEventListener("resize", refreshPromptPresetMenuStyle);
        return () => {
            window.removeEventListener("scroll", refreshPromptPresetMenuStyle, true);
            window.removeEventListener("resize", refreshPromptPresetMenuStyle);
        };
    }, [promptPresetOpen, refreshPromptPresetMenuStyle]);
    useLayoutEffect(() => {
        if (!promptHistoryOpen) {
            setPromptHistoryMenuStyle(null);
            setPromptHistoryButtonStyle(null);
            return undefined;
        }
        refreshPromptHistoryMenuStyle();
        window.addEventListener("scroll", refreshPromptHistoryMenuStyle, true);
        window.addEventListener("resize", refreshPromptHistoryMenuStyle);
        return () => {
            window.removeEventListener("scroll", refreshPromptHistoryMenuStyle, true);
            window.removeEventListener("resize", refreshPromptHistoryMenuStyle);
        };
    }, [promptHistoryOpen, refreshPromptHistoryMenuStyle]);
    const paramsMenu = (
        <div ref={paramsMenuRef} className="banana-param-menu banana-param-menu--portal" style={paramMenuStyle}>
            <div className="banana-controls">
                <CustomSelect label="供应商" value={state.provider} displayValue={state.supplierName} options={state.providerOptions} getItemLabel={(item) => state.providerNames[item]} onChange={actions.setProvider} dropdownPlacement="down" useDropdownPortal />
                <CustomSelect label="模型" value={activeModel} displayValue={state.modelNames[activeModel] || activeModel || (modelOptions.length ? "请选择模型" : "请刷新模型")}
                    options={modelOptions} getItemLabel={id => state.modelNames[id] || id} onChange={actions.setModel} dropdownPlacement="down" useDropdownPortal />
                {nano3 && <CustomSelect label="图片工具" value={imageTool} displayValue={IMAGE_TOOL_LABELS[imageTool]}
                    options={Object.keys(IMAGE_TOOL_LABELS)} getItemLabel={id => IMAGE_TOOL_LABELS[id]}
                    onChange={value => actions.setToolOption("imageTool", value)} dropdownPlacement="down" useDropdownPortal />}
                {(!nano3 || sizes.length > 0) && <CustomSelect label="分辨率" value={size} displayValue={size || (sizes.length ? "自动" : defaultImageValue)}
                    options={autoSize ? ["", ...sizes] : sizes}
                    getItemLabel={(value) => value || "自动"} onChange={(value) => actions.setImageOption("size", value)}
                    disabled={!sizes.length} dropdownPlacement="down" useDropdownPortal />}
                {(!nano3 || ratios.length > 0) && <CustomSelect label="比例" value={aspectRatio} displayValue={aspectRatio || (ratios.length ? "自动" : defaultImageValue)}
                    options={autoRatio ? ["", ...ratios] : ratios}
                    getItemLabel={(value) => value || "自动"} onChange={(value) => actions.setImageOption("aspectRatio", value)}
                    disabled={!ratios.length} dropdownPlacement="down" useDropdownPortal />}
                {nano3 && imageTool === "mask" && <small className="banana-background-help">输出沿用底图尺寸。请在捕获图像处选取同尺寸黑白 PNG 蒙版。</small>}
                {nano3 && imageTool !== "upscale" && <CustomSelect label="思考强度" value={state.thinkingLevel} displayValue={THINKING_LABELS[state.thinkingLevel]}
                    options={Object.keys(THINKING_LABELS)} getItemLabel={id => THINKING_LABELS[id]}
                    onChange={value => actions.setToolOption("thinkingLevel", value)} dropdownPlacement="down" useDropdownPortal />}
                {state.searchEnabled && <CustomSelect label="Google 搜索" value={state.googleSearch} displayValue={SEARCH_LABELS[state.googleSearch]}
                    options={Object.keys(SEARCH_LABELS)} getItemLabel={id => SEARCH_LABELS[id]}
                    onChange={value => actions.setToolOption("googleSearch", value)} dropdownPlacement="down" useDropdownPortal />}
                {state.nano3Companion && <small className="banana-background-help">图片工具和 Google 搜索需要当前供应商开放 Gemini 图片接口。</small>}
                {(!nano3 || imageTool === "generate") && <div className="banana-background-control" role="group" aria-label="背景">
                    <span>背景</span>
                    {state.backgroundOptions.length > 1 ? state.backgroundOptions.map(mode => <button type="button" key={mode}
                        disabled={state.layeredPrompt && mode !== "auto"} aria-pressed={state.background === mode} onClick={() => actions.setBackground(mode)}>
                        {BACKGROUND_LABELS[mode]}
                    </button>) : <small>{activeModel ? "当前模型或线路不支持" : "请选择支持的模型"}</small>}
                </div>}
                {state.layeredPrompt && <p className="banana-background-help">仅使用图 1。优先贴回分层结果，线路只返回单图时会保留该图。</p>}
                {state.background === "transparent" && state.transparentInputNeedsAlpha &&
                    <p className="banana-background-help">Seedream 5.0 透明模式需要一张带透明区域的 PNG，请隐藏底图后捕获。</p>}
                {!state.layeredPrompt && <Stepper label={nano3 ? "生成数量" : "并发"} value={state.concurrency} min={1} max={nano3 ? 4 : 8} onChange={actions.setConcurrency} />}
                <Stepper label="超时" value={state.timeoutSec} min={60} max={1800} onChange={actions.setTimeoutSec} suffix="s" />
            </div>
        </div>
    );
    const promptPresetMenu = (
        <div ref={promptPresetMenuRef} className="banana-prompt-preset-menu-portal" style={promptPresetMenuStyle}>
            {cutoutOpen ? <BananaCutoutMenu nano3={nano3} onSelect={text => {
                if (text === LAYER_PROMPT) actions.setToolOption("imageTool", "generate");
                actions.setPrompt(text);
                setPromptOpen(true);
                setPromptMenu(null);
                requestAnimationFrame(() => promptInput.current?.focus());
            }} /> : <BananaPromptPresetMenu
                presets={state.promptPresets}
                personalLibrary={state.personalLibrary}
                pinned={state.pinnedPresets}
                onPin={actions.togglePinnedPreset}
                presetName={promptPresetName}
                setPresetName={setPromptPresetName}
                currentPrompt={state.prompt}
                onSelect={(item) => {
                    actions.setPrompt(item.fromLibrary && state.prompt.trim()
                        ? `${state.prompt.trimEnd()}\n\n${item.prompt}` : item.prompt);
                    setPromptMenu(null);
                }}
                onSave={async () => {
                    if (await actions.savePromptPreset(promptPresetName)) setPromptPresetName("");
                }}
                onDelete={actions.deletePromptPreset}
            />}
        </div>
    );
    const promptHistoryMenu = (
        <div ref={promptHistoryMenuRef} className="banana-prompt-preset-menu-portal" style={promptHistoryMenuStyle}>
            <BananaPromptHistoryMenu
                history={state.promptHistory}
                onSelect={(item) => {
                    actions.setPrompt(item || "");
                    setPromptHistoryOpen(false);
                }}
            />
        </div>
    );
    return <div className="banana-home wfa-workspace-body">
        <div ref={paramsRef} className={"banana-param-dropdown" + (paramsOpen ? " is-open" : "")}>
            <button type="button" className="banana-param-trigger wfa-workspace-field" onClick={() => setParamsOpen((value) => !value)} aria-expanded={paramsOpen}>
                <span className="banana-param-trigger-content">
                    <span className="banana-param-trigger-label">参数设置</span>
                    <span className={"banana-param-trigger-caret" + (paramsOpen ? " is-open" : "")} />
                </span>
            </button>
            <BananaLatencyToast result={state.probeResult} />
            {paramsOpen && paramMenuStyle && typeof document !== "undefined" && document.body
                ? createPortal(paramsMenu, document.body)
                : null}
        </div>
        <div className="rh-run-section">
            <button type="button" className={`rh-run-btn ${state.submitting ? "running" : ""}`} disabled={!!state.capturing || state.submitting} onClick={() => actions.run()}>
                {state.submitting ? <span className="rh-run-btn-spinner" /> : <PlayIcon />}
                {state.submitting ? "正在提交..." : "开始运行"}
            </button>
            {state.layeredPrompt && <button type="button" className="banana-prompt-preset-btn"
                disabled={!!state.capturing || state.submitting || !isInWebView()}
                title="从本机 ZIP 贴回图 1 所在文档，无需重新生成"
                onClick={() => actions.run("zip")}>导入分层 ZIP · 不消耗额度</button>}
            <div className="rh-upload-status-bar banana-status-bar">
                <div className="rh-status-text banana-status-line" title={`${state.statusText || "就绪"} 当前线路：${state.endpointLabel}`}>
                    <span role="status">{state.statusText || "就绪"}</span>
                    <span className="banana-status-route">当前线路：{state.endpointLabel}</span>
                </div>
                <div className="rh-progress-bar"><div className="rh-progress-fill" style={{ width: `${state.progress}%` }} /></div>
            </div>
        </div>
        <div className={`wfa-card banana-capture-card ${captureOpen ? "" : "is-collapsed"}`}>
            <WorkspaceSectionHeader title="捕获图像" open={captureOpen} onToggle={() => setCaptureOpen(value => !value)}>
                <button type="button" className={`banana-prompt-preset-btn ${state.pages.enabled ? "is-open" : ""}`}
                    title="多任务草稿仅在本次会话保留，关闭后回到任务 1" aria-pressed={state.pages.enabled}
                    disabled={!!state.capturing || state.submitting}
                    onClick={() => { setCaptureOpen(true); state.pages.setEnabled(!state.pages.enabled); }}>多任务</button>
                <button
                    type="button"
                    className={`banana-prompt-preset-btn banana-multi-image-btn ${state.multiImageMode ? "is-open" : ""}`}
                    title="多图模式"
                    aria-label="多图模式"
                    disabled={!!state.capturing || state.submitting}
                    onClick={(event) => {
                        event.stopPropagation();
                        actions.setMultiImageMode(!state.multiImageMode);
                    }}
                >
                    多图
                </button>
            </WorkspaceSectionHeader>
            <div className={`card-content ${captureOpen ? "" : "collapsed"}`}>
                <TaskStrip pages={state.pages} locked={!!state.capturing || state.submitting} runs={state.taskRuns}
                    main={state.pendingUpload} add={actions.addTask} remove={actions.removeTask} />
                {nano3 && imageTool === "generate" && <p className="banana-background-help">有捕获图像时编辑图片，清空图像后可纯文字生图。</p>}
                {state.localUploadEnabled && <p className="banana-background-help">本机上传已开启：点空白图位直接选本机图片（PS 面板不支持外部拖拽），或鼠标停在该图位按 Ctrl+V 粘贴。</p>}
                {state.multiImageMode ? (
                    <BananaMultiCapture
                        pendingUpload={state.pendingUpload} multiUploads={state.multiUploads}
                        capturing={state.capturing} submitting={state.submitting}
                        onCapture={actions.capture} onRemove={actions.removeCapture} onSwap={actions.swapCaptures} onPickFile={actions.pickLocal}
                        localUploadEnabled={state.localUploadEnabled}
                        onLocalFile={actions.localUpload}
                        onUseResult={actions.useResult}
                        onHoverSlot={(key) => { state.hoverSlotRef.current = key || null; }}
                    />
                ) : (
                    <div
                        className="banana-single-capture"
                        onMouseEnter={() => { state.hoverSlotRef.current = BANANA_MAIN_IMAGE_SLOT; }}
                        onMouseLeave={() => { state.hoverSlotRef.current = null; }}
                        onDragOver={(event) => {
                            if (!state.localUploadEnabled) return;
                            const file = pickLocalImageFile(event.dataTransfer?.files) || (() => { const hit = pickImagePathFromTransfer(event.dataTransfer); return hit ? { nativePath: hit.path } : null; })();
                            if (!file) return;
                            event.preventDefault();
                            event.dataTransfer.dropEffect = "copy";
                        }}
                        onDrop={(event) => {
                            if (bananaResultDrag.current) {
                                event.preventDefault();
                                const payload = bananaResultDrag.current;
                                bananaResultDrag.current = null;
                                actions.useResult(BANANA_MAIN_IMAGE_SLOT, payload);
                                return;
                            }
                            if (!state.localUploadEnabled) return;
                            const file = pickLocalImageFile(event.dataTransfer?.files) || (() => { const hit = pickImagePathFromTransfer(event.dataTransfer); return hit ? { nativePath: hit.path } : null; })();
                            if (!file) return;
                            event.preventDefault();
                            actions.localUpload(BANANA_MAIN_IMAGE_SLOT, file);
                        }}
                    >
                        <RhImagePreviewField label="图像" pending={state.pendingUpload} busy={!!state.capturing || state.submitting} onCapture={actions.capture} onClear={actions.clearCapture} />
                        {state.localUploadEnabled && (
                            <button type="button" className="banana-single-pick" disabled={!!state.capturing || state.submitting}
                                onClick={() => actions.pickLocal(BANANA_MAIN_IMAGE_SLOT)}>从本机选择图片</button>
                        )}
                    </div>
                )}
                {nano3 && imageTool === "mask" && <label className="banana-mask-input">
                    <span>黑白 PNG 蒙版（白色为编辑区域）{state.maskFile?.name}</span>
                    <input key={state.pages.id} aria-label="黑白 PNG 蒙版" type="file" accept="image/png,.png" onChange={event => actions.setMaskFile(event.target.files?.[0] || null)} />
                </label>}
            </div>
        </div>
        <div className={`wfa-card banana-prompt-card ${promptOpen ? "" : "is-collapsed"}`}>
            <WorkspaceSectionHeader title="提示词" open={promptOpen} onToggle={() => setPromptOpen(value => !value)}>
                <button type="button" className="banana-prompt-preset-btn wf-rewrite-trigger"
                    title="用亚马逊女装美工专家改写当前提示词，仅发送文字" aria-expanded={!!rewrite}
                    disabled={imageTool === "upscale"} onClick={event => {
                        event.stopPropagation();
                        if (rewrite) setRewrite(null);
                        else startRewrite();
                    }}>AI-改写</button>
                <button
                    ref={promptHistoryBtnRef}
                    type="button"
                    className={`banana-prompt-preset-btn ${promptHistoryOpen ? "is-open" : ""}`}
                    title="历史提示词"
                    aria-label="历史提示词"
                    onClick={(event) => {
                        event.stopPropagation();
                        setPromptMenu(null);
                        setPromptHistoryOpen((value) => !value);
                    }}
                >
                    历史
                </button>
                <button
                    ref={promptPresetBtnRef}
                    type="button"
                    className={`banana-prompt-preset-btn ${promptMenu === "preset" ? "is-open" : ""}`}
                    aria-expanded={promptMenu === "preset"}
                    title="提示词预设"
                    aria-label="提示词预设"
                    onClick={(event) => {
                        event.stopPropagation();
                        setPromptHistoryOpen(false);
                        setPromptMenu(value => value === "preset" ? null : "preset");
                    }}
                >
                    预设
                </button>
                <button ref={cutoutBtnRef} type="button"
                    className={`banana-prompt-preset-btn ${cutoutOpen ? "is-open" : ""}`}
                    title="抠图提示词" aria-label="抠图提示词" aria-expanded={cutoutOpen}
                    onClick={event => {
                        event.stopPropagation();
                        setPromptHistoryOpen(false);
                        setPromptMenu(value => value === "cutout" ? null : "cutout");
                    }}>
                    抠图
                </button>
            </WorkspaceSectionHeader>
            {promptPresetOpen && promptPresetMenuStyle && typeof document !== "undefined" && document.body
                ? createPortal(promptPresetMenu, document.body)
                : null}
            {promptHistoryOpen && promptHistoryMenuStyle && typeof document !== "undefined" && document.body
                ? createPortal(promptHistoryMenu, document.body)
                : null}
            {promptPresetOpen && promptPresetButtonStyle && typeof document !== "undefined" && document.body
                ? createPortal(
                    <button
                        type="button"
                        className="banana-prompt-preset-btn banana-prompt-preset-btn--portal is-open"
                        style={promptPresetButtonStyle}
                        tabIndex={-1}
                        aria-hidden="true"
                    >
                        {cutoutOpen ? "抠图" : "预设"}
                    </button>,
                    document.body
                )
                : null}
            {promptHistoryOpen && promptHistoryButtonStyle && typeof document !== "undefined" && document.body
                ? createPortal(
                    <button
                        type="button"
                        className="banana-prompt-preset-btn banana-prompt-preset-btn--portal is-open"
                        style={promptHistoryButtonStyle}
                        tabIndex={-1}
                        aria-hidden="true"
                    >
                        历史
                    </button>,
                    document.body
                )
                : null}
            <div className={`card-content ${promptOpen ? "" : "collapsed"}`}><textarea ref={promptInput} aria-label="织影提示词" className="banana-prompt-textarea" value={state.prompt} onChange={(event) => actions.setPrompt(event.target.value)} disabled={imageTool === "upscale"} placeholder={imageTool === "upscale" ? "直接超分使用捕获的主图" : "描述想要生成或修改的图像效果..."} /></div>
        </div>
        <BananaResultCard result={state.lastResult} onUseResult={actions.useResult} slotHint={{ hover: state.hoverSlotRef, multi: state.multiImageMode, uploads: state.multiUploads }} />
        {rewrite && imageTool !== "upscale" && <PromptRewrite key={rewrite.id} source={rewrite} connection={connection}
            prompt={state.prompt} labels={rewriteLabels} settings={textSettings} close={() => setRewrite(null)}
            retry={startRewrite} apply={text => {
                actions.setPrompt(text);
                setRewrite(null);
                setPromptOpen(true);
                requestAnimationFrame(() => promptInput.current?.focus());
            }} />}
        {!cardSettings.hideTextAssistant && <TextAssistant key={connection.channel + ":" + connection.profile.model} connection={connection} prompt={state.prompt} settings={textSettings}
            apply={text => { actions.setPrompt(text); setPromptOpen(true); }} />}
        {!cardSettings.hideQueue && <BananaQueueCard runs={state.queueRuns} onDismiss={actions.dismiss} onRetryPlace={actions.retryPlace} onOpenResultFolder={actions.openResultFolder} />}
    </div>;
}

export function BananaShell({ pages, activeProduct = "banana", onChangeProduct, sharedSettings, onRunsChange, sharedTaskRuns, onDismissSharedRun, onRetrySharedPlace, onRegisterTaskActions, prompt, setPrompt, libraryUse, onPromptPresetsChange, personalLibrary, imageRequestRef }) {
    const { pushStatus } = sharedSettings;
    const [page, setPage] = useState("home");
    const connection = useTextChannel();
    const [textSettings, setTextSettings] = useState(false);
    useEffect(() => { if (libraryUse) setPage("home"); }, [libraryUse]);
    const [selectedProvider, setProvider] = pages.field("provider", usePersistedState("banana_provider", ZHIYING));
    const [builtInProfile, setBuiltInProfile] = usePersistedState("banana_zhiying_profile", EMPTY_PROFILE);
    const [savedProviders, setSavedProviders] = usePersistedState("banana_custom_providers", []);
    const saved = Array.isArray(savedProviders) ? savedProviders : [];
    const customProfiles = saved.some(item => item.id === LIBTV) ? saved : [LIBTV_PROFILE, ...saved];
    const activeCustom = customProfiles.find((item) => item.id === selectedProvider);
    const provider = activeCustom?.id || (selectedProvider === CUSTOM ? CUSTOM : ZHIYING);
    const account = provider === ZHIYING ? builtInProfile || EMPTY_PROFILE : activeCustom || EMPTY_PROFILE;
    const choices = pages.current?.choices;
    const profile = useMemo(() => {
        const merged = choices ? { ...account, ...choices[provider] } : account;
        /* 织影没填 Base URL 的老配置默认走本机中转：登录在 设置→本地服务，插件这边不需要 API Key */
        if (provider === ZHIYING && !String(merged.baseUrl || "").trim()) {
            return { ...merged, baseUrl: LOCAL_RELAY_BASE_URL, protocol: OPENAI_IMAGES };
        }
        return merged;
    }, [account, choices, provider]);
    const supplierName = provider === ZHIYING ? "织影" : profile.name.trim() || "自定义";
    const providerOptions = [ZHIYING, ...customProfiles.map((item) => item.id)];
    const providerNames = Object.fromEntries([[ZHIYING, "织影"], ...customProfiles.map((item) => [item.id, item.name.trim() || "未命名供应商"])]);
    const [modelLists, setModelLists] = useState({});
    const cached = modelLists[provider];
    const modelResult = cached?.baseUrl === profile.baseUrl && cached?.protocol === profile.protocol && cached?.apiKey === profile.apiKey ? cached : null;
    const models = modelResult?.models || [];
    const optionsByModel = modelResult?.byModel;
    const modelNames = { ...(profile.protocol !== LIBTV && isNanoBanana3(profile.model) ? { [profile.model]: NANO_BANANA_3_ID } : {}), ...modelResult?.modelNames };
    const refreshing = modelResult?.pending === true;
    const modelRequestSequence = useRef(0);
    const patchProfile = (patch) => {
        if (provider === ZHIYING) setBuiltInProfile(patch);
        else setSavedProviders((current) => {
            const profiles = Array.isArray(current) ? current : [];
            if (provider === LIBTV && !profiles.some(item => item.id === LIBTV)) return [...profiles, patch(LIBTV_PROFILE)];
            return profiles.map((item) => item.id === provider ? patch(item) : item);
        });
    };
    const patchSelection = patch => {
        if (!pages.current) return patchProfile(patch);
        pages.updateField("choices", previous => {
            const { model, imageOptionsByModel } = patch({ ...account, ...previous[provider] });
            return { ...previous, [provider]: { model, imageOptionsByModel } };
        });
    };
    const updateProfile = (field, value) => (field === "model" ? patchSelection : patchProfile)(current => ({ ...current, [field]: value }));
    const addProvider = () => {
        const id = "custom-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
        setSavedProviders((current) => [...(Array.isArray(current) ? current : []), { ...EMPTY_PROFILE, id, name: "自定义 " + (customProfiles.length + 1) }]);
        setProvider(id);
    };
    const [previousSize] = usePersistedState("banana_size", "");
    const selectedModel = String(profile.model || "").trim();
    const modelRejected = profile.protocol !== LIBTV && !models.includes(selectedModel) &&
        (modelResult?.excludedModels?.includes(selectedModel) === true || imageModelKind(selectedModel) === "non-image");
    const modelId = modelRejected ? "" : selectedModel;
    const imageChoice = profile.imageOptionsByModel?.[modelId] ||
        (profile.protocol !== OPENAI_IMAGES && profile.protocol !== LIBTV && previousSize ? { size: previousSize } : null);
    const modelImageOptions = optionsByModel?.[modelId] ?? readModelImageOptions(null, modelId, profile.protocol);
    const { openAiSizeMode } = modelImageOptions;
    const nano3 = profile.protocol !== LIBTV && isNanoBanana3(modelId);
    const imageTool = nano3 && Object.hasOwn(IMAGE_TOOL_LABELS, imageChoice?.imageTool) ? imageChoice.imageTool : "generate";
    const tool = nanoBanana3Tool(imageTool);
    const searchEnabled = nano3 && imageTool === "generate" || profile.protocol === GEMINI_IMAGES &&
        /^(?:gemini-nano-banana-2\.1|gemini-3\.1-flash-image)(?:-preview)?$/i.test(modelId.split("/").at(-1));
    const thinkingLevel = Object.hasOwn(THINKING_LABELS, imageChoice?.thinkingLevel) ? imageChoice.thinkingLevel : "MEDIUM";
    const googleSearch = searchEnabled && Object.hasOwn(SEARCH_LABELS, imageChoice?.googleSearch) ? imageChoice.googleSearch : "off";
    const baseSelection = resolveModelImageSelection(modelImageOptions, imageChoice, profile.protocol);
    const imageSelection = nano3 && imageTool !== "generate"
        ? resolveModelImageSelection(nanoBanana3ImageOptions(modelImageOptions, imageTool), imageChoice?.toolSizes?.[imageTool], profile.protocol)
        : baseSelection;
    const backgroundOptions = modelId ? imageBackgroundOptions(profile.protocol, modelId, modelImageOptions.backgrounds) : [];
    const layeredPrompt = isLayerPrompt({ model: modelId, imageTool, prompt });
    const background = !layeredPrompt && backgroundOptions.includes(imageChoice?.background) ? imageChoice.background : "auto";
    const transparentInputNeedsAlpha = seedreamNeedsAlphaInput(modelId);
    const captureFormat = background === "transparent" && transparentInputNeedsAlpha ? "png" : sharedSettings.uploadImageFormat;
    const [mask, setMask] = pages.field("mask", useState(null));
    const maskFile = mask?.model === modelId && mask.provider === provider ? mask.file : null;
    const setMaskFile = file => setMask(file ? { model: modelId, provider, file } : null);
    const setToolOption = (key, value) => patchSelection(current => ({
        ...current, imageOptionsByModel: { ...current.imageOptionsByModel,
            [modelId]: { ...current.imageOptionsByModel?.[modelId], [key]: value } },
    }));
    const setBackground = (value) => {
        if (!backgroundOptions.includes(value)) return;
        patchSelection(current => ({
            ...current,
            imageOptionsByModel: {
                ...current.imageOptionsByModel,
                [modelId]: { ...current.imageOptionsByModel?.[modelId], background: value },
            },
        }));
    };
    const setImageOption = (key, value) => {
        if (!modelId) return;
        if (nano3 && imageTool !== "generate") {
            setToolOption("toolSizes", { ...imageChoice?.toolSizes, [imageTool]: {
                size: imageSelection.size, aspectRatio: imageSelection.aspectRatio, [key]: value,
            } });
            return;
        }
        const choice = profile.protocol === OPENAI_IMAGES && !openAiSizeMode
            ? { [key]: value }
            : { size: imageSelection.size, aspectRatio: imageSelection.aspectRatio, [key]: value };
        patchSelection(current => ({ ...current, imageOptionsByModel: { ...current.imageOptionsByModel,
            [modelId]: { ...current.imageOptionsByModel?.[modelId],
                ...(profile.protocol === OPENAI_IMAGES && !openAiSizeMode ? { size: undefined, aspectRatio: undefined } : {}),
                ...choice } } }));
    };
    const [concurrency, setConcurrency] = pages.field("concurrency", usePersistedState("banana_concurrency", 1));
    const [timeoutSec, setTimeoutSec] = pages.field("timeoutSec", usePersistedState("banana_timeout_sec", 600));
    const libtvOptions = profile.protocol === LIBTV ? optionsByModel?.[modelId] : undefined;
    const imageRequest = useMemo(() => ({
        model: modelId,
        size: baseSelection.size,
        aspectRatio: baseSelection.aspectRatio,
        openAiSizeMode,
        libtvOptions,
        timeoutMs: Math.max(60, Number(timeoutSec) || 600) * 1000,
    }), [modelId, baseSelection.size, baseSelection.aspectRatio, openAiSizeMode, libtvOptions, timeoutSec]);
    useLayoutEffect(() => {
        if (!imageRequestRef) return;
        imageRequestRef.current = { config: profile, task: imageRequest };
        return () => { imageRequestRef.current = null; };
    }, [imageRequestRef, profile, imageRequest]);
    const [promptPresets, setPromptPresets] = useState([]);
    const [pinnedPresets, setPinnedPresets] = usePersistedState("banana_prompt_pins_v1", []);
    const togglePinnedPreset = (id) => setPinnedPresets(current => {
        const ids = Array.isArray(current) ? current : [];
        return ids.includes(id) ? ids.filter(key => key !== id) : [id, ...ids];
    });
    const [promptHistory, setPromptHistory] = usePersistedState("banana_prompt_history", []);
    const [pendingUpload, setPendingUpload] = pages.field("main", usePersistedState("banana_pending_upload", null));
    const [multiImageMode, setMultiImageMode] = pages.field("multi", usePersistedState("banana_multi_image_mode", false));
    const [multiUploads, setMultiUploads] = pages.field("refs", usePersistedState("banana_multi_uploads", {}));
    const addTask = () => pages.add({
        provider, multi: multiImageMode, concurrency, timeoutSec,
        choices: Object.fromEntries([ [ZHIYING, builtInProfile || EMPTY_PROFILE], ...customProfiles.map(p => [p.id, p]) ]
            .map(([id, p]) => [id, choices?.[id] || { model: p.model, imageOptionsByModel: p.imageOptionsByModel }])),
    });
    const removeTask = () => {
        releaseUploadRecord(pendingUpload);
        Object.values(multiUploads || {}).forEach(releaseUploadRecord);
        pages.remove();
    };
    const [runs, setRuns] = useState([]);
    const [lastResult, setLastResult] = useState(null);
    const [capturing, setCapturing] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [localUploadEnabled, setLocalUploadEnabled] = useState(() => readLocalUploadEnabled());
    const hoveredSlotRef = useRef(BANANA_MAIN_IMAGE_SLOT);
    useEffect(() => {
        const handler = () => setLocalUploadEnabled(readLocalUploadEnabled());
        window.addEventListener(GEN_RESULT_SETTINGS_CHANGED, handler);
        return () => window.removeEventListener(GEN_RESULT_SETTINGS_CHANGED, handler);
    }, []);
    const [statusText, setStatusText] = pages.field("status", useState(""));
    const [probeResult, setProbeResult] = useState(null);
    const runControllers = useRef(new Map());
    const submitBusyRef = useRef(null);
    const saveQueueRef = useRef(Promise.resolve());
    const autoPlaceQueueRef = useRef(Promise.resolve());
    const { confirmCaptureSelection, warningDialog } = useSquareSelectionWarning(pushStatus);
    const isHome = page === "home";
    const config = profile;
    const normalizedPromptPresets = useMemo(() => (Array.isArray(promptPresets) ? promptPresets : []).filter((item) => item?.id && item?.name && item?.prompt), [promptPresets]);
    useEffect(() => { onPromptPresetsChange?.(normalizedPromptPresets); }, [normalizedPromptPresets, onPromptPresetsChange]);
    const updateRun = useCallback((id, patch) => setRuns((items) => items.map((item) => item.id === id ? { ...item, ...patch, elapsedSec: elapsedSeconds(item.startTime) } : item)), []);

    useEffect(() => {
        let alive = true;
        loadBananaPromptPresets()
            .then((items) => { if (alive) setPromptPresets(items); })
            .catch((error) => pushStatus(`提示词预设读取失败：${error?.message || error}`, 3500));
        return () => { alive = false; };
    }, [pushStatus]);
    useEffect(() => { onRunsChange?.(runs); }, [onRunsChange, runs]);
    useEffect(() => {
        const id = setInterval(() => setRuns((items) => items.map((run) => run.status === "running" ? { ...run, elapsedSec: elapsedSeconds(run.startTime) } : run)), 500);
        return () => clearInterval(id);
    }, []);
    useEffect(() => {
        const id = setInterval(() => setRuns((items) => {
            const retained = new Set(pruneCompletedRhRuns(items));
            return items.filter(item => item.placeStatus === "pending" || retained.has(item));
        }), 15000);
        return () => clearInterval(id);
    }, []);

    const showProbeResult = useCallback((result) => {
        const id = Date.now();
        setProbeResult({ ...result, id });
        setTimeout(() => {
            setProbeResult((current) => current?.id === id ? null : current);
        }, 1900);
    }, []);

    const refresh = useCallback(async () => {
        if (refreshing || provider === CUSTOM) return;
        const requestId = ++modelRequestSequence.current;
        setModelLists((current) => ({
            ...current,
            [provider]: { baseUrl: config.baseUrl, protocol: config.protocol, apiKey: config.apiKey, requestId,
                models, byModel: optionsByModel, modelNames: modelResult?.modelNames, excludedModels: modelResult?.excludedModels, pending: true },
        }));
        const finish = (patch) => {
            setModelLists((current) => current[provider]?.requestId === requestId
                ? { ...current, [provider]: { ...current[provider], ...patch, pending: false } }
                : current);
        };
        try {
            const result = await fetchBananaModels(config);
            finish({ models: result.models, byModel: result.byModel, modelNames: result.modelNames, excludedModels: result.excludedModels });
            showProbeResult({ ok: true, latencyMs: result.latencyMs, label: result.endpointLabel });
            pushStatus(result.models.length ? `已拉取 ${result.models.length} 个图像模型` : "未识别到图像模型，请检查供应商或手动填写图像模型 ID", 3500);
        } catch (error) {
            const message = error?.message || "未能读取供应商的模型列表";
            let localRelay = false;
            try { localRelay = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(config.baseUrl).hostname); } catch { localRelay = false; }
            const hint = localRelay && /ECONNREFUSED|refused|拒绝|网络|fetch|连接/i.test(message)
                ? "（本机中转没在运行：到 设置 → 本地服务 点【启动服务】）"
                : "";
            finish({ error: message + hint });
            pushStatus("拉取模型失败：" + message + hint, 6000);
        }
    }, [config, models, optionsByModel, modelResult?.modelNames, modelResult?.excludedModels, provider, pushStatus, refreshing, showProbeResult]);

    const clearCapture = useCallback((slotKey = BANANA_MAIN_IMAGE_SLOT) => {
        const key = slotKey || BANANA_MAIN_IMAGE_SLOT;
        if (key === BANANA_MAIN_IMAGE_SLOT) {
            releaseUploadRecord(pendingUpload);
            setPendingUpload(null);
            return;
        }
        releaseUploadRecord(multiUploads?.[key]);
        setMultiUploads((current) => {
            const next = { ...(current || {}) };
            delete next[key];
            return next;
        });
    }, [multiUploads, pendingUpload, setMultiUploads, setPendingUpload]);

    const swapCaptures = useCallback((from, to) => {
        if (capturing || submitBusyRef.current || from === to) return;
        const slots = { ...multiUploads, [BANANA_MAIN_IMAGE_SLOT]: pendingUpload };
        if (!hasBananaUpload(slots[from]) || !hasBananaUpload(slots[to])) return;
        [slots[from], slots[to]] = [slots[to], slots[from]];
        const { [BANANA_MAIN_IMAGE_SLOT]: main, ...refs } = slots;
        if (main !== pendingUpload) setPendingUpload(main);
        setMultiUploads(refs);
    }, [capturing, multiUploads, pendingUpload, setMultiUploads, setPendingUpload]);

    const removeCapture = useCallback((slotKey) => {
        if (capturing || submitBusyRef.current) return;
        const slotIndex = BANANA_IMAGE_SLOTS.findIndex(({ key }) => key === slotKey);
        if (slotIndex < 0) return;
        const records = [pendingUpload, ...BANANA_REF_IMAGE_SLOTS.map(({ key }) => multiUploads?.[key])];
        const [removed] = records.splice(slotIndex, 1);
        releaseUploadRecord(removed);
        const [main, ...refs] = records;
        if (main !== pendingUpload) setPendingUpload(main ?? null);
        setMultiUploads(Object.fromEntries(BANANA_REF_IMAGE_SLOTS.flatMap(({ key }, index) =>
            refs[index] ? [[key, refs[index]]] : []
        )));
    }, [capturing, multiUploads, pendingUpload, setMultiUploads, setPendingUpload]);

    const savePromptPreset = useCallback(async (name) => {
        const presetName = String(name || "").trim();
        const presetPrompt = String(prompt || "").trim();
        if (!presetPrompt) return pushStatus("请先填写提示词", 2500);
        if (!presetName) return pushStatus("请先填写预设名称", 2500);
        const existing = normalizedPromptPresets.find((item) => item?.name === presetName);
        const next = { id: existing?.id || `banana_prompt_${Date.now()}`, name: presetName, prompt: presetPrompt, updatedAt: Date.now(), fileName: existing?.fileName };
        try {
            await saveBananaPromptPresetFile(next);
            setPromptPresets(await loadBananaPromptPresets());
        } catch (error) {
            pushStatus(`提示词预设保存失败：${error?.message || error}`, 4500);
            return false;
        }
        pushStatus(`已保存提示词预设：${presetName}`, 2500);
        return true;
    }, [normalizedPromptPresets, prompt, pushStatus]);

    const deletePromptPreset = useCallback(async (id) => {
        const preset = normalizedPromptPresets.find((item) => item?.id === id);
        try {
            await deleteBananaPromptPresetFile(preset);
            setPromptPresets(await loadBananaPromptPresets());
        } catch (error) {
            pushStatus(`提示词预设删除失败：${error?.message || error}`, 4500);
            return;
        }
        pushStatus("已删除提示词预设", 2200);
        setPinnedPresets(current => Array.isArray(current) ? current.filter(key => key !== "preset:" + id) : []);
    }, [normalizedPromptPresets, pushStatus, setPinnedPresets]);

    const capture = useCallback(async (slotKey = BANANA_MAIN_IMAGE_SLOT) => {
        if (capturing || submitBusyRef.current) return;
        const key = slotKey || BANANA_MAIN_IMAGE_SLOT;
        const previous = key === BANANA_MAIN_IMAGE_SLOT ? pendingUpload : multiUploads?.[key];
        setCapturing(key);
        try {
            const okay = await confirmCaptureSelection({ mode: "canvas", clearCapture: () => clearCapture(key), requireSelection: true });
            if (!okay) return;
            const item = uploadFromCapture(await captureBananaImage(sharedSettings.uploadLongEdgeMax, captureFormat), previous);
            if (!item) throw new Error("图像捕获失败");
            releaseUploadRecord(previous);
            if (key === BANANA_MAIN_IMAGE_SLOT) {
                setPendingUpload(item);
            } else {
                setMultiUploads((current) => ({ ...(current || {}), [key]: item }));
            }
            pushStatus(`${bananaSlotLabel(key)}已捕获`, 2000);
        } catch (error) { pushStatus(`捕获失败：${error?.message || error}`, 5000); }
        finally { setCapturing(false); }
    }, [captureFormat, capturing, clearCapture, confirmCaptureSelection, multiUploads, pendingUpload, pushStatus, setMultiUploads, setPendingUpload, sharedSettings.uploadLongEdgeMax]);

    const applyLocalUpload = useCallback(async (slotKey, file) => {
        if (!readLocalUploadEnabled()) {
            pushStatus("本机上传已在「设置 → 交互」里关闭", 2500);
            return;
        }
        if (!file || !isLocalImageFile(file)) return pushStatus("只支持 PNG / JPG / WEBP 等图片文件", 3000);
        if (capturing || submitBusyRef.current) return;
        const key = slotKey || BANANA_MAIN_IMAGE_SLOT;
        const previous = key === BANANA_MAIN_IMAGE_SLOT ? pendingUpload : multiUploads?.[key];
        try {
            const nativePath = String(file?.nativePath || file?.path || "").trim();
            let item;
            if (isInWebView() && nativePath) {
                /* UXP 里拖进来的文件只有路径，字节交给宿主读，直接进 uploadSession */
                const res = await wfArtAssistantImportImagePathToUploadSession({ path: nativePath, previewMaxEdge: 512 });
                if (!res || res.ok !== true) throw new Error((res && res.message) || "宿主读取本机图片失败");
                item = uploadRecordFromHostPayload(res);
            } else {
                item = await localFileToBananaUpload(file, { maxEdge: Number(sharedSettings.uploadLongEdgeMax) || 0 });
            }
            releaseUploadRecord(previous);
            if (key === BANANA_MAIN_IMAGE_SLOT) setPendingUpload(item);
            else setMultiUploads((current) => ({ ...(current || {}), [key]: item }));
            pushStatus(`${bananaSlotLabel(key)}已本机上传：${item.fileName}`, 2200);
        } catch (error) {
            pushStatus(`本机图片读取失败：${error?.message || error}`, 4500);
        }
    }, [capturing, multiUploads, pendingUpload, pushStatus, setMultiUploads, setPendingUpload, sharedSettings.uploadLongEdgeMax]);

    /* 本机上传：Ctrl+V 把剪贴板里的图片放进鼠标所在图位（没悬停过就放主图位/第一个空位） */
    useEffect(() => {
        if (!localUploadEnabled || activeProduct !== "banana" || !isHome) return undefined;
        const targetSlot = () => hoveredSlotRef.current || (multiImageMode
            ? (BANANA_REF_IMAGE_SLOTS.find(({ key }) => !hasBananaUpload(multiUploads?.[key]))?.key || BANANA_REF_IMAGE_SLOTS[0].key)
            : BANANA_MAIN_IMAGE_SLOT);
        let pasteHandled = false;
        let agentTimer = 0;

        /* UXP 面板的剪贴板里没有图片数据，改由本机 3216 服务读系统剪贴板 */
        const fillFromClipboardAgent = async (slotKey) => {
            const res = await readClipboardImageFromAgent();
            if (!res.ok) {
                pushStatus("本机复制粘贴没取到图片：" + (res.reason || ""), 3500);
                return;
            }
            try {
                const item = uploadRecordFromClipboardImage(res);
                const previous = slotKey === BANANA_MAIN_IMAGE_SLOT ? pendingUpload : multiUploads?.[slotKey];
                releaseUploadRecord(previous);
                if (slotKey === BANANA_MAIN_IMAGE_SLOT) setPendingUpload(item);
                else setMultiUploads((current) => ({ ...(current || {}), [slotKey]: item }));
                pushStatus(`${bananaSlotLabel(slotKey)}已从剪贴板粘贴`, 2200);
            } catch (error) {
                pushStatus("剪贴板图片写入失败：" + (error?.message || error), 4000);
            }
        };

        const handler = (event) => {
            const target = event.target;
            const tag = String(target?.tagName || "").toLowerCase();
            if ((tag === "input" || tag === "textarea") && !target?.closest?.(".banana-image-slot")) return;
            const items = event.clipboardData?.items;
            let file = null;
            for (const item of items || []) {
                if (!item?.type || !item.type.startsWith("image/")) continue;
                file = item.getAsFile();
                if (file) break;
            }
            if (file) {
                event.preventDefault();
                pasteHandled = true;
                window.clearTimeout(agentTimer);
                applyLocalUpload(targetSlot(), file);
                return;
            }
            if (!isInWebView()) return;
            event.preventDefault();
            pasteHandled = true;
            window.clearTimeout(agentTimer);
            fillFromClipboardAgent(targetSlot());
        };

        /* UXP 有时连 paste 事件都不派发，退回到 Ctrl+V 按键再问本机剪贴板 */
        const keyHandler = (event) => {
            if (!(event.ctrlKey || event.metaKey)) return;
            if (String(event.key || "").toLowerCase() !== "v") return;
            const tag = String(event.target?.tagName || "").toLowerCase();
            if ((tag === "input" || tag === "textarea") && !event.target?.closest?.(".banana-image-slot")) return;
            if (!isInWebView()) return;
            pasteHandled = false;
            window.clearTimeout(agentTimer);
            agentTimer = window.setTimeout(() => {
                if (!pasteHandled) fillFromClipboardAgent(targetSlot());
            }, 300);
        };

        document.addEventListener("paste", handler);
        document.addEventListener("keydown", keyHandler);
        return () => {
            window.clearTimeout(agentTimer);
            document.removeEventListener("paste", handler);
            document.removeEventListener("keydown", keyHandler);
        };
    }, [applyLocalUpload, localUploadEnabled, multiImageMode, multiUploads, activeProduct, isHome]);

    /* 把生成结果的原图直接当参考图放进某个图位 */
    const useResultAsRef = useCallback((slotKey, payload) => {
        if (capturing || submitBusyRef.current) return;
        const key = slotKey || BANANA_MAIN_IMAGE_SLOT;
        try {
            const item = uploadRecordFromResultImage(payload);
            const previous = key === BANANA_MAIN_IMAGE_SLOT ? pendingUpload : multiUploads?.[key];
            releaseUploadRecord(previous);
            if (key === BANANA_MAIN_IMAGE_SLOT) setPendingUpload(item);
            else setMultiUploads((current) => ({ ...(current || {}), [key]: item }));
            pushStatus(`${bananaSlotLabel(key)}已放入结果原图：${item.fileName}`, 2200);
        } catch (error) {
            pushStatus(`结果原图放进图位失败：${error?.message || error}`, 4200);
        }
    }, [capturing, multiUploads, pendingUpload, pushStatus, setMultiUploads, setPendingUpload]);

    /* 兜底入口：拖拽被宿主拦掉时，直接从本机选图（走宿主文件选择器，一定能用） */
    const pickLocalImage = useCallback(async (slotKey) => {
        if (capturing || submitBusyRef.current) return;
        const key = slotKey || BANANA_MAIN_IMAGE_SLOT;
        try {
            const res = await wfArtAssistantPickImageFileToUploadSession({ previewMaxEdge: 512 });
            if (!res || res.ok !== true) {
                if (res && res.cancelled) return;
                throw new Error((res && res.message) || "选择本机图片失败");
            }
            const item = uploadRecordFromHostPayload(res);
            const previous = key === BANANA_MAIN_IMAGE_SLOT ? pendingUpload : multiUploads?.[key];
            releaseUploadRecord(previous);
            if (key === BANANA_MAIN_IMAGE_SLOT) setPendingUpload(item);
            else setMultiUploads((current) => ({ ...(current || {}), [key]: item }));
            pushStatus(`${bananaSlotLabel(key)}已从本机选择：${item.fileName}`, 2200);
        } catch (error) {
            pushStatus(`本机选图失败：${error?.message || error}`, 4200);
        }
    }, [capturing, multiUploads, pendingUpload, pushStatus, setMultiUploads, setPendingUpload]);

    const enqueueAutoPlace = useCallback((savedFileNames, groupName, bounds, placeToken, docId, options = {}) => {
        const prev = autoPlaceQueueRef.current.catch(() => {});
        const next = prev.then(() => performAutoPlace(savedFileNames, groupName, bounds, placeToken, docId, { force: true, fallbackToActive: true, layered: options.layered, group: options.group !== false }));
        autoPlaceQueueRef.current = next.catch(() => {});
        return next;
    }, []);

    const run = useCallback(async mode => {
        const local = mode === "zip" && layeredPrompt;
        const model = modelId;
        if ((!nano3 || imageTool === "generate" || imageTool === "mask") && !prompt.trim()) return pushStatus("请填写提示词", 3500);
        if (imageTool === "mask" && !maskFile) return pushStatus("请先选取黑白 PNG 蒙版", 3500);
        if (!model) return pushStatus("请先填写或选择图像模型", 3500);
        let runConfig;
        try { runConfig = local ? { endpointLabel: "本地 ZIP" } : resolveBananaRunConfig(config); }
        catch (error) { return pushStatus(error.message, 3500); }
        if (capturing || submitBusyRef.current) return;
        if (runConfig.protocol === LIBTV && 1 + bananaImageEntries(null, multiUploads, multiImageMode).length > LIBTV_REFERENCE_LIMIT) {
            const message = `libtv 一次最多接收 ${LIBTV_REFERENCE_LIMIT} 张参考图`;
            setStatusText(message);
            return pushStatus(message, 5000);
        }
        const submitLock = Symbol("bananaSubmit");
        const releaseSubmitLock = () => {
            if (submitBusyRef.current !== submitLock) return;
            submitBusyRef.current = null;
            setSubmitting(false);
        };
        submitBusyRef.current = submitLock;
        setSubmitting(true);
        let image = pendingUpload;
        let archive;
        if (local) {
            try {
                archive = await invoke("storage.getFileForOpening", ["zip"]);
                if (!archive) { releaseSubmitLock(); return; }
                if (!archive.base64) throw Error("文件为空");
            } catch (error) {
                releaseSubmitLock();
                return pushStatus("读取 ZIP 失败：" + error.message, 5000);
            }
        }
        const requireCapture = !local && (layeredPrompt || !nano3 || tool.input);
        if (requireCapture && !image?.base64 && !image?.uploadSessionId) {
            const okay = await confirmCaptureSelection({ mode: "canvas", clearCapture, requireSelection: true });
            if (!okay) {
                releaseSubmitLock();
                return;
            }
            setCapturing(BANANA_MAIN_IMAGE_SLOT);
            try {
                image = uploadFromCapture(await captureBananaImage(sharedSettings.uploadLongEdgeMax, captureFormat), pendingUpload);
            } catch (error) {
                releaseSubmitLock();
                return pushStatus(`图像捕获失败：${error?.message || error}`, 5000);
            } finally {
                setCapturing(false);
            }
            if (!image) {
                releaseSubmitLock();
                return pushStatus("图像捕获失败", 4000);
            }
            releaseUploadRecord(pendingUpload);
            if (image !== pendingUpload) setPendingUpload(image || null);
        }
        const useReferences = !layeredPrompt && multiImageMode && (!nano3 || imageTool === "generate" || imageTool === "mask" || imageTool === "svg");
        let imageEntries = bananaImageEntries(image, multiUploads, useReferences);
        let mask;
        if (!local) {
            try {
                if (imageTool === "mask") {
                    const dataUrl = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(reader.result);
                        reader.onerror = () => reject(Error("无法读取蒙版文件"));
                        reader.readAsDataURL(maskFile);
                    });
                    mask = { mimeType: "image/png", base64: stripBase64FromDataUrl(dataUrl) };
                }
                const originals = imageEntries;
                imageEntries = await Promise.all(originals.map(async (entry) => ({ ...entry, record: await materializeUploadRecord(entry.record) })));
                originals.forEach(entry => releaseUploadRecord(entry.record));
                image = imageEntries.find((entry) => entry.key === BANANA_MAIN_IMAGE_SLOT)?.record;
                if (image !== pendingUpload) setPendingUpload(image || null);
                if (multiImageMode) {
                    setMultiUploads((current) => {
                        const next = { ...(current || {}) };
                        for (const entry of imageEntries) {
                            if (entry.key !== BANANA_MAIN_IMAGE_SLOT) next[entry.key] = entry.record;
                        }
                        return next;
                    });
                }
            } catch (error) {
                releaseSubmitLock();
                return pushStatus(`图像编码失败：${error?.message || error}`, 5000);
            }
        }
        if (requireCapture && !image?.base64) {
            releaseSubmitLock();
            return pushStatus("图像编码失败", 4000);
        }
        const requestImages = imageEntries.map((entry) => entry.record).filter((item) => item?.base64);
        const runId = `banana_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const total = layeredPrompt ? 1 : Math.max(1, Math.min(nano3 ? 4 : 8, Number(concurrency) || 1));
        const firstImage = imageEntries[0]?.record;
        const placeContext = firstImage?.docId != null
            ? { docId: firstImage.docId, bounds: normalizePlaceContext(firstImage)?.bounds ?? null }
            : await recordPlaceContext();
        const workspaceId = pages.id;
        const taskLabel = pages.enabled ? ["任务 " + workspaceId, firstImage?.docName].filter(Boolean).join(" · ") : "";
        const groupName = layeredPrompt ? (local ? "分层 ZIP" : "分层 SVG") + (pages.enabled ? " · 任务 " + workspaceId : "") : taskLabel ? "织影生成 · 任务 " + workspaceId : "织影生成";
        const promptSnapshot = bananaPromptWithImageLabels(prompt, imageEntries, useReferences);
        const task = { ...imageRequest, prompt: promptSnapshot, background, backgrounds: modelImageOptions.backgrounds,
            modelImageOptions, size: imageSelection.size, aspectRatio: imageSelection.aspectRatio,
            imageTool, mask, googleSearch, thinkingLevel };
        if (!local && prompt.trim() && imageTool !== "upscale") setPromptHistory((items) => addPromptHistoryItem(items, prompt));
        const controller = new AbortController();
        const { signal } = controller;
        runControllers.current.set(runId, controller);
        setSubmitting(true);
        setStatusText(local ? "正在读取分层 ZIP" : total > 1 ? `并发执行中 0/${total}` : "正在提交");
        setRuns((items) => [...items, { id: runId, workspaceId, taskLabel, status: "running", progress: 5, stageText: "准备任务", startTime: Date.now(), elapsedSec: 0, provider, providerName: local ? "本地 ZIP" : supplierName, model, total, doneCount: 0, failedCount: 0, batchTotal: total, batchImageTotal: total, batchDone: 0, pendingUploads: Object.fromEntries(imageEntries.map((entry) => [entry.key, entry.record])) }]);
        try {
            updateRun(runId, { stageText: `线路 ${runConfig.endpointLabel || runConfig.baseUrl}`, progress: 10 });
            const token = getEffectiveResultFolderToken(RESULT_WORKBENCH_BANANA);
            const folder = token ? await uxpFs.getEntryForPersistentToken(token) : await getTempResultFolder();
            const placeToken = token || folder?.token || null;
            if (!folder || !placeToken) throw new Error("无法访问回图缓存目录");
            if (signal.aborted) throw bananaCancelled();
            let complete = 0;
            let failed = 0;
            let savedCount = 0;
            let nextFileIndex = 0;
            const updateStage = (text) => {
                if (signal.aborted) return;
                updateRun(runId, { stageText: text });
                setStatusText(text);
            };
            const requests = Array.from({ length: total }, async (_, index) => {
                const files = [];
                const prefix = total > 1 ? `第 ${index + 1} 张 · ` : "";
                const retryNotice = stage => ({ attempt, delayMs, error }) =>
                    updateStage(`${prefix}${stage}重试 ${attempt} 次，${Math.round(delayMs / 1000)} 秒后继续 · ${String(error?.message || error).slice(0, 110)}`);
                try {
                    const urls = local ? await readLayerBundle(["data:application/zip;base64," + archive.base64], signal)
                        : await runBananaImageUntilComplete(runConfig, { ...task, signal,
                        onPoll: () => updateStage(`${prefix}正在接收供应商任务结果`),
                        onPollRetry: retryNotice("查询"),
                    }, requestImages, { onRetry: retryNotice("生成") });
                    updateStage(`${prefix}保存回图`);
                    for (const url of urls) {
                        const fileIndex = ++nextFileIndex;
                        const file = await retryBananaOperation(() => {
                            const save = saveQueueRef.current.then(async () => {
                                if (signal.aborted) throw bananaCancelled();
                                try {
                                    return await saveImageWithBounds(folder, url, fileIndex, {
                                        bounds: placeContext?.bounds ?? null, docId: placeContext?.docId ?? null,
                                        runningHubAppName: "织影", fileNameSuffix: runId, resultSidecar: { platform: "banana", provider, model },
                                    });
                                } catch (error) {
                                    if (/图片下载失败/.test(error?.message || "")) {
                                        throw Object.assign(new Error("供应商图片下载失败，请检查网络或图片链接"), { retryable: false });
                                    }
                                    throw error;
                                }
                            });
                            saveQueueRef.current = save.catch(() => {});
                            return save;
                        }, { signal, onRetry: retryNotice("回图") });
                        files.push(file.fileName);
                        savedCount += 1;
                        notifyResultFilesChanged({ folderToken: placeToken });
                    }
                    complete += 1;
                    return { files };
                } catch (error) {
                    failed += 1;
                    return { files: layeredPrompt ? [] : files, error };
                } finally {
                    if (!signal.aborted) {
                        updateRun(runId, { progress: Math.min(92, 10 + Math.round((complete + failed) * 82 / total)),
                            doneCount: complete, failedCount: failed, batchDone: savedCount, batchImageTotal: Math.max(total, savedCount) });
                    }
                }
            });
            releaseSubmitLock();
            const results = await Promise.all(requests);
            if (signal.aborted) throw bananaCancelled();
            const outputs = results.flatMap(item => item.files);
            if (!outputs.length) throw results.find((item) => item.error)?.error || new Error("没有成功返回图片");
            const svgFiles = outputs.filter(file => file.endsWith(".svg"));
            const saved = outputs.filter(file => !file.endsWith(".svg"));
            const autoReturn = local || readAutoReturnEnabled();
            const concurrentGroupOn = readConcurrentReturnGroupEnabled();
            let placePatch = { layered: layeredPrompt && saved.length > 1, singleLayerResult: layeredPrompt && saved.length === 1, placeStatus: saved.length ? (autoReturn ? "placed" : "pending") : null, placeSavedFileNames: saved, svgFiles, placeToken, placeBounds: placeContext?.bounds ?? null, placeDocId: placeContext?.docId ?? null, placeGroupName: groupName, placeGroupEnabled: total > 1 ? concurrentGroupOn : true };
            if (autoReturn && saved.length) {
                updateRun(runId, { stageText: "统一回传到 PS", progress: 95 });
                try { await enqueueAutoPlace(saved, groupName, placeContext?.bounds ?? null, placeToken, placeContext?.docId ?? null, { layered: placePatch.layered, group: total > 1 ? concurrentGroupOn : true }); }
                catch (error) { placePatch = { ...placePatch, placeStatus: error?.canRetry ? "pending" : "failed", placeError: error?.reason || error?.message || String(error) }; }
            }
            const layerStatus = layeredPrompt && saved.length
                ? (saved.length === 1 ? "线路仅返回单图，未分层" : "共 " + saved.length + " 个图层") +
                    (autoReturn ? "，已贴回" : "，可点击贴回")
                : "";
            const stageText = placePatch.placeError || layerStatus || (failed ? `完成 ${complete}/${total}，部分失败` : "已完成");
            updateRun(runId, { status: "success", progress: 100, doneCount: complete, failedCount: failed, batchDone: outputs.length, batchImageTotal: Math.max(total, outputs.length), stageText, completedAt: Date.now(), ...placePatch });
            setLastResult({ id: runId, folder, token: placeToken, files: saved, groupName, savedAt: Date.now() });
            setStatusText(stageText);
            playSound({ fileName: readSuccessSoundFile(sharedSettings.successSoundFile) });

        } catch (error) {
            const cancelled = signal.aborted || error?.name === "AbortError";
            updateRun(runId, { status: cancelled ? "cancelled" : "error", progress: 100, stageText: error?.message || String(error), completedAt: Date.now() });
            setStatusText(cancelled ? "已取消" : `运行失败：${error?.message || error}`);
            if (!cancelled) playSoundFail({ fileName: readFailSoundFile(sharedSettings.failSoundFile) });
        } finally {
            runControllers.current.delete(runId);
            releaseSubmitLock();
        }
    }, [pages.id, pages.enabled, layeredPrompt, background, captureFormat, capturing, clearCapture, concurrency, config, confirmCaptureSelection, enqueueAutoPlace, googleSearch, imageRequest, imageSelection.size, imageSelection.aspectRatio, imageTool, maskFile, modelId, modelImageOptions, multiImageMode, multiUploads, nano3, pendingUpload, prompt, provider, pushStatus, setMultiUploads, setPendingUpload, setPromptHistory, sharedSettings.failSoundFile, sharedSettings.successSoundFile, sharedSettings.uploadLongEdgeMax, supplierName, thinkingLevel, tool, updateRun]);

    const dismiss = useCallback((id) => {
        runControllers.current.get(id)?.abort();
        setRuns((items) => items.filter((item) => item.id !== id));
    }, []);
    const retryPlace = useCallback(async (id) => {
        const run = runs.find((item) => item.id === id);
        if (!run?.placeSavedFileNames?.length || !run.placeToken) return;
        try {
            await enqueueAutoPlace(run.placeSavedFileNames, run.placeGroupName || "织影生成", run.placeBounds, run.placeToken, run.placeDocId, { layered: run.layered, group: run.placeGroupEnabled !== false });
            updateRun(id, { placeStatus: "placed", placeError: null, stageText: run.singleLayerResult ? "单图已贴回，未分层" : "已贴回", completedAt: Date.now() });
            pushStatus("贴回成功", 2500);
        } catch (error) { updateRun(id, { placeError: error?.reason || error?.message || String(error) }); pushStatus(`贴回失败：${error?.reason || error?.message || error}`, 5000); }
    }, [enqueueAutoPlace, pushStatus, runs, updateRun]);
    useEffect(() => onRegisterTaskActions?.({ dismiss, retryPlace }), [dismiss, onRegisterTaskActions, retryPlace]);

    const queueRuns = sharedTaskRuns || runs;
    const dismissQueue = useCallback((platform, id) => onDismissSharedRun ? onDismissSharedRun(platform, id) : dismiss(id), [dismiss, onDismissSharedRun]);
    const retryQueue = useCallback((platform, id) => onRetrySharedPlace ? onRetrySharedPlace(platform, id) : retryPlace(id), [onRetrySharedPlace, retryPlace]);
    let endpointLabel = "未配置";
    try { endpointLabel = new URL(profile.baseUrl).host; } catch {}
    const openResultFolder = async token => {
        try {
            const folder = await uxpFs.getEntryForPersistentToken(token);
            if (!folder?.nativePath) throw Error("无法访问结果目录");
            await uxpShell.openPath(folder.nativePath);
        } catch (error) { pushStatus(error.message, 4000); }
    };
    const state = { pages, taskRuns: runs, maskFile, provider, modelId, supplierName, providerOptions, providerNames, models, modelNames, imageSelection,
        nano3, layeredPrompt, nano3Companion: nano3 && profile.protocol === OPENAI_IMAGES, imageTool, thinkingLevel, googleSearch, searchEnabled,
        background, backgroundOptions, transparentInputNeedsAlpha, concurrency: nano3 ? Math.min(4, Number(concurrency) || 1) : concurrency, timeoutSec, prompt, promptPresets: normalizedPromptPresets, personalLibrary, pinnedPresets, promptHistory, pendingUpload, multiImageMode, multiUploads, capturing, submitting, refreshing, statusText, localUploadEnabled, hoverSlotRef: hoveredSlotRef, progress: [...runs].reverse().find((run) => run.workspaceId === pages.id && run.status === "running")?.progress || 0, queueRuns, lastResult, endpointLabel, probeResult };
    const actions = { addTask, removeTask, setProvider, setModel: (value) => updateProfile("model", value), setBackground, setImageOption, setToolOption, setMaskFile, setConcurrency, setTimeoutSec, setPrompt, setMultiImageMode, savePromptPreset, deletePromptPreset, togglePinnedPreset, refresh, capture, clearCapture, removeCapture, swapCaptures, localUpload: applyLocalUpload, pickLocal: pickLocalImage, useResult: useResultAsRef, run, openResultFolder, dismiss: dismissQueue, retryPlace: retryQueue };
    return <>
        {warningDialog}
        <BananaTopBar supplier={supplierName} loading={refreshing} onRefresh={refresh} isSettingsOpen={!isHome} onToggleView={() => setPage((current) => current === "home" ? "settings" : "home")} />
        <div className="banana-home-panel" style={{ display: isHome ? "flex" : "none", flex: "0 0 auto", minHeight: 0, flexDirection: "column" }}>
            <BananaHome key={pages.id} state={state} actions={actions} libraryUse={libraryUse} connection={connection}
                textSettings={() => { setTextSettings(true); setPage("settings"); }} />
        </div>
        <div style={{ display: isHome ? "none" : "block", flex: 1, minHeight: 0 }}>
            <div className="banana-settings-wrap">
                <SettingsCard cardClass="rh-config-card banana-account-card" title="账户管理" defaultOpen>
                    <div className="zhiying-segments" role="group" aria-label="账户类型">
                        <button type="button" aria-pressed={!textSettings} onClick={() => setTextSettings(false)}>图片供应商</button>
                        <button type="button" aria-pressed={textSettings} onClick={() => setTextSettings(true)}>文本模型 · LLM</button>
                    </div>
                    {textSettings ? <TextChannelSettings key={connection.channel} connection={connection} /> :
                    <ZhiyingAccountSettings provider={provider} profile={profile} profiles={customProfiles.filter(item => item.id !== LIBTV)}
                        onSelect={setProvider} onAdd={addProvider} onChange={updateProfile} onRefresh={refresh}
                        modelResult={modelResult} modelRejected={modelRejected} />}
                </SettingsCard>
                <ComfySettings props={sharedSettings} workbenchId={RESULT_WORKBENCH_BANANA} productLabel="织影" />
            </div>
        </div>
    </>;
}

