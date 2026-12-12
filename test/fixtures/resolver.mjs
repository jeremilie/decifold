import {build} from 'esbuild';

// Bundles the real resolver with storage/Jira/Confluence/privacy replaced by `globalThis.decifoldP0` fakes.
export async function syntheticResolver() {
  const fixtureExports={
    store:['list','createSample','workspaceId','load','create','save','auditPage','publicationEvidence','exportWorkspacePage','beginWorkspaceErasure','workspaceErasureStatus','resumeWorkspaceErasure','loadPreferences','savePreferences','clearPreferences'],
    jira:['canCreateWorkspace','prepareCreate','issue','send','needsConsent','projects','types','assignable','matchesOperation','verifyMember','memberDisplayName','issues','searchUsers'],
    confluence:['readConfluencePage'],
    privacy:['privacyStatus','reportWorkspacePrivacy'],
  };
  const result=await build({entryPoints:['src/resolver.ts'],bundle:true,format:'esm',platform:'node',write:false,plugins:[
    {name:'synthetic-p0-sdk',setup(plugin) {
      plugin.onResolve({filter:/^@forge\/resolver$/},()=>({path:'resolver',namespace:'p0-fixture'}));
      plugin.onResolve({filter:/^\.\/(store|jira|confluence|privacy)$/},args=>({path:args.path.slice(2),namespace:'p0-fixture'}));
      plugin.onLoad({filter:/.*/,namespace:'p0-fixture'},({path})=>({contents:path==='resolver'?
        'export default class Resolver { define(key,fn){(this.handlers??={})[key]=fn;if(key==="decifold")this.handler=fn;} getDefinitions(){return this.handler;} }':
        fixtureExports[path].map(name=>`export const ${name}=(...args)=>globalThis.decifoldP0.${path}.${name}(...args);`).join('\n'),
      }));
    }},
  ]});
  return (await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'))).handler;
}
