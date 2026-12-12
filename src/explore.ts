import type {GraphEdge} from './domain';

export const mapModes=['Overview','My Work','Impact Analysis','Blockers'] as const;
export type MapMode=typeof mapModes[number];
const impactKinds=new Set(['IMPLEMENTS','DEPENDS_ON','BLOCKS','CONTRIBUTES_TO']);
type RecordNode={id:string;kind:string;initiative?:string};

export function mapNeighborhood(edges:GraphEdge[],seeds:Iterable<string>,mode:MapMode,focused:boolean) {
  const allowed=new Set(seeds);
  if(mode==='Overview'&&!focused)return null;
  const directed=mode==='Impact Analysis';
  const adjacent=new Map<string,string[]>();
  function link(from:string,to:string) {
    if(!adjacent.has(from))adjacent.set(from,[]);
    adjacent.get(from)!.push(to);
  }
  for(const edge of edges) {
    if(directed&&!impactKinds.has(edge.kind))continue;
    if(edge.kind==='BLOCKS'||edge.kind==='CONTRIBUTES_TO')link(edge.from,edge.to);
    else link(edge.to,edge.from);
    if(!directed) {
      if(edge.kind==='BLOCKS'||edge.kind==='CONTRIBUTES_TO')link(edge.to,edge.from);
      else link(edge.from,edge.to);
    }
  }
  let frontier=[...allowed];
  for(let step=0;step<(directed?12:1)&&frontier.length;step++){
    const next:string[]=[];
    for(const id of frontier)for(const candidate of adjacent.get(id)??[])if(!allowed.has(candidate)){
      allowed.add(candidate);next.push(candidate);
    }
    frontier=next;
  }
  return allowed;
}
export function graphPage<T extends RecordNode>(matches:T[],priority:Set<string>,limit:number) {
  return [...matches.filter(record=>priority.has(record.id)),...matches.filter(record=>!priority.has(record.id))].slice(0,limit);
}
