export function resizeInspector(layout:HTMLElement,handle:HTMLElement,initial:number,save:(width:number)=>void) {
  const min=280;
  const maximum=()=>Math.max(min,Math.min(540,layout.clientWidth-340));
  let width=initial;
  function update(next:number, persist=false) {
    width=Math.min(maximum(),Math.max(min,next));
    layout.style.setProperty('--inspector-width',width+'px');
    handle.setAttribute('aria-valuemin',String(min));
    handle.setAttribute('aria-valuemax',String(maximum()));
    handle.setAttribute('aria-valuenow',String(width));
    if(persist)save(width);
  }
  let measured=false;
  const observer=new ResizeObserver(()=>{
    if(!layout.isConnected){observer.disconnect();return;}
    update(measured?width:initial);measured=true;
  });
  observer.observe(layout);
  update(initial);
  let drag:{pointer:number;x:number;width:number}|undefined;
  handle.onpointerdown=e=>{
    if(e.button!==0)return;
    e.preventDefault();handle.focus();handle.setPointerCapture(e.pointerId);
    drag={pointer:e.pointerId,x:e.clientX,width};
  };
  handle.onpointermove=e=>{
    if(drag?.pointer===e.pointerId)update(drag.width+drag.x-e.clientX);
  };
  const end=(e:PointerEvent)=>{
    if(drag?.pointer!==e.pointerId)return;
    drag=undefined;initial=width;save(width);
  };
  handle.onpointerup=end;handle.onlostpointercapture=end;
  handle.onkeydown=e=>{
    const step=e.shiftKey?48:16;
    const next={ArrowLeft:width+step,ArrowRight:width-step,Home:min,End:maximum()}[e.key];
    if(typeof next!=='number')return;
    e.preventDefault();update(next,true);initial=width;
  };
}
