const BOOT_TIMEOUT_MS = 20000;
const VIEW_STYLE = "position:relative;display:block;flex:1 1 auto;width:100%;height:100%;min-height:0;border:0;";

function mountPanelStartup(root, { connect, disconnect, versionLabel }) {
    const doc = root.ownerDocument || document;
    const status = doc.createElement("div");
    status.style.cssText = "flex:0 0 auto;white-space:normal;padding:12px 14px;color:#e5e5e5;background:#292929;";
    const title = doc.createElement("sp-body");
    title.setAttribute("role", "status");
    const details = doc.createElement("sp-body");
    details.style.cssText = "display:none;margin-top:8px;";
    const retry = doc.createElement("sp-button");
    retry.style.cssText = "display:none;margin-top:10px;";
    retry.textContent = "重试加载";
    status.appendChild(title);
    status.appendChild(details);
    status.appendChild(retry);
    root.appendChild(status);
    let current = null;
    let timer = null;

    function fail(code, message) {
        clearTimeout(timer);
        if (current) current.style.display = "none";
        status.style.display = "block";
        details.style.display = "block";
        retry.style.display = "block";
        title.textContent = "WF美工助手未能启动";
        details.textContent = `${message}（${code}） · ${versionLabel}`;
        console.warn("[WF Panel]", code, message, versionLabel);
    }

    function removeView() {
        clearTimeout(timer);
        if (!current) return;
        const previous = current;
        current = null;
        disconnect(previous);
        if (previous.parentNode === root) root.removeChild(previous);
    }

    function start() {
        removeView();
        status.style.display = "block";
        details.style.display = "none";
        retry.style.display = "none";
        title.textContent = "正在打开 WF美工助手…";
        let view;
        let pageLoaded = false;
        try {
            view = doc.createElement("webview");
            current = view;
            view.id = "app-webview";
            view.style.cssText = VIEW_STYLE;
            view.addEventListener("loadstop", () => {
                if (current === view) pageLoaded = true;
            });
            view.addEventListener("loaderror", event => {
                if (current !== view) return;
                const code = Number.isFinite(event.code) ? `WEBVIEW-${event.code}` : "WEBVIEW-LOAD";
                const message = event.message ? String(event.message).slice(0, 180) : "本地界面加载失败";
                fail(code, message);
            });
            connect(view, () => {
                if (current !== view) return;
                clearTimeout(timer);
                status.style.display = "none";
                view.style.display = "block";
            });
            timer = setTimeout(() => {
                if (current === view) fail(pageLoaded ? "PANEL-READY" : "WEBVIEW-TIMEOUT",
                    pageLoaded ? "界面已加载，但未完成初始化" : "WebView 未能完成本地页面加载");
            }, BOOT_TIMEOUT_MS);
            view.setAttribute("src", "plugin:/app.html");
            root.appendChild(view);
        } catch (error) {
            fail("WEBVIEW-INIT", error?.message || "无法创建 WebView");
        }
    }

    retry.addEventListener("click", start);
    start();
    return { destroy: removeView };
}

module.exports = { mountPanelStartup };
