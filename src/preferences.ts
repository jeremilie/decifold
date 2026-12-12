// Personal preferences: stored per account, outside the shared workspace document, so one person's
// appearance or map defaults never change what other members see. Pure module (resolver and UI).
export const themes=['system','light','dark'] as const;
export const densities=['compact','comfortable','spacious'] as const;
export const motions=['system','reduce'] as const;
export const canvasBackgrounds={paper:'Paper',white:'White',soft:'Soft gray',cool:'Cool blue'} as const;
export const zoomLevels=[0,50,75,100,125,150] as const;
export const fontSizeRange={min:12,max:18,default:14} as const;

export type Preferences={
  theme:typeof themes[number];
  fontSize:number;
  density:typeof densities[number];
  motion:typeof motions[number];
  map:{
    /** 1–10, the size shown for records that have no shared size (matches the shared node size scale). */
    nodeScale:number;
    background:keyof typeof canvasBackgrounds;
    grid:boolean;
    labels:boolean;
    /** 0 fits the canvas to the screen; otherwise a percentage. */
    zoom:typeof zoomLevels[number];
  };
  /** Preferred Portal to open first, per workspace. Access is rechecked whenever it is used. */
  entry:Record<string,string>;
};
export const defaultPreferences:Preferences={theme:'system',fontSize:fontSizeRange.default,density:'comfortable',motion:'system',
  map:{nodeScale:6,background:'paper',grid:true,labels:true,zoom:0},entry:{}};

const one=<T extends readonly unknown[]>(list:T,value:unknown):value is T[number]=>list.includes(value);
const whole=(value:unknown,min:number,max:number):value is number=>typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=max;
const identifier=/^[a-f0-9-]{36}$/;

/** Lenient read of stored data: any unknown or invalid field falls back to its default. */
export function normalizePreferences(value:unknown):Preferences {
  const raw=value&&typeof value==='object'?value as Record<string,unknown>:{};
  const map=raw.map&&typeof raw.map==='object'?raw.map as Record<string,unknown>:{};
  const fallback=defaultPreferences;
  const entry:Record<string,string>={};
  if(raw.entry&&typeof raw.entry==='object')for(const [workspace,portal] of Object.entries(raw.entry).slice(0,50))
    if(identifier.test(workspace)&&typeof portal==='string'&&identifier.test(portal))entry[workspace]=portal;
  return {
    theme:one(themes,raw.theme)?raw.theme:fallback.theme,
    fontSize:whole(raw.fontSize,fontSizeRange.min,fontSizeRange.max)?raw.fontSize:fallback.fontSize,
    density:one(densities,raw.density)?raw.density:fallback.density,
    motion:one(motions,raw.motion)?raw.motion:fallback.motion,
    map:{
      nodeScale:whole(map.nodeScale,1,10)?map.nodeScale:fallback.map.nodeScale,
      background:typeof map.background==='string'&&Object.hasOwn(canvasBackgrounds,map.background)?map.background as Preferences['map']['background']:fallback.map.background,
      grid:typeof map.grid==='boolean'?map.grid:fallback.map.grid,
      labels:typeof map.labels==='boolean'?map.labels:fallback.map.labels,
      zoom:one(zoomLevels,map.zoom)?map.zoom:fallback.map.zoom,
    },
    entry,
  };
}
/** Strict check of a submitted change; returns a readable problem or undefined. */
export function preferenceProblem(value:unknown):string|undefined {
  if(!value||typeof value!=='object'||Array.isArray(value))return 'Invalid preferences.';
  const raw=value as Record<string,unknown>;
  const map=raw.map as Record<string,unknown>|undefined;
  if(!one(themes,raw.theme))return 'Choose a light, dark or system theme.';
  if(!whole(raw.fontSize,fontSizeRange.min,fontSizeRange.max))return `Choose a text size from ${fontSizeRange.min} to ${fontSizeRange.max}.`;
  if(!one(densities,raw.density))return 'Choose an interface density.';
  if(!one(motions,raw.motion))return 'Choose a motion preference.';
  if(!map||typeof map!=='object')return 'Invalid Decision Map preferences.';
  if(!whole(map.nodeScale,1,10))return 'Choose a default node size from 1 to 10.';
  if(typeof map.background!=='string'||!Object.hasOwn(canvasBackgrounds,map.background))return 'Choose a canvas background.';
  if(typeof map.grid!=='boolean'||typeof map.labels!=='boolean')return 'Invalid Decision Map preferences.';
  if(!one(zoomLevels,map.zoom))return 'Choose a default zoom level.';
  return undefined;
}
