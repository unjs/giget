import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { resolve } from "pathe";
import { create } from "tar";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const cliPath = resolve(__dirname, "../src/cli.ts");

describe("cli", () => {
  const tmpDir = resolve(tmpdir(), `giget-cli-test-${process.pid}`);
  let server: Server;
  let url: string;
  let requests: string[] = [];

  // Run the CLI from source in `tmpDir`, with all requests going to the local server
  const giget = (...args: string[]) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      XDG_CACHE_HOME: resolve(tmpDir, "cache"),
      GIGET_GITHUB_URL: `${url}/github`,
    };
    delete env.GIGET_REGISTRY;
    delete env.GIGET_AUTH;
    return promisify(execFile)(process.execPath, [cliPath, ...args], { cwd: tmpDir, env });
  };

  beforeAll(async () => {
    await rm(tmpDir, { recursive: true, force: true });
    await mkdir(resolve(tmpDir, "src/template"), { recursive: true });
    await writeFile(resolve(tmpDir, "src/template/README.md"), "# template\n");
    const chunks: Buffer[] = [];
    for await (const chunk of create({ gzip: true, cwd: resolve(tmpDir, "src") }, ["template"])) {
      chunks.push(chunk as Buffer);
    }
    const tarball = Buffer.concat(chunks);

    server = createServer((req, res) => {
      requests.push(req.url!);
      if (req.url!.endsWith(".json")) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ name: "template", tar: `${url}/template.tar.gz` }));
        return;
      }
      res.setHeader("content-type", "application/gzip");
      res.end(req.method === "HEAD" ? undefined : tarball);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    requests = [];
  });

  afterAll(async () => {
    server?.close();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("resolves dir relative to --cwd", async () => {
    await giget(`${url}/template.tar.gz`, "out", "--cwd", resolve(tmpDir, "target"));
    expect(existsSync(resolve(tmpDir, "target/out/README.md"))).toBe(true);
    expect(existsSync(resolve(tmpDir, "out"))).toBe(false);
  }, 15_000);

  it("looks up the template in --registry", async () => {
    await giget("my-template", "from-registry", "--registry", `${url}/registry`);
    expect(requests).toContain("/registry/my-template.json");
    expect(existsSync(resolve(tmpDir, "from-registry/README.md"))).toBe(true);
  }, 15_000);

  it("skips the registry with --no-registry", async () => {
    await giget("org/repo", "no-registry", "--no-registry");
    expect(requests).toContain("/github/repos/org/repo/tarball/main");
    expect(requests.some((path) => path.endsWith(".json"))).toBe(false);
    expect(existsSync(resolve(tmpDir, "no-registry/README.md"))).toBe(true);
  }, 15_000);
});
