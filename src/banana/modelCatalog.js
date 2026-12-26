// 目录与供应商配置一同保存，不复制凭据，也不把请求状态写入配置。
export function sameModelSource(left, right) {
    return ["baseUrl", "protocol", "apiKey"].every(field => left?.[field] === right?.[field]);
}

export function editModelSource(profile, field, value) {
    const next = { ...profile, [field]: value };
    if (!sameModelSource(profile, next)) delete next.modelCatalog;
    return next;
}

export function saveModelCatalog(current, requested, result) {
    if (!sameModelSource(current, requested) || !result?.models?.length) return current;
    const { models, byModel, modelNames, excludedModels } = result;
    return { ...current, modelCatalog: { models, byModel, modelNames, excludedModels } };
}
