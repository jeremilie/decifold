export type SortDirection='asc'|'desc';
export type SortValue=string|number|null|undefined;
/** Stable, non-mutating sorting; unknown values stay last in either direction. */
export function sortRecords<T>(rows:readonly T[],value:(row:T)=>SortValue,direction:SortDirection):T[] {
  const sign=direction==='desc'?-1:1;
  return rows.map((row,index)=>({row,index,value:value(row)})).sort((a,b)=>{
    const missing=(v:SortValue)=>v===null||v===undefined||v===''||typeof v==='number'&&!Number.isFinite(v);
    if(missing(a.value)||missing(b.value))return Number(missing(a.value))-Number(missing(b.value))||a.index-b.index;
    const compared=typeof a.value==='number'&&typeof b.value==='number'?a.value-b.value:
      String(a.value).localeCompare(String(b.value),undefined,{numeric:true,sensitivity:'base'});
    return sign*compared||a.index-b.index;
  }).map(item=>item.row);
}
