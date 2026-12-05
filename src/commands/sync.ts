import fs from "node:fs/promises";

import {
    assertBundleSources,
    computeTemplateUnitHash,
    downloadBundle,
    groupTemplateItems,
    isLegacyBlockUnit,
    legacyBlockOverlapFinder,
    loadInstalled,
    syncBundle,
    validateUnitTargets,
} from "@/core/index.js";
import type { LockBundle, RevisionOptions } from "@/core/index.js";
import type { TemplateUnit } from "@/core/units.js";
import type { Bundle, FileStatus, InstalledBundle, InstallTargetType, Platform } from "@/types/index.js";
import { resolveTarget } from "@/types/index.js";
import { describeUnitCounts } from "@/ui/format.js";
import {
    selectPlatform,
    selectTarget,
    showInfo,
    showSuccess,
    spinner,
    warnForeign,
    warnMixedVersion,
    warnModified,
} from "@/ui/prompts.js";

import type { OpenedSource } from "./sources.js";
import { lockedRefRevisions, Sources } from "./sources.js";

export interface SyncOptions {
    force?: boolean;
    platform?: Platform;
    target?: InstallTargetType;
}

export async function executeSync(options: SyncOptions): Promise<void> {
    const platform = options.platform ?? (await selectPlatform());
    const target = options.target ? resolveTarget(platform, options.target) : await selectTarget(platform);
    const installedState = await loadInstalled(target.rootDir);
    const bundles = installedState.bundles.filter((bundle) => installedState.lock.bundles[bundle.bundleName]);
    if (bundles.length === 0) {
        showInfo("No astp-managed files found.");
        return;
    }

    const unverifiable: string[] = [];
    const overlapping: string[] = [];
    const findLegacyBlockOverlap = legacyBlockOverlapFinder(installedState.lock);
    const restorablePaths = new Map<string, Set<string>>();
    const restorable = bundles.filter(({ bundleName }) => {
        const entries = Object.entries(installedState.lock.bundles[bundleName]!.units);
        const selected = new Set<string>();
        for (const [unitPath, unit] of entries) {
            if (isLegacyBlockUnit(unit)) {
                unverifiable.push(`  • ${bundleName}/${unitPath}`);
                continue;
            }
            const overlap = findLegacyBlockOverlap(bundleName, unitPath);
            if (overlap) overlapping.push(`  • ${bundleName}/${unitPath} overlaps ${overlap}`);
            else selected.add(unitPath);
        }
        restorablePaths.set(bundleName, selected);
        return entries.length === 0 || selected.size > 0;
    });
    if (unverifiable.length > 0) {
        showInfo(
            `Legacy block units cannot be restored by sync, even with --force — skipped:\n${unverifiable.join("\n")}\n` +
                `For bundles still in the manifest, run \`astp update --force --platform ${target.platform} --target ${target.type}\` to replace these units or delete those removed from their bundle.`,
        );
    }
    if (overlapping.length > 0) {
        showInfo(`Locked units overlapping legacy block units — skipped:\n${overlapping.join("\n")}`);
    }
    if (restorable.length === 0) return;

    const s = spinner();
    const sources = new Sources(target);
    const tempDirs: string[] = [];
    try {
        s.start("Fetching locked sources...");
        const opened = await sources.openInstalled(restorable, installedState.lock, { locked: true });
        s.stop("Locked sources fetched.");
        sources.warnIfNewer();

        const plans: Array<{
            bundleName: string;
            installed: InstalledBundle;
            source: OpenedSource;
            bundle: Bundle;
            tempDir: string;
            units: TemplateUnit[];
            selected: Set<string>;
            declined: Set<string>;
        }> = [];
        const mixedVersion: Array<{ bundle: string; unit: string; version: string; sourceVersion: string }> = [];
        for (const installed of restorable) {
            const bundleName = installed.bundleName;
            const lockBundle = installedState.lock.bundles[bundleName]!;
            const source = opened.get(bundleName)!;
            const bundle = source.manifest.bundles[bundleName];
            if (!bundle) throw new Error(`Bundle '${bundleName}' is missing from its locked source '${source.spec}'`);
            const units = groupTemplateItems(bundle, platform);
            const selected = new Set<string>();
            const lockedVersions = new Set(Object.values(lockBundle.units).map((unit) => unit.version));
            for (const unitPath of restorablePaths.get(bundleName)!) {
                const lockUnit = lockBundle.units[unitPath]!;
                if (lockedVersions.size > 1 && lockUnit.version !== bundle.version) {
                    mixedVersion.push({
                        bundle: bundleName,
                        unit: unitPath,
                        version: lockUnit.version,
                        sourceVersion: bundle.version,
                    });
                    continue;
                }
                if (!units.some((unit) => unit.relativePath === unitPath)) {
                    throw new Error(`Locked unit '${bundleName}/${unitPath}' is missing from its locked manifest`);
                }
                selected.add(unitPath);
            }

            const downloadUnits = units.filter((unit) => selected.has(unit.relativePath));
            validateUnitTargets(target.rootDir, downloadUnits);
            s.start(`Downloading ${bundleName}...`);
            const tempDir = await downloadBundle(
                source.source,
                bundle,
                downloadUnits,
                platform,
                syncRefRevisions(lockBundle, downloadUnits),
            );
            tempDirs.push(tempDir);
            await assertBundleSources(tempDir, bundleName, downloadUnits);
            s.stop(`Downloaded ${bundleName}.`);

            for (const unit of downloadUnits) {
                const lockUnit = lockBundle.units[unit.relativePath]!;
                if (
                    lockUnit.version !== bundle.version ||
                    (await computeTemplateUnitHash(tempDir, unit)) !== lockUnit.hash
                ) {
                    throw new Error(
                        `Locked unit '${bundleName}/${unit.relativePath}' does not match its source; run astp update before sync`,
                    );
                }
            }
            plans.push({
                bundleName,
                installed: {
                    ...installed,
                    units: installed.units.filter((unit) => unit.origin === "lock" && selected.has(unit.relativePath)),
                },
                source,
                bundle,
                tempDir,
                units,
                selected,
                declined: new Set(lockBundle.declined),
            });
        }
        if (mixedVersion.length > 0) warnMixedVersion(mixedVersion);

        const installedStatuses: FileStatus[] = [];
        const skipped: FileStatus[] = [];
        const foreign: Parameters<typeof warnForeign>[1] = [];
        for (const plan of plans) {
            s.start(`Syncing ${plan.bundleName}...`);
            const result = await syncBundle({
                target,
                source: plan.source.spec,
                resolvedCommit: plan.source.resolvedCommit,
                writeLock: false,
                bundle: plan.bundle,
                installed: plan.installed,
                lock: installedState.lock,
                tempDir: plan.tempDir,
                units: plan.units,
                selected: plan.selected,
                declined: plan.declined,
                force: options.force ?? false,
            });
            installedStatuses.push(...result.installed);
            skipped.push(...result.skipped);
            foreign.push(...result.foreign);
            if (result.foreign.length > 0) warnForeign(plan.bundleName, result.foreign, target);
            s.stop(`Synced ${plan.bundleName}.`);
        }
        if (skipped.length > 0) {
            warnModified(skipped, `astp sync --force --platform ${target.platform} --target ${target.type}`);
        }
        showSuccess(
            `Synced ${describeUnitCounts(installedStatuses.map((status) => ({ kind: status.kind, path: status.targetPath })))} to ${target.rootDir}${skipped.length ? `, skipped ${describeUnitCounts(skipped.map((status) => ({ kind: status.kind, path: status.targetPath })))}` : ""}${foreign.length ? `, declined ${foreign.length}` : ""}`,
        );
    } finally {
        for (const tempDir of tempDirs) await fs.rm(tempDir, { recursive: true, force: true });
        await sources.close();
    }
}

function syncRefRevisions(lockBundle: LockBundle, units: TemplateUnit[]): ReadonlyMap<string, RevisionOptions> {
    const revisions = new Map(lockedRefRevisions(lockBundle, true));
    for (const unit of units) {
        if (unit.kind === "skill" && unit.ref && !revisions.has(unit.relativePath)) {
            revisions.set(unit.relativePath, { requireLocked: true });
        }
    }
    return revisions;
}
