import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePersistedState } from "../../hooks/usePersistedState.js";
import { useRhApiKey } from "../hooks/useRhApiKey.js";
import { RhWorkPanel } from "./RhWorkPanel.jsx";
import { SettingsCard } from "../../components/settings/SettingsCard.jsx";
import { safeOpenExternal } from "../../utils/safeOpenExternal.js";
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

const KEY_MODES = [
    { id: "consumer", label: "个人", detail: "扣积分 · 不能并发", keyUrl: "https://www.runninghub.cn/enterprise-api/consumerApi", placeholder: "粘贴个人（消费级-会员）API Key" },
    { id: "enterprise", label: "企业", detail: "扣余额 · 可并发", keyUrl: "https://www.runninghub.cn/enterprise-api/sharedApi", placeholder: "粘贴企业（企业级-共享）API Key" },
];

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
    const modeId = apiKeyMode === "consumer" ? "consumer" : "enterprise";
    const activeMode = useMemo(() => KEY_MODES.find((item) => item.id === modeId) || KEY_MODES[0], [modeId]);
    const savedKeyForMode = String((apiKeys || {})[modeId] || "").trim();
    const [keyDraft, setKeyDraft] = useState(savedKeyForMode);
    const [showKey, setShowKey] = useState(false);

    useEffect(() => {
        setKeyDraft(String((apiKeys || {})[modeId] || "").trim());
    }, [apiKeys, modeId]);

    const saveKey = useCallback(() => {
        const next = keyDraft.trim();
        setApiKeyForMode(modeId, next);
        setApiKeyMode(modeId);
        accountCacheUntilRef.current = 0;
        if (typeof pushStatus === "function") {
            pushStatus(next ? `已保存${activeMode.label} API Key，正在读取账户状态…` : "已清空该类型的 API Key", 3000);
        }
    }, [keyDraft, modeId, setApiKeyForMode, setApiKeyMode, activeMode, pushStatus]);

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
    const balancePoint = accountStatus?.remainPoint || "-";
    const statusLoading = Boolean(accountStatus?.loading);
    const statusError = accountStatus?.error || "";
    /* 个人（消费级-会员）按积分扣费，企业级-共享按钱包余额扣费，这里按当前类型显示对应口径；
       平台不同版本把「积分」放在 remainPoint 或 remainCoins 里，两个都兼容 */
    const consumerPoint = balancePoint !== "-" ? balancePoint : balanceCoins;
    const secondBalance = modeId === "consumer"
        ? { label: "积分", value: consumerPoint }
        : { label: "RH 币", value: balanceCoins };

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
                        <span>{secondBalance.label}</span>
                        <strong>{statusLoading && secondBalance.value === "-" ? "加载中…" : secondBalance.value}</strong>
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
                <div className="comfy-rh-key">
                    <div className="comfy-rh-key-modes" role="tablist" aria-label="账户类型">
                        {KEY_MODES.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                role="tab"
                                aria-selected={modeId === item.id}
                                className={`comfy-rh-mode${modeId === item.id ? " is-active" : ""}`}
                                onClick={() => setApiKeyMode(item.id)}
                            >
                                <span className="comfy-rh-mode-title">
                                    {item.label}
                                    {modeId === item.id && <em className="comfy-rh-mode-tag">使用中</em>}
                                </span>
                                <small>{item.detail}</small>
                            </button>
                        ))}
                    </div>
                    <div className="comfy-rh-key-row">
                        <input
                            type={showKey ? "text" : "password"}
                            className="comfy-rh-key-input"
                            aria-label={`${activeMode.label} API Key`}
                            value={keyDraft}
                            placeholder={activeMode.placeholder}
                            onChange={(event) => setKeyDraft(event.target.value)}
                        />
                        <button type="button" className="comfy-rh-key-btn" onClick={() => setShowKey((v) => !v)}>
                            {showKey ? "隐藏" : "显示"}
                        </button>
                        <button type="button" className="comfy-rh-key-btn is-primary" onClick={saveKey}>
                            保存
                        </button>
                    </div>
                    <div className="comfy-rh-key-foot">
                        <span className={savedKeyForMode ? "is-ok" : "is-empty"}>
                            {savedKeyForMode ? "该类型已保存 Key" : "该类型还未保存 Key"}
                        </span>
                        <button
                            type="button"
                            className="comfy-rh-link"
                            onClick={() => safeOpenExternal(activeMode.keyUrl, { pushStatus })}
                        >
                            去 RunningHub 取 Key
                        </button>
                    </div>
                </div>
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
