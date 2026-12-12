// Browser-local coordinates only: never record titles, content or authorization decisions.
export type CanvasPoint={x:number;y:number};
export type CanvasLayout={positions:Map<string,CanvasPoint>;pins:Map<string,CanvasPoint>};
const limit=10000;
function points(value:unknown):Map<string,CanvasPoint> {
  const result=new Map<string,CanvasPoint>();
  if(!Array.isArray(value))return result;
  for(const row of value.slice(-limit)) {
    if(!Array.isArray(row)||typeof row[0]!=='string'||row[0].length>500||!row[1]||typeof row[1]!=='object')continue;
    const {x,y}=row[1];
    if(typeof x==='number'&&typeof y==='number'&&Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x)<=100000&&Math.abs(y)<=100000)
      result.set(row[0],{x,y});
  }
  return result;
}
export function readCanvasLayout(raw:string|null):CanvasLayout {
  try {
    const value:unknown=JSON.parse(raw??'null');
    // Before automatic persistence, this same key held an array of explicit pins.
    if(Array.isArray(value)){const pins=points(value);return {positions:new Map(pins),pins};}
    if(value&&typeof value==='object'&&'version' in value&&value.version===1)
      return {positions:points('positions' in value?value.positions:undefined),pins:points('pins' in value?value.pins:undefined)};
  }catch{/* A corrupt or blocked cache must not prevent opening the graph. */}
  return {positions:new Map(),pins:new Map()};
}
export function writeCanvasLayout(layout:CanvasLayout):string {
  return JSON.stringify({version:1,positions:[...points([...layout.positions])],pins:[...points([...layout.pins])]});
}
