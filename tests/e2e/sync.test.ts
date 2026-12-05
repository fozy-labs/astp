import fs from "node:fs/promises";
import path from "node:path";

import { vi } from "vitest";

import { executeInstall } from "@/commands/install.js";
import { executeSync } from "@/commands/sync.js";
import { executeUpdate } from "@/commands/update.js";
import type { Bundle, Manifest } from "@/types/index.js";
import { resolveTarget } from "@/types/index.js";
import { showInfo, warnMixedVersion } from "@/ui/prompts.js";

import { createTempProject, makeProjectTarget } from "./helpers.js";

vi.mock("@/types/index.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/types/index.js")>();
    return { ...actual, resolveTarget: vi.fn() };
});

vi.mock("@/ui/prompts.js", () => ({
    isInteractive: vi.fn(() => false),
    selectPlatform: vi.fn(),
    selectTarget: vi.fn(),
    selectBundleItems: vi.fn(),
    selectNewUnits: vi.fn(),
    confirmInstall: vi.fn(),
    showSuccess: vi.fn(),
    showInfo: vi.fn(),
    showUpdateReport: vi.fn(),
    warnModified: vi.fn(),
    warnMixedVersion: vi.fn(),
    warnLegacyModified: vi.fn(),
    warnKeptRemoved: vi.fn(),
    warnReleased: vi.fn(),
    warnForeign: vi.fn(),
    warnNewerManifest: vi.fn(),
    spinner: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() })),
}));

async function writeSource(projectDir: string, version: string, name = "core"): Promise<void> {
    const bundle: Bundle = {
        name,
        version,
        description: "Core",
        default: true,
        platforms: ["claude-code"],
        items: [{ source: `${name}/rules/${name}.md`, target: `rules/${name}.md`, category: "rule" }],
    };
    const manifest: Manifest = { schemaVersion: 1, bundles: { [name]: bundle } };
    const root = path.join(projectDir, name === "core" ? "source/templates" : `${name}-source/templates`);
    await fs.mkdir(path.join(root, name, "rules"), { recursive: true });
    await fs.writeFile(path.join(root, "manifest.json"), JSON.stringify(manifest));
    await fs.writeFile(path.join(root, name, "rules", `${name}.md`), `---\ndescription: ${name}\n---\n${version}\n`);
}

describe("E2E: sync", () => {
    let projectDir: string;
    let cleanup: () => Promise<void>;
    let rootDir: string;
    const opts = { platform: "claude-code", target: "project" } as const;
    const rulePath = () => path.join(rootDir, "rules/core.md");
    const lockPath = () => path.join(rootDir, "astp.lock");

    beforeEach(async () => {
        vi.clearAllMocks();
        ({ dir: projectDir, cleanup } = await createTempProject());
        const target = makeProjectTarget(projectDir);
        rootDir = target.rootDir;
        vi.mocked(resolveTarget).mockReturnValue(target);
        vi.spyOn(process, "cwd").mockReturnValue(projectDir);
        await writeSource(projectDir, "1.0.0");
        await executeInstall({ ...opts, bundle: "core", source: "./source" });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await cleanup();
    });

    it("restores a deleted file when its locked template still matches", async () => {
        const locked = await fs.readFile(lockPath(), "utf8");
        await fs.rm(rulePath());

        await executeSync(opts);

        expect(await fs.readFile(rulePath(), "utf8")).toContain("1.0.0");
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
    });

    it("rejects drifted unlocked content without rewriting the lock and advances only via update", async () => {
        const locked = await fs.readFile(lockPath(), "utf8");
        await writeSource(projectDir, "2.0.0");
        await fs.rm(rulePath());

        await expect(executeSync(opts)).rejects.toThrow(
            "Locked unit 'core/rules/core.md' does not match its source; run astp update before sync",
        );
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);

        await executeUpdate(opts);
        expect(await fs.readFile(rulePath(), "utf8")).toContain("2.0.0");
        expect(await fs.readFile(lockPath(), "utf8")).not.toBe(locked);
    });

    it("validates a drifted second bundle before restoring any files", async () => {
        await writeSource(projectDir, "1.0.0", "extra");
        await executeInstall({ ...opts, bundle: "extra", source: "./extra-source" });
        const locked = await fs.readFile(lockPath(), "utf8");
        const extraPath = path.join(rootDir, "rules/extra.md");
        await fs.rm(rulePath());
        await fs.rm(extraPath);
        await fs.appendFile(path.join(projectDir, "extra-source/templates/extra/rules/extra.md"), "upstream drift\n");

        await expect(executeSync({ ...opts, force: true })).rejects.toThrow(
            "Locked unit 'extra/rules/extra.md' does not match its source; run astp update before sync",
        );
        await expect(fs.lstat(rulePath())).rejects.toMatchObject({ code: "ENOENT" });
        await expect(fs.lstat(extraPath)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
    });

    it("protects modified files by default and restores them with --force without rewriting lock", async () => {
        const locked = await fs.readFile(lockPath(), "utf8");
        await fs.writeFile(rulePath(), "local edit\n");

        await executeSync(opts);
        expect(await fs.readFile(rulePath(), "utf8")).toBe("local edit\n");

        await executeSync({ ...opts, force: true });
        expect(await fs.readFile(rulePath(), "utf8")).toContain("1.0.0");
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
    });

    it.each([false, true])(
        "skips unverifiable legacy units before validation and restores other units (force: %s)",
        async (force) => {
            const lock = JSON.parse(await fs.readFile(lockPath(), "utf8"));
            lock.bundles.core.units["rules/legacy.md"] = {
                kind: "file",
                version: "1.0.0",
                hash: "old",
                blocks: { "rules/legacy.md#legacy": "12345678" },
                declinedBlocks: [],
            };
            lock.bundles.legacy = {
                source: "gh:owner/legacy#main",
                declined: [],
                units: {
                    "rules/absent.md": { kind: "file", version: "1.0.0", hash: "old", blocks: {}, declinedBlocks: [] },
                },
            };
            const locked = JSON.stringify(lock);
            await fs.writeFile(lockPath(), locked);
            const legacyPath = path.join(rootDir, "rules/legacy.md");
            await fs.writeFile(legacyPath, "preserve this content");
            await fs.rm(rulePath());

            await executeSync({ ...opts, force });

            expect(await fs.readFile(rulePath(), "utf8")).toContain("1.0.0");
            expect(await fs.readFile(legacyPath, "utf8")).toBe("preserve this content");
            await expect(fs.access(path.join(rootDir, "rules/absent.md"))).rejects.toMatchObject({ code: "ENOENT" });
            expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
            expect(vi.mocked(showInfo)).toHaveBeenCalledWith(
                expect.stringMatching(/core\/rules\/legacy\.md.*legacy\/rules\/absent\.md.*astp update --force/s),
            );
            expect(vi.mocked(warnMixedVersion)).not.toHaveBeenCalled();
        },
    );

    it("restores locked units without downloading an unselected Git ref", async () => {
        const manifestPath = path.join(projectDir, "source/templates/manifest.json");
        const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as Manifest;
        manifest.bundles.core!.refs = [
            { source: "gh:owner/unselected-skill", target: "skills/unselected", optional: true },
        ];
        await fs.writeFile(manifestPath, JSON.stringify(manifest));
        const locked = await fs.readFile(lockPath(), "utf8");
        await fs.rm(rulePath());

        await executeSync(opts);

        expect(await fs.readFile(rulePath(), "utf8")).toContain("1.0.0");
        await expect(fs.lstat(path.join(rootDir, "skills/unselected"))).rejects.toMatchObject({ code: "ENOENT" });
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
    });

    it("does not force-restore a skill over a marked file owned by another bundle", async () => {
        const source = path.join(projectDir, "skills-source/templates");
        const skill = "skills/demo";
        const bundle: Bundle = {
            name: "examples",
            version: "1.0.0",
            description: "Examples",
            default: true,
            items: [{ source: `examples/${skill}/SKILL.md`, target: `${skill}/SKILL.md`, category: "skill" }],
        };
        await fs.mkdir(path.join(source, "examples", skill), { recursive: true });
        await fs.writeFile(path.join(source, "manifest.json"), JSON.stringify({ schemaVersion: 1, bundles: { examples: bundle } }));
        await fs.writeFile(path.join(source, "examples", skill, "SKILL.md"), "# Demo\n");
        await executeInstall({ ...opts, bundle: "examples", source: "./skills-source" });

        const protectedPath = `${skill}/custom.md`;
        await fs.writeFile(path.join(rootDir, protectedPath), "legacy content");
        const lock = JSON.parse(await fs.readFile(lockPath(), "utf8"));
        lock.bundles.legacy = {
            source: "gh:owner/legacy#main",
            declined: [],
            units: {
                [protectedPath]: { kind: "file", version: "1.0.0", hash: "old", blocks: {}, declinedBlocks: [] },
            },
        };
        const locked = JSON.stringify(lock);
        await fs.writeFile(lockPath(), locked);
        await fs.rm(rulePath());

        await executeSync({ ...opts, force: true });

        expect(await fs.readFile(rulePath(), "utf8")).toContain("1.0.0");
        expect(await fs.readFile(path.join(rootDir, protectedPath), "utf8")).toBe("legacy content");
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
        expect(vi.mocked(showInfo)).toHaveBeenCalledWith(
            expect.stringMatching(/examples\/skills\/demo.*overlaps.*legacy\/skills\/demo\/custom\.md/),
        );
    });

    it("skips mixed-version units under force and restores the other locked units", async () => {
        const sourceRoot = path.join(projectDir, "mixed-source/templates");
        const writeMixedSource = async (version: string) => {
            const bundle: Bundle = {
                name: "mixed",
                version,
                description: "Mixed",
                default: true,
                platforms: ["claude-code"],
                items: [
                    { source: "mixed/rules/edited.md", target: "rules/edited.md", category: "rule" },
                    { source: "mixed/rules/restored.md", target: "rules/restored.md", category: "rule" },
                ],
            };
            const manifest: Manifest = { schemaVersion: 1, bundles: { mixed: bundle } };
            await fs.mkdir(path.join(sourceRoot, "mixed/rules"), { recursive: true });
            await fs.writeFile(path.join(sourceRoot, "manifest.json"), JSON.stringify(manifest));
            for (const name of ["edited", "restored"]) {
                await fs.writeFile(
                    path.join(sourceRoot, `mixed/rules/${name}.md`),
                    `---\ndescription: ${name}\n---\n${version}\n`,
                );
            }
        };
        await writeMixedSource("1.0.0");
        await executeInstall({ ...opts, bundle: "mixed", source: "./mixed-source" });
        const editedPath = path.join(rootDir, "rules/edited.md");
        const restoredPath = path.join(rootDir, "rules/restored.md");
        await fs.writeFile(editedPath, "local edit\n");
        await writeMixedSource("2.0.0");
        await executeUpdate(opts);
        const locked = await fs.readFile(lockPath(), "utf8");
        await fs.rm(restoredPath);

        await executeSync({ ...opts, force: true });

        expect(vi.mocked(warnMixedVersion)).toHaveBeenCalledWith([
            { bundle: "mixed", unit: "rules/edited.md", version: "1.0.0", sourceVersion: "2.0.0" },
        ]);
        expect(await fs.readFile(editedPath, "utf8")).toBe("local edit\n");
        expect(await fs.readFile(restoredPath, "utf8")).toContain("2.0.0");
        expect(await fs.readFile(lockPath(), "utf8")).toBe(locked);
    });

    it("rejects an old Git lock without a resolved commit instead of following its branch", async () => {
        const lock = JSON.parse(await fs.readFile(lockPath(), "utf8")) as {
            schemaVersion: number;
            bundles: Record<string, { source: string }>;
        };
        lock.schemaVersion = 1;
        lock.bundles.core!.source = "gh:owner/repo#main";
        await fs.writeFile(lockPath(), JSON.stringify(lock));

        await expect(executeSync(opts)).rejects.toThrow(
            "Bundle 'core' has no resolvedCommit; run astp update before sync",
        );
    });
});
