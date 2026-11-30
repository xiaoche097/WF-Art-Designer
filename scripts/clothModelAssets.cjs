const fs = require("node:fs/promises");
const { createHash, randomUUID } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");

const models = [
    {
        name: "schp-atr-18-int8-static.onnx",
        sha256: "4420d8db8c1f266967c89485786b01209f6d405f320fc0f87e8ced49392cefb5",
        url: "https://huggingface.co/pirocheto/schp-atr-18/resolve/1ddc548f48cc1435a505e565ff5f56dcfe6017e3/onnx/schp-atr-18-int8-static.onnx",
    },
    {
        name: "selfie-multiclass-256.onnx",
        sha256: "35ec1ecd9ee7f85073c99c00020b7f6751b69506eeacf683bc8665f6117f85b0",
        url: "https://huggingface.co/senty-au/selfie_multiclass_256x256-ONNX/resolve/6db8421a7150ac20558f2c24675078eb3a1a04d0/onnx/model.onnx",
    },
];

async function getModel({ name, sha256, url }) {
    const isValid = bytes => Boolean(bytes && createHash("sha256").update(bytes).digest("hex") === sha256);
    const cache = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "WF-Art-Designer", "cloth-models");
    const file = path.join(cache, name);
    const cached = await fs.readFile(file).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
    });
    if (isValid(cached)) return cached;
    const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
    if (!response.ok) throw new Error(`Could not download ${name} (HTTP ${response.status})`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!isValid(bytes)) throw new Error(`SHA-256 mismatch for ${name}`);
    await fs.mkdir(cache, { recursive: true });
    const temporary = file + "." + randomUUID();
    try {
        await fs.writeFile(temporary, bytes);
        await fs.rename(temporary, file);
    } finally {
        await fs.rm(temporary, { force: true });
    }
    return bytes;
}

class ClothModelAssets {
    apply(compiler) {
        const name = "ClothModelAssets";
        compiler.hooks.thisCompilation.tap(name, compilation => {
            compilation.hooks.processAssets.tapPromise({
                name, stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONS,
            }, async () => {
                const runtimeFolder = path.dirname(require.resolve("onnxruntime-web/wasm"));
                const { RawSource } = compiler.webpack.sources;
                const files = ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];
                const [modelBytes, runtime] = await Promise.all([
                    Promise.all(models.map(getModel)),
                    Promise.all(files.map(file => fs.readFile(path.join(runtimeFolder, file)))),
                ]);
                // Adobe local WebView uses file URLs. Its script loader can read
                // packaged resources even when fetch() cannot read local files.
                const emitBytes = (file, bytes) => compilation.emitAsset("cloth-model/" + file + ".packed.js",
                    new RawSource(`window.__wfClothResource=${JSON.stringify(bytes.toString("base64"))};`));
                models.forEach((model, index) => emitBytes(model.name, modelBytes[index]));
                files.forEach((file, index) => emitBytes(file, runtime[index]));
                const license = await fs.readFile(path.join(__dirname, "../assets/cloth-model-license.txt"));
                compilation.emitAsset("cloth-model/LICENSE.txt", new RawSource(license));
            });
        });
    }
}

module.exports = ClothModelAssets;
