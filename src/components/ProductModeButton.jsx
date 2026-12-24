import React from "react";
import "./ProductModeButton.css";

export const PRODUCT_MODE_ORDER = Object.freeze([
    { id: "comfy", label: "ComfyUI", title: "ComfyUI" },
    { id: "banana", label: "织影", title: "织影" },
    { id: "ps-tools", label: "PS 工具", title: "PS 工具" },
    { id: "creative", label: "创意中心", title: "创意中心" },
    { id: "retouch", label: "提效工具", title: "提效工具" },
    { id: "settings", label: "设置", title: "设置" },
]);

export function nextProductMode(activeProduct) {
    const index = PRODUCT_MODE_ORDER.findIndex((item) => item.id === activeProduct);
    return PRODUCT_MODE_ORDER[(index + 1) % PRODUCT_MODE_ORDER.length].id;
}

export function ProductModeButton({ activeProduct, onChange }) {
    return (
        <nav className="wfa-product-mode-panel" aria-label="工作区">
            {PRODUCT_MODE_ORDER.map(item => (
                <button
                    key={item.id}
                    type="button"
                    className={"wfa-product-mode-item" + (item.id === activeProduct ? " is-current" : "")}
                    onClick={() => item.id !== activeProduct && onChange?.(item.id)}
                    aria-current={item.id === activeProduct ? "page" : undefined}
                    title={item.title}
                >
                    {item.label}
                </button>
            ))}
        </nav>
    );
}
