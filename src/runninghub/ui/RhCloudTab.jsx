import React, { useCallback, useEffect, useRef, useState } from "react";
import { usePersistedState } from "../../hooks/usePersistedState.js";
import { useRhApiKey } from "../hooks/useRhApiKey.js";
import { RhApiKeySettingsBlock } from "./RhApiKeySettingsBlock.jsx";
import { RhWorkPanel } from "./RhWorkPanel.jsx";
import { SettingsCard } from "../../components/settings/SettingsCard.jsx";
import { rhFetchAccountStatus } from "../taskApi.js";
import { RH_DEFAULT_BASE_URL } from "../constants.js";
import { formatRhError } from "../rhErrorCodes.js";
import {
    RH_SAVED_APPS_KEY,
    mergeMissingRhBuiltinApps,
    refreshRhSavedAppNamesFromApi,
    savedAppsNeedsNameSyncFromApi,
    syncRhBuiltinMigrationsToLocalStorage,
} from "../rhAppStorage.js";

syncRhBuiltinMigrationsToLocalStorage();

const ACCOUNT_CACHE_MS = 60 * 1000;

function rhTabErrorMessage(error) {
    return formatRhError({
        status: error?.status,
        code: error?.code,
        message: error?.message || String(error),
        rawBody: error?.rawBody,
    });
}

/**
 * ComfyUI 工作区里的 RunningHub 云端子页：账户状态 + API Key + 云端应用工作台。
 * 2.4.67 导航扁平化时这块界面被摘掉，2.6.4 按原样接回，挂在 ComfyUI 标签下。
 */
export function RhCloudTab({
    active = true,
    sharedSettings = {},
    onRunsChange,
    sharedTaskRuns,
    onDismissSharedRun,
    onRetrySharedPlace,
    onRegisterTaskActions,
}) {
    const { pushStatus } = sharedSettings;
    const { apiKey, apiKeys, apiKeyMode, setApiKeyForMode, setApiKeyMode } = useRhApiKey();
    const [savedApps, setSavedApps] = usePersistedState(RH_SAVED_APPS_KEY, []);
    const [accountStatus, setAccountStatus] = useState(null);
    const accountCacheUntilRef = useRef(0);
    const accountCacheKeyRef = useRef("");
    const bootstrappedRef = useRef(false);

    const apiKeyTrim = (apiKey || "").trim();

    const fetchAccountStatus = useCallback((force) => {
        const key = (apiKey || "").trim();
        const now = Date.now();
        if (!force && accountCacheKeyRef.current === key && now < accountCacheUntilRef.current) return;
        if (!key) {
            accountCacheKeyRef.current = "";
            setAccountStatus(null);
            return;
        }
        accountCacheKeyRef.current = key;
        setAccountStatus((prev) => ({ ...(prev || {}), loading: true, error: "" }));
        rhFetchAccountStatus(RH_DEFAULT_BASE_URL, key).then((status) => {
            setAccountStatus({ ...status, loading: false });
            accountCacheUntilRef.current = Date.now() + ACCOUNT_CACHE_MS;
        }).catch((error) => {
            setAccountStatus((prev) => ({ ...(prev || {}), error: rhTabErrorMessage(error), loading: false }));
        });
    }, [apiKey]);

    useEffect(() => {
        if (!active) return;
        fetchAccountStatus(false);
    }, [active, fetchAccountStatus]);

    /* 内置应用补齐（原来在 RunningHub 壳里做，接回后放到子页首次激活时） */
    useEffect(() => {
        if (!active || bootstrappedRef.current) return;
        bootstrappedRef.current = true;
        const valid = Array.isArray(savedApps) ? savedApps : [];
        const next = mergeMissingRhBuiltinApps(valid);
        if (JSON.stringify(next) !== JSON.stringify(valid)) setSavedApps(next);
        if (!apiKeyTrim) return;
        const needsSync = savedAppsNeedsNameSyncFromApi(next) || next.some((app) => !app?.coverUrl && !app?.iconUrl);
        if (!needsSync) return;
        refreshRhSavedAppNamesFromApi(apiKeyTrim, next, setSavedApps).catch((error) => {
            if (typeof pushStatus === "function") pushStatus(`获取 RunningHub 应用封面失败：${rhTabErrorMessage(error)}`, 6000);
        });
        // 只在首次激活时补齐，避免每次切页重刷封面
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active]);

    const balanceMoney = accountStatus?.remainMoney || "-";
    const balanceCoins = accountStatus?.remainCoins || "-";
    const statusLoading = Boolean(accountStatus?.loading);
    const statusError = accountStatus?.error || "";

    return (
        <div className="comfy-rh-cloud">
            <SettingsCard
                icon={<span className="comfy-rh-badge">RH</span>}
                title="RunningHub 账户"
                defaultOpen={!apiKeyTrim || Boolean(statusError)}
            >
                <div className="comfy-rh-balance">
                    <div className="comfy-rh-balance-item">
                        <span>余额</span>
                        <strong>{statusLoading && balanceMoney === "-" ? "加载中…" : balanceMoney}</strong>
                    </div>
                    <div className="comfy-rh-balance-item">
                        <span>RH 币</span>
                        <strong>{statusLoading && balanceCoins === "-" ? "加载中…" : balanceCoins}</strong>
                    </div>
                    <button
                        type="button"
                        className="comfy-rh-refresh"
                        disabled={!apiKeyTrim || statusLoading}
                        onClick={() => fetchAccountStatus(true)}
                    >
                        刷新状态
                    </button>
                </div>
                {!apiKeyTrim && <p className="comfy-rh-hint">填入 RunningHub API Key 后即可读取余额、加载云端应用并运行。</p>}
                {statusError && <p className="comfy-rh-hint is-error">{statusError}</p>}
                <RhApiKeySettingsBlock
                    apiKeys={apiKeys}
                    apiKeyMode={apiKeyMode}
                    setApiKeyForMode={setApiKeyForMode}
                    setApiKeyMode={setApiKeyMode}
                    pushStatus={pushStatus}
                />
            </SettingsCard>
            <div className="comfy-rh-work">
                <RhWorkPanel
                    browserPreview={false}
                    pushStatus={pushStatus}
                    savedApps={savedApps}
                    setSavedApps={setSavedApps}
                    currentKey={apiKey}
                    apiKeyMode={apiKeyMode}
                    isActiveProduct={active}
                    autoReturnEnabled={sharedSettings.rhAutoReturnEnabled !== false}
                    uploadLongEdgeMax={sharedSettings.uploadLongEdgeMax}
                    uploadImageFormat={sharedSettings.uploadImageFormat}
                    successSoundFile={sharedSettings.successSoundFile}
                    failSoundFile={sharedSettings.failSoundFile}
                    onRefreshAccount={() => fetchAccountStatus(true)}
                    onRunsChange={onRunsChange}
                    sharedTaskRuns={sharedTaskRuns}
                    onDismissSharedRun={onDismissSharedRun}
                    onRetrySharedPlace={onRetrySharedPlace}
                    onRegisterTaskActions={onRegisterTaskActions}
                />
            </div>
        </div>
    );
}
