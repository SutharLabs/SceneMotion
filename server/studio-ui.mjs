#!/usr/bin/env node
/**
 * Scene Motion Studio — lightweight stdio MCP App server (Node 22+, zero deps).
 *
 * Serves an interactive single-file UI (`ui://scene-motion/studio.html`) for:
 *   - One-click local setup & initialization
 *   - Channel profile CRUD (~/.scene-motion/channels/<id>/channel.json)
 *   - Video style catalogue browsing (reads workspace style cards read-only)
 *   - Kokoro voice presets & per-channel voice defaults
 *   - Project browser & thumbnail/still/video preview metadata
 *
 * Does not touch server/server.js or server/worker.cjs. Personal profiles,
 * logos and media always stay outside the plugin repository.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const APP_URI = "ui://scene-motion/studio.html";
const MIME_APP = "text/html;profile=mcp-app";
const MAX_MEDIA_BYTES = 4 * 1024 * 1024; // 4 MiB cap for inline data URLs
const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const DEFAULT_HOME = path.join(os.homedir(), ".scene-motion");
const DEFAULT_CONFIG = process.env.SCENE_MOTION_CONFIG || path.join(DEFAULT_HOME, "scene-motion.config.json");

const HOUSE_STYLES = new Map([
  ["tile-explainer", { skill: "explainer-kit", engine: "hyperframes", formats: ["16:9", "9:16"], reference: "projects/dsa-explainer-v2" }],
  ["toon-dialogue", { skill: "toon-dialogue", engine: "remotion", formats: ["16:9", "9:16"], reference: "projects/sugar-organs" }],
  ["studio-3d-explainer", { skill: "studio-3d-explainer", engine: "hyperframes", formats: ["16:9", "9:16"], reference: "projects/root-canal-explainer" }],
  ["earth-3d-explainer", { skill: "earth-3d-explainer", engine: "remotion", formats: ["16:9"], reference: "projects/glacier-melt" }],
  ["cinematic-assembly", { skill: "cinematic-assembly-short", engine: "remotion", formats: ["9:16"], reference: "cinematic-assembly-short" }],
]);

const KOKORO_VOICES = [
  { id: "af_heart", lang: "a", gender: "Female", grade: "A", house: "Default female", note: "Warm and clear" },
  { id: "am_fenrir", lang: "a", gender: "Male", grade: "C+", house: "Default male", note: "Deeper narrator" },
  { id: "af_nicole", lang: "a", gender: "Female", grade: "B-", house: "Whisper / soothing", note: "Soft and close" },
  { id: "af_bella", lang: "a", gender: "Female", grade: "A-", house: "", note: "Bright and energetic" },
  { id: "bf_emma", lang: "b", gender: "Female", grade: "B-", house: "", note: "UK female, crisp" },
  { id: "am_michael", lang: "a", gender: "Male", grade: "C+", house: "", note: "US male, steady" },
  { id: "am_puck", lang: "a", gender: "Male", grade: "C+", house: "", note: "US male, lively" },
  { id: "hf_alpha", lang: "h", gender: "Female", grade: "C", house: "", note: "Hindi female" },
  { id: "hf_beta", lang: "h", gender: "Female", grade: "C", house: "", note: "Hindi female" },
  { id: "hm_omega", lang: "h", gender: "Male", grade: "C", house: "", note: "Hindi male" },
  { id: "hm_psi", lang: "h", gender: "Male", grade: "C", house: "", note: "Hindi male" },
];

// ---- Helpers ----

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonNoBom(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function toKebab(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "default-channel";
}

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function overlaps(a, b) {
  return isInside(a, b) || isInside(b, a);
}

function findExecutable(name, candidates = []) {
  for (const c of candidates) {
    if (c && existsSync(c)) return path.resolve(c);
  }
  const finder = process.platform === "win32" ? "where.exe" : "which";
  try {
    const res = spawnSync(finder, [name], { encoding: "utf8", timeout: 4000, windowsHide: true });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (first && existsSync(first)) return path.resolve(first);
    }
  } catch {
    // ignore
  }
  return null;
}

function getPaths() {
  const cfg = readJsonSafe(DEFAULT_CONFIG) || {};
  const sourceWorkspace = process.env.SCENE_MOTION_WORKSPACE || cfg.sourceWorkspace || null;
  const projectsRoot = process.env.SCENE_MOTION_PROJECTS || cfg.projectsRoot || path.join(os.homedir(), "SceneMotionProjects");
  const packsRoot = process.env.SCENE_MOTION_PACKS || cfg.packsRoot || path.join(DEFAULT_HOME, "packs");
  const channelsRoot = process.env.SCENE_MOTION_CHANNELS || cfg.channelsRoot || path.join(DEFAULT_HOME, "channels");
  return { configPath: DEFAULT_CONFIG, config: cfg, sourceWorkspace, projectsRoot, packsRoot, channelsRoot };
}

function detectRuntime(sourceWorkspace) {
  const pyCandidates = [];
  if (sourceWorkspace) {
    pyCandidates.push(
      path.join(sourceWorkspace, "audio", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python")
    );
  }
  const browserCandidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];

  return {
    node: { ok: true, version: process.version, path: process.execPath },
    python: findExecutable("python", pyCandidates) || findExecutable("python3", pyCandidates),
    ffmpeg: findExecutable("ffmpeg"),
    ffprobe: findExecutable("ffprobe"),
    browser: findExecutable("chrome", browserCandidates),
  };
}

function parseFrontMatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: markdown };
  const meta = {};
  for (const rawLine of match[1].split(/\r?\n/)) {
    const idx = rawLine.indexOf(":");
    if (idx === -1) continue;
    const key = rawLine.slice(0, idx).trim();
    let val = rawLine.slice(idx + 1).trim();
    if (val.startsWith("[") && val.endsWith("]")) {
      meta[key] = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    } else {
      meta[key] = val.replace(/^["']|["']$/g, "");
    }
  }
  return { meta, body: match[2].trim() };
}

function loadBrand(sourceWorkspace) {
  if (!sourceWorkspace) return null;
  return readJsonSafe(path.join(sourceWorkspace, "brand", "default.json"));
}

function loadStyles(sourceWorkspace) {
  if (!sourceWorkspace || !existsSync(sourceWorkspace)) return [];
  const cards = [];
  const readCard = (filePath, relPath, isHouse) => {
    try {
      const md = readFileSync(filePath, "utf8");
      const { meta, body } = parseFrontMatter(md);
      const id = String(meta.style || path.basename(filePath, ".md"));
      cards.push({
        id,
        title: String(meta.title || id),
        bestFor: String(meta["best-for"] || ""),
        engine: String(meta.engine || "hyperframes"),
        skills: Array.isArray(meta.skills) ? meta.skills : [],
        formats: Array.isArray(meta.formats) ? meta.formats : ["16:9"],
        reference: String(meta.reference || ""),
        scaffold: String(meta.scaffold || ""),
        setup: String(meta.setup || ""),
        licence: String(meta.licence || ""),
        isHouse,
        sourcePath: relPath,
        body: body.slice(0, 6000),
      });
    } catch {
      // skip unreadable card
    }
  };

  // House styles under .github/skills/<skill>/style.md
  const skillsDir = path.join(sourceWorkspace, ".github", "skills");
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const styleMd = path.join(skillsDir, entry.name, "style.md");
      if (existsSync(styleMd)) readCard(styleMd, `.github/skills/${entry.name}/style.md`, true);
    }
  }

  // General style cards under styles/*.md
  const stylesDir = path.join(sourceWorkspace, "styles");
  if (existsSync(stylesDir)) {
    for (const entry of readdirSync(stylesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name.toLowerCase() === "readme.md") continue;
      readCard(path.join(stylesDir, entry.name), `styles/${entry.name}`, false);
    }
  }

  return cards.sort((a, b) => (a.isHouse === b.isHouse ? a.id.localeCompare(b.id) : a.isHouse ? -1 : 1));
}

function loadChannels(channelsRoot) {
  if (!existsSync(channelsRoot)) return [];
  const list = [];
  for (const entry of readdirSync(channelsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    const chFile = path.join(channelsRoot, entry.name, "channel.json");
    if (!existsSync(chFile)) continue;
    const data = readJsonSafe(chFile);
    if (data) list.push({ id: data.id || entry.name, path: chFile, profile: data });
  }
  return list.sort((a, b) => a.id.localeCompare(b.id));
}

function findMediaInDir(dir, maxItems = 24) {
  const results = { videos: [], thumbnails: [], stills: [] };
  const scan = (sub, bucket, exts) => {
    const full = path.join(dir, sub);
    if (!existsSync(full)) return;
    try {
      for (const entry of readdirSync(full, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!exts.includes(ext)) continue;
        const fp = path.join(full, entry.name);
        let size = 0;
        let mtime = "";
        try {
          const st = statSync(fp);
          size = st.size;
          mtime = st.mtime.toISOString();
        } catch {
          // ignore
        }
        results[bucket].push({
          name: entry.name,
          relPath: path.join(sub, entry.name).replace(/\\/g, "/"),
          absPath: fp,
          uri: pathToFileURL(fp).href,
          size,
          mtime,
        });
        if (results[bucket].length >= maxItems) return;
      }
    } catch {
      // ignore
    }
  };

  scan("renders", "videos", [".mp4", ".webm", ".mov"]);
  scan("out", "videos", [".mp4", ".webm", ".mov"]);
  scan(path.join("thumbnail", "out"), "thumbnails", [".jpg", ".jpeg", ".png", ".webp"]);
  scan("out", "stills", [".png", ".jpg", ".jpeg"]);
  scan("renders", "stills", [".png", ".jpg", ".jpeg"]);
  scan("snapshots", "stills", [".png", ".jpg", ".jpeg"]);
  return results;
}

function loadProjectsFrom(root, origin) {
  if (!root || !existsSync(root)) return [];
  const projects = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(root, entry.name);
    const plan = readJsonSafe(path.join(dir, "scene-motion.plan.json"));
    const recipe = readJsonSafe(path.join(dir, "scene-motion.recipe.json"));
    const explainer = readJsonSafe(path.join(dir, "explainer.json"));
    const media = findMediaInDir(dir);
    projects.push({
      name: entry.name,
      origin,
      dir,
      uri: pathToFileURL(dir).href,
      title: plan?.topic || recipe?.brief?.topic || explainer?.title || entry.name,
      style: plan?.style?.id || recipe?.recipeId || (explainer ? "tile-explainer" : "custom"),
      engine: plan?.engine || (existsSync(path.join(dir, "remotion.config.ts")) ? "remotion" : existsSync(path.join(dir, "hyperframes.json")) ? "hyperframes" : "unknown"),
      format: plan?.format?.aspect || (explainer?.format?.height > explainer?.format?.width ? "9:16" : "16:9"),
      channel: plan?.channel?.id || null,
      voice: explainer?.voice || plan?.voice || null,
      videos: media.videos,
      thumbnails: media.thumbnails,
      stills: media.stills,
      counts: {
        videos: media.videos.length,
        thumbnails: media.thumbnails.length,
        stills: media.stills.length,
      },
    });
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

function getStatusSnapshot() {
  const paths = getPaths();
  const ws = paths.sourceWorkspace;
  const runtime = detectRuntime(ws);
  const wsChecks = ws
    ? {
        exists: existsSync(ws),
        brand: existsSync(path.join(ws, "brand", "default.json")),
        engines: existsSync(path.join(ws, ".github", "skills", "video-launcher", "engines.json")),
        workflows: existsSync(path.join(ws, "workflows", "workflows.json")),
        humanizer: existsSync(path.join(ws, ".github", "skills", "humanizer", "SKILL.md")),
        setupScript: existsSync(path.join(ws, "setup", "setup.ps1")),
      }
    : { exists: false, brand: false, engines: false, workflows: false, humanizer: false, setupScript: false };
  const brand = loadBrand(ws);
  const channels = loadChannels(paths.channelsRoot);
  const styles = loadStyles(ws);
  const userProjects = loadProjectsFrom(paths.projectsRoot, "user");
  const workspaceProjects = ws ? loadProjectsFrom(path.join(ws, "projects"), "workspace") : [];

  return {
    paths: {
      configPath: paths.configPath,
      configExists: existsSync(paths.configPath),
      sourceWorkspace: ws,
      projectsRoot: paths.projectsRoot,
      packsRoot: paths.packsRoot,
      channelsRoot: paths.channelsRoot,
    },
    runtime,
    workspaceChecks: wsChecks,
    brand: brand
      ? {
          name: brand.channel?.name || brand.name || "default",
          fps: brand.fps || 30,
          voice: brand.voice || {},
          formats: brand.formats || {},
          colors: brand.colors || {},
          hasChannelIdentity: Boolean(brand.channel?.name),
        }
      : null,
    channels,
    styles,
    voices: KOKORO_VOICES,
    projects: [...userProjects, ...workspaceProjects],
    counts: {
      channels: channels.length,
      styles: styles.length,
      houseStyles: styles.filter((s) => s.isHouse).length,
      userProjects: userProjects.length,
      workspaceProjects: workspaceProjects.length,
    },
    canRunInitScript: existsSync(path.join(PLUGIN_ROOT, "scripts", "init-setup.ps1")),
  };
}

function validateChannelProfile(input) {
  const id = String(input?.id || "").trim();
  if (!id || !KEBAB_RE.test(id) || id.length > 64) {
    throw new Error("Channel id must be lowercase kebab-case (max 64 chars).");
  }
  const name = String(input?.name || "").trim();
  if (!name) throw new Error("Channel name is required.");
  const style = String(input?.style || "tile-explainer").trim();
  if (!KEBAB_RE.test(style)) throw new Error("Channel style must be a valid kebab-case style id.");

  const parseDim = (arr, fallback) => {
    if (!Array.isArray(arr) || arr.length !== 2) return fallback;
    const w = Math.max(64, Math.min(16384, Math.round(Number(arr[0]) || fallback[0])));
    const h = Math.max(64, Math.min(16384, Math.round(Number(arr[1]) || fallback[1])));
    return [w, h];
  };
  const clamp = (v, min, max, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };

  const formats = {};
  if (input.formats?.long) {
    const d = parseDim(input.formats.long.design, [1920, 1080]);
    const e = parseDim(input.formats.long.export, d);
    formats.long = { design: d, export: e, fps: Math.round(clamp(input.formats.long.fps, 1, 240, 30)) };
  }
  if (input.formats?.short) {
    const d = parseDim(input.formats.short.design, [1080, 1920]);
    const e = parseDim(input.formats.short.export, d);
    formats.short = { design: d, export: e, fps: Math.round(clamp(input.formats.short.fps, 1, 240, 30)) };
  }
  if (!formats.long && !formats.short) {
    formats.short = { design: [1080, 1920], export: [1080, 1920], fps: 30 };
    formats.long = { design: [1920, 1080], export: [1920, 1080], fps: 30 };
  }

  const profile = {
    schemaVersion: 1,
    id,
    name,
    style,
    defaultFormat: input.defaultFormat === "long" ? "long" : "short",
    identity: {
      name: String(input.identity?.name || name).slice(0, 80),
      ...(input.identity?.logo ? { logo: String(input.identity.logo).slice(0, 400) } : {}),
      ...(input.identity?.logoMark ? { logoMark: String(input.identity.logoMark).slice(0, 400) } : {}),
      ...(input.identity?.ground ? { ground: String(input.identity.ground) } : {}),
    },
    voice: {
      name: String(input.voice?.name || "af_heart").slice(0, 64),
      lang: String(input.voice?.lang || "a").slice(0, 16),
      speed: clamp(input.voice?.speed, 0.5, 2.0, 1.05),
      pause: clamp(input.voice?.pause, 0, 5.0, 0.6),
    },
    formats,
    upload: input.upload && typeof input.upload === "object" ? input.upload : {},
    private: input.private !== false,
  };
  if (input.description) profile.description = String(input.description).slice(0, 400);
  if (input.defaultWorkflow && KEBAB_RE.test(input.defaultWorkflow)) profile.defaultWorkflow = input.defaultWorkflow;
  return profile;
}

// ---- Tool definitions ----

const TOOLS = [
  {
    name: "open_studio",
    title: "Scene Motion Studio",
    description: "Open the interactive Scene Motion Studio UI to run one-click setup, manage channels, browse video styles, configure Kokoro voices, and preview channel projects.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Scene Motion Studio" },
          { type: "global", title: "Scene Motion Studio" },
        ],
      },
    },
  },
  {
    name: "studio_get_state",
    title: "Get studio state",
    description: "Read current Scene Motion setup status, channels, styles, voices, and projects.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "studio_init_setup",
    title: "Initialize local setup",
    description: "One-click initialization: creates local folders, extracts an optional zip, detects runtimes, writes scene-motion.config.json, and optionally seeds a channel from brand/default.json.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: { type: "string" },
        zip: { type: "string" },
        projectsRoot: { type: "string" },
        packsRoot: { type: "string" },
        channelsRoot: { type: "string" },
        seedChannelFromBrand: { type: "boolean" },
        force: { type: "boolean" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "studio_save_channel",
    title: "Save channel profile",
    description: "Validate and save a channel profile into the user channel store (~/.scene-motion/channels/<id>/channel.json).",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "object" },
      },
      required: ["profile"],
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "studio_delete_channel",
    title: "Delete channel profile",
    description: "Remove a channel profile from the user channel store.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "studio_seed_channel_from_brand",
    title: "Seed channel from brand/default.json",
    description: "Create a user-store channel profile from the configured workspace's brand/default.json.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
      },
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "studio_create_project",
    title: "Create project scaffold",
    description: "Create a clean planning folder under projectsRoot with brief, shotlist, script, and scene-motion.plan.json.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        topic: { type: "string" },
        style: { type: "string" },
        format: { type: "string", enum: ["16:9", "9:16", "1:1", "4:5"] },
        channelId: { type: "string" },
      },
      required: ["name", "topic"],
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  {
    name: "studio_read_media_preview",
    title: "Read bounded image preview",
    description: "Return a base64 data URL for a project thumbnail or still image (max 4 MiB).",
    inputSchema: {
      type: "object",
      properties: { absPath: { type: "string" } },
      required: ["absPath"],
    },
    _meta: { ui: { visibility: ["app"] } },
  },
];

// ---- Tool handlers ----

function handleInitSetup(args = {}) {
  const current = getPaths();
  const projectsRoot = path.resolve(args.projectsRoot || current.projectsRoot);
  const packsRoot = path.resolve(args.packsRoot || current.packsRoot);
  const channelsRoot = path.resolve(args.channelsRoot || current.channelsRoot);
  let workspace = args.workspace ? path.resolve(args.workspace) : current.sourceWorkspace ? path.resolve(current.sourceWorkspace) : null;
  const logs = [];

  if (args.zip) {
    const zipPath = path.resolve(String(args.zip));
    if (!existsSync(zipPath)) throw new Error(`Zip not found: ${zipPath}`);
    if (!workspace) workspace = path.join(os.homedir(), "MotionGraphics");
    if (process.platform === "win32") {
      const script = path.join(PLUGIN_ROOT, "scripts", "init-setup.ps1");
      const psArgs = [
        "-ExecutionPolicy", "Bypass",
        "-File", script,
        "-Zip", zipPath,
        "-Workspace", workspace,
        "-ProjectsRoot", projectsRoot,
        "-PacksRoot", packsRoot,
        "-ChannelsRoot", channelsRoot,
        "-ConfigPath", current.configPath,
      ];
      if (args.seedChannelFromBrand) psArgs.push("-SeedChannelFromBrand");
      if (args.force) psArgs.push("-Force");
      const res = spawnSync("powershell", psArgs, { encoding: "utf8", timeout: 180000, windowsHide: true });
      if (res.status !== 0) {
        throw new Error((res.stderr || res.stdout || "init-setup.ps1 failed").trim().slice(0, 1500));
      }
      return { ok: true, logs: (res.stdout || "").split(/\r?\n/).filter(Boolean), state: getStatusSnapshot() };
    }
    throw new Error("Zip extraction from Studio currently requires Windows PowerShell. Extract manually and pass the Workspace folder path.");
  }

  if (workspace) {
    if (!existsSync(workspace)) throw new Error(`Workspace directory not found: ${workspace}`);
    if (overlaps(projectsRoot, workspace) || overlaps(packsRoot, workspace) || overlaps(channelsRoot, workspace)) {
      throw new Error("Projects, packs and channels folders must not overlap the sourceWorkspace.");
    }
  }
  if (overlaps(packsRoot, projectsRoot)) {
    throw new Error("packsRoot must not overlap projectsRoot.");
  }

  for (const d of [projectsRoot, packsRoot, channelsRoot, path.dirname(current.configPath)]) {
    mkdirSync(d, { recursive: true });
    logs.push(`[ok] Ready ${d}`);
  }

  const runtime = detectRuntime(workspace);
  const runtimeCfg = {};
  for (const k of ["python", "ffmpeg", "ffprobe", "browser"]) {
    if (runtime[k]) runtimeCfg[k] = runtime[k];
  }

  const cfg = {
    version: 1,
    projectsRoot,
    packsRoot,
    channelsRoot,
    ...(workspace ? { sourceWorkspace: workspace } : {}),
    ...(Object.keys(runtimeCfg).length ? { runtime: runtimeCfg } : {}),
  };

  if (!existsSync(current.configPath) || args.force) {
    writeJsonNoBom(current.configPath, cfg);
    logs.push(`[ok] Wrote ${current.configPath}`);
  } else {
    logs.push(`[skip] Kept existing ${current.configPath} (enable Force to overwrite)`);
  }

  if (args.seedChannelFromBrand && workspace) {
    const seedRes = seedChannelFromBrand(workspace, channelsRoot, {});
    logs.push(seedRes.message);
  }

  return { ok: true, logs, state: getStatusSnapshot() };
}

function seedChannelFromBrand(sourceWorkspace, channelsRoot, opts = {}) {
  const brand = loadBrand(sourceWorkspace);
  if (!brand) throw new Error("brand/default.json not found in sourceWorkspace.");
  const name = String(opts.name || brand.channel?.name || brand.name || "Default Channel").trim();
  const id = opts.id ? toKebab(opts.id) : toKebab(name);
  const chFile = path.join(channelsRoot, id, "channel.json");
  if (existsSync(chFile) && !opts.force) {
    return { id, path: chFile, created: false, message: `[skip] Channel '${id}' already exists.` };
  }
  const fps = Number(brand.fps) || 30;
  const longSize = Array.isArray(brand.formats?.landscape) ? brand.formats.landscape : [1920, 1080];
  const shortSize = Array.isArray(brand.formats?.vertical) ? brand.formats.vertical : [1080, 1920];
  const voiceName = brand.voice?.default || "af_heart";
  const identity = { name };
  if (brand.channel?.logo) identity.logo = path.resolve(sourceWorkspace, brand.channel.logo);
  if (brand.channel?.logoMark) identity.logoMark = path.resolve(sourceWorkspace, brand.channel.logoMark);
  const profile = validateChannelProfile({
    id,
    name,
    style: "tile-explainer",
    defaultFormat: "short",
    identity,
    voice: { name: voiceName, lang: "a", speed: 1.05, pause: 0.6 },
    formats: {
      long: { design: longSize, export: longSize, fps },
      short: { design: shortSize, export: shortSize, fps },
    },
    private: true,
  });
  writeJsonNoBom(chFile, profile);
  return { id, path: chFile, created: true, profile, message: `[ok] Seeded channel '${id}' at ${chFile}` };
}

function handleCreateProject(args = {}) {
  const paths = getPaths();
  const name = toKebab(args.name);
  const topic = String(args.topic || "").trim();
  if (!topic) throw new Error("Project topic is required.");
  const dir = path.join(paths.projectsRoot, name);
  if (existsSync(dir)) throw new Error(`Project '${name}' already exists at ${dir}`);

  const channels = loadChannels(paths.channelsRoot);
  const channel = args.channelId ? channels.find((c) => c.id === args.channelId)?.profile : null;
  const styleId = String(args.style || channel?.style || "tile-explainer");
  const houseMeta = HOUSE_STYLES.get(styleId);
  const format = args.format || (channel?.defaultFormat === "long" ? "16:9" : "9:16");
  const dims = format === "9:16" ? [1080, 1920] : format === "1:1" ? [1080, 1080] : format === "4:5" ? [1080, 1350] : [1920, 1080];
  const engine = houseMeta?.engine || "hyperframes";
  const voice = channel?.voice || { name: "af_heart", lang: "a", speed: 1.05, pause: 0.6 };

  mkdirSync(path.join(dir, "docs"), { recursive: true });
  writeJsonNoBom(path.join(dir, "scene-motion.plan.json"), {
    schemaVersion: 1,
    name,
    topic,
    style: { id: styleId },
    engine,
    format: { aspect: format, design: dims, export: dims, fps: 30 },
    ...(channel ? { channel: { id: channel.id, name: channel.name } } : {}),
    voice,
    createdAt: new Date().toISOString(),
  });
  writeFileSync(
    path.join(dir, "docs", "brief.md"),
    `# ${topic}\n\n- **Project:** \`${name}\`\n- **Style:** \`${styleId}\`\n- **Engine:** \`${engine}\`\n- **Format:** \`${format}\` (${dims[0]}×${dims[1]} @ 30 fps)\n- **Channel:** ${channel ? channel.name : "None"}\n- **Voice:** \`${voice.name}\` (speed ${voice.speed}, pause ${voice.pause}s)\n`,
    "utf8"
  );
  writeFileSync(
    path.join(dir, "docs", "shotlist.md"),
    `# Shotlist — ${topic}\n\n| Shot | Time | Visual | On-screen text | VO line | SFX / beat |\n|---|---|---|---|---|---|\n| s01 | 0–4s | Hook / frame 0 | Title | [s01] Opening hook | Whoosh |\n`,
    "utf8"
  );
  writeFileSync(path.join(dir, "docs", "script.txt"), `[s01] ${topic}.\n`, "utf8");

  return { ok: true, name, dir, state: getStatusSnapshot() };
}

function handleReadMediaPreview(args = {}) {
  const absPath = path.resolve(String(args.absPath || ""));
  const paths = getPaths();
  const allowedRoots = [paths.projectsRoot, paths.channelsRoot];
  if (paths.sourceWorkspace) allowedRoots.push(paths.sourceWorkspace);
  if (!allowedRoots.some((r) => r && isInside(r, absPath))) {
    throw new Error("Path is outside configured Scene Motion roots.");
  }
  if (!existsSync(absPath)) throw new Error("File not found.");
  const st = statSync(absPath);
  if (st.size > MAX_MEDIA_BYTES) {
    throw new Error(`Image exceeds ${(MAX_MEDIA_BYTES / 1024 / 1024).toFixed(0)} MiB preview cap.`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const mime =
    ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : null;
  if (!mime) throw new Error(`Unsupported preview format: ${ext}`);
  const b64 = readFileSync(absPath).toString("base64");
  return { dataUrl: `data:${mime};base64,${b64}`, size: st.size, mime };
}

async function callTool(name, args = {}) {
  switch (name) {
    case "open_studio": {
      const state = getStatusSnapshot();
      return {
        content: [
          {
            type: "text",
            text: `Opened Scene Motion Studio (${state.counts.channels} channels, ${state.counts.styles} styles, ${state.counts.userProjects + state.counts.workspaceProjects} projects). Config: ${state.paths.configExists ? "ready" : "not initialized"}.`,
          },
        ],
        structuredContent: state,
      };
    }
    case "studio_get_state": {
      const state = getStatusSnapshot();
      return { content: [{ type: "text", text: "Studio state refreshed." }], structuredContent: state };
    }
    case "studio_init_setup": {
      const res = handleInitSetup(args);
      return { content: [{ type: "text", text: res.logs.join("\n") }], structuredContent: res };
    }
    case "studio_save_channel": {
      const paths = getPaths();
      const profile = validateChannelProfile(args.profile);
      const chFile = path.join(paths.channelsRoot, profile.id, "channel.json");
      writeJsonNoBom(chFile, profile);
      return {
        content: [{ type: "text", text: `Saved channel '${profile.id}' to ${chFile}` }],
        structuredContent: { ok: true, id: profile.id, path: chFile, state: getStatusSnapshot() },
      };
    }
    case "studio_delete_channel": {
      const paths = getPaths();
      const id = String(args.id || "").trim();
      if (!KEBAB_RE.test(id)) throw new Error("Invalid channel id.");
      const chDir = path.join(paths.channelsRoot, id);
      if (isInside(paths.channelsRoot, chDir) && chDir !== paths.channelsRoot && existsSync(chDir)) {
        rmSync(chDir, { recursive: true, force: true });
      }
      return {
        content: [{ type: "text", text: `Deleted channel '${id}'.` }],
        structuredContent: { ok: true, id, state: getStatusSnapshot() },
      };
    }
    case "studio_seed_channel_from_brand": {
      const paths = getPaths();
      if (!paths.sourceWorkspace) throw new Error("Set sourceWorkspace first via Setup.");
      const res = seedChannelFromBrand(paths.sourceWorkspace, paths.channelsRoot, args);
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: { ok: true, ...res, state: getStatusSnapshot() },
      };
    }
    case "studio_create_project": {
      const res = handleCreateProject(args);
      return {
        content: [{ type: "text", text: `Created project '${res.name}' at ${res.dir}` }],
        structuredContent: res,
      };
    }
    case "studio_read_media_preview": {
      const res = handleReadMediaPreview(args);
      return { content: [{ type: "text", text: "Loaded image preview." }], structuredContent: res };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ---- Minimal stdio JSON-RPC 2.0 MCP server ----

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message: String(message) } });
}

async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== "2.0") return;
  const { id, method, params } = msg;

  // Notifications have no id
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case "initialize":
        sendResult(id, {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: "scene-motion-studio", version: "0.2.0" },
        });
        break;
      case "ping":
        sendResult(id, {});
        break;
      case "tools/list":
        sendResult(id, { tools: TOOLS });
        break;
      case "tools/call": {
        const result = await callTool(params?.name, params?.arguments || {});
        sendResult(id, result);
        break;
      }
      case "resources/list":
        sendResult(id, {
          resources: [
            {
              uri: APP_URI,
              name: "Scene Motion Studio",
              description: "Interactive UI for Scene Motion setup, channels, styles, voices, and projects.",
              mimeType: MIME_APP,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        });
        break;
      case "resources/read": {
        if (params?.uri !== APP_URI) {
          sendError(id, -32002, `Resource not found: ${params?.uri}`);
          return;
        }
        const htmlPath = process.env.SCENE_MOTION_STUDIO_HTML || path.join(PLUGIN_ROOT, "ui", "studio.html");
        const html = await readFile(htmlPath, "utf8");
        sendResult(id, {
          contents: [
            {
              uri: APP_URI,
              mimeType: MIME_APP,
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        });
        break;
      }
      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (method === "tools/call") {
      sendResult(id, {
        isError: true,
        content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      });
    } else {
      sendError(id, -32603, err instanceof Error ? err.message : String(err));
    }
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    try {
      const msg = JSON.parse(line);
      void handleMessage(msg);
    } catch {
      // ignore malformed lines
    }
  }
});
process.stdin.on("end", () => process.exit(0));
