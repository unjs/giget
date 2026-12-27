import { expect, it, describe, vi } from "vitest";
import { gitlab, github, http } from "../src/providers.ts";
import type { TemplateInfo } from "../src/types.ts";

// The `http` provider sends a best-effort HEAD request before deriving the
// name. Stub it so the tests below stay offline and deterministic: a response
// that is neither JSON nor carries a `content-disposition` filename leaves the
// name derived from the URL, which is what is under test here.
vi.mock("../src/_utils.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/_utils.ts")>()),
  sendFetch: vi.fn(
    async () => new Response("", { headers: { "content-type": "application/gzip" } }),
  ),
}));

describe("http provider", () => {
  const opts = { auth: "" };

  it("derives distinct names for same-basename URLs on different hosts", async () => {
    const a = (await http("https://a.example.com/x/template.tar.gz", opts)) as TemplateInfo;
    const b = (await http("https://b.example.com/y/template.tar.gz", opts)) as TemplateInfo;
    expect(a.name).not.toBe(b.name);
  });

  it("derives distinct names for same-basename URLs on the same host", async () => {
    const a = (await http("https://example.com/x/template.tar.gz", opts)) as TemplateInfo;
    const b = (await http("https://example.com/y/template.tar.gz", opts)) as TemplateInfo;
    expect(a.name).not.toBe(b.name);
  });

  it("derives a stable, sanitization-safe name", async () => {
    const first = (await http("https://example.com/x/template.tar.gz", opts)) as TemplateInfo;
    const second = (await http("https://example.com/x/template.tar.gz", opts)) as TemplateInfo;
    expect(first.name).toBe(second.name);
    // `downloadTemplate` strips anything outside `[\da-z-]` from the name.
    expect(first.name.replace("template.tar.gz-", "")).toMatch(/^[\da-f]{8}$/);
  });
});

describe("gitlab provider", () => {
  const opts = { auth: "" };

  it("simple repo", () => {
    const result = gitlab("org/repo", opts) as TemplateInfo;
    expect(result.tar).toBe("https://gitlab.com/org/repo/-/archive/main.tar.gz");
    expect(result.url).toBe("https://gitlab.com/org/repo/tree/main/");
    expect(result.subdir).toBe("/");
    expect(result.name).toBe("org-repo");
    expect(result.defaultDir).toBe("org-repo");
  });

  it("repo with ref", () => {
    const result = gitlab("org/repo#v1.0", opts) as TemplateInfo;
    expect(result.tar).toBe("https://gitlab.com/org/repo/-/archive/v1.0.tar.gz");
    expect(result.url).toBe("https://gitlab.com/org/repo/tree/v1.0/");
  });

  it("subgroup repo", () => {
    const result = gitlab("group/subgroup/project", opts) as TemplateInfo;
    expect(result.tar).toBe("https://gitlab.com/group/subgroup/project/-/archive/main.tar.gz");
    expect(result.url).toBe("https://gitlab.com/group/subgroup/project/tree/main/");
    expect(result.subdir).toBe("/");
    // `downloadTemplate` sanitizes the name into the cache directory, so a
    // subgroup path must not collide with a dashed repo and must survive the
    // `[^\da-z-]` sanitization unchanged.
    expect(result.name).toMatch(/^group-subgroup-project-[0-9a-f]{8}$/);
    expect(result.defaultDir).toBe("group-subgroup-project");
    const dashed = gitlab("group/subgroup-project", opts) as TemplateInfo;
    expect(dashed.name).toBe("group-subgroup-project");
    expect(result.name).not.toBe(dashed.name);
  });

  it("subgroup name is stable across refs and deeper nesting", () => {
    const plain = gitlab("group/subgroup/project", opts) as TemplateInfo;
    const withRef = gitlab("group/subgroup/project#v1.0", opts) as TemplateInfo;
    expect(withRef.name).toBe(plain.name);
    const deep = gitlab("group/sub1/sub2/project", opts) as TemplateInfo;
    expect(deep.name).toMatch(/^group-sub1-sub2-project-[0-9a-f]{8}$/);
    expect(deep.name).not.toBe(plain.name);
  });

  it("bounds the subgroup cache name to the filesystem component limit", () => {
    const longPath = `group/${"subgroup/name-".repeat(30)}project`;
    const result = gitlab(longPath, opts) as TemplateInfo;
    // The flattened cache name is a single filesystem component: it has to
    // stay within the common 255-character component limit.
    expect(result.name.length).toBeLessThanOrEqual(255);
    expect(result.name).toMatch(/[0-9a-f]{8}$/);
    // The readable extraction target keeps the full dashed repo path.
    expect(result.defaultDir).toBe(longPath.replaceAll("/", "-"));
    // Two long paths sharing the truncated prefix stay disambiguated.
    const sibling = gitlab(longPath.replace(/project$/, "other"), opts) as TemplateInfo;
    expect(sibling.name).not.toBe(result.name);
    expect(sibling.name.length).toBeLessThanOrEqual(255);
  });

  it("deeply nested subgroup", () => {
    const result = gitlab("group/sub1/sub2/project#develop", opts) as TemplateInfo;
    expect(result.tar).toBe("https://gitlab.com/group/sub1/sub2/project/-/archive/develop.tar.gz");
    expect(result.url).toBe("https://gitlab.com/group/sub1/sub2/project/tree/develop/");
  });

  it("subgroup with :: subdir", () => {
    const result = gitlab("group/subgroup/project::src/template", opts) as TemplateInfo;
    expect(result.tar).toBe("https://gitlab.com/group/subgroup/project/-/archive/main.tar.gz");
    expect(result.subdir).toBe("/src/template");
    expect(result.url).toBe("https://gitlab.com/group/subgroup/project/tree/main/src/template");
  });

  it("subgroup with :: subdir and ref", () => {
    const result = gitlab("group/subgroup/project::src/template#v2.0", opts) as TemplateInfo;
    expect(result.tar).toBe("https://gitlab.com/group/subgroup/project/-/archive/v2.0.tar.gz");
    expect(result.subdir).toBe("/src/template");
    expect(result.version).toBe("v2.0");
  });

  it("respects GIGET_GITLAB_URL", () => {
    const prev = process.env.GIGET_GITLAB_URL;
    process.env.GIGET_GITLAB_URL = "https://git.example.com";
    try {
      const result = gitlab("group/subgroup/project", opts) as TemplateInfo;
      expect(result.tar).toBe(
        "https://git.example.com/group/subgroup/project/-/archive/main.tar.gz",
      );
    } finally {
      if (prev === undefined) {
        delete process.env.GIGET_GITLAB_URL;
      } else {
        process.env.GIGET_GITLAB_URL = prev;
      }
    }
  });
});

describe("github provider", () => {
  it("uses token scheme for classic PATs (ghp_)", () => {
    const result = github("org/repo", { auth: "ghp_abc123" }) as TemplateInfo;
    expect(result.headers?.Authorization).toBe("token ghp_abc123");
  });

  it("uses token scheme for fine-grained PATs (github_pat_)", () => {
    const result = github("org/repo", { auth: "github_pat_xyz789" }) as TemplateInfo;
    expect(result.headers?.Authorization).toBe("token github_pat_xyz789");
  });

  it("uses Bearer for OAuth tokens (gho_)", () => {
    const result = github("org/repo", { auth: "gho_oauth123" }) as TemplateInfo;
    expect(result.headers?.Authorization).toBe("Bearer gho_oauth123");
  });

  it("uses Bearer for App tokens (ghs_)", () => {
    const result = github("org/repo", { auth: "ghs_app456" }) as TemplateInfo;
    expect(result.headers?.Authorization).toBe("Bearer ghs_app456");
  });

  it("uses Bearer for JWTs (eyJ)", () => {
    const result = github("org/repo", { auth: "eyJ.payload.sig" }) as TemplateInfo;
    expect(result.headers?.Authorization).toBe("Bearer eyJ.payload.sig");
  });

  it("omits Authorization when no auth", () => {
    const result = github("org/repo", { auth: "" }) as TemplateInfo;
    expect(result.headers?.Authorization).toBeUndefined();
  });

  it("builds correct tarball URL", () => {
    const result = github("org/repo#v1.0", { auth: "" }) as TemplateInfo;
    expect(result.tar).toBe("https://api.github.com/repos/org/repo/tarball/v1.0");
  });
});
