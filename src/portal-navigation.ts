import type {Portal} from './portals';
// Work only with the authorized projection. Never search hidden ancestors.
const segment=(title:string)=>title.replaceAll('%','%25').replaceAll('/','%2F');
export function portalPaths(nodes:Record<string,Pick<Portal,'id'|'title'|'parent'>>) {
  const paths:{id:string;path:string;chain:string[]}[]=[{id:'',path:'Organization',chain:[]}];
  for(const portal of Object.values(nodes)) {
    const chain:string[]=[];const seen=new Set<string>();let cursor=portal.id;
    while(cursor&&nodes[cursor]&&!seen.has(cursor)) {
      seen.add(cursor);chain.unshift(cursor);cursor=nodes[cursor].parent??'';
    }
    if(cursor)continue;
    paths.push({id:portal.id,path:['Organization',...chain.map(id=>segment(nodes[id].title))].join('/'),chain});
  }
  return paths;
}
export function resolvePortalPath(nodes:Parameters<typeof portalPaths>[0],input:string) {
  let parts:string[];
  try {parts=input.trim().split('/').filter(Boolean).map(p=>decodeURIComponent(p.trim()).toLocaleLowerCase());}
  catch {return undefined;}
  if(parts[0]==='organization')parts.shift();
  const matches=portalPaths(nodes).filter(p=>p.chain.length===parts.length&&
    p.chain.every((id,index)=>nodes[id].title.toLocaleLowerCase()===parts[index]));
  return matches.length===1?matches[0].id:undefined;
}
