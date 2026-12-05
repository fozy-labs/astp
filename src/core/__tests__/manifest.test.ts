import { readFileSync } from "node:fs";
import path from "node:path";

import type { Manifest } from "@/types/index.js";

import {
    checkManifestVersion,
    formatSupportedSchemaVersions,
    parseSchemaVersion,
    resolveBundle,
    UPDATE_CLI_COMMAND,
    validateManifest,
} from "../manifest.js";

const validManifestData = {
    schemaVersion: 1,
    repository: "fozy-labs/astp",
    bundles: {
        core: {
            name: "core",
            version: "1.0.0",
            description: "Core bundle",
            default: true,
            items: [
                {
                    source: "core/skills/orchestrate/SKILL.md",
                    target: "skills/orchestrate/SKILL.md",
                    category: "skill",
                },
            ],
        },
        pipeline: {
            name: "pipeline",
            version: "1.0.0",
            description: "Pipeline bundle",
            default: false,
            items: [
                {
                    source: "pipeline/agents/pipeline-approve.agent.md",
                    target: "agents/pipeline-approve.agent.md",
                    category: "agent",
                },
            ],
        },
    },
};

function withBundle(
    name: string,
    items: unknown[] = [rule(name, "rules/a.md")],
    key = name,
): {
    schemaVersion: number;
    bundles: Record<
        string,
        { name: string; version: string; description: string; default: boolean; items: unknown[]; refs?: unknown }
    >;
} {
    return {
        schemaVersion: 1,
        bundles: { [key]: { name, version: "1.0.0", description: "x", default: false, items } },
    };
}

function rule(bundle: string, target: string) {
    return { source: `${bundle}/${target}`, target, category: "rule" };
}

describe("validateManifest", () => {
    it.each(["../core", "a/b", "a\\b", "..", "", "C:", "a:b", "con", "x.", "x "])("rejects bundle name %j", (name) => {
        expect(() => validateManifest(withBundle(name))).toThrow("must be a safe name");
    });

    it("accepts any other one-segment bundle name", () => {
        for (const name of ["my+tools", "tools@2", "café", "X"]) {
            expect(() => validateManifest(withBundle(name))).not.toThrow();
        }
    });

    it("rejects a bundle whose name differs from its key", () => {
        expect(() => validateManifest(withBundle("core", undefined, "other"))).toThrow(
            "Invalid bundle 'other': name 'core' must equal its key",
        );
    });

    it("rejects bundle keys that differ only in case", () => {
        const data = { schemaVersion: 1, bundles: { ...withBundle("Docs").bundles, ...withBundle("docs").bundles } };
        expect(() => validateManifest(data)).toThrow('bundles "Docs" and "docs" collide');
    });

    it.each(["constructor", "__proto__"])("keeps bundle key %j as plain data", (name) => {
        const manifest = validateManifest(JSON.parse(JSON.stringify(withBundle(name))));
        expect(resolveBundle(manifest, name).name).toBe(name);
        expect(() => resolveBundle(manifest, "toString")).toThrow(`Bundle 'toString' not found. Available: ${name}`);
    });

    it.each([
        "agents/a\\b.md",
        "agents/..\\..\\x.md",
        "agents/./a.md",
        "agents/.",
        "agents//a.md",
        "agents/",
        "/etc/x.md",
        "C:foo.md",
        "C:\\x.md",
        "\\\\host\\share\\x.md",
        "agents/a:b.md",
        "agents/a.md:stream",
        "agents/CON.md",
        "agents/con .md",
        "agents/com¹.md",
        "agents/a.md.",
        "agents/a.md ",
        "agents/a\u0000.md",
        "../x.md",
        "agents/a?.md",
        "agents/\uD800.md",
        "agents/\u009B31m.md",
        "agents/a\u202Edm.md",
        "skills/SKILLS~1/SKILL.md",
        "agents/FOO~12.md",
        `agents/${"é".repeat(128)}`,
    ])("rejects item target %j", (target) => {
        expect(() => validateManifest(withBundle("core", [rule("core", target)]))).toThrow(
            /Invalid bundle 'core': items\[0\]\.target must be a safe relative path/,
        );
    });

    it.each([
        "rules/my rule.md",
        "rules/правило.md",
        "rules/a#1%.md",
        "skills/x/references/y.md",
        "agents/a~b.md",
        "agents/~notes.md",
        `agents/${"a".repeat(255)}`,
    ])("accepts item target %j", (target) => {
        expect(() => validateManifest(withBundle("core", [rule("core", target)]))).not.toThrow();
    });

    it.each([
        ["targets differing in case", "agents/A.md", "agents/a.md", "agents/A.md", "agents/a.md"],
        [
            "targets differing in normalization",
            "rules/\u00e9.md",
            "rules/e\u0301.md",
            "rules/\u00e9.md",
            "rules/e\u0301.md",
        ],
        ["targets differing in ß/SS", "agents/straße.md", "agents/STRASSE.md", "agents/straße.md", "agents/STRASSE.md"],
        ["folders differing in case", "agents/X/a.md", "agents/x/b.md", "agents/X", "agents/x"],
        ["a target and a folder differing in case", "agents/a.md", "agents/A.MD/x.md", "agents/a.md", "agents/A.MD"],
        ["a target that is another's folder", "agents/a/b.md", "agents/a", "agents/a", "agents/a"],
        ["a repeated target", "agents/a.md", "agents/a.md", "agents/a.md", "agents/a.md"],
    ])("rejects %s", (_label, first, second, left, right) => {
        expect(() => validateManifest(withBundle("core", [rule("core", first), rule("core", second)]))).toThrow(
            `Invalid bundle 'core': items ${JSON.stringify(left)} and ${JSON.stringify(right)} collide`,
        );
    });

    it.each([
        ["a non-object item", "x", "items[0] must be an object"],
        ["a missing target", { source: "core/rules/a.md", category: "rule" }, "items[0].target must be a safe"],
        ["a missing category", { source: "core/rules/a.md", target: "rules/a.md" }, "items[0].category must be one"],
        ["an unknown category", { ...rule("core", "rules/a.md"), category: "hook" }, "items[0].category must be one"],
        ["a mismatched source", { ...rule("core", "rules/a.md"), source: "core/rules/b.md" }, "items[0].source must"],
    ])("rejects %s", (_label, item, message) => {
        expect(() => validateManifest(withBundle("core", [item]))).toThrow(`Invalid bundle 'core': ${message}`);
    });

    it("rejects a target ending in an OS clutter file name in any case", () => {
        for (const target of ["skills/x/desktop.ini", "skills/x/Thumbs.DB", "rules/.DS_Store"]) {
            const item = { source: `core/${target}`, target, category: "skill" };
            expect(() => validateManifest(withBundle("core", [item]))).toThrow(
                `Invalid bundle 'core': items[0].target '${target}' is an OS clutter file name`,
            );
        }
    });

    it("accepts the repository's own templates/manifest.json", () => {
        const file = path.resolve(import.meta.dirname, "../../../templates/manifest.json");
        expect(() => validateManifest(JSON.parse(readFileSync(file, "utf8")))).not.toThrow();
    });

    // T12: Valid manifest
    it("T12: parses valid manifest correctly", () => {
        const result = validateManifest(validManifestData);
        expect(result.schemaVersion).toBe(1);
        expect(result.repository).toBe("fozy-labs/astp");
        expect(Object.keys(result.bundles)).toEqual(["core", "pipeline"]);
        expect(result.bundles.core.items).toHaveLength(1);
    });

    // T13: Missing required fields
    it("T13: throws on missing schemaVersion", () => {
        expect(() => validateManifest({})).toThrow("schemaVersion");
    });

    it("accepts a manifest without repository", () => {
        const { repository: _, ...data } = validManifestData;
        expect(validateManifest(data).bundles.core.name).toBe("core");
    });

    it("accepts use-when on bundles and rejects empty or non-string use-when", () => {
        const data = {
            schemaVersion: 1,
            bundles: {
                core: {
                    ...withBundle("core").bundles.core,
                    "use-when": "When the project needs core skills",
                },
            },
        };
        expect(validateManifest(data).bundles.core["use-when"]).toBe("When the project needs core skills");

        for (const bad of ["", "   ", 123, null]) {
            expect(() =>
                validateManifest({
                    schemaVersion: 1,
                    bundles: { core: { ...withBundle("core").bundles.core, "use-when": bad } },
                }),
            ).toThrow("Invalid bundle 'core': use-when must be a non-empty string");
        }
    });

    it("accepts external skill refs with unit metadata", () => {
        const ref = {
            source: "gh:owner/repo/skills/external#main",
            target: "skills/external",
            optional: true,
            labels: ["experimental"],
            platforms: ["claude-code"],
        };
        const data = withBundle("core", []);
        data.bundles.core = { ...data.bundles.core, refs: [ref] };
        expect(validateManifest(data).bundles.core.refs).toEqual([ref]);
    });

    it.each([
        ["non-array refs", {}, "refs must be an array"],
        ["non-object ref", [null], "refs[0] must be an object"],
        ["empty source", [{ source: " ", target: "skills/x" }], "refs[0].source must be a non-empty string"],
        ["non-skill target", [{ source: "gh:o/r/x", target: "rules/x" }], "refs[0].target must look like"],
        ["file target", [{ source: "gh:o/r/x", target: "skills/x/SKILL.md" }], "refs[0].target must look like"],
        [
            "invalid metadata",
            [{ source: "gh:o/r/x", target: "skills/x", optional: "yes" }],
            "refs[0].optional must be a boolean",
        ],
    ])("rejects %s", (_label, refs, message) => {
        const data = withBundle("core", []);
        data.bundles.core = { ...data.bundles.core, refs };
        expect(() => validateManifest(data)).toThrow(`Invalid bundle 'core': ${message}`);
    });

    it("rejects a ref that collides with a regular skill", () => {
        const data = withBundle("core", [
            { source: "core/skills/x/SKILL.md", target: "skills/x/SKILL.md", category: "skill" },
        ]);
        data.bundles.core = {
            ...data.bundles.core,
            refs: [{ source: "gh:o/r/x", target: "skills/x" }],
        };
        expect(() => validateManifest(data)).toThrow("Invalid bundle 'core': items and refs");
    });

    it("accepts optional, labels and platform filters on items", () => {
        const item = {
            ...rule("core", "rules/a.md"),
            optional: true,
            labels: ["experimental", "deprecated", "v2_0"],
            platforms: ["claude-code", "!claude-code"],
        };
        const result = validateManifest(withBundle("core", [item]));
        expect(result.bundles.core.items[0]).toEqual(item);
    });

    it.each([[], ["jetbrains"], ["!jetbrains"], "claude-code"])("rejects invalid item platforms %j", (platforms) => {
        expect(() => validateManifest(withBundle("core", [{ ...rule("core", "rules/a.md"), platforms }]))).toThrow(
            /items\[0\].*platform/,
        );
    });

    it("accepts platform target overrides on file items in schema 3", () => {
        const item = { ...rule("core", "rules/a.md"), targets: { "claude-code": "AGENTS.md" } };
        const data = { ...withBundle("core", [item]), schemaVersion: "3.0" };
        expect(validateManifest(data).bundles.core.items[0]).toEqual(item);
    });

    it.each([
        ["2.0", { "claude-code": "AGENTS.md" }, "rule", "requires manifest schema 3.0"],
        ["3.0", {}, "rule", "must be a non-empty object"],
        ["3.0", [], "rule", "must be a non-empty object"],
        ["3.0", { jetbrains: "AGENTS.md" }, "rule", "unknown platform 'jetbrains'"],
        ["3.0", { "claude-code": "../AGENTS.md" }, "rule", "must be a safe relative path"],
        ["3.0", { "claude-code": "rules/Thumbs.db" }, "rule", "OS clutter file name"],
        ["3.0", { "claude-code": "skills/a/SKILL.md" }, "skill", "supported only for agent and rule items"],
    ])("rejects invalid target overrides in schema %s", (schemaVersion, targets, category, message) => {
        const target = category === "skill" ? "skills/a/SKILL.md" : "rules/a.md";
        const item = { ...rule("core", target), category, targets };
        expect(() => validateManifest({ ...withBundle("core", [item]), schemaVersion })).toThrow(message);
    });

    it("rejects effective target collisions for one platform", () => {
        const items = [
            { ...rule("core", "rules/a.md"), targets: { "claude-code": "AGENTS.md" } },
            { ...rule("core", "rules/b.md"), targets: { "claude-code": "AGENTS.md" } },
        ];
        expect(() => validateManifest({ ...withBundle("core", items), schemaVersion: "3.0" })).toThrow(
            /claude-code.*core\/rules\/a\.md.*core\/rules\/b\.md.*overlap/,
        );
    });

    it.each(["skills/x/extra.md", "skills/x", "skills"])(
        "rejects a rule override at %s that overlaps a regular skill unit",
        (target) => {
            const skill = { ...rule("core", "skills/x/SKILL.md"), category: "skill" };
            const file = { ...rule("core", "rules/a.md"), targets: { "claude-code": target } };
            const data = { ...withBundle("core", [skill, file]), schemaVersion: "3.0" };
            expect(() => validateManifest(data)).toThrow(
                /claude-code.*core\/skills\/x\/SKILL\.md.*core\/rules\/a\.md.*overlap/,
            );
        },
    );

    it("rejects overlapping units across bundles after platform overrides and case folding", () => {
        const skill = withBundle("core", [{ ...rule("core", "skills/x/SKILL.md"), category: "skill" }]);
        const file = withBundle("extra", [
            { ...rule("extra", "rules/a.md"), targets: { "claude-code": "skills/X/custom.md" } },
        ]);
        const manifest = { schemaVersion: "3.0", bundles: { ...skill.bundles, ...file.bundles } };
        expect(() => validateManifest(manifest)).toThrow(
            /claude-code.*core\/skills\/x\/SKILL\.md.*extra\/rules\/a\.md.*overlap/,
        );
    });

    it("rejects a platform target override inside a referenced skill", () => {
        const data = {
            ...withBundle("core", [
                { ...rule("core", "rules/a.md"), targets: { "claude-code": "skills/external/SKILL.md" } },
            ]),
            schemaVersion: "3.0",
        };
        data.bundles.core = {
            ...data.bundles.core,
            refs: [{ source: "gh:o/r/x", target: "skills/external" }],
        };
        expect(() => validateManifest(data)).toThrow(/claude-code.*core\/rules\/a\.md.*gh:o\/r\/x.*overlap/);
    });

    it("ignores filtered-out file items when checking platform target collisions", () => {
        const items = [
            {
                ...rule("core", "rules/excluded.md"),
                platforms: ["!claude-code"],
                targets: { "claude-code": "AGENTS.md" },
            },
            {
                ...rule("core", "rules/claude.md"),
                platforms: ["claude-code"],
                targets: { "claude-code": "AGENTS.md" },
            },
        ];
        expect(() => validateManifest({ ...withBundle("core", items), schemaVersion: "3.0" })).not.toThrow();
    });

    it("applies the root skill filter when checking platform target collisions", () => {
        const items = [
            {
                source: "core/skills/a/SKILL.md",
                target: "skills/a/SKILL.md",
                category: "skill",
                platforms: ["!claude-code"],
            },
            {
                source: "core/skills/a/references/guide.md",
                target: "skills/a/references/guide.md",
                category: "skill",
            },
            {
                ...rule("core", "rules/a.md"),
                targets: { "claude-code": "skills/a/references/guide.md" },
            },
        ];
        expect(() => validateManifest({ ...withBundle("core", items), schemaVersion: "3.0" })).not.toThrow();
    });

    it.each([
        [
            "non-boolean optional",
            { ...rule("core", "rules/a.md"), optional: "yes" },
            "items[0].optional must be a boolean",
        ],
        [
            "non-array labels",
            { ...rule("core", "rules/a.md"), labels: "experimental" },
            "items[0].labels must be an array",
        ],
        ["empty label", { ...rule("core", "rules/a.md"), labels: [""] }, "items[0].labels has invalid label ''"],
        [
            "uppercase label",
            { ...rule("core", "rules/a.md"), labels: ["Beta"] },
            "items[0].labels has invalid label 'Beta'",
        ],
        [
            "non-string label",
            { ...rule("core", "rules/a.md"), labels: [123] },
            "items[0].labels has invalid label '123'",
        ],
        [
            "duplicate label",
            { ...rule("core", "rules/a.md"), labels: ["experimental", "experimental"] },
            "items[0].labels has duplicate label 'experimental'",
        ],
    ])("rejects %s", (_label, item, message) => {
        expect(() => validateManifest(withBundle("core", [item]))).toThrow(`Invalid bundle 'core': ${message}`);
    });

    it("T13: throws on missing bundles", () => {
        expect(() => validateManifest({ schemaVersion: 1, repository: "r" })).toThrow("bundles");
    });

    it("T13: throws on empty bundles", () => {
        expect(() => validateManifest({ schemaVersion: 1, repository: "r", bundles: {} })).toThrow("empty");
    });

    // T14: Unsupported schema version
    it("T14: throws on unsupported schema version", () => {
        expect(() => validateManifest({ ...validManifestData, schemaVersion: 99 })).toThrow(
            `Unsupported manifest schema version 99 (supported: 1.0, 2.0–2.1, 3.0–3.1). Update astp CLI: ${UPDATE_CLI_COMMAND}`,
        );
    });

    it("accepts 'major.minor' string schemaVersion and reports when minor is newer than supported", () => {
        const current = validateManifest({ ...validManifestData, schemaVersion: "3.1" });
        expect(current.schemaVersion).toBe("3.1");
        expect(checkManifestVersion(current)).toBeNull();
        expect(checkManifestVersion(validateManifest(validManifestData))).toBeNull();

        const newerMinor = validateManifest({ ...validManifestData, schemaVersion: "3.2" });
        expect(newerMinor.schemaVersion).toBe("3.2");
        expect(checkManifestVersion(newerMinor)).toEqual({
            manifestVersion: "3.2",
            supportedVersion: "3.1",
            updateCommand: UPDATE_CLI_COMMAND,
        });
    });

    it("rejects unsupported major version in 'major.minor' string and older major versions", () => {
        expect(() => validateManifest({ ...validManifestData, schemaVersion: "4.0" })).toThrow(
            `Unsupported manifest schema version 4.0 (supported: 1.0, 2.0–2.1, 3.0–3.1). Update astp CLI: ${UPDATE_CLI_COMMAND}`,
        );
        expect(() => validateManifest({ ...validManifestData, schemaVersion: 1 }, { 2: 1 })).toThrow(
            "Unsupported manifest schema version 1 (supported: 2.0–2.1).",
        );
        expect(() => validateManifest({ ...validManifestData, schemaVersion: 1 }, { 2: 1 })).not.toThrow(
            /Update astp CLI/,
        );
    });

    it.each([
        0,
        -1,
        1.5,
        Number.NaN,
        Number.MAX_SAFE_INTEGER + 1,
        "",
        "1",
        "01.0",
        "1.01",
        "1.0.0",
        "v1.0",
        "2.9007199254740993",
        `2.${"9".repeat(400)}`,
        null,
        true,
        {},
    ])("rejects invalid schemaVersion %j", (schemaVersion) => {
        expect(() => validateManifest({ ...validManifestData, schemaVersion })).toThrow(
            "Invalid manifest: schemaVersion must be a positive integer or 'major.minor' string",
        );
        expect(() => parseSchemaVersion(schemaVersion)).toThrow(
            "Invalid manifest: schemaVersion must be a positive integer or 'major.minor' string",
        );
    });

    it("formats supported schema versions across single and multi-major ranges", () => {
        expect(formatSupportedSchemaVersions({ 1: 0 })).toBe("1.0");
        expect(formatSupportedSchemaVersions({ 1: 2 })).toBe("1.0–1.2");
        expect(formatSupportedSchemaVersions({ 2: 0, 1: 3 })).toBe("1.0–1.3, 2.0");
    });

    // T15: Non-object input
    it("T15: throws on non-object input (null)", () => {
        expect(() => validateManifest(null)).toThrow("expected an object");
    });

    it("T15: throws on non-object input (string)", () => {
        expect(() => validateManifest("string")).toThrow("expected an object");
    });
});

describe("platform validation", () => {
    it("accepts bundle with valid platforms array", () => {
        const data = {
            ...validManifestData,
            bundles: {
                ...validManifestData.bundles,
                "fozy-labs": {
                    name: "fozy-labs",
                    version: "1.0.0",
                    description: "Cross-platform",
                    default: false,
                    platforms: ["claude-code"],
                    items: [
                        {
                            source: "fozy-labs/skills/x/SKILL.md",
                            target: "skills/x/SKILL.md",
                            category: "skill",
                        },
                    ],
                },
            },
        };
        const result = validateManifest(data);
        expect(result.bundles["fozy-labs"].platforms).toEqual(["claude-code"]);
    });

    it("accepts bundle without platforms (defaults to all platforms)", () => {
        const data = {
            ...validManifestData,
            bundles: {
                legacy: {
                    name: "legacy",
                    version: "1.0.0",
                    description: "Legacy bundle",
                    default: false,
                    items: [rule("legacy", "rules/x.md")],
                },
            },
        };
        const result = validateManifest(data);
        expect(result.bundles.legacy.platforms).toBeUndefined();
    });

    it("rejects bundle with empty platforms array", () => {
        const data = {
            ...validManifestData,
            bundles: {
                broken: {
                    name: "broken",
                    version: "1.0.0",
                    description: "x",
                    default: false,
                    platforms: [],
                    items: [rule("broken", "rules/x.md")],
                },
            },
        };
        expect(() => validateManifest(data)).toThrow(/platforms must be a non-empty array/);
    });

    it("rejects bundle with unknown platform", () => {
        const data = {
            ...validManifestData,
            bundles: {
                broken: {
                    name: "broken",
                    version: "1.0.0",
                    description: "x",
                    default: false,
                    platforms: ["jetbrains"],
                    items: [rule("broken", "rules/x.md")],
                },
            },
        };
        expect(() => validateManifest(data)).toThrow(/unknown platform 'jetbrains'/);
    });

    it("rejects the removed vscode platform", () => {
        const data = {
            ...validManifestData,
            bundles: {
                broken: {
                    name: "broken",
                    version: "1.0.0",
                    description: "x",
                    default: false,
                    platforms: ["vscode"],
                    items: [rule("broken", "rules/x.md")],
                },
            },
        };
        expect(() => validateManifest(data)).toThrow(/unknown platform 'vscode'/);
    });
});

describe("resolveBundle", () => {
    const manifest = validateManifest(validManifestData) as Manifest;

    // T18: Resolve existing bundle
    it("T18: resolves existing bundle by name", () => {
        const bundle = resolveBundle(manifest, "pipeline");
        expect(bundle.name).toBe("pipeline");
        expect(bundle.version).toBe("1.0.0");
        expect(bundle.items).toHaveLength(1);
    });

    // T19: Unknown bundle
    it("T19: throws for unknown bundle with available names", () => {
        expect(() => resolveBundle(manifest, "nonexistent")).toThrow(
            "Bundle 'nonexistent' not found. Available: core, pipeline",
        );
    });
});
