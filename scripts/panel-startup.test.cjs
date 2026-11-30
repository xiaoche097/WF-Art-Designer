const test = require("node:test");
const assert = require("node:assert/strict");
const { mountPanelStartup } = require("../plugin/host/panelStartup.js");

function fakeDocument() {
    const doc = {
        createElement(tag) {
            const listeners = new Map();
            return {
                tag, ownerDocument: doc, style: {}, children: [], parentNode: null,
                appendChild(child) { this.children.push(child); child.parentNode = this; },
                removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; },
                setAttribute(key, value) { this[key] = value; },
                addEventListener(event, handler) { listeners.set(event, handler); },
                emit(event, payload = {}) { listeners.get(event)?.(payload); },
            };
        },
    };
    return doc;
}

test("native panel distinguishes navigation errors and a missing ready signal", t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const root = fakeDocument().createElement("div");
    const disconnected = [];
    const readyCallbacks = [];
    const startup = mountPanelStartup(root, {
        connect: (_, ready) => readyCallbacks.push(ready),
        disconnect: view => disconnected.push(view),
        versionLabel: "Photoshop 27 / WF 2.4.28",
    });
    const [status, first] = root.children;
    const [, details, retry] = status.children;
    assert.equal(first.src, "plugin:/app.html");
    assert.equal(status.style.display, "block");
    first.emit("loaderror", { code: 17, message: "打不开本地资源" });
    assert.match(details.textContent, /WEBVIEW-17/);
    assert.equal(first.style.display, "none");
    assert.equal(retry.style.display, "block");

    retry.emit("click");
    const second = root.children[1];
    assert.deepEqual(disconnected, [first]);
    readyCallbacks[0]();
    assert.equal(status.style.display, "block");
    second.emit("loadstop");
    t.mock.timers.tick(20000);
    assert.match(details.textContent, /PANEL-READY/);
    assert.equal(second.style.display, "none");

    retry.emit("click");
    const third = root.children[1];
    readyCallbacks[2]();
    t.mock.timers.tick(20000);
    assert.equal(status.style.display, "none");
    assert.equal(third.style.display, "block");
    startup.destroy();
    assert.deepEqual(disconnected, [first, second, third]);
});
