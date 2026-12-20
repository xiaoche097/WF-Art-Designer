import React from "react";
import { hasToneEffect, isLower } from "../../plugin/host/retouch/clothTone.js";

export const DEFAULT_CLOTH_SETTINGS = { upper: 100, lower: 100, fine: 100, coarse: 100, deep: 80, reconstruct: true };

export function getClothParts(mask, regions) {
    const parts = { upper: false, lower: false, dress: false };
    if (!mask) return parts;
    for (let index = 0; index < mask.length; index++) {
        if (!mask[index]) continue;
        if (isLower(regions?.[index])) parts.lower = true;
        else if (regions?.[index] === 3) parts.dress = true;
        else parts.upper = true;
    }
    return parts;
}

export function hasClothEffect(settings, parts) {
    return ((parts.upper || parts.dress) && hasToneEffect(settings, false)) ||
        (parts.lower && hasToneEffect(settings, true));
}

export function ClothSliders({ settings, onChange, disabled, parts }) {
    const { lowerFine, lowerCoarse, ...shared } = settings;
    const separate = lowerFine !== undefined;
    const topLabel = parts.dress && !parts.upper ? "连衣裙" : parts.dress ? "上装与连衣裙" : "上装";
    const top = parts.upper || parts.dress;
    const groups = [];
    if (!separate || top || !parts.lower) groups.push([separate ? topLabel : "淡化褶皱", "upper", "fine", "coarse"]);
    if (separate && parts.lower) groups.push(["下装", "lower", "lowerFine", "lowerCoarse"]);

    return <>
        <label className="wfa-cloth-link">
            <input type="checkbox" checked={Boolean(settings.reconstruct)} disabled={disabled}
                onChange={event => onChange({ ...settings, reconstruct: event.currentTarget.checked })} />
            强去褶
        </label>
        {settings.reconstruct && <label className="wfa-cloth-strength">
            <span>深褶修复 <output>{settings.deep ?? 0}%</output></span>
            <input aria-label="深褶修复" type="range" min="0" max="100" value={settings.deep ?? 0}
                disabled={disabled || !((top && settings.coarse) || (parts.lower && (settings.lowerCoarse ?? settings.coarse)))}
                onChange={event => onChange({ ...settings, deep: Number(event.currentTarget.value) })} />
            <small>配合粗褶提亮深折痕，百褶或抽褶款建议调低。</small>
        </label>}
        {top && parts.lower && <label className="wfa-cloth-link">
            <input type="checkbox" checked={!separate} disabled={disabled} onChange={event => {
                if (event.currentTarget.checked) {
                    const amount = Math.max(shared.upper, shared.lower);
                    onChange({ ...shared, upper: amount, lower: amount });
                } else {
                    onChange({ ...shared, lowerFine: shared.fine, lowerCoarse: shared.coarse });
                }
            }} />
            上下装联动
        </label>}
        {groups.map(([label, strength, fine, coarse]) => <fieldset key={label} className="wfa-cloth-sliders" disabled={disabled}>
            <legend>{label}</legend>
            {[[strength, "强度"], [fine, "细褶"], [coarse, "粗褶"]].map(([key, name]) => <label key={key} className="wfa-cloth-strength">
                <span>{name} <output>{settings[key]}%</output></span>
                <input aria-label={`${label} ${name}`} type="range" min="0" max="100" step="1" value={settings[key]}
                    onChange={event => {
                        const value = Number(event.currentTarget.value);
                        onChange(!separate && key === strength ? { ...settings, upper: value, lower: value }
                            : { ...settings, [key]: value });
                    }} />
            </label>)}
        </fieldset>)}
    </>;
}
