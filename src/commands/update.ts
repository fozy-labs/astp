import fs from "node:fs/promises";

import {
    assertBundleSources,
    compareVersions,
    downloadBundle,
    downloadBundleRefs,
    groupTemplateItems,
    isOptionalRef,
    loadInstalled,
    readUnitDescription,
    syncBundle,
    validateUnitTargets,
    writeLock,
} from "@/core/index.js";
import type { TemplateUnit } from "@/core/units.js";
import type { Bundle, FileStatus, InstalledBundle, InstallTarget, InstallTargetType, Platform } from "@/types/index.js";
import { resolveTarget } from "@/types/index.js";
import { describeUnitCounts } from "@/ui/format.js";
import {
    isInteractive,
    selectNewUnits,
    selectPlatform,
    selectTarget,
    showInfo,
    showSuccess,
    showUpdateReport,
    spinner,
    warnForeign,
    warnKeptRemoved,
    warnLegacyModified,
    warnModified,
    warnReleased,
} from "@/ui/prompts.js";

import { mergeReports, Sources } from "./sources.js";

export interface UpdateOptions {
    force?: boolean;
    platform?: Platform;
    target?: InstallTargetType;
}

interface UpdatePlan {
    bundleName: string;
    bundle: Bundle;
    spec: string;
    resolvedCommit?: string;
    installed: InstalledBundle | undefined;
    tempDir: string;
    units: TemplateUnit[];
    selected: Set<string>;
    declined: Set<string>;
}

export async function executeUpdate(options: UpdateOptions): Promise<void> {
    const platform: Platform = options.platform ?? (await selectPlatform());
    const target: InstallTarget = options.target
        ? resolveTarget(platform, options.target)
        : await selectTarget(platform);
    const installedState = await loadInstalled(target.rootDir);
    if (installedState.bundles.length === 0) {
        showInfo("No astp-managed files found.");
        return;
    }

    const s = spinner();
    const sources = new Sources(target);
    const tempDirs: string[] = [];
    try {
        s.start("Fetching manifests...");
        const opened = await sources.openInstalled(installedState.bundles, installedState.lock);
        const persistResolvedCommits = async (): Promise<void> => {
            let changed = false;
            for (const [bundleName, source] of opened) {
                const lockBundle = installedState.lock.bundles[bundleName];
                if (
                    !lockBundle ||
                    lockBundle.resolvedCommit ||
                    !source.resolvedCommit ||
                    !source.manifest.bundles[bundleName]
                ) {
                    continue;
                }
                lockBundle.resolvedCommit = source.resolvedCommit;
                changed = true;
            }
            if (changed) await writeLock(target.rootDir, installedState.lock);
        };
        s.stop("Manifests fetched.");
        sources.warnIfNewer();
        const report = mergeReports(
            [...new Set(opened.values())].map((entry) =>
                compareVersions(
                    installedState.bundles.filter((bundle) => opened.get(bundle.bundleName) === entry),
                    entry.manifest,
                    platform,
                ),
            ),
        );
        const bundleNames = new Set(report.updates.map((update) => update.bundleName));
        if (options.force) {
            for (const bundle of installedState.bundles) {
                if (
                    bundle.units.some((unit) => unit.state === "modified") &&
                    opened.get(bundle.bundleName)!.manifest.bundles[bundle.bundleName]
                ) {
                    bundleNames.add(bundle.bundleName);
                }
            }
        }
        if (report.updates.length > 0 || report.notInManifest.length > 0) showUpdateReport(report);

        const forceCommand = `astp update --force --platform ${target.platform} --target ${target.type}`;
        const unchanged: FileStatus[] = [];
        const unavailable: FileStatus[] = [];
        for (const { bundleName, units } of installedState.bundles) {
            if (bundleNames.has(bundleName)) continue;
            const skipped = opened.get(bundleName)!.manifest.bundles[bundleName] ? unchanged : unavailable;
            for (const unit of units) {
                if (unit.state !== "modified") continue;
                skipped.push({
                    targetPath: unit.relativePath,
                    kind: unit.kind,
                    state: unit.origin === "legacy" ? "legacy" : unit.state,
                });
            }
        }
        warnSkippedModified(unchanged, forceCommand);
        warnSkippedModified(unavailable);

        const plans: UpdatePlan[] = [];
        for (const bundleName of bundleNames) {
            const { source, spec, manifest } = opened.get(bundleName)!;
            const bundle = manifest.bundles[bundleName];
            if (!bundle) continue;
            const installed = installedState.bundles.find((entry) => entry.bundleName === bundleName);
            const units = groupTemplateItems(bundle, platform);
            validateUnitTargets(target.rootDir, units);
            const manifestPaths = new Set(units.map((unit) => unit.relativePath));
            const tracked = new Set(
                installed?.units
                    .filter((unit) => manifestPaths.has(unit.relativePath))
                    .map((unit) => unit.relativePath) ?? [],
            );
            const oldDeclined = new Set(installed?.declined.filter((unitPath) => manifestPaths.has(unitPath)) ?? []);
            const newUnits = units.filter(
                (unit) => !tracked.has(unit.relativePath) && !oldDeclined.has(unit.relativePath),
            );
            const downloadUnits = units.filter((unit) => !isOptionalRef(unit) || tracked.has(unit.relativePath));
            s.start(`Downloading ${bundleName}...`);
            const tempDir = await downloadBundle(source, bundle, downloadUnits, platform);
            tempDirs.push(tempDir);
            s.stop(`Downloaded ${bundleName}.`);
            await assertBundleSources(tempDir, bundleName, downloadUnits);
            for (const unit of units) {
                const description = await readUnitDescription(tempDir, unit);
                if (description) unit.description = description;
            }

            const checked =
                isInteractive() && newUnits.length > 0
                    ? new Set(await selectNewUnits(bundleName, newUnits))
                    : new Set(newUnits.filter((unit) => !unit.optional).map((unit) => unit.relativePath));
            const selected = new Set([...tracked, ...checked]);
            const declined = new Set([
                ...oldDeclined,
                ...newUnits.filter((unit) => !checked.has(unit.relativePath)).map((unit) => unit.relativePath),
            ]);
            const selectedRefs = units.filter(
                (unit) => isOptionalRef(unit) && !tracked.has(unit.relativePath) && selected.has(unit.relativePath),
            );
            if (selectedRefs.length > 0) {
                await downloadBundleRefs(source, bundle, selectedRefs, tempDir);
                await assertBundleSources(tempDir, bundleName, selectedRefs);
                for (const unit of selectedRefs) {
                    const description = await readUnitDescription(tempDir, unit);
                    if (description) unit.description = description;
                }
            }

            plans.push({
                bundleName,
                bundle,
                spec,
                resolvedCommit: opened.get(bundleName)!.resolvedCommit,
                installed,
                tempDir,
                units,
                selected,
                declined,
            });
        }

        const totals = {
            installed: [] as FileStatus[],
            removed: [] as FileStatus[],
            skipped: [] as FileStatus[],
            kept: [] as FileStatus[],
        };
        for (const plan of plans) {
            s.start(`Updating ${plan.bundleName}...`);
            const result = await syncBundle({
                target,
                source: plan.spec,
                resolvedCommit: plan.resolvedCommit,
                bundle: plan.bundle,
                installed: plan.installed,
                lock: installedState.lock,
                tempDir: plan.tempDir,
                units: plan.units,
                selected: plan.selected,
                declined: plan.declined,
                force: options.force ?? false,
            });
            totals.installed.push(...result.installed);
            totals.removed.push(...result.removed);
            totals.skipped.push(...result.skipped, ...result.foreign);
            totals.kept.push(...result.kept, ...result.released);
            warnSkippedModified(result.skipped, forceCommand);
            if (result.kept.length > 0) warnKeptRemoved(result.kept);
            if (result.released.length > 0) warnReleased(result.released);
            if (result.foreign.length > 0) warnForeign(plan.bundleName, result.foreign, target);
            s.stop(`Updated ${plan.bundleName}.`);
        }

        await persistResolvedCommits();
        const synced = plans.length > 0;
        if (!synced) {
            if (report.notInManifest.length === 0) showInfo("All bundles up to date.");
        } else {
            showSuccess(
                `Updated ${countStatuses(totals.installed)}${totals.skipped.length ? `, skipped ${countStatuses(totals.skipped)}` : ""}${
                    totals.removed.length ? `, removed ${countStatuses(totals.removed)}` : ""
                }${totals.kept.length ? `, kept ${countStatuses(totals.kept)}` : ""}`,
            );
        }
    } finally {
        for (const tempDir of tempDirs) await fs.rm(tempDir, { recursive: true, force: true });
        await sources.close();
    }
}

function warnSkippedModified(skipped: FileStatus[], command?: string): void {
    const legacy = skipped.filter((status) => status.state === "legacy");
    const modified = skipped.filter((status) => status.state !== "legacy");
    if (modified.length > 0) warnModified(modified, command);
    if (legacy.length > 0) warnLegacyModified(legacy, command);
}

function countStatuses(statuses: FileStatus[]): string {
    return describeUnitCounts(statuses.map((status) => ({ kind: status.kind, path: status.targetPath })));
}
