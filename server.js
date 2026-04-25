import express from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createServer as createViteServer } from "vite";

const app = express();
const root = process.cwd();
const runsDir = join(root, "runs");
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });
const port = Number(process.env.PORT || 5173);

await mkdir(runsDir, { recursive: true });

app.get("/api/health", (_req, res) => {
  res.json({ generation: true });
});

app.post("/api/generate", upload.single("image"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "Upload an image first." });
    return;
  }

  const id = randomUUID();
  const safeName = basename(req.file.originalname).replace(/[^\w.-]+/g, "_") || "input.png";
  const extension = extname(safeName) || ".png";
  const imageDir = join(runsDir, id, "images");
  const outputDir = join(runsDir, id, "gaussians");
  const imagePath = join(imageDir, `input${extension}`);

  await mkdir(imageDir, { recursive: true });
  await mkdir(outputDir, { recursive: true });
  await writeFile(imagePath, req.file.buffer);

  try {
    const log = await runSharp(imageDir, outputDir);
    const plyPath = await findFirstPly(outputDir);
    if (!plyPath) {
      res.status(500).json({
        error: "SHARP finished, but no .ply file was found in the output folder.",
        log
      });
      return;
    }

    res.json({
      id,
      name: basename(plyPath),
      plyUrl: `/api/runs/${id}/ply/${encodeURIComponent(basename(plyPath))}`,
      log
    });
  } catch (error) {
    res.status(500).json({
      error: error.message,
      log: error.log || ""
    });
  }
});

app.get("/api/runs/:id/ply/:name", async (req, res) => {
  const runRoot = resolve(runsDir, req.params.id, "gaussians");
  const plyPath = await findFirstPly(runRoot, req.params.name);
  if (!plyPath || !resolve(plyPath).startsWith(runRoot)) {
    res.status(404).send("PLY not found");
    return;
  }
  res.type("application/octet-stream");
  createReadStream(plyPath).pipe(res);
});

if (process.env.NODE_ENV === "production") {
  app.use(express.static(join(root, "dist")));
} else {
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: "spa"
  });
  app.use(vite.middlewares);
}

app.listen(port, "127.0.0.1", () => {
  console.log(`SHARP Gaussian Playground listening at http://127.0.0.1:${port}`);
});

function runSharp(imageDir, outputDir) {
  const command = process.env.SHARP_COMMAND || "sharp";
  const args = ["predict", "-i", imageDir, "-o", outputDir];
  const rendered = `${command} ${args.map(quote).join(" ")}`;

  return new Promise((resolvePromise, reject) => {
    const child = spawn(rendered, {
      shell: true,
      cwd: root,
      windowsHide: true,
      env: process.env
    });
    let log = "";

    child.stdout.on("data", (chunk) => {
      log += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      log += chunk.toString();
    });
    child.on("error", (error) => {
      error.log = log;
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise(log);
        return;
      }
      const error = new Error(
        `SHARP failed with exit code ${code}. Make sure ml-sharp is installed and the '${command}' command is available to this terminal.`
      );
      error.log = log;
      reject(error);
    });
  });
}

async function findFirstPly(dir, preferredName) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findFirstPly(fullPath, preferredName);
      if (found) return found;
    } else if (entry.name.toLowerCase().endsWith(".ply")) {
      if (!preferredName || entry.name === preferredName) return fullPath;
    }
  }

  if (preferredName) {
    const fallback = join(dir, preferredName);
    try {
      if ((await stat(fallback)).isFile()) return fallback;
    } catch {
      return null;
    }
  }
  return null;
}

function quote(value) {
  const text = String(value);
  if (/^[\w:./\\-]+$/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}
