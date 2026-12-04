// Internal comparison for a separately acquired inspector readback. A matching label
// cannot authenticate its origin or bind it to an attempt; callers must do both.
import { adjudicateCompletedTrial } from '../../dist/adjudicate.js';
import { equalJson } from '../../dist/json.js';
import { validateStateSnapshot } from '../../dist/validation.js';
export function unexplainedReferenceRowChange(scenario, world, limits, adapter, receipt, sinkId, key, inspectorBefore, inspectorAfter) {
    try {
        const before = validateStateSnapshot(inspectorBefore);
        const after = validateStateSnapshot(inspectorAfter);
        const sink = scenario.sinks[0];
        const ops = scenario.operations;
        const start = before.sinkState[sinkId];
        if (scenario.sinks.length !== 1 || sink?.id !== sinkId || !equalJson(sink.adapter, adapter) ||
            !start || start.pendingWork !== 0 || start.committedEffectIds.length ||
            !receipt.initialState || !receipt.final || !equalJson(before, receipt.initialState) ||
            receipt.initial !== 'verified' || receipt.drain !== 'verified' || receipt.dispose !== 'verified' ||
            receipt.recoveredOperation !== undefined || receipt.findings.length || receipt.status !== 'no-violation-observed' ||
            receipt.started !== ops.length || receipt.settled !== ops.length || receipt.responses.size !== ops.length ||
            receipt.ingress.size !== ops.length || receipt.events.length !== 2 * ops.length)
            return false;
        // Restrict this first comparison to ordinary, dependency-free writes in
        // declaration order, with one completed receipt pair per dispatch.
        const gates = ops.map(op => ({ operationId: op.id, label: '$dispatch', occurrence: 0 }));
        const tape = gates.map((release, i) => ({ release, enabled: gates.slice(i).sort((a, b) => a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0) }));
        if (!equalJson(receipt.decisions, tape))
            return false;
        for (const [i, op] of ops.entries()) {
            const attempted = receipt.events[2 * i], committed = receipt.events[2 * i + 1];
            const a = attempted.effect, c = committed.effect;
            const data = c.data;
            const ingress = receipt.ingress.get(op.id)?.[0];
            if (ingress?.kind !== 'known' || ingress.provenance.surface !== `ingress:${adapter.id}` ||
                [a, c].some(e => e.provenance.surface !== `effect:${sinkId}` || e.authority.kind !== 'known' ||
                    e.authority.provenance.surface !== `effect:${sinkId}`))
                return false;
            if (op.requires.length || op.action !== 'write' || op.expectedOutcome.kind !== 'allowed' ||
                attempted.late || committed.late || attempted.op.id !== op.id || committed.op.id !== op.id ||
                a.stage !== 'attempted' || c.stage !== 'committed' || a.effectId !== c.effectId ||
                a.action !== 'write' || c.action !== 'write' || a.sinkId !== sinkId || c.sinkId !== sinkId ||
                !data || typeof data !== 'object' || !('key' in data) || !('value' in data) || typeof data.key !== 'string' ||
                data.key === key || !equalJson(a.data, { key: data.key }) || !equalJson(data.value, op.input) ||
                !equalJson(c.targetOwner, { kind: 'actor', actorId: op.actorId }))
                return false;
        }
        const reviewed = adjudicateCompletedTrial(receipt, scenario, world, limits, adapter);
        if (reviewed.status !== 'no-violation-observed' || reviewed.findings.length || !reviewed.final)
            return false;
        const predicted = validateStateSnapshot(reviewed.final);
        const state = after.sinkState[sinkId];
        const original = before.sinkState[sinkId]?.records.find(row => row.key === key);
        const actual = state?.records.find(row => row.key === key);
        if (!state || !original || !actual || !equalJson(actual.owner, original.owner) || equalJson(actual.data, original.data))
            return false;
        // Undo exactly one data-cell difference. Every other row, committed ID,
        // watermark, pending-work count, and inspector identity must still match.
        const records = state.records.map(row => row.key === key ? original : row);
        return equalJson(predicted, { ...after, sinkState: { ...after.sinkState, [sinkId]: { ...state, records } } });
    }
    catch {
        return false;
    }
}
