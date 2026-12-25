import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { usePersistedState } from "../../hooks/usePersistedState.js";
import { useStatus } from "../../utils/StatusContext.jsx";
import { readCompatLocalStorage, writeCompatLocalStorage } from "../../utils/storageKeyCompat.js";
import { ComfyShell } from "../../comfy/ComfyShell.jsx";
import { RetouchShell } from "../../retouch/RetouchShell.jsx";
import { PromptLibrary } from "../../prompt-library/PromptLibrary.jsx";
import { PsTools } from "../../ps-tools/PsTools.jsx";
import { CreativeCenter } from "../../creative/CreativeCenter.jsx";
import { BananaShell } from "../../banana/BananaShell.jsx";
import { useTaskPages } from "../../banana/TaskPages.jsx";

function hexToRgb(hex) {
    const h = hex.replace("#", "");
    return [parseInt(h.substring(0, 2), 16), parseInt(h.substring(2, 4), 16), parseInt(h.substring(4, 6), 16)].join(", ");
}

import { notifyPlaceEdgeFeatherChanged } from "../../utils/placeEdgeFeatherOpts.js";
import "../../components/TopBar.css";
import "../../components/WorkPanel/WorkPanel.css";
import "../../components/Settings.css";
import "./RunninghubShell.css";
import { PluginUpdateSettingsCard } from "../../components/settings/PluginUpdateSettingsCard.jsx";
import { LocalServiceSettingsCard } from "../../components/settings/LocalServiceSettingsCard.jsx";
import { ProductModeButton, PRODUCT_MODE_ORDER } from "../../components/ProductModeButton.jsx";
import { WorkspaceHeader } from "../../components/WorkspaceHeader.jsx";
import { WF_BRAND_THEME } from "../../utils/themeConfig.js";
import { DEFAULT_FAIL_SOUND, DEFAULT_SUCCESS_SOUND, listSoundFiles, openSoundFolder } from "../../utils/playSound.js";
import {
    RH_PS_CAPTURE_UPLOAD_FORMAT,
    RH_UPLOAD_DEFAULT_LONG_EDGE,
} from "./wfaRhWorkPanelLogic.js";

const RH_DEFAULT_OPACITY = 0.25;
const RH_DEFAULT_BLUR = 0;
const RH_OLD_DEFAULT_OPACITY = 1;
const RH_OLD_DEFAULT_BLUR = 19;
const RH_APPEARANCE_DEFAULTS_MIGRATED_KEY = "rh_appearance_defaults_v2";
const RH_SOUND_DEFAULTS_MIGRATED_KEY = "rh_sound_defaults_v2";
const RH_UPLOAD_LONG_EDGE_DEFAULT_MIGRATED_KEY = "rh_image_long_edge_default_original_v1";
const RH_EDGE_FEATHER_DEFAULT_MIGRATED_KEY = "wfa_place_edge_feather_default_off_v1";
const RH_LEGACY_UPLOAD_LONG_EDGE = 2048;
const RH_LEGACY_FAIL_SOUND = "做咩啊.mp3";

function migrateRhAppearanceDefaults() {
    try {
        if (readCompatLocalStorage(RH_APPEARANCE_DEFAULTS_MIGRATED_KEY) === "1") return;
        const opacityRaw = readCompatLocalStorage("rh_opacity");
        const blurRaw = readCompatLocalStorage("rh_blur");
        if (opacityRaw == null || Number(opacityRaw) === RH_OLD_DEFAULT_OPACITY) {
            writeCompatLocalStorage("rh_opacity", JSON.stringify(RH_DEFAULT_OPACITY));
        }
        if (blurRaw == null || Number(blurRaw) === RH_OLD_DEFAULT_BLUR) {
            writeCompatLocalStorage("rh_blur", JSON.stringify(RH_DEFAULT_BLUR));
        }
        writeCompatLocalStorage(RH_APPEARANCE_DEFAULTS_MIGRATED_KEY, "1");
    } catch (_) {
        /* keep stored appearance unchanged if localStorage is unavailable */
    }
}

migrateRhAppearanceDefaults();

export function WorkspaceShell({ browserPreview = false }) {
    const { pushStatus } = useStatus();
    const [activeProduct, setActiveProduct] = usePersistedState("wfa_active_product", "comfy");
    const [showClothLink, setShowClothLink] = useState(() => browserPreview &&
        new URLSearchParams(window.location.search).get("tool") === "cloth");
    const taskPages = useTaskPages();
    const [zhiyingPrompt, setZhiyingPrompt] = taskPages.field("prompt", usePersistedState("banana_prompt", ""));
    const zhiyingImageRequestRef = useRef(null);
    const [libraryUse, setLibraryUse] = useState(0);
    const [zhiyingPresets, setZhiyingPresets] = useState([]);
    const [personalLibrary, setPersonalLibrary] = usePersistedState("wfa_prompt_library_v1", []);
    const storedProduct = showClothLink || activeProduct === "forge" ? "retouch" :
        activeProduct === "prompt-library" ? "creative" : activeProduct;
    const activeProductMode = PRODUCT_MODE_ORDER.find(({ id }) => id === storedProduct)?.id ?? "comfy";
    const changeProduct = useCallback((mode) => {
        const next = PRODUCT_MODE_ORDER.find(({ id }) => id === mode) ?? PRODUCT_MODE_ORDER[0];
        setShowClothLink(false);
        setActiveProduct(next.id);
        pushStatus(`已切换到${next.title}`, 2500);
    }, [pushStatus, setActiveProduct]);
    const useLibraryText = useCallback((text) => {
        setZhiyingPrompt(current => current.trim() ? `${current.trimEnd()}\n\n${text}` : text);
        setLibraryUse(count => count + 1);
        changeProduct("banana");
        pushStatus("已追加到织影提示词", 2500);
    }, [changeProduct, pushStatus, setZhiyingPrompt]);
    const [inputFontSize, setInputFontSize] = useState(13);
    const loadFontSize = useCallback(() => {
        const savedFontSize = readCompatLocalStorage("wfa_input_font_size");
        const fs = savedFontSize != null ? parseInt(savedFontSize, 10) : 13;
        setInputFontSize(fs >= 10 && fs <= 22 ? fs : 13);
    }, []);

    const [themeColorStart, setThemeColorStart] = usePersistedState("rh_theme_color_start", WF_BRAND_THEME.start);
    const [themeColorEnd, setThemeColorEnd] = usePersistedState("rh_theme_color_end", WF_BRAND_THEME.end);
    useEffect(() => {
        if (readCompatLocalStorage("rh_brand_palette_v1") === "1") return;
        if (String(themeColorStart).toLowerCase() === "#38d7c8" && String(themeColorEnd).toLowerCase() === "#8b7cff") {
            setThemeColorStart(WF_BRAND_THEME.start);
            setThemeColorEnd(WF_BRAND_THEME.end);
        }
        writeCompatLocalStorage("rh_brand_palette_v1", "1");
    }, [themeColorStart, themeColorEnd, setThemeColorStart, setThemeColorEnd]);
    const [opacity, setOpacity] = usePersistedState("rh_opacity", RH_DEFAULT_OPACITY);
    const [blur, setBlur] = usePersistedState("rh_blur", RH_DEFAULT_BLUR);
    const [customBgEnabled, setCustomBgEnabled] = usePersistedState("rh_custom_bg_enabled", false);
    const [customBgImage, setCustomBgImage] = usePersistedState("rh_custom_bg_image", "");
    const [customBgOpacity, setCustomBgOpacity] = usePersistedState("rh_custom_bg_opacity", 0.3);
    const [customBgBlur, setCustomBgBlur] = usePersistedState("rh_custom_bg_blur", 5);
    const [textColor, setTextColor] = usePersistedState("rh_text_color", "#ffffff");
    const [themeMode, setThemeMode] = usePersistedState("rh_theme_mode", "dark");
    const [rhAutoReturnEnabled, setRhAutoReturnEnabled] = usePersistedState("rh_auto_return_enabled", true);
    const [concurrentReturnGroupEnabled, setConcurrentReturnGroupEnabled] = usePersistedState("wfa_concurrent_return_group_enabled", true);
    const [uploadLongEdgeMax, setUploadLongEdgeMax] = usePersistedState("rh_image_long_edge_max", RH_UPLOAD_DEFAULT_LONG_EDGE);
    const [uploadImageFormat, setUploadImageFormat] = usePersistedState("rh_upload_image_format", RH_PS_CAPTURE_UPLOAD_FORMAT);
    const [soundFileOptions, setSoundFileOptions] = useState([DEFAULT_SUCCESS_SOUND, DEFAULT_FAIL_SOUND]);
    const [successSoundFile, setSuccessSoundFile] = usePersistedState("rh_success_sound_file", DEFAULT_SUCCESS_SOUND);
    const [failSoundFile, setFailSoundFile] = usePersistedState("rh_fail_sound_file", DEFAULT_FAIL_SOUND);
    const [soundMuted, setSoundMuted] = usePersistedState("wfa_sound_muted", false);
    const [comfyTaskRuns, setComfyTaskRuns] = useState([]);
    const [bananaTaskRuns, setBananaTaskRuns] = useState([]);
    const taskActionRefs = useRef({});
    const sharedTaskRuns = useMemo(() => {
        const tagRuns = (runs, platform) => (Array.isArray(runs) ? runs : []).map((run) => ({ ...run, platform }));
        return [...tagRuns(comfyTaskRuns, "comfy"), ...tagRuns(bananaTaskRuns, "banana")].sort((a, b) => (Number(a.startTime || 0) - Number(b.startTime || 0)));
    }, [comfyTaskRuns, bananaTaskRuns]);
    const registerTaskActions = useCallback((platform, handlers) => {
        taskActionRefs.current[platform] = handlers || {};
        return () => {
            if (taskActionRefs.current[platform] === handlers) delete taskActionRefs.current[platform];
        };
    }, []);
    const registerComfyTaskActions = useCallback((handlers) => registerTaskActions("comfy", handlers), [registerTaskActions]);
    const registerBananaTaskActions = useCallback((handlers) => registerTaskActions("banana", handlers), [registerTaskActions]);
    const handleDismissSharedRun = useCallback((platform, runId) => {
        taskActionRefs.current[platform]?.dismiss?.(runId);
    }, []);
    const handleRetrySharedPlace = useCallback((platform, runId) => {
        taskActionRefs.current[platform]?.retryPlace?.(runId);
    }, []);

    useEffect(() => {
        if (readCompatLocalStorage(RH_SOUND_DEFAULTS_MIGRATED_KEY) === "1") return;
        setFailSoundFile((current) => current === RH_LEGACY_FAIL_SOUND ? DEFAULT_FAIL_SOUND : current);
        writeCompatLocalStorage(RH_SOUND_DEFAULTS_MIGRATED_KEY, "1");
    }, [setFailSoundFile]);

    useEffect(() => {
        if (readCompatLocalStorage(RH_UPLOAD_LONG_EDGE_DEFAULT_MIGRATED_KEY) === "1") return;
        const raw = readCompatLocalStorage("rh_image_long_edge_max");
        let stored = raw;
        try {
            stored = raw == null ? raw : JSON.parse(raw);
        } catch (_) {
            stored = raw;
        }
        if (raw == null || stored === RH_LEGACY_UPLOAD_LONG_EDGE || stored === String(RH_LEGACY_UPLOAD_LONG_EDGE)) {
            setUploadLongEdgeMax(RH_UPLOAD_DEFAULT_LONG_EDGE);
        }
        writeCompatLocalStorage(RH_UPLOAD_LONG_EDGE_DEFAULT_MIGRATED_KEY, "1");
    }, [setUploadLongEdgeMax]);

    useEffect(() => {
        if (readCompatLocalStorage(RH_EDGE_FEATHER_DEFAULT_MIGRATED_KEY) === "1") return;
        const stored = readCompatLocalStorage("wfa_place_edge_feather_enabled");
        if (stored == null || stored === "" || stored === "true") {
            writeCompatLocalStorage("wfa_place_edge_feather_enabled", "false");
            notifyPlaceEdgeFeatherChanged({ enabled: false });
        }
        writeCompatLocalStorage(RH_EDGE_FEATHER_DEFAULT_MIGRATED_KEY, "1");
    }, []);

    const refreshSoundFileOptions = useCallback(async () => {
        const files = await listSoundFiles();
        setSoundFileOptions(files);
        setSuccessSoundFile((current) => files.includes(current) ? current : (files.includes(DEFAULT_SUCCESS_SOUND) ? DEFAULT_SUCCESS_SOUND : files[0] || DEFAULT_SUCCESS_SOUND));
        setFailSoundFile((current) => files.includes(current) ? current : (files.includes(DEFAULT_FAIL_SOUND) ? DEFAULT_FAIL_SOUND : files[0] || DEFAULT_FAIL_SOUND));
    }, []);

    const handleOpenSoundFolder = useCallback(async () => {
        try {
            const res = await openSoundFolder();
            const path = String(res?.nativePath || "").trim();
            pushStatus(path ? `已打开语音文件夹：${path}` : "已打开语音文件夹", 4000);
            await refreshSoundFileOptions();
        } catch (error) {
            pushStatus(`打开语音文件夹失败：${error?.message || error}`, 5000);
        }
    }, [pushStatus, refreshSoundFileOptions]);

    useEffect(() => {
        refreshSoundFileOptions();
        const timer = window.setInterval(refreshSoundFileOptions, 5000);
        return () => window.clearInterval(timer);
    }, [refreshSoundFileOptions]);

    useEffect(() => {
        if (customBgEnabled && customBgImage && Number(customBgOpacity) <= 0) {
            setCustomBgOpacity(0.3);
            return;
        }

        const root = document.documentElement;
        root.style.setProperty('--rh-theme-start', themeColorStart);
        root.style.setProperty('--rh-theme-end', themeColorEnd);
        root.style.setProperty('--rh-theme-start-rgb', hexToRgb(themeColorStart));
        root.style.setProperty('--rh-theme-end-rgb', hexToRgb(themeColorEnd));
        root.style.setProperty('--rh-opacity', opacity);
        root.style.setProperty('--rh-blur', `${blur}px`);
        root.style.setProperty('--rh-text-color', textColor);
    }, [themeColorStart, themeColorEnd, opacity, blur, textColor, customBgEnabled, customBgImage, customBgOpacity, setCustomBgOpacity]);

    const showCustomBackground = customBgEnabled && !!customBgImage;

    useEffect(loadFontSize, [loadFontSize]);
    const themeModeClass = themeMode === "dark" ? "rh-theme-dark" : "rh-theme-light";

    return (
        <div
            className={`rh-shell-container ${textColor && String(textColor).toLowerCase() !== "#ffffff" ? "rh-custom-text-color" : ""} ${themeModeClass}`}
            style={{
                display: "flex",
                flexDirection: "column",
                height: "100%",
                overflowY: "auto",
                overflowX: "hidden",
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                "--topbar-height": "46px",
                "--wfa-input-font-size": `${inputFontSize}px`,
            }}
        >
            {showCustomBackground && (
                <div className="rh-custom-bg-layer" aria-hidden="true">
                    <img
                        src={customBgImage}
                        alt=""
                        className="rh-custom-bg-image"
                        style={{
                            opacity: customBgOpacity,
                            filter: `blur(${customBgBlur}px)`,
                        }}
                    />
                </div>
            )}
            <ProductModeButton activeProduct={activeProductMode} onChange={changeProduct} />
            <div className="wfa-workspace" hidden={activeProductMode !== "settings"}>
                <WorkspaceHeader title="设置" />
                <div className="rh-settings-wrap settings-container">
                    <PluginUpdateSettingsCard active={activeProductMode === "settings"} />
                    <LocalServiceSettingsCard active={activeProductMode === "settings"} />
                </div>
            </div>
            <div className="wfa-workspace" style={{ display: activeProductMode === "comfy" ? "flex" : "none", flex: 1, minHeight: 0, flexDirection: "column" }}>
                <ComfyShell
                    activeProduct={activeProductMode}
                    onChangeProduct={changeProduct}
                    sharedSettings={{
                        pushStatus,
                        rhAutoReturnEnabled,
                        setRhAutoReturnEnabled,
                        concurrentReturnGroupEnabled,
                        setConcurrentReturnGroupEnabled,
                        uploadLongEdgeMax,
                        setUploadLongEdgeMax,
                        uploadImageFormat,
                        setUploadImageFormat,
                        themeColorStart,
                        setThemeColorStart,
                        themeColorEnd,
                        setThemeColorEnd,
                        opacity,
                        setOpacity,
                        blur,
                        setBlur,
                        customBgEnabled,
                        setCustomBgEnabled,
                        customBgImage,
                        setCustomBgImage,
                        customBgOpacity,
                        setCustomBgOpacity,
                        customBgBlur,
                        setCustomBgBlur,
                        themeMode,
                        setThemeMode,
                        textColor,
                        setTextColor,
                        soundFileOptions,
                        successSoundFile,
                        setSuccessSoundFile,
                        failSoundFile,
                        setFailSoundFile,
                        soundMuted,
                        setSoundMuted,
                        onOpenSoundFolder: handleOpenSoundFolder,
                        onRefreshSoundFiles: refreshSoundFileOptions,
                    }}
                    onRunsChange={setComfyTaskRuns}
                    sharedTaskRuns={sharedTaskRuns}
                    onDismissSharedRun={handleDismissSharedRun}
                    onRetrySharedPlace={handleRetrySharedPlace}
                    onRegisterTaskActions={registerComfyTaskActions}
                />
            </div>
            <div className="wfa-workspace" hidden={activeProductMode !== "ps-tools"}>
                <PsTools active={activeProductMode === "ps-tools"} />
            </div>
            <div className="wfa-workspace" hidden={activeProductMode !== "creative"}>
                <CreativeCenter onSend={useLibraryText} imageRequestRef={zhiyingImageRequestRef}
                    initialPage={activeProduct === "prompt-library" ? "prompt-library" : "storyboard"}>
                    <PromptLibrary onUse={useLibraryText} existingPresets={zhiyingPresets}
                        stored={personalLibrary} setStored={setPersonalLibrary} />
                </CreativeCenter>
            </div>
            <div className="wfa-workspace" hidden={activeProductMode !== "retouch"}>
                <RetouchShell initialTool={showClothLink ? "cloth" : "recolor"} />
            </div>
            <div className="wfa-workspace banana-product-panel" style={{ display: activeProductMode === "banana" ? "flex" : "none", flex: "0 0 auto", minHeight: 0, flexDirection: "column" }}>
                <BananaShell
                    imageRequestRef={zhiyingImageRequestRef}
                    activeProduct={activeProductMode}
                    pages={taskPages} prompt={zhiyingPrompt}
                    setPrompt={setZhiyingPrompt}
                    libraryUse={libraryUse}
                    onPromptPresetsChange={setZhiyingPresets}
                    personalLibrary={personalLibrary}
                    onChangeProduct={changeProduct}
                    sharedSettings={{
                        pushStatus,
                        rhAutoReturnEnabled,
                        setRhAutoReturnEnabled,
                        concurrentReturnGroupEnabled,
                        setConcurrentReturnGroupEnabled,
                        uploadLongEdgeMax,
                        setUploadLongEdgeMax,
                        uploadImageFormat,
                        setUploadImageFormat,
                        themeColorStart,
                        setThemeColorStart,
                        themeColorEnd,
                        setThemeColorEnd,
                        opacity,
                        setOpacity,
                        blur,
                        setBlur,
                        customBgEnabled,
                        setCustomBgEnabled,
                        customBgImage,
                        setCustomBgImage,
                        customBgOpacity,
                        setCustomBgOpacity,
                        customBgBlur,
                        setCustomBgBlur,
                        themeMode,
                        setThemeMode,
                        textColor,
                        setTextColor,
                        soundFileOptions,
                        successSoundFile,
                        setSuccessSoundFile,
                        failSoundFile,
                        setFailSoundFile,
                        soundMuted,
                        setSoundMuted,
                        onOpenSoundFolder: handleOpenSoundFolder,
                        onRefreshSoundFiles: refreshSoundFileOptions,
                    }}
                    onRunsChange={setBananaTaskRuns}
                    sharedTaskRuns={sharedTaskRuns}
                    onDismissSharedRun={handleDismissSharedRun}
                    onRetrySharedPlace={handleRetrySharedPlace}
                    onRegisterTaskActions={registerBananaTaskActions}
                />
            </div>
        </div>
    );
}
