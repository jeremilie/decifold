import type {CanvasLayout} from './canvas-layout';
import {portalColors,scaleRadius} from './portal-map';
import {layoutNetwork,settleCollisions,zoomAt,type Camera} from './force-layout';
import type {GraphEdge} from './domain';
import {icon,recordIcons} from './icons';

// `size` is the 1–10 importance scale (see portal-map.ts).
interface GraphNode {id:string;title:string;kind:string;group?:string;preview?:string;size?:number;color?:keyof typeof portalColors}
type Point={x:number;y:number};
export type GraphView=CanvasLayout&{camera?:Camera};
const palette:Record<string,string>={
  IMPLEMENTS:'#059669',DEPENDS_ON:'#2935cb',BLOCKS:'#e23b54',CONTRIBUTES_TO:'#d68816',RELATED_TO:'#8a8d9d',CONTAINS:'#9a93b3',
};
export function edgeTone(kind:string){return palette[kind]??'#647481';}
const edgeCaption=(kind:string)=>kind.toLowerCase().replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());

export function forceGraph(records:GraphNode[],edges:GraphEdge[],state:GraphView,opts:{
  pinChanged?:()=>void;
  /** Personal preferences: hide relationship captions; initial zoom percentage (0 fits the canvas). */
  labels?:boolean;zoom?:number;
  selected:string;source:string;target:string;path:string[];pathKinds:string[];choose:(id:string)=>void;inspect?:(id:string)=>void;inspectEdge:(edge:GraphEdge)=>void;
}) {
  const node=(tag:string,css:string,text?:string)=>{
    const element=document.createElement(tag);
    element.className=css;
    if(text)element.textContent=text;
    return element;
  };
  const zone=node('div','network force-viewport');
  zone.tabIndex=0;
  zone.setAttribute('aria-label','Interactive dependency graph');
  const world=node('div','force-world');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('class','force-edges');
  const preview=node('div','force-preview');
  preview.hidden=true;
  world.append(svg);
  zone.append(world,preview);
  const positions=layoutNetwork(records,edges,state.pins,state.positions);
  for(const [id,pin] of state.pins) {
    const n=positions.get(id);
    if(n)Object.assign(n,pin);
  }
  function rememberPositions(){
    for(const [id,{x,y}] of positions)state.positions.set(id,{x,y});
    opts.pinChanged?.();
  }
  const lookup=new Map(records.map(n=>[n.id,n]));
  const nodes=new Map<string,HTMLButtonElement>();
  const labels=node('div','force-labels');
  world.append(labels);
  const lanes=new Map<string,number>();
  const lines=edges.flatMap(edge=>{
    if(!positions.has(edge.from)||!positions.has(edge.to))return [];
    const group=document.createElementNS(svg.namespaceURI,'g');
    const path=document.createElementNS(svg.namespaceURI,'path');
    const hit=document.createElementNS(svg.namespaceURI,'path');
    const arrow=document.createElementNS(svg.namespaceURI,'path');
    const inspectable=Boolean(edge.id)&&edge.kind!=='CONTAINS';
    const caption=node(inspectable?'button':'span','force-edge-label',edge.label||edgeCaption(edge.kind));
    if(edge.id?.startsWith('aggregate:'))caption.classList.add('aggregate-label');
    if(inspectable){caption.setAttribute('type','button');caption.setAttribute('aria-label','Inspect '+(edge.label||edgeCaption(edge.kind)));caption.onclick=event=>{event.stopPropagation();opts.inspectEdge(edge);};}
    const laneKey=JSON.stringify([edge.from,edge.to].sort()),lane=lanes.get(laneKey)??0;lanes.set(laneKey,lane+1);
    const tooltip=document.createElementNS(svg.namespaceURI,'title');
    tooltip.textContent=edge.label?`${edgeCaption(edge.kind)} · ${edge.label}`:edgeCaption(edge.kind);
    const tone=edgeTone(edge.kind);
    caption.style.setProperty('--edge-tone',tone);
    path.setAttribute('stroke',tone);
    path.setAttribute('class','force-edge');
    path.setAttribute('data-kind',edge.kind);
    path.append(tooltip);
    arrow.setAttribute('fill',tone);
    arrow.setAttribute('class','force-arrow');
    hit.setAttribute('class','force-edge-hit');
    hit.setAttribute('aria-hidden','true');
    if(edge.kind==='RELATED_TO'||edge.kind==='CONTAINS')path.setAttribute('stroke-dasharray','5 5');
    if(inspectable){hit.removeAttribute('aria-hidden');hit.setAttribute('role','button');hit.setAttribute('tabindex','0');hit.setAttribute('aria-label','Inspect edge '+(edge.label||edgeCaption(edge.kind)));hit.addEventListener('click',()=>opts.inspectEdge(edge));hit.addEventListener('keydown',(event:Event)=>{const key=(event as KeyboardEvent).key;if(key==='Enter'||key===' '){event.preventDefault();opts.inspectEdge(edge);}});}
    group.append(path,arrow);
    if(inspectable)group.append(hit);
    svg.append(group);
    labels.append(caption);caption.hidden=true;
    return [{edge,group,path,hit,arrow,caption,lane}];
  });
  const adjacent=new Map(records.map(record=>[record.id,new Set<string>()]));
  for(const {edge} of lines) {
    adjacent.get(edge.from)?.add(edge.to);
    adjacent.get(edge.to)?.add(edge.from);
  }

  let view={...state.camera??{scale:1,x:0,y:0}};
  let destination={...view};
  let animation=0;
  let hovered='';
  const priorityNodes=[...records].sort((a,b)=>
    Number(b.kind==='Decision')-Number(a.kind==='Decision')||
    positions.get(b.id)!.degree-positions.get(a.id)!.degree||a.id.localeCompare(b.id));
  const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches||document.documentElement.dataset.motion==='reduce';
  function separateLabels(scale:number) {
    type Bounds={left:number;right:number;top:number;bottom:number};
    const reserved:Bounds[]=[];
    const active=new Set([opts.selected,hovered,opts.source,opts.target,...opts.path]);
    const connected=adjacent.get(hovered||opts.selected);
    const ordered=[...priorityNodes].sort((a,b)=>
      (active.has(b.id)?2:connected?.has(b.id)?1:0)-(active.has(a.id)?2:connected?.has(a.id)?1:0));
    const overlaps=(a:Bounds,b:Bounds)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
    const factor=Math.max(scale,Math.min(.92,1.65*scale));
    const measured=ordered.map(record=>{
      const label=nodes.get(record.id)!.querySelector<HTMLElement>('.force-node-label')!;
      return {record,label,width:label.offsetWidth*factor,height:label.offsetHeight*factor};
    });
    const bounds={left:16-view.x,right:zone.clientWidth-16-view.x,top:8-view.y,bottom:zone.clientHeight-8-view.y};
    for(const {x,y,radius} of positions.values()) {
      const space=radius*scale+3;
      reserved.push({left:x*scale-space,right:x*scale+space,top:y*scale-space,bottom:y*scale+space});
    }
    // Place visible relationship captions first, then fit node titles around both
    // marker outlines and captions. Keep labels close to their actual curve.
    for(const {edge,caption,lane} of lines){
      if(caption.hidden)continue;
      const a=positions.get(edge.from)!,b=positions.get(edge.to)!;
      const dx=b.x-a.x,dy=b.y-a.y,d=Math.max(1,Math.hypot(dx,dy)),ux=dx/d,uy=dy/d;
      const ax=a.x+ux*a.radius,ay=a.y+uy*a.radius,bx=b.x-ux*(b.radius+2),by=b.y-uy*(b.radius+2);
      const bend=14+lane*22,cx=(ax+bx)/2-uy*bend,cy=(ay+by)/2+ux*bend;
      const width=caption.offsetWidth*factor,height=caption.offsetHeight*factor;
      const candidates=[.5,.32,.68,.2,.8].flatMap(t=>[0,22,-22,44,-44,72,-72,104,-104].map(offset=>({
        x:(1-t)*(1-t)*ax+2*(1-t)*t*cx+t*t*bx-uy*offset,
        y:(1-t)*(1-t)*ay+2*(1-t)*t*cy+t*t*by+ux*offset,
      })));
      const point=candidates.find(point=>{
        const box={left:point.x*scale-width/2,right:point.x*scale+width/2,top:point.y*scale-height*.55,bottom:point.y*scale+height*.45};
        return box.left>=bounds.left&&box.right<=bounds.right&&box.top>=bounds.top&&box.bottom<=bounds.bottom&&!reserved.some(other=>overlaps(other,box));
      })??candidates[0];
      caption.style.left=point.x+'px';caption.style.top=point.y+'px';
      reserved.push({left:point.x*scale-width/2-4,right:point.x*scale+width/2+4,top:point.y*scale-height*.55-4,bottom:point.y*scale+height*.45+4});
    }
    for(const {record,label,width,height} of measured) {
      const button=nodes.get(record.id)!;
      if(scale<.55&&!active.has(record.id)&&!connected?.has(record.id)&&
        !['Initiative','Decision','Milestone','Portal','Organization'].includes(record.kind)){
        button.classList.add('label-collision');
        continue;
      }
      const {x,y,radius}=positions.get(record.id)!;
      const px=x*scale,py=y*scale;
      const gap=radius*scale+6;
      const slots=[
        [px-width/2,py+gap],[px-width/2,py-gap-height],
        [px+gap,py-height/2],[px-gap-width,py-height/2],
      ];
      const fits=([left,top]:number[])=>{
        const box={left,right:left+width,top,bottom:top+height};
        return box.left>=bounds.left&&box.right<=bounds.right&&box.top>=bounds.top&&box.bottom<=bounds.bottom&&
          !reserved.some(other=>overlaps(other,box));
      };
      const slot=slots.find(fits)??(active.has(record.id)?slots[0]:undefined);
      button.classList.toggle('label-collision',!slot);
      if(!slot)continue;
      const [left,top]=slot;
      label.style.setProperty('--label-x',(left-px)/scale+'px');
      label.style.setProperty('--label-y',(top-py)/scale+'px');
      reserved.push({left:left-2,right:left+width+2,top:top-2,bottom:top+height+2});
    }
  }
  function paintCamera() {
    world.style.transform='translate('+view.x+'px, '+view.y+'px) scale('+view.scale+')';
    world.style.setProperty('--label-scale',String(Math.max(1,Math.min(1.65,.92/view.scale))));
  }
  function animateCamera() {
    animation=0;
    if(!zone.isConnected)return;
    const finished=Math.abs(view.x-destination.x)+Math.abs(view.y-destination.y)<.45&&Math.abs(view.scale-destination.scale)<.001;
    const step=reduce||finished?1:.28;
    view={x:view.x+(destination.x-view.x)*step,y:view.y+(destination.y-view.y)*step,
      scale:view.scale+(destination.scale-view.scale)*step};
    paintCamera();
    if(step!==1)animation=requestAnimationFrame(animateCamera);
    else separateLabels(view.scale);
  }
  function moveCamera(camera:Camera,animate=false,reflow=true) {
    destination=camera;
    state.camera=camera;
    if(animate&&!reduce){if(!animation)animation=requestAnimationFrame(animateCamera);}
    else {
      cancelAnimationFrame(animation);animation=0;
      view=camera;paintCamera();
      if(reflow&&nodes.size===records.length)separateLabels(view.scale);
    }
  }
  function fit(animate=false) {
    if(!positions.size||!zone.clientWidth)return;
    const values=[...positions.values()];
    const left=Math.min(...values.map(n=>n.x-n.radius))-100,right=Math.max(...values.map(n=>n.x+n.radius))+100;
    const top=Math.min(...values.map(n=>n.y-n.radius))-50,bottom=Math.max(...values.map(n=>n.y+n.radius))+90;
    const scale=Math.max(.18,Math.min(1.24,(zone.clientWidth-25)/(right-left),(zone.clientHeight-35)/(bottom-top)));
    moveCamera({scale,x:zone.clientWidth/2-(left+right)/2*scale,y:zone.clientHeight/2-(top+bottom)/2*scale},animate);
  }
  // Fit everything, then apply the person's preferred zoom around the canvas center.
  function initialView() {
    fit(false);
    if(opts.zoom&&zone.clientWidth)moveCamera(zoomAt(destination,opts.zoom/100,zone.clientWidth/2,zone.clientHeight/2));
  }
  function zoom(factor:number,x=zone.clientWidth/2,y=zone.clientHeight/2) {
    moveCamera(zoomAt(destination,destination.scale*factor,x,y),true);
  }
  function draw() {
    for(const [id,button] of nodes) {
      const {x,y}=positions.get(id)!;
      button.style.left=x+'px';
      button.style.top=y+'px';
    }
    for(const {edge,path,hit,arrow,caption,lane} of lines) {
      const a=positions.get(edge.from)!,b=positions.get(edge.to)!;
      const dx=b.x-a.x,dy=b.y-a.y,distance=Math.max(1,Math.hypot(dx,dy));
      const ux=dx/distance,uy=dy/distance;
      const ax=a.x+ux*a.radius,ay=a.y+uy*a.radius,bx=b.x-ux*(b.radius+2),by=b.y-uy*(b.radius+2);
      const bend=14+lane*22;
      const cx=(ax+bx)/2-uy*bend,cy=(ay+by)/2+ux*bend;
      caption.style.left=((ax+bx)/4+cx/2)+'px';
      caption.style.top=((ay+by)/4+cy/2)+'px';
      const segment='M '+ax+' '+ay+' Q '+cx+' '+cy+' '+bx+' '+by;
      path.setAttribute('d',segment);hit.setAttribute('d',segment);
      if(!['RELATED_TO','CONTAINS'].includes(edge.kind))arrow.setAttribute('d','M '+bx+' '+by+' L '+(bx-ux*8-uy*4)+' '+(by-uy*8+ux*4)+
        ' L '+(bx-ux*8+uy*4)+' '+(by-uy*8-ux*4)+' Z');
    }
  }
  function emphasize(id:string) {
    hovered=id;
    const center=id||opts.selected;
    const neighbors=adjacent.get(center);
    const path=opts.path;
    for(const [key,button] of nodes) {
      const onPath=path.includes(key);
      button.classList.toggle('highlighted',onPath);
      button.classList.toggle('connected',key!==center&&Boolean(neighbors?.has(key)));
      button.classList.toggle('dimmed',Boolean(center)&&key!==center&&!neighbors?.has(key)&&!onPath&&key!==opts.source&&key!==opts.target);
    }
    let labelsShown=0;
    for(const {edge,group,path:line,caption} of lines) {
      const a=path.indexOf(edge.from),b=path.indexOf(edge.to);
      const forward=edge.kind==='BLOCKS'||edge.kind==='CONTRIBUTES_TO';
      const index=forward?a:b;
      const onPath=index>=0&&(forward?b:a)===index+1&&opts.pathKinds[index]===edge.kind;
      const incident=Boolean(center)&&(edge.from===center||edge.to===center);
      group.classList.toggle('context-edge',!['IMPLEMENTS','DEPENDS_ON','BLOCKS','CONTRIBUTES_TO','RELATED_TO'].includes(edge.kind));
      line.classList.toggle('highlighted',onPath);
      line.classList.toggle('incident',incident);
      group.classList.toggle('dimmed',Boolean(center)&&!onPath&&!incident);
      const show=edge.kind!=='CONTAINS'&&(onPath||incident||!center&&records.length<=18);
      caption.hidden=opts.labels===false||!show||labelsShown>=7;
      if(!caption.hidden)labelsShown++;
    }
    const record=lookup.get(id);
    preview.hidden=!record;
    if(record)preview.replaceChildren(node('span','force-preview-kind',record.kind),node('strong','force-preview-title',nodes.get(id)?.querySelector('.force-node-label')?.textContent??record.title),
      node('span','force-preview-meta',[record.preview,positions.get(id)!.degree+' connections',state.pins.has(id)?'Pinned':''].filter(Boolean).join(' · ')));
    if(nodes.size===records.length)separateLabels(view.scale);
  }

  let gesture:{pointer:number;id?:string;point:Point;start:Point;moved:boolean}|undefined;
  let suppressClick=false;
  const touches=new Map<number,Point>();
  let pinch:{distance:number;view:Camera;center:Point}|undefined;
  function local(event:PointerEvent|WheelEvent) {
    const rect=zone.getBoundingClientRect();
    return {x:event.clientX-rect.left,y:event.clientY-rect.top};
  }
  function start(event:PointerEvent,id?:string) {
    if(event.button!==0)return;
    suppressClick=false;
    const point=local(event);
    if(event.pointerType==='touch') {
      touches.set(event.pointerId,point);
      if(touches.size===2) {
        const [a,b]=[...touches.values()];
        pinch={distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y)),view:{...view},center:{x:(a.x+b.x)/2,y:(a.y+b.y)/2}};
        gesture=undefined;
        return;
      }
    }
    if(gesture)return;
    moveCamera(view);
    const position=id?positions.get(id)!:view;
    gesture={pointer:event.pointerId,id,point,start:{x:position.x,y:position.y},moved:false};
  }
  for(const record of records) {
    const button=document.createElement('button');
    button.type='button';
    button.className='force-node '+record.kind.toLowerCase();
    button.setAttribute('aria-label',record.kind+' '+record.title);
    if(record.kind==='Stakeholder')button.dataset.stakeholder=record.id;
    button.setAttribute('aria-pressed',String([opts.selected,opts.source,opts.target].includes(record.id)));
    button.style.setProperty('--node-size',positions.get(record.id)!.radius*2+'px');
    button.setAttribute('aria-keyshortcuts','P');
    button.title='Drag to move · P toggles pinning · right-click to inspect';
    if(record.size!==undefined)button.dataset.size=String(record.size);
    button.classList.toggle('pinned',state.pins.has(record.id));
    if(record.color&&Object.hasOwn(portalColors,record.color))button.style.setProperty('--entity',portalColors[record.color]);
    if(record.kind==='Portal')button.title='Open portal · right-click to inspect · drag to move · P toggles pinning';
    const dot=node('span','force-node-dot');dot.append(icon(recordIcons[record.kind]??'map'));
    button.append(dot,node('span','force-node-label',record.title));
    button.onpointerenter=(event)=>{if(event.pointerType==='mouse'&&!gesture)emphasize(record.id);};
    button.onpointerleave=()=>{if(!gesture&&hovered===record.id)emphasize('');};
    button.onfocus=()=>{if(!gesture&&record.id!==opts.selected)emphasize(record.id);};
    button.onblur=()=>emphasize('');
    button.onpointerdown=event=>{event.stopPropagation();start(event,record.id);};
    button.onclick=()=>{if(!suppressClick)opts.choose(record.id);suppressClick=false;};
    button.oncontextmenu=event=>{if(opts.inspect){event.preventDefault();opts.inspect(record.id);}};
    button.onkeydown=event=>{if(event.key.toLowerCase()==='p'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){event.preventDefault();togglePin(record.id);return;}if(opts.inspect&&(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')){
      event.preventDefault();opts.inspect(record.id);
    }};
    nodes.set(record.id,button);
    world.append(button);
  }
  zone.onpointerdown=event=>{if(!(event.target instanceof Element)||!event.target.closest('.force-edge-hit'))start(event);};
  zone.onpointermove=event=>{
    const point=local(event);
    if(touches.has(event.pointerId))touches.set(event.pointerId,point);
    if(pinch&&touches.size===2) {
      const [a,b]=[...touches.values()];
      const next=zoomAt(pinch.view,pinch.view.scale*Math.hypot(a.x-b.x,a.y-b.y)/pinch.distance,pinch.center.x,pinch.center.y);
      next.x+=(a.x+b.x)/2-pinch.center.x;next.y+=(a.y+b.y)/2-pinch.center.y;
      moveCamera(next,false,false);
      return;
    }
    if(!gesture||gesture.pointer!==event.pointerId)return;
    const dx=point.x-gesture.point.x,dy=point.y-gesture.point.y;
    if(!gesture.moved&&Math.hypot(dx,dy)<5)return;
    if(!gesture.moved) {
      gesture.moved=true;
      zone.setPointerCapture(event.pointerId);
      zone.classList.add('dragging');
      emphasize('');
    }
    if(gesture.id) {
      const position=positions.get(gesture.id)!;
      position.x=gesture.start.x+dx/view.scale;position.y=gesture.start.y+dy/view.scale;
      draw();
    } else moveCamera({scale:view.scale,x:gesture.start.x+dx,y:gesture.start.y+dy},false,false);
  };
  function finish(event:PointerEvent) {
    touches.delete(event.pointerId);
    if(pinch){pinch=undefined;suppressClick=true;separateLabels(view.scale);}
    if(!gesture||gesture.pointer!==event.pointerId)return;
    if(gesture.moved) {
      suppressClick=true;
      if(gesture.id) {
        const {x,y}=positions.get(gesture.id)!;
        if(state.pins.has(gesture.id))state.pins.set(gesture.id,{x,y});
      }
    }
    const changed=gesture.moved&&Boolean(gesture.id);
    if(changed){settleCollisions(positions,new Map([...state.pins,[gesture.id!,positions.get(gesture.id!)!]]));draw();for(const [id,button] of nodes)button.classList.toggle('pinned',state.pins.has(id));}
    gesture=undefined;
    if(changed)rememberPositions();
    zone.classList.remove('dragging');
    separateLabels(view.scale);
  }
  zone.onpointerup=finish;
  zone.onpointercancel=finish;
  zone.onpointerleave=event=>{if(gesture&&!gesture.moved&&event.pointerType==='mouse')finish(event);};
  zone.addEventListener('wheel',event=>{
    event.preventDefault();
    const {x,y}=local(event);
    zoom(Math.exp(-Math.max(-160,Math.min(160,event.deltaY))*.003),x,y);
  },{passive:false});
  zone.onkeydown=event=>{
    if(event.target!==zone)return;
    const pan:Record<string,Point>={ArrowLeft:{x:45,y:0},ArrowRight:{x:-45,y:0},ArrowUp:{x:0,y:45},ArrowDown:{x:0,y:-45}};
    if(event.key==='+'||event.key==='=')zoom(1.2);
    else if(event.key==='-')zoom(1/1.2);
    else if(event.key==='0')fit();
    else if(pan[event.key])moveCamera({...destination,x:destination.x+pan[event.key].x,y:destination.y+pan[event.key].y},true);
    else return;
    event.preventDefault();
  };
  // Live marker resizing: interpolate the radius and any collision displacement so
  // edges, arrowheads and labels track the marker on every frame.
  let resizing=0,resizeFallback=0;
  function resize(id:string,scale:number){
    const target=positions.get(id),button=nodes.get(id);
    if(!target||!button)return;
    cancelAnimationFrame(resizing);
    button.dataset.size=String(scale);
    const from=new Map([...positions].map(([key,p])=>[key,{...p}]));
    const goal=new Map([...positions].map(([key,p])=>[key,{...p}]));
    goal.get(id)!.radius=scaleRadius(scale);
    settleCollisions(goal,new Map([...state.pins,[id,{x:target.x,y:target.y}]]));
    const apply=(t:number)=>{
      for(const [key,p] of positions){
        const a=from.get(key)!,b=goal.get(key)!;
        p.x=a.x+(b.x-a.x)*t;p.y=a.y+(b.y-a.y)*t;p.radius=a.radius+(b.radius-a.radius)*t;
        if(a.radius!==b.radius||a.x!==b.x||a.y!==b.y)nodes.get(key)?.style.setProperty('--node-size',p.radius*2+'px');
      }
      draw();
    };
    if(reduce){window.clearTimeout(resizeFallback);apply(1);separateLabels(view.scale);rememberPositions();return;}
    const started=performance.now();
    // Forge iframes may defer animation frames; finish deterministically regardless.
    const finish=()=>{cancelAnimationFrame(resizing);window.clearTimeout(resizeFallback);apply(1);separateLabels(view.scale);rememberPositions();};
    const step=(now:number)=>{
      const k=Math.min(1,(now-started)/160);
      if(k>=1){finish();return;}
      apply(1-(1-k)**3);resizing=requestAnimationFrame(step);
    };
    window.clearTimeout(resizeFallback);
    resizeFallback=window.setTimeout(finish,260);
    resizing=requestAnimationFrame(step);
  }
  function togglePin(id:string){
    const position=positions.get(id);if(!position)return;
    if(state.pins.has(id))state.pins.delete(id);else state.pins.set(id,{x:position.x,y:position.y});
    nodes.get(id)?.classList.toggle('pinned',state.pins.has(id));rememberPositions();
  }
  draw();emphasize('');
  // Forge iframes can defer animation frames while occluded. Initial placement
  // and resize observation must still run after the synchronous DOM mount.
  queueMicrotask(()=>{
    if(!zone.isConnected)return;
    rememberPositions();
    if(state.camera){paintCamera();separateLabels(view.scale);}else initialView();
    let size={width:zone.clientWidth,height:zone.clientHeight};
    const resize=new ResizeObserver(()=>{
      if(!zone.isConnected){resize.disconnect();return;}
      if(zone.clientWidth===size.width&&zone.clientHeight===size.height)return;
      size={width:zone.clientWidth,height:zone.clientHeight};
      initialView();
    });
    resize.observe(zone);
    void document.fonts.ready.then(()=>{if(zone.isConnected)separateLabels(view.scale);});
  });
  return {zone,fit,zoom,togglePin,resize,center:(id:string)=>{
    const position=positions.get(id);
    if(position)moveCamera({scale:view.scale,x:zone.clientWidth/2-position.x*view.scale,
      y:zone.clientHeight/2-position.y*view.scale},true);
  }};
}
