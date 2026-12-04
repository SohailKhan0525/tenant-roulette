import {createFunctionFixture} from '@unhinged-labs/tenant-roulette';
import {createControlledMemoryFixtureState} from '@unhinged-labs/tenant-roulette/fixtures';
import localSuite from './local-suite.mjs';

export default function directOverlapSuite() {
  const suite = localSuite();
  const base = suite.scenarios[0];
  const adapter = base.sinks[0].adapter;
  const principals = Object.fromEntries(base.actors.map(actor => [actor.id, actor.principal]));
  const operations = ['first-save', 'second-save'].map(id => ({
    ...base.operations[0], id, bindingKey: id,
  }));
  operations.push({...base.operations[1], requires: operations.map(op => op.id)});
  const scenario = {
    ...base, id: 'direct-own-saves', operations,
    responseProjections: operations.map(op => ({operationId: op.id, dataPointers: ['']})),
    createFixture(context) {
      const store = createControlledMemoryFixtureState({
        context, adapter, sinkId: 'store', actorRecordKeys: {alpha: 'a', beta: 'b'}, principals,
      });
      const ownerKey = {alpha: 'a', beta: 'b'};
      return createFunctionFixture({adapter, state: store.state,
        ingress(inv) {
          const principal = principals[inv.actorId];
          return {kind: 'known', principal,
            provenance: {adapterId: adapter.id, source: 'ingress-boundary', surface: 'ingress:memory'}};
        },
        handlers: {async write(inv, operation) {
          // Each handler parks before the write. A sequential schedule may release it immediately.
          if (inv.actorId === 'alpha') await operation.checkpoint('before-own-save');
          return store.access({action: 'write', recordKey: ownerKey[inv.actorId], principal: principals[inv.actorId], ticket: operation.ticket,
            receiverBinding: inv.bindingKey, data: inv.input});
        }},
      });
    },
  };
  return {...suite, id: 'direct-overlap', scenarios: [scenario, suite.scenarios[1]],
    sourceFiles: [...suite.sourceFiles, 'examples/direct-overlap.mjs'],
    calibrations: [{id: 'healthy-saves', kind: 'healthy', scenarioId: scenario.id,
      surfaceIds: ['ingress:memory'], acceptableVerdicts: ['no-violation-observed'],
      requiredFindingCodes: [], createFixture: scenario.createFixture}]};
}
