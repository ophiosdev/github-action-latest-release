import { run, compareVersions, groupByVersion, type ReleaseOutput } from "../src/main"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { inputs, outputs, failure, api } = vi.hoisted(() => ({
  inputs: {} as Record<string, string>,
  outputs: {} as Record<string, string>,
  failure: { message: "" },
  api: {
    releases: [] as unknown[],
    releasePages: [] as unknown[][],
    releaseCalls: [] as { page?: number; per_page?: number }[],
    tags: [] as unknown[],
    tagPages: [] as unknown[][],
    tagCalls: [] as { page?: number; per_page?: number }[],
    throwUp: "",
    throwNonError: false as boolean,
  },
}))

vi.mock("@actions/core", () => ({
  getInput: (name: string) => inputs[name] ?? "",
  setOutput: (name: string, value: unknown) => {
    outputs[name] = String(value)
  },
  setFailed: (message: unknown) => {
    failure.message = String(message)
  },
  debug: () => {},
  info: () => {},
  warning: () => {},
}))

vi.mock("@octokit/rest", () => ({
  Octokit: class {
    repos = {
      listReleases: async (options: { page?: number; per_page?: number }) => {
        api.releaseCalls.push(options)
        if (api.throwUp) throw new Error(api.throwUp)
        if (api.throwNonError) throw "not an Error"
        return {
          data: api.releasePages[(options.page ?? 1) - 1] ?? api.releases,
        }
      },
      listTags: async (options: { page?: number; per_page?: number }) => {
        api.tagCalls.push(options)
        return { data: api.tagPages[(options.page ?? 1) - 1] ?? api.tags }
      },
    }
  },
}))

const release = (
  tag: string,
  id: number,
  extra: Partial<{ prerelease: boolean; draft: boolean; body: string }> = {},
) => ({
  tag_name: tag,
  id,
  body: `body of ${tag}`,
  url: `https://api.github.com/repos/owner/repo/releases/${id}`,
  assets_url: `https://api.github.com/repos/owner/repo/releases/${id}/assets`,
  prerelease: false,
  draft: false,
  ...extra,
})

describe("compareVersions", () => {
  it("compares numeric parts", () => {
    expect(compareVersions("1.19.1", "1.2.10")).toBeGreaterThan(0)
    expect(compareVersions("1.2.10", "1.19.1")).toBeLessThan(0)
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0)
  })

  it("falls back to text comparison when there are no numeric parts", () => {
    expect(compareVersions("a", "b")).toBeLessThan(0)
  })

  it("pads missing parts with zero", () => {
    expect(compareVersions("1.2.1", "1.2")).toBeGreaterThan(0)
  })

  it("ignores v prefixes", () => {
    expect(compareVersions("v1.10.0", "v1.2.0")).toBeGreaterThan(0)
    expect(compareVersions("v1.2.0", "v2.0.0")).toBeLessThan(0)
  })
})

describe("groupByVersion", () => {
  const versionOf = (x: { tag: string }) => x.tag
  const latestOf = (x: { tag: string; id: number }): ReleaseOutput => ({
    release: x.tag,
    id: String(x.id),
    description: "",
    url: "",
    assetsUrl: "",
  })

  const versions = ["2.2.5", "2.2.0", "2.0.0", "1.19.5", "1.19.1", "1.18.0"].map((tag, id) => ({
    tag,
    id,
  }))

  it("returns the latest release per major version, newest major first", () => {
    expect(groupByVersion(versions, "major", versionOf, latestOf).map((o) => o.release)).toEqual([
      "2.2.5",
      "1.19.5",
    ])
  })

  it("returns the latest release per major/minor version", () => {
    expect(groupByVersion(versions, "minor", versionOf, latestOf).map((o) => o.release)).toEqual([
      "2.2.5",
      "2.0.0",
      "1.19.5",
      "1.18.0",
    ])
  })

  it("returns the latest release per major/minor/patch version", () => {
    expect(groupByVersion(versions, "patch", versionOf, latestOf).map((o) => o.release)).toEqual([
      "2.2.5",
      "2.2.0",
      "2.0.0",
      "1.19.5",
      "1.19.1",
      "1.18.0",
    ])
  })

  it("handles v prefixes and unordered input", () => {
    const items = ["v1.2.0", "v1.10.0", "v0.9.9", "v1.9.1"].map((tag, id) => ({ tag, id }))
    expect(groupByVersion(items, "major", versionOf, latestOf).map((o) => o.release)).toEqual([
      "v1.10.0",
      "v0.9.9",
    ])
  })

  it("ignores entries without a version number", () => {
    expect(groupByVersion([{ tag: "latest" }], "major", versionOf, latestOf)).toEqual([])
  })

  it("returns an empty array for empty input", () => {
    expect(groupByVersion([], "major", versionOf, latestOf)).toEqual([])
  })

  it("picks the newest within one major version", () => {
    const items = ["1.1.0", "1.9.0", "1.3.0"].map((tag, id) => ({ tag, id }))
    expect(groupByVersion(items, "major", versionOf, latestOf).map((o) => o.release)).toEqual([
      "1.9.0",
    ])
  })

  it("sorts majors in descending order regardless of input order", () => {
    const items = ["0.1.0", "3.0.0", "2.9.9"].map((tag, id) => ({ tag, id }))
    expect(groupByVersion(items, "major", versionOf, latestOf).map((o) => o.release)).toEqual([
      "3.0.0",
      "2.9.9",
      "0.1.0",
    ])
  })
})

describe("run", () => {
  beforeEach(() => {
    for (const key of Object.keys(inputs)) delete inputs[key]
    for (const key of Object.keys(outputs)) delete outputs[key]
    failure.message = ""
    api.releases = []
    api.releasePages = []
    api.releaseCalls = []
    api.tags = []
    api.tagPages = []
    api.tagCalls = []
    api.throwUp = ""
    api.throwNonError = false
    inputs.repository = "owner/repo"
  })

  it("outputs the first release after applying default filters", async () => {
    api.releases = [
      release("2.0.0", 100),
      release("9.9.9", 300, { draft: true }),
      release("8.8.8", 200, { prerelease: true }),
    ]
    await run()
    expect(outputs.release).toBe("2.0.0")
    expect(outputs.id).toBe("100")
    expect(outputs.description).toBe("body of 2.0.0")
    expect(outputs.url).toContain("/releases/100")
    expect(outputs.assetsUrl).toContain("/releases/100/assets")
  })

  it("includes drafts and prereleases when requested", async () => {
    inputs.includeDrafts = "true"
    inputs.includePreReleases = "true"
    api.releases = [release("2.0.0-beta1", 200, { prerelease: true }), release("1.0.0", 100)]
    await run()
    expect(outputs.release).toBe("2.0.0-beta1")
  })

  it("applies excludes and includes filters", async () => {
    inputs.excludes = "^v0"
    inputs.includes = "beta"
    api.releases = [release("1.0.0", 100), release("v0.9.0", 90), release("2.0.0-beta1", 50)]
    await run()
    expect(outputs.release).toBe("2.0.0-beta1")
  })

  it("emits a JSON array with the latest release per major version", async () => {
    inputs.groupBy = "major"
    api.releases = [
      release("2.2.5", 1001),
      release("2.2.0", 1000, { draft: true }),
      release("2.0.0", 950),
      release("1.19.5", 900),
      release("1.19.1", 850, { prerelease: true }),
      release("1.18.0", 800),
    ]
    await run()
    const grouped = JSON.parse(outputs.release) as ReleaseOutput[]
    expect(grouped).toEqual([
      {
        release: "2.2.5",
        id: "1001",
        description: "body of 2.2.5",
        url: "https://api.github.com/repos/owner/repo/releases/1001",
        assetsUrl: "https://api.github.com/repos/owner/repo/releases/1001/assets",
      },
      {
        release: "1.19.5",
        id: "900",
        description: "body of 1.19.5",
        url: "https://api.github.com/repos/owner/repo/releases/900",
        assetsUrl: "https://api.github.com/repos/owner/repo/releases/900/assets",
      },
    ])
    expect(outputs.id).toBeUndefined()
  })

  it("emits the latest release per minor version", async () => {
    inputs.groupBy = "minor"
    api.releases = [
      release("2.2.5", 1001),
      release("2.2.0", 1000),
      release("2.0.0", 950),
      release("1.19.5", 900),
      release("1.19.1", 850),
      release("1.18.0", 800),
    ]
    await run()
    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((o) => o.release)).toEqual([
      "2.2.5",
      "2.0.0",
      "1.19.5",
      "1.18.0",
    ])
  })

  it("emits the latest release per patch version", async () => {
    inputs.groupBy = "patch"
    api.releases = [release("2.2.5", 1001), release("2.2.0", 1000), release("1.19.5", 900)]
    await run()
    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((o) => o.release)).toEqual([
      "2.2.5",
      "2.2.0",
      "1.19.5",
    ])
  })

  it.each(["v1.0.0", "1.0.0", "V1.0.0"])(
    "returns SemVer releases newer than %s, sorted newest first",
    async (since) => {
      inputs.releasesSince = since
      api.releases = [
        release("v1.12.0", 120),
        release("v1.10.10", 110),
        release("V1.10.8", 108),
        release("v1.10.5", 105),
        release("v1.10.0", 100),
        release("latest", 1),
      ]

      await run()

      expect(JSON.parse(outputs.release)).toEqual([
        {
          release: "v1.12.0",
          id: "120",
          description: "body of v1.12.0",
          url: "https://api.github.com/repos/owner/repo/releases/120",
          assetsUrl: "https://api.github.com/repos/owner/repo/releases/120/assets",
        },
        {
          release: "v1.10.10",
          id: "110",
          description: "body of v1.10.10",
          url: "https://api.github.com/repos/owner/repo/releases/110",
          assetsUrl: "https://api.github.com/repos/owner/repo/releases/110/assets",
        },
        {
          release: "V1.10.8",
          id: "108",
          description: "body of V1.10.8",
          url: "https://api.github.com/repos/owner/repo/releases/108",
          assetsUrl: "https://api.github.com/repos/owner/repo/releases/108/assets",
        },
        {
          release: "v1.10.5",
          id: "105",
          description: "body of v1.10.5",
          url: "https://api.github.com/repos/owner/repo/releases/105",
          assetsUrl: "https://api.github.com/repos/owner/repo/releases/105/assets",
        },
        {
          release: "v1.10.0",
          id: "100",
          description: "body of v1.10.0",
          url: "https://api.github.com/repos/owner/repo/releases/100",
          assetsUrl: "https://api.github.com/repos/owner/repo/releases/100/assets",
        },
      ])
      expect(outputs.id).toBeUndefined()
      expect(outputs.description).toBeUndefined()
      expect(outputs.url).toBeUndefined()
      expect(outputs.assetsUrl).toBeUndefined()
      expect(failure.message).toBe("")
    },
  )

  it("returns an empty array without falling back when releases are not newer", async () => {
    inputs.releasesSince = "1.12.0"
    inputs.fallbackToTags = "true"
    api.releases = [release("v1.10.0", 100), release("v1.12.0", 120)]
    api.tags = [{ name: "v2.0.0", commit: { sha: "sha2", url: "https://u/v2.0.0" } }]

    await run()

    expect(outputs.release).toBe("[]")
    expect(failure.message).toBe("")
    expect(api.tagCalls).toEqual([])
  })

  it("keeps newer releases after an older backport in API order", async () => {
    inputs.releasesSince = "v1.10.5"
    api.releases = [
      release("v1.12.0", 120),
      release("v1.10.4", 104),
      release("v1.11.0", 110),
    ]

    await run()

    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((item) => item.release)).toEqual([
      "v1.12.0",
      "v1.11.0",
    ])
  })

  it("paginates releases and checks all pages in SemVer order", async () => {
    inputs.releasesSince = "v1.10.0"
    api.releasePages = [
      [
        release("v1.12.0", 120),
        ...Array.from({ length: 99 }, (_, index) => release(`v1.9.${index}`, index)),
      ],
      [release("v1.10.10", 200), release("v1.10.0", 201)],
    ]

    await run()

    const versions = (JSON.parse(outputs.release) as ReleaseOutput[]).map((item) => item.release)
    expect(versions).toEqual(["v1.12.0", "v1.10.10"])
    expect(api.releaseCalls.map(({ page, per_page }) => [page, per_page])).toEqual([
      [1, 100],
      [2, 100],
    ])
  })

  it("filters before grouping and applies release filters with releasesSince", async () => {
    inputs.releasesSince = "v1.3.0"
    inputs.includes = "^v1\\."
    inputs.excludes = "skip"
    inputs.includeDrafts = "true"
    inputs.includePreReleases = "true"
    inputs.groupBy = "minor"
    api.releases = [
      release("v1.3.0", 130),
      release("v1.3.5", 135, { draft: true }),
      release("v1.4.0-beta.1", 140, { prerelease: true }),
      release("v1.5.0-skip", 150),
      release("v2.0.0", 200),
    ]

    await run()

    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((item) => item.release)).toEqual([
      "v1.4.0-beta.1",
      "v1.3.5",
    ])
    expect(outputs.id).toBeUndefined()
  })

  it("excludes SemVer prerelease tags unless includePreReleases is enabled", async () => {
    inputs.releasesSince = "1.0.0"
    api.releases = [
      release("v2.0.0-beta.1", 200),
      release("v1.9.0", 190),
      release("v3.0.0", 300, { draft: true }),
    ]

    await run()

    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((item) => item.release)).toEqual([
      "v1.9.0",
    ])
  })

  it("accepts whitespace as an empty releasesSince input", async () => {
    inputs.releasesSince = "   "
    api.releases = [release("1.0.0", 100)]

    await run()

    expect(outputs.release).toBe("1.0.0")
    expect(outputs.id).toBe("100")
    expect(api.releaseCalls).toEqual([{ owner: "owner", repo: "repo" }])
  })

  it.each(["v1.2", "v 1.2.3"])(
    "fails cleanly for invalid releasesSince value %s",
    async (value) => {
      inputs.releasesSince = value

      await run()

      expect(failure.message).toBe(
        `Invalid releasesSince value "${value}". Expected a SemVer version.`,
      )
      expect(api.releaseCalls).toEqual([])
    },
  )

  it("paginates and filters tag fallback when releasesSince is set", async () => {
    inputs.releasesSince = "v1.0.0"
    inputs.fallbackToTags = "true"
    api.tagPages = [
      Array.from({ length: 100 }, (_, index) => ({
        name: `v1.0.${index + 1}`,
        commit: { sha: `sha${index + 1}`, url: `https://u/v1.0.${index + 1}` },
      })),
      [
        { name: "v2.0.0", commit: { sha: "sha200", url: "https://u/v2.0.0" } },
        { name: "v1.0.0", commit: { sha: "sha100", url: "https://u/v1.0.0" } },
        { name: "latest", commit: { sha: "sha0", url: "https://u/latest" } },
      ],
    ]

    await run()

    const releases = JSON.parse(outputs.release) as ReleaseOutput[]
    expect(releases[0]).toEqual({
      release: "v2.0.0",
      id: "sha200",
      description: "",
      url: "https://u/v2.0.0",
      assetsUrl: "",
    })
    expect(releases).toHaveLength(101)
    expect(api.tagCalls.map(({ page, per_page }) => [page, per_page])).toEqual([
      [1, 100],
      [2, 100],
    ])
    expect(outputs.id).toBeUndefined()
    expect(failure.message).toBe("")
  })

  it("falls back to the latest tag and supports grouping there too", async () => {
    inputs.fallbackToTags = "true"
    inputs.groupBy = "major"
    api.tags = [
      { name: "v1.10.0", commit: { sha: "sha2", url: "https://u/v1.10.0" } },
      { name: "v1.2.0", commit: { sha: "sha1", url: "https://u/v1.2.0" } },
      { name: "v0.9.9", commit: { sha: "sha0", url: "https://u/v0.9.9" } },
    ]
    await run()
    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((o) => o.release)).toEqual([
      "v1.10.0",
      "v0.9.9",
    ])
  })

  it("falls back to the latest tag without grouping", async () => {
    inputs.fallbackToTags = "true"
    api.tags = [
      { name: "v1.10.0", commit: { sha: "sha2", url: "https://u/v1.10.0" } },
      { name: "v1.2.0", commit: { sha: "sha1", url: "https://u/v1.2.0" } },
    ]
    await run()
    expect(outputs.release).toBe("v1.10.0")
    expect(outputs.id).toBe("sha2")
    expect(outputs.description).toBe("")
    expect(outputs.url).toBe("https://u/v1.10.0")
    expect(outputs.assetsUrl).toBe("")
  })

  it("groups fallback tags by minor version", async () => {
    inputs.fallbackToTags = "true"
    inputs.groupBy = "minor"
    api.tags = [
      { name: "v2.2.5", commit: { sha: "sha25", url: "https://u/v2.2.5" } },
      { name: "v2.2.0", commit: { sha: "sha20", url: "https://u/v2.2.0" } },
      { name: "v2.0.0", commit: { sha: "sha00", url: "https://u/v2.0.0" } },
      { name: "v1.19.5", commit: { sha: "sha195", url: "https://u/v1.19.5" } },
      { name: "v1.19.1", commit: { sha: "sha191", url: "https://u/v1.19.1" } },
    ]
    await run()
    expect((JSON.parse(outputs.release) as ReleaseOutput[]).map((o) => o.release)).toEqual([
      "v2.2.5",
      "v2.0.0",
      "v1.19.5",
    ])
  })

  it("rejects an unsupported groupBy value", async () => {
    inputs.groupBy = "build"
    await run()
    expect(failure.message).toBe(
      'Invalid groupBy value "build". Expected one of: major, minor, patch.',
    )
  })

  it("still works when excludes regex is invalid", async () => {
    inputs.excludes = "["
    api.releases = [release("1.0.0", 100)]
    await run()
    expect(outputs.release).toBe("1.0.0")
  })

  it("still works when includes regex is invalid", async () => {
    inputs.includes = "["
    api.releases = [release("1.0.0", 100)]
    await run()
    expect(outputs.release).toBe("1.0.0")
  })

  it("fails on invalid repository format", async () => {
    inputs.repository = "nodash"
    await run()
    expect(failure.message).toBe("Invalid repository format. Owner or repo is empty.")
  })

  it("fails on empty repository", async () => {
    inputs.repository = ""
    await run()
    expect(failure.message).toBe("Invalid repository format. Owner or repo is empty.")
  })

  it("fails when the owner is only whitespace", async () => {
    inputs.repository = "   /repo"
    await run()
    expect(failure.message).toBe("Invalid repository format. Owner or repo is empty.")
  })

  it("fails when the repository name is only whitespace", async () => {
    inputs.repository = "owner/   "
    await run()
    expect(failure.message).toBe("Invalid repository format. Owner or repo is empty.")
  })

  it("authenticates with the token when set", async () => {
    inputs.token = "token-value"
    api.releases = [release("1.0.0", 100)]
    await run()
    expect(outputs.release).toBe("1.0.0")
  })

  it("fails when no releases match and fallback is off", async () => {
    inputs.excludes = "^1\\.0\\.0$"
    api.releases = [release("1.0.0", 100)]
    await run()
    expect(failure.message).toBe("No releases found after applying filters")
  })

  it("filters tags with excludes and includes on fallback", async () => {
    inputs.fallbackToTags = "true"
    inputs.excludes = "^v0"
    inputs.includes = "beta"
    api.tags = [
      { name: "v1.10.0", commit: { sha: "sha2", url: "https://u/v1.10.0" } },
      { name: "v0.9.0", commit: { sha: "sha0", url: "https://u/v0.9.0" } },
      { name: "1.0.0", commit: { sha: "shax", url: "https://u/1.0.0" } },
      { name: "v2.0.0-beta1", commit: { sha: "sha3", url: "https://u/v2.0.0-beta1" } },
    ]
    await run()
    expect(outputs.release).toBe("v2.0.0-beta1")
  })

  it("fails when all tags are filtered out on fallback", async () => {
    inputs.fallbackToTags = "true"
    inputs.excludes = "^v1"
    api.tags = [{ name: "v1.0.0", commit: { sha: "sha1", url: "https://u/v1.0.0" } }]
    await run()
    expect(failure.message).toBe("No releases or tags found after applying filters")
  })

  it("fails with the error message when the API call fails", async () => {
    api.throwUp = "API rate limit exceeded"
    await run()
    expect(failure.message).toBe("API rate limit exceeded")
  })

  it("does not report non-Error thrown values as failures", async () => {
    api.throwNonError = true
    await run()
    expect(failure.message).toBe("")
  })
})
