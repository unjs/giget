import { createHash } from "node:crypto";
import { basename } from "pathe";
import type { TemplateInfo, TemplateProvider } from "./types.ts";
import { debug, parseGitURI, sendFetch } from "./_utils.ts";
import { git } from "./git.ts";

// The name is used as the cache directory for the downloaded tarball, so it has
// to distinguish two inputs that share a dashed form (e.g. same-basenames URLs
// for `http`, or `group/subgroup/project` vs `group/subgroup-project` for
// `gitlab`). Hex digits survive the `[^\da-z-]` sanitization applied to `name`
// in `downloadTemplate`.
function _digest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

export const http: TemplateProvider = async (input, options) => {
  if (input.endsWith(".json")) {
    return (await _httpJSON(input, options)) as TemplateInfo;
  }

  const url = new URL(input);
  let name: string = basename(url.pathname);

  try {
    const head = await sendFetch(url.href, {
      method: "HEAD",
      validateStatus: true,
      headers: {
        authorization: options.auth ? `Bearer ${options.auth}` : undefined,
      },
    });
    const _contentType = head.headers.get("content-type") || "";
    if (_contentType.includes("application/json")) {
      return (await _httpJSON(input, options)) as TemplateInfo;
    }
    const filename = head.headers.get("content-disposition")?.match(/filename="?(.+)"?/)?.[1];
    if (filename) {
      name = filename.split(".")[0]!;
    }
  } catch (error) {
    debug(`Failed to fetch HEAD for ${url.href}:`, error);
  }

  return {
    name: `${name}-${_digest(url.href)}`,
    version: "",
    subdir: "",
    tar: url.href,
    defaultDir: name,
    headers: {
      Authorization: options.auth ? `Bearer ${options.auth}` : undefined,
    },
  };
};

const _httpJSON: TemplateProvider = async (input, options) => {
  const result = await sendFetch(input, {
    validateStatus: true,
    headers: {
      authorization: options.auth ? `Bearer ${options.auth}` : undefined,
    },
  });
  const info = (await result.json()) as TemplateInfo;
  if (!info.tar || !info.name) {
    throw new Error(`Invalid template info from ${input}. name or tar fields are missing!`);
  }
  return info;
};

// Personal access tokens (classic `ghp_…` and fine-grained `github_pat_…`)
// require the `token` auth scheme on the GitHub tarball endpoint; `Bearer`
// returns 401 on the 302 redirect to codeload.github.com. OAuth / App tokens
// (`gho_`, `ghs_`, `ghu_`) and JWTs still use `Bearer`.
// https://github.com/unjs/giget/issues/263
function githubAuthHeader(auth: string | undefined): string | undefined {
  if (!auth) return undefined;
  const scheme = /^(ghp_|github_pat_)/.test(auth) ? "token" : "Bearer";
  return `${scheme} ${auth}`;
}

export const github: TemplateProvider = (input, options) => {
  const parsed = parseGitURI(input);

  // https://docs.github.com/en/rest/repos/contents#download-a-repository-archive-tar
  // TODO: Verify solution for github enterprise
  const githubAPIURL = process.env.GIGET_GITHUB_URL || "https://api.github.com";

  return {
    name: parsed.repo.replace("/", "-"),
    version: parsed.ref,
    subdir: parsed.subdir,
    headers: {
      Authorization: githubAuthHeader(options.auth),
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    url: `${githubAPIURL.replace("api.github.com", "github.com")}/${
      parsed.repo
    }/tree/${parsed.ref}${parsed.subdir}`,
    tar: `${githubAPIURL}/repos/${parsed.repo}/tarball/${parsed.ref}`,
  };
};

export const gitlab: TemplateProvider = (input, options) => {
  const parsed = parseGitURI(input, { expandRepo: true });
  const gitlab = process.env.GIGET_GITLAB_URL || "https://gitlab.com";
  // Replacing only the first `/` left subgroup names such as
  // `group-subgroup/project`, which `downloadTemplate` sanitizes to the same
  // cache directory as the dashed repo `group/subgroup-project`. Two different
  // projects would then share one tarball path, so `offline` and
  // `preferOffline` runs extract one project's tarball for the other.
  // Disambiguate subgroup paths with a digest of the repo path (same approach
  // as the `http` provider) and keep plain `group/project` names unchanged.
  // `defaultDir` keeps the readable dashed form for CLI extraction.
  const repoName = parsed.repo.replaceAll("/", "-");
  // The flattened cache name is a single filesystem component, while the old
  // slash-containing names nested through directories. Bound the readable
  // prefix so the complete component (prefix + `-` + 8 digest chars) stays
  // within the common 255-character component limit; the digest still
  // disambiguates names that only differ past the truncation point.
  const repoDigest = _digest(parsed.repo);
  const cacheNameLimit = 255 - repoDigest.length - 1;
  return {
    name:
      (parsed.repo.match(/\//g)?.length ?? 0) > 1
        ? `${repoName.slice(0, cacheNameLimit)}-${repoDigest}`
        : repoName,
    version: parsed.ref,
    subdir: parsed.subdir,
    defaultDir: repoName,
    headers: {
      authorization: options.auth ? `Bearer ${options.auth}` : undefined,
      // https://gitlab.com/gitlab-org/gitlab/-/commit/50c11f278d18fe1f3fb12eb595067216bb58ade2
      "sec-fetch-mode": "same-origin",
    },
    url: `${gitlab}/${parsed.repo}/tree/${parsed.ref}${parsed.subdir}`,
    tar: `${gitlab}/${parsed.repo}/-/archive/${parsed.ref}.tar.gz`,
  };
};

export const bitbucket: TemplateProvider = (input, options) => {
  const parsed = parseGitURI(input);
  return {
    name: parsed.repo.replace("/", "-"),
    version: parsed.ref,
    subdir: parsed.subdir,
    headers: {
      authorization: options.auth ? `Bearer ${options.auth}` : undefined,
    },
    url: `https://bitbucket.com/${parsed.repo}/src/${parsed.ref}${parsed.subdir}`,
    tar: `https://bitbucket.org/${parsed.repo}/get/${parsed.ref}.tar.gz`,
  };
};

export const sourcehut: TemplateProvider = (input, options) => {
  const parsed = parseGitURI(input);
  return {
    name: parsed.repo.replace("/", "-"),
    version: parsed.ref,
    subdir: parsed.subdir,
    headers: {
      authorization: options.auth ? `Bearer ${options.auth}` : undefined,
    },
    url: `https://git.sr.ht/~${parsed.repo}/tree/${parsed.ref}/item${parsed.subdir}`,
    tar: `https://git.sr.ht/~${parsed.repo}/archive/${parsed.ref}.tar.gz`,
  };
};

export const providers: Record<string, TemplateProvider> = {
  http,
  https: http,
  git,
  github,
  gh: github,
  gitlab,
  bitbucket,
  sourcehut,
};
