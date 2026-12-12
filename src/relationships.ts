export type StructuredRelationshipKind = 'IMPLEMENTS' | 'DEPENDS_ON' | 'BLOCKS' | 'CONTRIBUTES_TO';
type Endpoint = {kind:string;initiative?:string};

export function structuredRelationshipKinds(from:Endpoint,to:Endpoint): StructuredRelationshipKind[] {
  if(!from.initiative||!to.initiative)return [];
  if(from.initiative!==to.initiative)return ['Action','Decision'].includes(from.kind)&&['Action','Decision'].includes(to.kind)&&
    (from.kind==='Action'||to.kind==='Action')?['DEPENDS_ON','BLOCKS']:[];
  if(from.kind==='Action') {
    if(to.kind==='Action')return ['DEPENDS_ON','BLOCKS'];
    if(to.kind==='Decision')return ['IMPLEMENTS','DEPENDS_ON','BLOCKS'];
    if(to.kind==='Milestone')return ['CONTRIBUTES_TO'];
  }
  return from.kind==='Decision'&&to.kind==='Action'?['DEPENDS_ON','BLOCKS']:[];
}
