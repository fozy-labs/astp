import type { Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import type { Bundle, FileStatus, ForeignUnit, InstalledBundle, InstalledUnit, InstallTarget } from "@/types/index.js";

import { computeHash } from "./frontmatter.js";
import { installFile, installSkill } from "./installer.js";
import { writeLock } from "./lock.js";
import type { Lock, LockBundle, LockUnit } from "./lock.js";
import { assertInsideRoot, nullPrototype, pathsOverlap } from "./path-safety.js";
import { computeSkillTreeHash, computeTemplateUnitHash } from "./skill-tree.js";
import type { TemplateUnit } from "./units.js";
import { groupTemplateItems } from "./units.js";

export interface SyncResult {
    installed: FileStatus[];
    removed: FileStatus[];
    skipped: FileStatus[];
    kept: FileStatus[];
    /** Units removed upstream but modified locally: left on disk, dropped from the lock. */
    released: FileStatus[];
    /** Unit paths already on disk with other content, or owned by another bundle in the lock: left untouched, recorded as declined. */
    foreign: ForeignUnit[];
}

/** Global force or the unit paths explicitly named by the caller. */
export type ForceScope = boolean | ReadonlySet<string>;

/** Writes astp.lock before returning or throwing, so the lock matches the disk even after a failure. */
export async function syncBundle(args: {
    target: InstallTarget;
    /** Source string recorded in the lock. */
    source: string;
    resolvedCommit?: string;
    /** Set to false for read-only lock restoration via the sync command. */
    writeLock?: boolean;
    bundle: Bundle;
    installed?: InstalledBundle;
    lock: Lock;
    tempDir: string;
    /** Units materialized by downloadBundle; defaults to regular manifest items for direct callers. */
    units?: TemplateUnit[];
    selected: Set<string>;
    declined: Set<string>;
    force: ForceScope;
}): Promise<SyncResult> {
    const result: SyncResult = { installed: [], removed: [], skipped: [], kept: [], released: [], foreign: [] };
    const rootDir = args.target.rootDir;
    const units = args.units ?? groupTemplateItems(args.bundle, args.target.platform);
    const manifestPaths = new Set(units.map((unit) => `${unit.kind}\0${unit.relativePath}`));
    const manifestUnitPaths = new Set(units.map((unit) => unit.relativePath));
    const currentByPath = new Map(args.installed?.units.map((unit) => [unit.relativePath, unit]) ?? []);
    const existingLock = args.lock.bundles[args.bundle.name];
    const lockBundle: LockBundle = {
        source: args.source,
        ...(args.resolvedCommit ? { resolvedCommit: args.resolvedCommit } : {}),
        declined: [],
        units: nullPrototype(existingLock?.units),
    };
    const removedLegacy = new Set<string>();
    const keptPaths = new Set<string>();

    const remove = async (unit: InstalledUnit, declined: boolean): Promise<void> => {
        if (unit.state === "modified" && !unitForced(args.force, unit.relativePath)) {
            if (!declined && unit.origin === "lock") {
                delete lockBundle.units[unit.relativePath];
                result.released.push(status(unit));
                return;
            }
            result.kept.push(status(unit));
            if (declined) {
                args.declined.delete(unit.relativePath);
                keptPaths.add(unit.relativePath);
            }
            return;
        }
        await removePath(rootDir, unit.relativePath);
        delete lockBundle.units[unit.relativePath];
        if (unit.origin === "legacy") removedLegacy.add(unit.relativePath);
        if (declined) args.declined.add(unit.relativePath);
        result.removed.push(status(unit));
    };

    const declineForeign = (unit: TemplateUnit, owner?: { bundle: string; path: string }): void => {
        delete lockBundle.units[unit.relativePath];
        args.declined.add(unit.relativePath);
        result.foreign.push({
            targetPath: unit.relativePath,
            kind: unit.kind,
            state: "modified",
            ...(owner ? { owner } : {}),
        });
    };

    try {
        for (const unit of args.installed?.units ?? []) {
            if (!manifestPaths.has(`${unit.kind}\0${unit.relativePath}`)) await remove(unit, false);
        }
        for (const unit of units) {
            if (!args.declined.has(unit.relativePath)) continue;
            const current = currentByPath.get(unit.relativePath);
            if (current) await remove(current, true);
        }

        for (const unit of units) {
            if (!args.selected.has(unit.relativePath)) continue;
            const current = currentByPath.get(unit.relativePath);
            const untracked = !current || current.state === "missing";
            const owner = untracked ? lockOwner(args.lock, args.bundle.name, unit.relativePath) : undefined;
            if (owner) {
                declineForeign(unit, owner);
                continue;
            }
            if (current?.state === "modified" && !unitForced(args.force, unit.relativePath)) {
                result.skipped.push(status(current));
                continue;
            }
            if (untracked) {
                const diskState = await compareUntracked(rootDir, args.tempDir, unit);
                if (diskState === "equal") {
                    lockBundle.units[unit.relativePath] = createLockUnit(
                        unit,
                        args.bundle.version,
                        await computeTemplateUnitHash(args.tempDir, unit),
                    );
                    result.installed.push({ targetPath: unit.relativePath, kind: unit.kind, state: "unmodified" });
                    continue;
                }
                if (diskState === "modified" && !unitForced(args.force, unit.relativePath)) {
                    declineForeign(unit);
                    continue;
                }
            }

            const hash =
                unit.kind === "skill"
                    ? await installSkill(args.tempDir, unit, args.target)
                    : await installFile(args.tempDir, unit.item, args.target);
            lockBundle.units[unit.relativePath] = createLockUnit(unit, args.bundle.version, hash);
            if (current?.origin === "legacy") removedLegacy.add(current.relativePath);
            result.installed.push({ targetPath: unit.relativePath, kind: unit.kind, state: "unmodified" });
        }
    } finally {
        lockBundle.declined = [...new Set([...(existingLock?.declined ?? []), ...args.declined])]
            .filter(
                (unitPath) =>
                    manifestUnitPaths.has(unitPath) && !keptPaths.has(unitPath) && !(unitPath in lockBundle.units),
            )
            .sort();
        const legacyRemaining = (args.installed?.units ?? []).some(
            (unit) => unit.origin === "legacy" && !removedLegacy.has(unit.relativePath),
        );
        if (Object.keys(lockBundle.units).length === 0 && lockBundle.declined.length === 0 && !legacyRemaining) {
            delete args.lock.bundles[args.bundle.name];
        } else {
            args.lock.bundles[args.bundle.name] = lockBundle;
        }
        if (args.writeLock !== false) await writeLock(rootDir, args.lock);
    }
    return result;
}

function createLockUnit(unit: TemplateUnit, version: string, hash: string): LockUnit {
    return {
        kind: unit.kind,
        version,
        hash,
        ...(unit.kind === "skill" && unit.ref
            ? {
                  ref: {
                      source: unit.ref.source,
                      ...(unit.resolvedCommit ? { resolvedCommit: unit.resolvedCommit } : {}),
                  },
              }
            : {}),
    };
}

/**
 * Another bundle in the lock that tracks this path, a folder of it, or a path inside it — compared as
 * Windows and macOS do. Returns the bundle and the tracked unit key as written in the lock.
 */
function lockOwner(lock: Lock, bundleName: string, unitPath: string): { bundle: string; path: string } | undefined {
    for (const [name, bundle] of Object.entries(lock.bundles)) {
        if (name === bundleName) continue;
        for (const tracked of Object.keys(bundle.units)) {
            if (pathsOverlap(unitPath, tracked)) {
                return { bundle: name, path: tracked };
            }
        }
    }
    return undefined;
}

function unitForced(force: ForceScope, unitPath: string): boolean {
    return force === true || (force !== false && force.has(unitPath));
}

/**
 * lstat of the unit path: "absent" when nothing is there, "modified" when the path is
 * unreachable because an ancestor between the root and the unit is not a directory.
 */
async function statUnitPath(rootDir: string, unit: TemplateUnit): Promise<Stats | "absent" | "modified"> {
    const unitPath = path.join(rootDir, unit.relativePath);
    try {
        return await fs.lstat(unitPath);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
        return (await hasBlockedAncestor(rootDir, unitPath)) ? "modified" : "absent";
    }
}

async function hasBlockedAncestor(rootDir: string, unitPath: string): Promise<boolean> {
    const root = path.resolve(rootDir);
    let dir = path.dirname(path.resolve(unitPath));
    while (dir.startsWith(`${root}${path.sep}`)) {
        try {
            if (!(await fs.stat(dir)).isDirectory()) return true;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
        }
        dir = path.dirname(dir);
    }
    return false;
}

async function compareUntracked(
    rootDir: string,
    tempDir: string,
    unit: TemplateUnit,
): Promise<"absent" | "equal" | "modified"> {
    const unitPath = path.join(rootDir, unit.relativePath);
    const stat = await statUnitPath(rootDir, unit);
    if (stat === "absent" || stat === "modified") return stat;
    if ((unit.kind === "file" && !stat.isFile()) || (unit.kind === "skill" && !stat.isDirectory())) return "modified";
    const diskHash =
        unit.kind === "file" ? computeHash(await fs.readFile(unitPath, "utf8")) : await computeSkillTreeHash(unitPath);
    return diskHash === (await computeTemplateUnitHash(tempDir, unit)) ? "equal" : "modified";
}

async function removePath(rootDir: string, relativePath: string): Promise<void> {
    const unitPath = path.join(rootDir, relativePath);
    await assertInsideRoot(rootDir, relativePath);
    await fs.rm(unitPath, { recursive: true, force: true });
    await removeEmptyDirectories(path.dirname(unitPath), rootDir);
}

export async function removeEmptyDirectories(startDir: string, rootDir: string): Promise<void> {
    const normalizedRoot = path.resolve(rootDir);
    let currentDir = path.resolve(startDir);
    while (currentDir.startsWith(normalizedRoot) && currentDir !== normalizedRoot) {
        let entries;
        try {
            entries = await fs.readdir(currentDir);
        } catch {
            return;
        }
        if (entries.length > 0) return;
        try {
            await fs.rmdir(currentDir);
        } catch {
            return;
        }
        currentDir = path.dirname(currentDir);
    }
}

function status(unit: InstalledUnit): FileStatus {
    return {
        targetPath: unit.relativePath,
        kind: unit.kind,
        state: unit.origin === "legacy" ? "legacy" : unit.state,
    };
}
