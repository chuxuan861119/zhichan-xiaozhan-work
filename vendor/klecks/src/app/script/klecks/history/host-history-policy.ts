import type { THistoryEntry } from './history.types';
import { composeHistoryStateData } from './compose-history-state-data';
import { estimateBytes } from './estimate-bytes';

export type THostHistoryPolicy = { maxUndoSteps: number; maxEstimatedBytes: number; softUndoBudget?: boolean };
export const DEFAULT_HOST_HISTORY_POLICY: Readonly<THostHistoryPolicy> = Object.freeze({
    maxUndoSteps: 100,
    maxEstimatedBytes: 128 * 1024 ** 2,
    softUndoBudget: true,
});
export function validateHostHistoryPolicy(policy: THostHistoryPolicy): void {
    if (!Number.isSafeInteger(policy.maxUndoSteps) || policy.maxUndoSteps < 1 || policy.maxUndoSteps > 1000 ||
        !Number.isSafeInteger(policy.maxEstimatedBytes) || policy.maxEstimatedBytes < 1) throw new Error('Invalid host history policy');
}

/** Only called after a new push has discarded its obsolete redo branch.
 * The live document is counted separately by the workspace. When this is a
 * soft target, the just-admitted edit always retains its immediate undo.
 */
export function trimHostHistory(input: readonly THistoryEntry[], policy: THostHistoryPolicy): THistoryEntry[] {
    validateHostHistoryPolicy(policy);
    if (!input.length) throw new Error('History must retain a base state');
    let entries = [...input];
    let total = entries.reduce((sum, entry) => sum + entry.memoryEstimateBytes, 0);
    const currentBytes = policy.softUndoBudget && total > policy.maxEstimatedBytes ?
        estimateBytes(composeHistoryStateData(input.map(entry => entry.data))) : 0;
    const limit = policy.maxEstimatedBytes + currentBytes;
    const minimum = policy.softUndoBudget ? 2 : 1;
    while (entries.length > minimum && (entries.length - 1 > policy.maxUndoSteps || total > limit)) {
        const previous = entries[1];
        const data = composeHistoryStateData([entries[0].data, previous.data]);
        const memoryEstimateBytes = estimateBytes(data);
        total += memoryEstimateBytes - entries[0].memoryEstimateBytes - previous.memoryEstimateBytes;
        entries = [{ timestamp: previous.timestamp, memoryEstimateBytes, description: 'oldest', data,
            ...(previous.hostSelectedLayerIds?{hostSelectedLayerIds:previous.hostSelectedLayerIds.slice()}:{}),
        }, ...entries.slice(2)];
    }
    return entries;
}
