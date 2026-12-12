import type {Workspace} from './domain';

export function canEditInitiative(s: Pick<Workspace,'initiatives'|'members'>,actor:string,id?:string) {
  const role=Object.hasOwn(s.members,actor)?s.members[actor]:undefined;
  if(role==='admin')return true;
  if(role!=='editor')return false;
  const initiative=id&&Object.hasOwn(s.initiatives,id)?s.initiatives[id]:undefined;
  return !initiative?.governance||initiative.governance.editors.includes(actor)||
    initiative.owner===actor||Boolean(initiative.governance.maintainers?.includes(actor));
}
export function canManageInitiative(s:Pick<Workspace,'initiatives'|'members'>,actor:string,id:string) {
  if(s.members[actor]==='admin')return true;
  const item=s.initiatives[id];
  return s.members[actor]==='editor'&&(item?.owner===actor||Boolean(item?.governance?.maintainers?.includes(actor)));
}
export function reviewMinimum(s:Pick<Workspace,'initiatives'|'members'|'collaboration'>,id?:string) {
  return Math.max(s.collaboration.policy.minimum,(id?s.initiatives[id]?.governance?.minimum:undefined)??1);
}

// Portal access resolution lives in access.ts so the resolver and UI share one documented model.
export {portalAccess} from './access';
