import { readCompatLocalStorage, writeCompatLocalStorage } from "./storageKeyCompat.js";

export const AUTO_RETURN_KEY = "rh_auto_return_enabled";
export const LEGACY_AUTO_PLACE_KEY = "wfa_auto_place";
export const CONCURRENT_RETURN_GROUP_KEY = "wfa_concurrent_return_group_enabled";
export const SUCCESS_SOUND_KEY = "rh_success_sound_file";
export const FAIL_SOUND_KEY = "rh_fail_sound_file";

function readStored(key, fallback) {
    const raw = readCompatLocalStorage(key);
    if (raw == null || raw === "") return fallback;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return raw;
    }
}

function readBoolean(key, fallback = true) {
    const value = readStored(key, fallback);
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return value.trim().toLowerCase() !== "false";
    return value == null ? fallback : Boolean(value);
}

function readText(key, fallback = "") {
    const value = readStored(key, fallback);
    return typeof value === "string" && value.trim() ? value : fallback;
}

export function readAutoReturnEnabled(fallback = true) {
    if (readCompatLocalStorage(AUTO_RETURN_KEY) != null) return readBoolean(AUTO_RETURN_KEY, fallback);
    if (readCompatLocalStorage(LEGACY_AUTO_PLACE_KEY) != null) return readBoolean(LEGACY_AUTO_PLACE_KEY, fallback);
    return fallback;
}

export function writeAutoReturnEnabled(enabled) {
    const value = Boolean(enabled);
    writeCompatLocalStorage(AUTO_RETURN_KEY, JSON.stringify(value));
    writeCompatLocalStorage(LEGACY_AUTO_PLACE_KEY, String(value));
}

export function readConcurrentReturnGroupEnabled(fallback = true) {
    return readBoolean(CONCURRENT_RETURN_GROUP_KEY, fallback);
}

export function writeConcurrentReturnGroupEnabled(enabled) {
    writeCompatLocalStorage(CONCURRENT_RETURN_GROUP_KEY, JSON.stringify(!!enabled));
}

export function writeSoundMuted(enabled) {
    writeCompatLocalStorage("wfa_sound_muted", JSON.stringify(!!enabled));
}

export function readSuccessSoundFile(fallback = "") {
    return readText(SUCCESS_SOUND_KEY, fallback);
}

export function readFailSoundFile(fallback = "") {
    return readText(FAIL_SOUND_KEY, fallback);
}

/* ---------- 生成结果展示 / 置入 PS / 粘贴拖拽导入 ---------- */
export const GEN_SHOW_RESULT_KEY = "wfa_gen_show_result";
export const GEN_CLICK_ZOOM_KEY = "wfa_gen_click_zoom";
export const GEN_PLACE_PS_KEY = "wfa_gen_place_ps";
export const GEN_PASTE_DROP_KEY = "wfa_gen_paste_drop";
export const GEN_RESULT_SETTINGS_CHANGED = "wfa-gen-result-settings-changed";

const GEN_SETTING_DEFAULTS = {
    showResult: true,
    clickZoom: true,
    placePs: true,
    pasteDrop: true,
};

export function readGenResultSettings() {
    return {
        showResult: readBoolean(GEN_SHOW_RESULT_KEY, GEN_SETTING_DEFAULTS.showResult),
        clickZoom: readBoolean(GEN_CLICK_ZOOM_KEY, GEN_SETTING_DEFAULTS.clickZoom),
        placePs: readBoolean(GEN_PLACE_PS_KEY, GEN_SETTING_DEFAULTS.placePs),
        pasteDrop: readBoolean(GEN_PASTE_DROP_KEY, GEN_SETTING_DEFAULTS.pasteDrop),
    };
}

export function writeGenResultSetting(name, enabled) {
    const key = {
        showResult: GEN_SHOW_RESULT_KEY,
        clickZoom: GEN_CLICK_ZOOM_KEY,
        placePs: GEN_PLACE_PS_KEY,
        pasteDrop: GEN_PASTE_DROP_KEY,
    }[name];
    if (!key) return;
    writeCompatLocalStorage(key, JSON.stringify(!!enabled));
}

export function notifyGenResultSettingsChanged(windowRef) {
    const target = windowRef || (typeof window !== "undefined" ? window : null);
    try {
        target?.dispatchEvent?.(new CustomEvent(GEN_RESULT_SETTINGS_CHANGED));
    } catch (_) {
        // 事件派发失败不影响设置生效
    }
}
