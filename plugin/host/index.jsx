import { entrypoints } from "uxp";
import { app } from "photoshop";
import { disconnectBridge, setupBridge, wfArtAssistantPostMainWebviewUploadSessionsInvalidated } from "./bridgeHandlers.js";
import { mountPanelStartup } from "./panelStartup.js";
import manifest from "../manifest.json";

const PANEL_ID = "wfArtAssistantPanel";
const INVALIDATE_DELAY_MS = 400;
const DEFAULT_PANEL_WIDTH = 350;
const DEFAULT_PANEL_HEIGHT = 400;

const panelMenuHandlers = {
    reloadPanel: () => {
        resetPanelSizeToDefault();
        setTimeout(() => location.reload(), 30);
    },
};

let panelRoot = null;
let panelHost = null;
let panelStartup = null;

function resolvePanelNode(eventOrNode) {
    if (!eventOrNode) return null;
    if (typeof eventOrNode.appendChild === "function") return eventOrNode;
    if (eventOrNode.node && typeof eventOrNode.node.appendChild === "function") return eventOrNode.node;
    if (eventOrNode.target && typeof eventOrNode.target.appendChild === "function") return eventOrNode.target;
    return null;
}

function preparePanelRoot(root) {
    root.dataset.wfArtAssistantPanel = PANEL_ID;
    Object.assign(root.style, {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        width: "100%",
        minWidth: `${DEFAULT_PANEL_WIDTH}px`,
        height: "100vh",
        minHeight: `${DEFAULT_PANEL_HEIGHT}px`,
        margin: "0",
        padding: "0",
        overflow: "hidden",
        boxSizing: "border-box",
        background: "#1e1e1e",
    });
}

function resetNodeMinimumSize(node) {
    if (!node?.style) return;
    node.style.minWidth = `${DEFAULT_PANEL_WIDTH}px`;
    node.style.minHeight = `${DEFAULT_PANEL_HEIGHT}px`;
}

function resetPanelSizeToDefault() {
    resetNodeMinimumSize(document.documentElement);
    resetNodeMinimumSize(document.body);
    resetNodeMinimumSize(panelHost);
    resetNodeMinimumSize(panelRoot);

    try {
        if (typeof window.resizeTo === "function") window.resizeTo(DEFAULT_PANEL_WIDTH, DEFAULT_PANEL_HEIGHT);
    } catch (error) {
        console.warn("[WfArtAssistant Host] panel resizeTo default failed:", error);
    }
}

function getPanelRoot() {
    if (panelRoot) return panelRoot;
    panelRoot = document.createElement("div");
    preparePanelRoot(panelRoot);
    return panelRoot;
}

function attachPanel(eventOrNode) {
    const host = resolvePanelNode(eventOrNode);
    const root = getPanelRoot();
    if (host && host !== root) {
        if (root.parentNode && root.parentNode !== host) root.parentNode.removeChild(root);
        if (root.parentNode !== host) host.appendChild(root);
        panelHost = host;
    }
    panelStartup ??= mountPanelStartup(root, {
        connect: setupBridge,
        disconnect: disconnectBridge,
        versionLabel: `Photoshop ${app.version || "未知版本"} / WF ${manifest.version}`,
    });
    return root;
}

function detachPanel() {
    if (panelRoot?.parentNode) panelRoot.parentNode.removeChild(panelRoot);
    panelHost = null;
}

function destroyPanel() {
    panelStartup?.destroy();
    panelStartup = null;
    detachPanel();
    panelRoot = null;
}

function notifyUploadSessionsStale(reason) {
    setTimeout(() => wfArtAssistantPostMainWebviewUploadSessionsInvalidated(reason, "global"), INVALIDATE_DELAY_MS);
}

const pluginLifecycle = {
    create() {
        console.log("[WfArtAssistant Host] plugin created");
        notifyUploadSessionsStale("pluginCreate");
    },
    destroy() {
        console.log("[WfArtAssistant Host] plugin destroyed");
        destroyPanel();
    },
};

const mainPanel = {
    menuItems: [{ id: "reloadPanel", label: "Reload Plugin", enabled: true, checked: false }],
    create() {
        return getPanelRoot();
    },
    show(event) {
        return attachPanel(event);
    },
    hide() {
        detachPanel();
    },
    destroy() {
        destroyPanel();
    },
    invokeMenu(id) {
        const handler = panelMenuHandlers[id];
        if (typeof handler === "function") handler();
    },
};

entrypoints.setup({
    plugin: pluginLifecycle,
    panels: { [PANEL_ID]: mainPanel },
});
