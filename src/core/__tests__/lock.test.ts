import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { readLock, writeLock } from "../lock.js";

describe("lock file", () => {
    let rootDir: string;

    beforeEach(async () => {
        rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "astp-lock-"));
    });

    afterEach(async () => {
        await fs.rm(rootDir, { recursive: true, force: true });
    });

    it("returns an empty lock when missing and round-trips valid state", async () => {
        await expect(readLock(rootDir)).resolves.toEqual({ schemaVersion: 2, bundles: {} });
        const lock = {
            schemaVersion: 2 as const,
            bundles: {
                core: {
                    source: "fozy-labs/astp",
                    declined: ["skills/b", "skills/a"],
                    units: { "skills/a": { kind: "skill" as const, version: "1.0.0", hash: "abc" } },
                },
            },
        };
        await writeLock(rootDir, lock);
        await expect(readLock(rootDir)).resolves.toEqual({
            schemaVersion: 2,
            bundles: {
                core: {
                    source: "fozy-labs/astp",
                    declined: ["skills/a", "skills/b"],
                    units: { "skills/a": { kind: "skill", version: "1.0.0", hash: "abc" } },
                },
            },
        });
    });

    it("migrates schema 1 and round-trips primary and external ref commits in schema 2", async () => {
        const lockPath = path.join(rootDir, "astp.lock");
        await fs.writeFile(
            lockPath,
            JSON.stringify({
                schemaVersion: 1,
                bundles: {
                    core: {
                        source: "gh:o/r#main",
                        declined: [],
                        units: { "rules/a.md": { kind: "file", version: "1.0.0", hash: "h" } },
                    },
                },
            }),
        );
        expect((await readLock(rootDir)).schemaVersion).toBe(2);

        const lock = await readLock(rootDir);
        lock.bundles.core!.resolvedCommit = "0123456789abcdef0123456789abcdef01234567";
        lock.bundles.core!.units["skills/external"] = {
            kind: "skill",
            version: "1.0.0",
            hash: "h",
            ref: {
                source: "gh:o/external#main",
                resolvedCommit: "fedcba9876543210fedcba9876543210fedcba98",
            },
        };
        await writeLock(rootDir, lock);

        const written = JSON.parse(await fs.readFile(lockPath, "utf8"));
        expect(written.schemaVersion).toBe(2);
        expect(written.bundles.core.resolvedCommit).toBe("0123456789abcdef0123456789abcdef01234567");
        expect(written.bundles.core.units["skills/external"].ref).toEqual({
            source: "gh:o/external#main",
            resolvedCommit: "fedcba9876543210fedcba9876543210fedcba98",
        });
        await expect(readLock(rootDir)).resolves.toEqual(lock);
    });

    it.each(["not-a-sha", 5, null])("rejects an invalid resolvedCommit %j", async (resolvedCommit) => {
        await fs.writeFile(
            path.join(rootDir, "astp.lock"),
            JSON.stringify({
                schemaVersion: 2,
                bundles: {
                    core: {
                        source: "gh:o/r#main",
                        resolvedCommit,
                        declined: [],
                        units: {},
                    },
                },
            }),
        );
        await expect(readLock(rootDir)).rejects.toThrow("bundle 'core'.resolvedCommit must be a full commit SHA");
    });

    it("rejects malformed JSON and invalid field types with the absolute path", async () => {
        const lockPath = path.join(rootDir, "astp.lock");
        await fs.writeFile(lockPath, "{");
        await expect(readLock(rootDir)).rejects.toThrow(`Invalid lock file ${lockPath}:`);
        await fs.writeFile(lockPath, JSON.stringify({ schemaVersion: 1, bundles: { core: { source: 1 } } }));
        await expect(readLock(rootDir)).rejects.toThrow("bundle 'core'.source must be a string");
    });

    it.each([
        ["unit path", "core", "../../outside", "safe relative path"],
        ["unit path", "core", "agents/a:b.md", "safe relative path"],
        ["bundle key", "C:", "agents/a.md", "bundle key must be a safe name"],
    ])("rejects an unsafe %s (%s, %s)", async (_label, bundleName, unitPath, message) => {
        const lockPath = path.join(rootDir, "astp.lock");
        await fs.writeFile(
            lockPath,
            JSON.stringify({
                schemaVersion: 1,
                bundles: {
                    [bundleName]: {
                        source: "repo",
                        declined: [],
                        units: { [unitPath]: { kind: "file", version: "1.0.0", hash: "abc" } },
                    },
                },
            }),
        );
        await expect(readLock(rootDir)).rejects.toThrow(message);
    });

    it("keeps prototype-named bundles, units and blocks as plain data through a round trip", async () => {
        const lockPath = path.join(rootDir, "astp.lock");
        const unit = { kind: "file", version: "1.0.0", hash: "h", blocks: { "constructor#constructor": "b" } };
        const json = JSON.stringify({
            schemaVersion: 2,
            bundles: {
                ["__proto__"]: {
                    source: "repo",
                    declined: [],
                    units: { constructor: { ...unit, declinedBlocks: [] } },
                },
            },
        });
        await fs.writeFile(lockPath, json);

        const lock = await readLock(rootDir);
        const bundle = lock.bundles["__proto__"]!;
        expect(Object.keys(lock.bundles)).toEqual(["__proto__"]);
        expect(lock.bundles["toString"]).toBeUndefined();
        expect(bundle.units["toString"]).toBeUndefined();
        expect(bundle.units["constructor"]!.blocks!["toString"]).toBeUndefined();

        await writeLock(rootDir, lock);
        expect(JSON.parse(await fs.readFile(lockPath, "utf8"))).toEqual(JSON.parse(json));
        await expect(readLock(rootDir)).resolves.toEqual(lock);
    });

    it("rejects unknown schema versions", async () => {
        const lockPath = path.join(rootDir, "astp.lock");
        await fs.writeFile(lockPath, JSON.stringify({ schemaVersion: 3, bundles: {} }));
        await expect(readLock(rootDir)).rejects.toThrow(
            `Unsupported lock schema version 3 in ${lockPath}. Update astp CLI.`,
        );
    });

    it("writes stable sorted output, removes its temporary file, and removes an empty lock", async () => {
        await writeLock(rootDir, {
            schemaVersion: 1,
            bundles: {
                z: {
                    source: "repo",
                    declined: ["z", "a", "a"],
                    units: {
                        z: { kind: "file", version: "1.0.0", hash: "z" },
                        a: { kind: "skill", version: "1.0.0", hash: "a" },
                    },
                },
                a: { source: "repo", declined: [], units: {} },
            },
        });
        const contents = await fs.readFile(path.join(rootDir, "astp.lock"), "utf8");
        expect(contents.indexOf('"bundles"')).toBeLessThan(contents.indexOf('"schemaVersion"'));
        expect(contents.indexOf('"a"')).toBeLessThan(contents.indexOf('"z"'));
        expect(contents.indexOf('"hash"')).toBeLessThan(contents.indexOf('"kind"'));
        expect(contents.indexOf('"kind"')).toBeLessThan(contents.indexOf('"version"'));
        expect(contents).toContain('"declined": [\n        "a",\n        "z"\n      ]');
        expect((await fs.readdir(rootDir)).filter((name) => name.startsWith("astp.lock.tmp-"))).toEqual([]);

        await writeLock(rootDir, { schemaVersion: 1, bundles: {} });
        await expect(fs.access(path.join(rootDir, "astp.lock"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("round-trips sorted proxy refs", async () => {
        await writeLock(rootDir, {
            schemaVersion: 1,
            bundles: {
                core: {
                    source: "repo",
                    declined: [],
                    units: {},
                    refs: {
                        "core/skills/z": { version: "1.0.0", hash: "z" },
                        "core/skills/a": { version: "1.0.0", hash: "a" },
                    },
                },
            },
        });

        const lock = await readLock(rootDir);
        expect(Object.keys(lock.bundles.core!.refs!)).toEqual(["core/skills/a", "core/skills/z"]);
        expect(lock.bundles.core!.refs!["core/skills/a"]).toEqual({ version: "1.0.0", hash: "a" });
    });

    it("rejects malformed proxy refs", async () => {
        await fs.writeFile(
            path.join(rootDir, "astp.lock"),
            JSON.stringify({
                schemaVersion: 1,
                bundles: {
                    core: {
                        source: "repo",
                        declined: [],
                        units: {},
                        refs: { "../outside": { version: "1.0.0", hash: "a" } },
                    },
                },
            }),
        );
        await expect(readLock(rootDir)).rejects.toThrow(/Invalid lock file/);
    });
});

describe("lock block fields", () => {
    let rootDir: string;

    beforeEach(async () => {
        rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "astp-lock-blocks-"));
    });

    afterEach(async () => {
        await fs.rm(rootDir, { recursive: true, force: true });
    });

    it("preserves opaque legacy block fields unchanged on write", async () => {
        await writeLock(rootDir, {
            schemaVersion: 2,
            bundles: {
                core: {
                    source: "repo",
                    declined: [],
                    units: {
                        "rules/x.md": {
                            kind: "file",
                            version: "1.0.0",
                            hash: "abc",
                            blocks: { "rules/x.md#b": "2", "rules/x.md#a": "1" },
                            declinedBlocks: ["rules/x.md#c", "rules/x.md#c"],
                            keptBlocks: ["rules/x.md#b", "rules/x.md#a", "rules/x.md#b"],
                        },
                    },
                },
            },
        });
        const lock = await readLock(rootDir);
        const unit = lock.bundles.core!.units["rules/x.md"]!;
        expect(Object.keys(unit.blocks!)).toEqual(["rules/x.md#b", "rules/x.md#a"]);
        expect(unit.declinedBlocks).toEqual(["rules/x.md#c", "rules/x.md#c"]);
        expect(unit.keptBlocks).toEqual(["rules/x.md#b", "rules/x.md#a", "rules/x.md#b"]);
    });

    it.each([
        ["blocks without declinedBlocks", { blocks: { "a/b.md#x": "h" } }],
        ["declinedBlocks without blocks", { declinedBlocks: ["a/b.md#x"] }],
        ["keptBlocks without the paired fields", { keptBlocks: ["a/b.md#x"] }],
        ["non-object blocks", { blocks: [] }],
        ["non-hash block value", { blocks: { "a/b.md#x": 5 }, declinedBlocks: [] }],
        ["block key without a path and name", { blocks: { "opaque key": "h" }, declinedBlocks: [] }],
        ["unsafe block path", { blocks: { "../x.md#a": "h" }, declinedBlocks: [] }],
        ["non-string declinedBlocks entry", { blocks: {}, declinedBlocks: [3] }],
        ["invalid declined block name", { blocks: {}, declinedBlocks: ["a/b.md#X"] }],
        ["non-array keptBlocks", { blocks: {}, declinedBlocks: [], keptBlocks: "a/b.md#x" }],
        ["non-string keptBlocks entry", { blocks: {}, declinedBlocks: [], keptBlocks: [3] }],
        ["invalid kept block key", { blocks: {}, declinedBlocks: [], keptBlocks: ["../x.md#a"] }],
    ])("rejects %s", async (_label, fields) => {
        await fs.writeFile(
            path.join(rootDir, "astp.lock"),
            JSON.stringify({
                schemaVersion: 1,
                bundles: {
                    core: {
                        source: "repo",
                        declined: [],
                        units: { "a/b.md": { kind: "file", version: "1.0.0", hash: "h", ...fields } },
                    },
                },
            }),
        );
        await expect(readLock(rootDir)).rejects.toThrow(/Invalid lock file/);
    });
});
