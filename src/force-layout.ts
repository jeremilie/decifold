import {isNodeScale,scaleRadius} from './portal-map';
export type Camera = {x:number;y:number;scale:number};
export type NodePosition = {x:number;y:number;radius:number;degree:number};
type Arc = {from:string;to:string;kind?:string};
export type LayoutRecord = {id:string;group?:string;kind?:string;size?:number};

export function zoomAt(view:Camera,scale:number,x:number,y:number):Camera {
  const next=Math.max(.18,Math.min(2.5,scale));
  const ratio=next/view.scale;
  return {x:x-(x-view.x)*ratio,y:y-(y-view.y)*ratio,scale:next};
}

export function layoutNetwork(records:(string|LayoutRecord)[],edges:Arc[],pins:Map<string,{x:number;y:number}>=new Map(),remembered:Map<string,{x:number;y:number}>=new Map()) {
  const nodes=new Map<string,NodePosition>();
  const neighbors=new Map<string,Set<string>>();
  const lookup=new Map(records.map(record=>typeof record==='string'?[record,{id:record} as LayoutRecord]:[record.id,record]));
  const ordered=[...lookup.keys()].sort();
  const groups=[...new Set([...lookup.values()].flatMap(r=>r.group?[r.group]:[]))].sort();
  const counts=new Map<string,number>();
  for(const record of lookup.values())if(record.group)counts.set(record.group,(counts.get(record.group)??0)+1);
  const largest=Math.max(1,...counts.values());
  const anchors=new Map(groups.map((group,index)=>{
    const angle=Math.PI*2*index/groups.length;
    const radius=groups.length>1?Math.max(245,58*Math.sqrt(largest))/Math.max(.36,Math.sin(Math.PI/groups.length)):0;
    return [group,{x:Math.cos(angle)*radius,y:Math.sin(angle)*radius*.74}] as const;
  }));
  const spread=Math.max(130,45*Math.sqrt(ordered.length));
  ordered.forEach((id,index)=>{
    const angle=index*2.3999632297;
    const distance=Math.sqrt((index+.5)/ordered.length)*spread;
    const anchor=anchors.get(lookup.get(id)!.group??'');
    nodes.set(id,{x:(anchor?.x??0)+Math.cos(angle)*distance,y:(anchor?.y??0)+Math.sin(angle)*distance*.77,radius:12,degree:0});
    neighbors.set(id,new Set());
  });
  const weights=new Map<string,number>();
  for(const {from,to,kind} of edges) {
    if(from===to||!nodes.has(from)||!nodes.has(to))continue;
    neighbors.get(from)!.add(to);
    neighbors.get(to)!.add(from);
    const key=JSON.stringify([from,to].sort());
    const weight=kind==='BELONGS_TO'?.27:kind==='RELATED_TO'?.64:1;
    weights.set(key,Math.max(weight,weights.get(key)??0));
  }
  const springs=[];
  for(const [id,links] of neighbors) {
    const node=nodes.get(id)!;
    node.degree=links.size;
    const kind=lookup.get(id)?.kind;
    const size=lookup.get(id)?.size;
    // `size` is the 1–10 importance scale; unscaled records keep the kind-based radius.
    node.radius=isNodeScale(size)?scaleRadius(size):
      (kind==='Decision'?25:kind==='Portal'?30:kind==='Initiative'?24:22)+Math.min(5,Math.sqrt(links.size)*1.5);
    for(const target of [...links].sort())if(id<target)springs.push([node,nodes.get(target)!,weights.get(JSON.stringify([id,target]))!] as const);
  }
  // Saved automatic positions anchor this layout pass without becoming explicit pins.
  const fixed=new Map([...remembered,...pins]);
  for(const [id,point] of fixed){const node=nodes.get(id);if(node)Object.assign(node,point);}
  if(ordered.every(id=>fixed.has(id)))return nodes;
  const particles=[...nodes.values()];
  const assigned=ordered.map(id=>anchors.get(lookup.get(id)?.group??''));
  const iterations=particles.length>120?64:152;
  const fx=new Float64Array(particles.length),fy=new Float64Array(particles.length);
  const indices=new Map(particles.map((node,index)=>[node,index]));
  for(let pass=0;pass<iterations;pass++) {
    fx.fill(0);fy.fill(0);
    for(let i=0;i<particles.length;i++) {
      const a=particles[i];
      const anchor=assigned[i];
      fx[i]-=(a.x-(anchor?.x??0))*(groups.length>1&&anchor? .092:.05);
      fy[i]-=(a.y-(anchor?.y??0))*(groups.length>1&&anchor? .092:.064);
      for(let j=i+1;j<particles.length;j++) {
        const b=particles[j];
        const dx=a.x-b.x,dy=a.y-b.y;
        const d=Math.max(1,Math.hypot(dx,dy));
        const desired=Math.max(a.radius+b.radius+40,140+44*Math.abs(dx)/d);
        const repel=Math.max(0,610/d-1.15)+Math.max(0,desired-d)*.33;
        const k=repel/d;
        fx[i]+=dx*k;fy[i]+=dy*k;fx[j]-=dx*k;fy[j]-=dy*k;
      }
    }
    for(const [a,b,weight] of springs) {
      const dx=b.x-a.x,dy=b.y-a.y;
      const distance=Math.max(1,Math.hypot(dx,dy));
      const k=(distance-157)*.21*weight/distance;
      const first=indices.get(a)!,second=indices.get(b)!;
      fx[first]+=dx*k;fy[first]+=dy*k;fx[second]-=dx*k;fy[second]-=dy*k;
    }
    const step=.52*(1-pass/iterations)+.04;
    particles.forEach((node,index)=>{
      if(fixed.has(ordered[index]))return;
      node.x+=Math.max(-29,Math.min(29,fx[index]*step));
      node.y+=Math.max(-29,Math.min(29,fy[index]*step));
    });
  }
  settleCollisions(nodes,fixed);
  return nodes;
}

export function settleCollisions(nodes:Map<string,NodePosition>,pins:Map<string,{x:number;y:number}>) {
  const particles=[...nodes.entries()];
  for(let pass=0;pass<48;pass++){
    let moved=false;
    for(let i=0;i<particles.length;i++){
      const [aid,a]=particles[i];
      for(let j=i+1;j<particles.length;j++){
        const [bid,b]=particles[j],af=pins.has(aid),bf=pins.has(bid);
        if(af&&bf)continue;
        const dx=b.x-a.x,dy=b.y-a.y,distance=Math.hypot(dx,dy),clearance=a.radius+b.radius+24;
        if(distance>=clearance-.01)continue;
        const shift=(clearance-distance)/(af||bf?1:2);
        const x=distance?dx/distance:1,y=distance?dy/distance:0;
        if(!af){a.x-=x*shift;a.y-=y*shift;}
        if(!bf){b.x+=x*shift;b.y+=y*shift;}
        moved=true;
      }
    }
    if(!moved)break;
  }
}
