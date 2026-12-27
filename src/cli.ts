#!/usr/bin/env node
import { relative } from "pathe";
import { defineCommand, runMain } from "citty";
import pkg from "../package.json" with { type: "json" };
import { downloadTemplate } from "./giget.ts";
import { startShell } from "./_utils.ts";

const mainCommand = defineCommand({
  meta: {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
  },
  args: {
    template: {
      type: "positional",
      required: true,
      description: "Template name or a URI describing provider, repository, subdir, and branch/ref",
    },
    dir: {
      type: "positional",
      description: "A relative or absolute path where to extract the template",
      required: false,
    },
    auth: {
      type: "string",
      description:
        "Custom Authorization token to use for downloading template. (Can be overridden with `GIGET_AUTH` environment variable)",
    },
    cwd: {
      type: "string",
      description: "Set current working directory to resolve dirs relative to it",
    },
    registry: {
      type: "string",
      description:
        "URL to a custom registry. (Can be overridden with `GIGET_REGISTRY` environment variable)",
    },
    "no-registry": {
      type: "boolean",
      description: "Disable registry lookup and functionality",
    },
    force: {
      type: "boolean",
      description: "Clone to existing directory even if exists",
    },
    forceClean: {
      type: "boolean",
      description: "Remove any existing directory or file recursively before cloning",
    },
    offline: {
      type: "boolean",
      description: "Do not attempt to download and use cached version",
    },
    preferOffline: {
      type: "boolean",
      description: "Use cache if exists otherwise try to download",
    },
    shell: {
      type: "boolean",
      description:
        "Open a new shell with the current working directory set to the cloned directory (experimental)",
    },
    install: {
      type: "boolean",
      description: "Install dependencies after cloning",
    },
    ignore: {
      type: "string",
      description:
        "Comma separated glob patterns of files to ignore (skip extracting). e.g. `--ignore pnpm-lock.yaml,*.md`",
    },
    verbose: {
      type: "boolean",
      description: "Show verbose debugging info",
    },
  },
  run: async ({ args }) => {
    if (args.verbose) {
      process.env.DEBUG = process.env.DEBUG || "true";
    }

    const ignore = (args.ignore || "")
      .split(",")
      .map((pattern) => pattern.trim())
      .filter(Boolean);

    let r: Awaited<ReturnType<typeof downloadTemplate>>;
    try {
      r = await downloadTemplate(args.template, {
        dir: args.dir,
        force: args.force,
        forceClean: args.forceClean,
        offline: args.offline,
        preferOffline: args.preferOffline,
        auth: args.auth,
        cwd: args.cwd,
        registry: args["no-registry"] ? false : args.registry,
        install: args.install,
        ignore: ignore.length > 0 ? ignore : undefined,
      });
    } catch (error) {
      if (args.verbose) {
        console.error(error);
      } else {
        const message =
          error instanceof Error
            ? error.message
            : `Failed to download ${args.template}: unknown error`;
        console.error(message);
      }

      process.exitCode = 1;
      return;
    }

    const _from = r.name || r.url;
    const _to = relative(process.cwd(), r.dir) || "./";
    console.log(`✨ Successfully cloned \`${_from}\` to \`${_to}\`\n`);

    if (args.shell) {
      startShell(r.dir);
    }
  },
});

runMain(mainCommand);
