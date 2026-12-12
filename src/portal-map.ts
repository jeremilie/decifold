import type {GraphEdge} from './domain';
import type {PortalData} from './portals';
export type PortalDependency=GraphEdge&{fromPortal:string;toPortal:string};
export type PortalAggregate=GraphEdge&{dependencies:GraphEdge[]};
// Curated Portal palette. Existing keys are persisted values and must remain valid;
// every tone keeps at least 4.5:1 contrast against white for icons and labels.
export const portalColors={violet:'#6750c8',indigo:'#3f4bc4',blue:'#2463eb',cyan:'#0b7189',teal:'#00856a',
  green:'#3d7a1f',amber:'#a15c07',rose:'#cc315b',plum:'#94368a',slate:'#526079'} as const;
export type PortalColor=keyof typeof portalColors;
export const portalColorNames:Record<PortalColor,string>={violet:'Violet',indigo:'Indigo',blue:'Blue',cyan:'Cyan',teal:'Teal',
  green:'Green',amber:'Amber',rose:'Rose',plum:'Plum',slate:'Slate'};
// Node importance uses a 1–10 scale. Earlier releases stored 1–5 in `sizes`;
// those map to the even steps so every saved marker keeps its exact radius.
export const nodeScaleRange={min:1,max:10,default:6} as const;
const scaleRadii=[16.5,19,21.5,24,26.5,29,32,35,38.5,42];
export const isNodeScale=(value:unknown):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=10;
export function legacySizeToScale(size:unknown):number|undefined {
  return typeof size==='number'&&Number.isInteger(size)&&size>=1&&size<=5?size*2:undefined;
}
export function nodeScale(data:{scales?:Record<string,number>;sizes?:Record<string,number>}|undefined,id:string):number|undefined {
  const scale=data?.scales&&Object.hasOwn(data.scales,id)?data.scales[id]:undefined;
  if(isNodeScale(scale))return scale;
  return data?.sizes&&Object.hasOwn(data.sizes,id)?legacySizeToScale(data.sizes[id]):undefined;
}
export function scaleRadius(scale:number):number {
  const clamped=Math.max(1,Math.min(10,scale));
  const low=Math.floor(clamped),high=Math.ceil(clamped);
  return scaleRadii[low-1]+(scaleRadii[high-1]-scaleRadii[low-1])*(clamped-low);
}
export function aggregatePortalEdges(data:PortalData,edges:PortalDependency[],canvas:string):PortalAggregate[] {
  function gateway(home:string,record:string):string|null {
    if(home===canvas)return record;
    const seen=new Set<string>();let id=home;
    while(id&&!seen.has(id)) {
      seen.add(id);const p=data.nodes[id];if(!p)return null;
      if((p.parent??'')===canvas)return id;
      id=p.parent??'';
    }
    return null;
  }
  const groups=new Map<string,PortalAggregate>();
  for(const edge of edges) {
    const from=gateway(edge.fromPortal,edge.from),to=gateway(edge.toPortal,edge.to);
    if(!from||!to||from===to||from===edge.from&&to===edge.to)continue;
    const id=JSON.stringify([from,to,edge.kind]);
    let group=groups.get(id);
    if(!group){group={id:'aggregate:'+id,from,to,kind:edge.kind,dependencies:[]};groups.set(id,group);}
    const {fromPortal:_,toPortal:__,...actual}=edge;
    if(!group.dependencies.some(item=>item.from===actual.from&&item.to===actual.to&&item.kind===actual.kind))group.dependencies.push(actual);
  }
  return [...groups.values()].sort((a,b)=>a.id!.localeCompare(b.id!)).map(group=>({...group,
    label:`${group.dependencies.length} ${group.dependencies.length===1?'dependency':'dependencies'} · ${group.kind.toLowerCase().replaceAll('_',' ')}`}));
}
