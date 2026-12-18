#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { run } from "../scenarios/shell.ts";

const nightly = /^v\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;
const Metadata = Schema.Struct({
  upstream: Schema.Struct({
    repository: Schema.String,
    branch: Schema.String,
    tag: Schema.String,
    commit: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
    syncedAt: Schema.String,
  }),
  fork: Schema.JsonObject,
});
const decodeMetadata = Schema.decodeUnknownEffect(Schema.fromJsonString(Metadata));

class SyncError extends Schema.TaggedError<SyncError>()("SyncError", {
  reason: Schema.Literals([
    "no-nightly",
    "unrelated-or-older-tag",
    "merge-failed",
    "branch-in-use",
  ]),
}) {
  override get message() {
    return `Cannot sync upstream (${this.reason}).`;
  }
}

class MergeConflict extends Schema.TaggedError<MergeConflict>()("MergeConflict", {
  count: Schema.Int,
}) {
  override readonly [Runtime.errorExitCode] = 2;

  override get message() {
    return `Upstream merge has ${this.count} conflicted paths. See the sync report.`;
  }
}

export function latestNightlyTag(tags: ReadonlyArray<string>) {
  return tags.filter((tag) => nightly.test(tag)).sort((a, b) => compareSemverVersions(b, a))[0];
}

export function updateMetadata(
  metadata: typeof Metadata.Type,
  tag: string,
  commit: string,
  syncedAt: string,
) {
  const upstreamCore = /^v(\d+\.\d+\.\d+)-/.exec(tag)?.[1];
  const currentForkVersion = typeof metadata.fork.version === "string" ? metadata.fork.version : "";
  const nextForkVersion =
    upstreamCore &&
    (!/^\d+\.\d+\.\d+$/.test(currentForkVersion) ||
      compareSemverVersions(upstreamCore, currentForkVersion) > 0)
      ? upstreamCore
      : metadata.fork.version;
  return (
    JSON.stringify(
      {
        ...metadata,
        upstream: { ...metadata.upstream, tag, commit, syncedAt },
        fork: { ...metadata.fork, version: nextForkVersion },
      },
      null,
      2,
    ) + "\n"
  );
}

export function syncReport(input: {
  readonly tag: string;
  readonly commit: string;
  readonly branch: string;
  readonly status: "Up to date" | "Merged" | "Dry run" | "Conflicts" | "Verification failed";
  readonly files: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<string>;
}) {
  const list = (files: ReadonlyArray<string>) =>
    files.length === 0
      ? "None"
      : files
          .map((file) => `- \`${JSON.stringify(file).slice(1, -1).replaceAll("`", "\\u0060")}\``)
          .join("\n");
  return (
    [
      `# Upstream sync — ${input.status}`,
      `Nightly \`${input.tag}\` (\`${input.commit}\`)`,
      `Candidate \`${input.branch}\``,
      `## Conflicts (${input.conflicts.length})`,
      list(input.conflicts),
      `## Changed upstream files (${input.files.length})`,
      list(input.files),
    ].join("\n\n") + "\n"
  );
}

const flags = {
  tag: Flag.String("tag").pipe(
    Flag.withSchema(Schema.String.check(Schema.isPattern(nightly))),
    Flag.optional,
  ),
  branch: Flag.String("branch").pipe(
    Flag.withSchema(Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/))),
    Flag.optional,
  ),
  dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
  report: Flag.String("report").pipe(Flag.optional),
  skipChecks: Flag.Boolean("skip-checks").pipe(Flag.withDefault(false)),
};

const git = Effect.fn("T3Bot.git")(function* (cwd: string, ...args: string[]) {
  return (yield* run("git", args, { cwd })).stdout.trimEnd();
});

export const sync = Effect.fn("T3Bot.sync")(function* (
  options: Command.Command.Config.Infer<typeof flags>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* git(".", "rev-parse", "--show-toplevel");
  const metadata = yield* decodeMetadata(yield* fs.readFileString(path.join(root, "t3bot.json")));
  const tag = Option.isSome(options.tag)
    ? options.tag.value
    : latestNightlyTag(
        (yield* git(root, "ls-remote", "--tags", "--refs", "upstream", "v*-nightly.*"))
          .split("\n")
          .map((line) => line.split("refs/tags/")[1] ?? ""),
      );
  if (!tag) return yield* new SyncError({ reason: "no-nightly" });

  const cwd = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(root),
    prefix: "t3bot-sync-",
  });
  yield* Effect.acquireRelease(
    git(root, "worktree", "add", "--quiet", "--detach", cwd, "HEAD"),
    () => git(root, "worktree", "remove", "--force", cwd).pipe(Effect.orDie),
  );
  yield* git(cwd, "fetch", "--no-tags", "upstream", `refs/tags/${tag}`);
  const commit = yield* git(cwd, "rev-parse", "FETCH_HEAD^{commit}");
  const branch = Option.getOrElse(options.branch, () => `t3bot/sync/${commit.slice(0, 12)}`);
  yield* git(cwd, "check-ref-format", "--branch", branch);
  const previous = metadata.upstream.commit;
  const files = (yield* git(cwd, "diff", "--name-only", "-z", "--no-renames", previous, commit))
    .split("\0")
    .filter(Boolean);
  const report = Effect.fn("T3Bot.report")(function* (
    status: Parameters<typeof syncReport>[0]["status"],
    conflicts: string[] = [],
  ) {
    const markdown = syncReport({ tag, commit, branch, status, files, conflicts });
    if (Option.isSome(options.report)) yield* fs.writeFileString(options.report.value, markdown);
    yield* Console.log(markdown);
  });

  if (commit === previous) return yield* report("Up to date");
  if (
    (yield* run("git", ["merge-base", "--is-ancestor", previous, commit], {
      cwd,
      allowExit: [0, 1],
    })).exitCode !== 0
  ) {
    return yield* new SyncError({ reason: "unrelated-or-older-tag" });
  }
  const merge = yield* run("git", ["merge", "--no-ff", "--no-commit", commit], {
    cwd,
    allowExit: [0, 1],
  });
  if (merge.exitCode !== 0) {
    const conflicts = (yield* git(cwd, "diff", "--name-only", "-z", "--diff-filter=U"))
      .split("\0")
      .filter(Boolean);
    if (!conflicts.length) return yield* new SyncError({ reason: "merge-failed" });
    yield* report("Conflicts", conflicts);
    return yield* new MergeConflict({ count: conflicts.length });
  }

  const file = path.join(cwd, "t3bot.json");
  const merged = yield* decodeMetadata(yield* fs.readFileString(file));
  yield* fs.writeFileString(
    file,
    updateMetadata(merged, tag, commit, DateTime.formatIsoDateUtc(yield* DateTime.now)),
  );
  yield* git(cwd, "add", "--", "t3bot.json");
  if (!options.skipChecks) {
    yield* run("vp", ["i", "--frozen-lockfile"], { cwd, echo: true }).pipe(
      Effect.andThen(run("node", ["scripts/t3bot/verify-fork.ts"], { cwd, echo: true })),
      Effect.tapError(() => report("Verification failed")),
    );
  }
  if (options.dryRun) return yield* report("Dry run");

  const prefix = "chore: sync upstream ";
  const existing = yield* git(cwd, "branch", "--list", "--format=%(refname:short)", branch);
  if (existing) {
    const prior = yield* git(cwd, "log", "-1", "--format=%s", `refs/heads/${branch}`);
    if (!prior.startsWith(prefix) || !nightly.test(prior.slice(prefix.length))) {
      return yield* new SyncError({ reason: "branch-in-use" });
    }
  }
  yield* git(cwd, "commit", "-m", prefix + tag);
  yield* git(cwd, "branch", "--force", branch, "HEAD");
  yield* report("Merged");
}, Effect.scoped);

if (import.meta.main) {
  Command.run(Command.make("sync-upstream", flags, sync), { version: "0.1.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
