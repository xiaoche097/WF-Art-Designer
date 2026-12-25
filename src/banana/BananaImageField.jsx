import React, { useEffect, useRef } from "react";
import { invoke, isInWebView } from "../bridge/uxpBridge.js";
import { RhImagePreviewField } from "../runninghub/ui/RhImagePreviewField.jsx";
import { pickLocalImageFile } from "./localImageUpload.js";

function focusPanel(active) {
    if (isInWebView()) {
        invoke("panel.imagePasteFocus", active).catch(error => console.warn("切换图框粘贴焦点失败", error));
    }
}

// 只让预览区域接收原生粘贴，标题、选择文件按钮和提示词框保留各自的键盘行为。
export function BananaImageField({ slot, pasteEnabled, onPasteImage, ...props }) {
    const receiver = useRef(null);
    const hovered = useRef(false);
    const fallback = useRef(null);
    const enabled = pasteEnabled && !props.busy;
    const leave = () => {
        if (!hovered.current) return;
        hovered.current = false;
        if (receiver.current && document.activeElement === receiver.current) {
            receiver.current.blur();
            focusPanel(false);
        }
    };
    useEffect(() => () => {
        clearTimeout(fallback.current);
        leave();
    }, [enabled, slot]);

    const previewProps = enabled ? {
        onMouseEnter(event) {
            if (event.buttons) return;
            hovered.current = true;
            focusPanel(true);
            receiver.current?.focus({ preventScroll: true });
        },
        onMouseLeave: leave,
        onKeyDownCapture(event) {
            const pasteKey = event.code === "KeyV" || event.key?.toLowerCase() === "v";
            if (!hovered.current || !(event.ctrlKey || event.metaKey) || event.altKey || !pasteKey) return;
            event.stopPropagation();
            // 保留浏览器默认粘贴。仅在宿主没有派发 paste 时才尝试直接读取。
            clearTimeout(fallback.current);
            fallback.current = setTimeout(() => onPasteImage(slot), 250);
        },
        onPasteCapture(event) {
            if (!hovered.current) return;
            event.stopPropagation();
            event.preventDefault();
            clearTimeout(fallback.current);
            const data = event.clipboardData;
            const file = pickLocalImageFile(data?.files) ||
                Array.from(data?.items || []).find(item => item.type.startsWith("image/"))?.getAsFile();
            onPasteImage(slot, file);
        },
    } : undefined;
    return (
        <RhImagePreviewField {...props} previewProps={previewProps}>
            {enabled && <textarea ref={receiver} className="banana-paste-receiver" tabIndex={-1}
                aria-label={`粘贴图片到${props.label}`} value="" onChange={() => {}} />}
        </RhImagePreviewField>
    );
}
