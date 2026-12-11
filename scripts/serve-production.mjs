import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
const prefix = "/smoothframe-demo/";
const directory = resolve("apps/playground/dist");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".gif": "image/gif",
  ".map": "application/json",
};
createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (!pathname.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }
    const relative =
      decodeURIComponent(pathname.slice(prefix.length)) || "index.html";
    const file = resolve(directory, relative);
    if (!file.startsWith(directory + sep)) {
      res.writeHead(403).end();
      return;
    }
    const contents = await readFile(file);
    res.writeHead(200, {
      "content-type": mime[extname(file)] || "application/octet-stream",
    });
    res.end(contents);
  } catch {
    res.writeHead(404).end();
  }
}).listen(4175, "127.0.0.1");
