import test from "node:test";
import assert from "node:assert/strict";
import { canDropImage, droppedImage } from "./localImageUpload.js";

test("拖动阶段只需格式，无需提前读文件", () => {
    assert.ok(canDropImage({ types: ["Files"], get files() { throw Error("protected"); } }));
    assert.ok(canDropImage({ items: [{ kind: "file", type: "" }] }));
    assert.equal(canDropImage({ types: ["text/html"] }), false);
});

test("松开时从文件或条目中读取首张图片", () => {
    const image = { name: "参考图.PNG" };
    assert.equal(droppedImage({ files: [{ name: "test.pdf" }, image] }), image);
    assert.equal(droppedImage({ items: [{ kind: "file", getAsFile: () => image }] }), image);
    assert.equal(droppedImage({ files: [{ name: "test.pdf" }] }), null);
});

test("解析本机图片 URI，拒绝远程链接", () => {
    const uri = value => ({ getData: type => type === "text/uri-list" ? value : "" });
    assert.deepEqual(droppedImage(uri("file:///C:/a%20b.png")), { nativePath: "C:/a b.png" });
    assert.equal(droppedImage(uri("https://example.com/image.png")), null);
});
