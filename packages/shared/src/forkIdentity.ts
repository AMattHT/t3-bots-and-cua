import metadata from "../../../t3bot.json" with { type: "json" };

export const UPSTREAM_RELEASE_REPOSITORY = "pingdotgg/t3code";

type Environment = Readonly<Record<string, string | undefined>>;

const defaultEnvironment = (): Environment => (typeof process === "undefined" ? {} : process.env);

function validRepository(name: string | undefined) {
  return name &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name) &&
    !name.split("/").some((part) => part === "." || part === "..")
    ? name
    : undefined;
}

export function resolveReleaseRepository(env: Environment = defaultEnvironment()) {
  const fullName =
    validRepository(env.T3BOT_RELEASE_REPOSITORY) ??
    validRepository(metadata.fork.releaseRepository) ??
    UPSTREAM_RELEASE_REPOSITORY;
  const [owner = "", repo = ""] = fullName.split("/");
  return { owner, repo, fullName, isFork: fullName !== UPSTREAM_RELEASE_REPOSITORY } as const;
}

export const FORK_RELEASE_REPOSITORY = resolveReleaseRepository().fullName;

export function shouldUsePrivateReleaseFeed(env: Environment = defaultEnvironment()): boolean {
  return (
    env.T3BOT_RELEASE_PRIVATE === "true" ||
    Boolean(env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim())
  );
}

export function resolveForkUpdateChannel(version: string) {
  const channel = /^[^-+]+-(nightly|preview)\.\d{8}\.\d+$/.exec(version)?.[1];
  return channel === "nightly" || channel === "preview" ? channel : "stable";
}

export function formatForkNightlyVersion(
  forkBaseVersion: string,
  dateYyyymmdd: string,
  buildNumber: number,
) {
  return `${forkBaseVersion}-nightly.${dateYyyymmdd}.${buildNumber}`;
}

export function isTrustedReleaseFeed(
  feed: { readonly provider?: string; readonly owner?: string; readonly repo?: string },
  env?: Environment,
) {
  if (feed.provider !== "github" || !feed.owner || !feed.repo) return false;
  const fullName = `${feed.owner}/${feed.repo}`;
  return (
    fullName === UPSTREAM_RELEASE_REPOSITORY || fullName === resolveReleaseRepository(env).fullName
  );
}
