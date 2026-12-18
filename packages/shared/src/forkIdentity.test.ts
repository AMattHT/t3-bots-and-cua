import { describe, expect, it, vi } from "vite-plus/test";

import { cliReleaseChannelOf, desktopUpdateChannelOf } from "./cliRelease.ts";
import {
  formatForkNightlyVersion,
  isTrustedReleaseFeed,
  resolveForkUpdateChannel,
  resolveReleaseRepository,
  shouldUsePrivateReleaseFeed,
  UPSTREAM_RELEASE_REPOSITORY,
} from "./forkIdentity.ts";
import { compareSemverVersions } from "./semver.ts";

const env = { T3BOT_RELEASE_REPOSITORY: "my-org/t3.fork_1" };

describe("fork releases", () => {
  it("allows only a GitHub owner/repo without path traversal or URL components", () => {
    expect(resolveReleaseRepository(env)).toEqual({
      owner: "my-org",
      repo: "t3.fork_1",
      fullName: env.T3BOT_RELEASE_REPOSITORY,
      isFork: true,
    });
    for (const value of ["", "a/b/c", "a/..", "./b", "a/b?x", "https://example.org/a/b", "a/b#c"]) {
      expect(resolveReleaseRepository({ T3BOT_RELEASE_REPOSITORY: value })).toEqual(
        resolveReleaseRepository({}),
      );
    }
    expect(
      resolveReleaseRepository({ T3BOT_RELEASE_REPOSITORY: UPSTREAM_RELEASE_REPOSITORY }).isFork,
    ).toBe(false);
  });

  it("routes the index, archive and checksums together without overriding a mirror", async () => {
    vi.stubEnv("T3BOT_RELEASE_REPOSITORY", env.T3BOT_RELEASE_REPOSITORY);
    vi.resetModules();
    try {
      const cli = await import("./cliRelease.ts");
      const page = "https://github.com/my-org/t3.fork_1/releases";
      expect(cli.CLI_RELEASES_PAGE_URL).toBe(page);
      expect(cli.cliReleaseIndexPageUrl(2, 5)).toBe(
        "https://api.github.com/repos/my-org/t3.fork_1/releases?per_page=5&page=2",
      );
      expect(cli.cliReleaseDownloadBaseUrl("1.0.0")).toBe(`${page}/download/v1.0.0`);
      expect(cli.cliReleaseAssetUrl("1.0.0", "SHA256SUMS")).toBe(
        `${page}/download/v1.0.0/SHA256SUMS`,
      );
      expect(
        cli.cliReleaseAssetUrl("1.0.0", "SHA256SUMS", "https://mirror.example/releases?key=a"),
      ).toBe("https://mirror.example/releases/v1.0.0/SHA256SUMS?key=a");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("keeps the public feed by default and ignores whitespace-only tokens", () => {
    expect(shouldUsePrivateReleaseFeed({})).toBe(false);
    expect(shouldUsePrivateReleaseFeed({ ...env, T3BOT_RELEASE_PRIVATE: "false" })).toBe(false);
    expect(shouldUsePrivateReleaseFeed({ GH_TOKEN: "  ", GITHUB_TOKEN: "\t" })).toBe(false);
  });

  it("opts into the private feed explicitly or through either GitHub token", () => {
    expect(shouldUsePrivateReleaseFeed({ T3BOT_RELEASE_PRIVATE: "true" })).toBe(true);
    expect(shouldUsePrivateReleaseFeed({ GH_TOKEN: "token" })).toBe(true);
    expect(shouldUsePrivateReleaseFeed({ GITHUB_TOKEN: "token" })).toBe(true);
  });

  it("recognizes only the upstream and configured GitHub feeds", () => {
    const feed = { provider: "github", owner: "my-org", repo: "t3.fork_1" };
    expect(isTrustedReleaseFeed(feed, env)).toBe(true);
    expect(isTrustedReleaseFeed({ ...feed, owner: "pingdotgg", repo: "t3code" }, env)).toBe(true);
    expect(isTrustedReleaseFeed({ ...feed, provider: "generic" }, env)).toBe(false);
    expect(isTrustedReleaseFeed({ ...feed, owner: "other" }, env)).toBe(false);
    expect(isTrustedReleaseFeed({ provider: "github" }, env)).toBe(false);
  });

  it("orders nightly builds numerically within the existing CLI and desktop tracks", () => {
    const version = formatForkNightlyVersion("0.1.0", "20261218", 10);
    expect(version).toBe("0.1.0-nightly.20261218.10");
    expect(cliReleaseChannelOf(version)).toBe("nightly");
    expect(desktopUpdateChannelOf(version)).toBe("nightly");
    expect(compareSemverVersions(version, "0.1.0-nightly.20261218.9")).toBeGreaterThan(0);
    expect(compareSemverVersions(version, "0.1.0")).toBeLessThan(0);
    expect(resolveForkUpdateChannel("0.1.0-preview.20261218.1")).toBe("preview");
    expect(resolveForkUpdateChannel("0.1.0")).toBe("stable");
  });
});
