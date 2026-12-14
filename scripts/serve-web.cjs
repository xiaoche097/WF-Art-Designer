const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const root = path.resolve(__dirname, "../web-dist");
const port = Number(process.env.WF_WEB_PORT ?? 4173);
const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".png": "image/png",
    ".mp3": "audio/mpeg",
};

if (!fs.existsSync(path.join(root, "index.html"))) {
    console.error("请先执行 npm run build:web。");
    process.exit(1);
}

const server = http.createServer(async (request, response) => {
    // Magpie does not advertise browser CORS. Restrict the preview bridge to
    // same-origin requests to the two fixed local text endpoints.
    if (request.url === "/magpie/v1/models" || request.url === "/magpie/v1/chat/completions") {
        const host = "127.0.0.1:" + server.address().port;
        const method = request.url.endsWith("/models") ? "GET" : "POST";
        if (request.headers.host !== host || request.method !== method ||
            request.headers["sec-fetch-site"] !== "same-origin" ||
            (method === "POST" && request.headers.origin !== "http://" + host)) {
            response.writeHead(403).end();
            return;
        }
        const headers = { "Content-Type": "application/json" };
        if (request.headers.authorization) headers.Authorization = request.headers.authorization;
        const upstream = http.request({
            hostname: "127.0.0.1", port: 3425, path: request.url.slice("/magpie".length), method, headers,
        }, result => {
            response.writeHead(result.statusCode, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            result.pipe(response);
        });
        upstream.on("error", () => {
            if (!response.headersSent) response.writeHead(502, { "Content-Type": "application/json" });
            response.end(JSON.stringify({ error: { message: "无法连接 Magpie，请检查本机 3425 网关" } }));
        });
        response.on("close", () => upstream.destroy());
        request.pipe(upstream);
        return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, { Allow: "GET, HEAD" }).end();
        return;
    }

    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    } catch {
        response.writeHead(400).end();
        return;
    }

    const file = path.resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    const relative = path.relative(root, file);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
        response.writeHead(403).end();
        return;
    }

    try {
        const contents = await fs.promises.readFile(file);
        response.writeHead(200, {
            "Content-Type": contentTypes[path.extname(file)] || "application/octet-stream",
            "Content-Length": contents.length,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        });
        response.end(request.method === "HEAD" ? undefined : contents);
    } catch (error) {
        if (!["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) {
            console.error("网页资源读取失败", error);
            response.writeHead(500).end();
            return;
        }
        response.writeHead(404).end();
    }
});

server.listen(port, "127.0.0.1", () => {
    console.log(`WF美工助手网页预览 http://127.0.0.1:${server.address().port}/`);
});
