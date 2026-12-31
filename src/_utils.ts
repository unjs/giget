import { createWriteStream, existsSync, renameSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { spawnSync } from "node:child_process";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import * as http from "node:http";
import type { Agent } from "node:http";
import { relative, resolve } from "pathe";
import type { GitInfo } from "./types.ts";

export async function download(
  url: string,
  filePath: string,
  options: { headers?: Record<string, string | undefined> } = {},
) {
  const infoPath = filePath + ".json";
  const info: { etag?: string } = JSON.parse(await readFile(infoPath, "utf8").catch(() => "{}"));
  const headResponse = await sendFetch(url, {
    method: "HEAD",
    headers: options.headers,
  }).catch(() => undefined);
  const etag = headResponse?.headers.get("etag");
  if (info.etag === etag && existsSync(filePath)) {
    // Already downloaded
    return;
  }
  if (typeof etag === "string") {
    info.etag = etag;
  }

  const response = await sendFetch(url, { headers: options.headers });
  if (response.status >= 400) {
    throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`);
  }

  await writeStreamToFile(response.body as any, filePath);

  await writeFile(infoPath, JSON.stringify(info), "utf8");
}

/**
 * Write a stream to a temporary file and move it to `filePath` once complete,
 * so a failed or interrupted download does not replace an existing file.
 */
export async function writeStreamToFile(stream: NodeJS.ReadableStream, filePath: string) {
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await pipeline(stream, createWriteStream(tmpPath));
    await rename(tmpPath, filePath);
  } catch (error) {
    await rm(tmpPath, { force: true });
    throw error;
  }
}

const inputRegex = /^(?<repo>[-\w.]+\/[-\w.]+)(?<subdir>[^#]+)?(?<ref>#[-\w./@]+)?/;
const expandedInputRegex =
  /^(?<repo>[-\w.]+(?:\/[-\w.]+)+?)(?:::(?<subdir>[^#]*))?(?<ref>#[-\w./@]+)?$/;

export function parseGitURI(
  input: string,
  options?: { expandRepo?: boolean },
): Omit<GitInfo, "provider"> {
  const useExpanded = options?.expandRepo || input.includes("::");
  const m = input.match(useExpanded ? expandedInputRegex : inputRegex)?.groups || {};
  const subdir = useExpanded ? (m.subdir ? "/" + m.subdir : "/") : m.subdir || "/";
  return {
    repo: m.repo || "",
    subdir,
    ref: m.ref ? m.ref.slice(1) : "main",
  } satisfies Omit<GitInfo, "provider">;
}

export function debug(...args: unknown[]) {
  if (process.env.DEBUG) {
    console.debug("[giget]", ...args);
  }
}

/**
 * Make `fetch` follow the `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY` environment variables.
 *
 * Deno and Bun do this by default. Node.js only does it when `NODE_USE_ENV_PROXY` is set before it
 * starts, but it can also be turned on at runtime (Node.js 24.14 or newer). On runtimes
 * that can not do this, or when `NODE_USE_ENV_PROXY` is already set, this does nothing.
 */
export function enableProxyFromEnv(): void {
  if (process.env.NODE_USE_ENV_PROXY !== undefined) {
    return;
  }
  (http as { setGlobalProxyFromEnv?: () => unknown }).setGlobalProxyFromEnv?.();
}

interface InternalFetchOptions extends Omit<RequestInit, "headers"> {
  headers?: Record<string, string | undefined>;
  agent?: Agent;
  validateStatus?: boolean;
}

export async function sendFetch(url: string, options: InternalFetchOptions = {}) {
  // https://github.com/nodejs/undici/issues/1305
  if (options.headers?.["sec-fetch-mode"]) {
    options.mode = options.headers["sec-fetch-mode"] as any;
  }

  const res = await fetch(url, {
    ...options,
    headers: normalizeHeaders(options.headers),
  }).catch((error: any) => {
    throw new Error(`Failed to download ${url}: ${error}`, { cause: error });
  });

  if (options.validateStatus && res.status >= 400) {
    throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
  }

  return res;
}

export function cacheDirectory() {
  const cacheDir = process.env.XDG_CACHE_HOME
    ? resolve(process.env.XDG_CACHE_HOME, "giget")
    : resolve(homedir(), ".cache/giget");

  if (process.platform === "win32") {
    const windowsCacheDir = resolve(tmpdir(), "giget");
    // Migrate cache dir to new location
    // https://github.com/unjs/giget/pull/182/
    // TODO: remove in next releases
    if (!existsSync(windowsCacheDir) && existsSync(cacheDir)) {
      try {
        renameSync(cacheDir, windowsCacheDir);
      } catch {
        // ignore
      }
    }
    return windowsCacheDir;
  }

  return cacheDir;
}

export function normalizeHeaders(headers: Record<string, string | undefined> = {}) {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!value) {
      continue;
    }
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

// -- Experimental --

export function currentShell() {
  if (process.env.SHELL) {
    return process.env.SHELL;
  }
  if (process.platform === "win32") {
    return "cmd.exe";
  }
  return "/bin/bash";
}

export function startShell(cwd: string) {
  cwd = resolve(cwd);
  const shell = currentShell();
  console.info(`(experimental) Opening shell in ${relative(process.cwd(), cwd)}...`);
  spawnSync(shell, [], {
    cwd,
    shell: true,
    stdio: "inherit",
  });
}
