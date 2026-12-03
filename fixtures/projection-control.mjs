import {fixtureSuite} from './memory-suite.mjs';

// Deliberate observation-model control, not a faulty application or historical exploit.
// The controlled store still performs only ordinary authorized operations. The expected
// synthetic selector output is replaced with a predeclared scalar solely to calibrate
// the relational comparison and reduction path.
export default function projectionControl(){
  const suite=fixtureSuite();
  suite.sourceFiles=['fixtures/memory-suite.mjs','fixtures/projection-control.mjs'];
  suite.scenarios=suite.scenarios.map(scenario=>{
    const base=scenario.createFixture;
    const id=scenario.worlds.protectedActorId;
    const varied=scenario.worlds.changedActorIds[0];
    return {...scenario,operations:[...scenario.operations,{
      id:'extra',actorId:id,action:'control',requires:[],bindingKey:'extra',input:null,
      expectedOutcome:{kind:'allowed',code:'OK',requiredDataPointers:[]},effectRules:[]
    }],createFixture(context){
      const fixture=base(context);
      return {...fixture,async invoke(operation,ctx) {
        if(operation.action==='control'){
          ctx.recordIngress({kind:'known',principal:scenario.actors.find(a=>a.id===id).principal,
            provenance:{adapterId:'memory',source:'ingress-boundary',surface:'ingress:memory'}});
          return {kind:'allowed',code:'OK',data:null};
        }
        const result=await fixture.invoke(operation,ctx);
        if(operation.actorId!==id) return result;
        return {...result,data:context.world.privateData[varied]};
      }};
    }};
  });
  return suite;
}
