import api, { NeedsAuthenticationError, route } from '@forge/api';
import { account, DomainError } from './domain';

const headers={Accept:'application/json','Content-Type':'application/json'};
export const needsConsent=(error:unknown):error is NeedsAuthenticationError=>error instanceof NeedsAuthenticationError;
const retryable=new Set([429,502,503,504]);
async function readJira(path:ReturnType<typeof route>, retry=true) {
  for(const attempt of [0,1,2]) {
    try {
      const response=await api.asUser().requestJira(path,{headers});
      if(!retry||!retryable.has(response.status)||attempt===2)return response;
      const retryAfter=response.headers?.get('retry-after');
      const seconds=retryAfter===null||retryAfter===undefined?null:Number(retryAfter);
      const delay=seconds===null?200*(attempt+1):Number.isFinite(seconds)?Math.max(0,seconds*1000):
        Math.max(0,Date.parse(retryAfter!)-Date.now());
      if(!Number.isFinite(delay)||delay>1500)return response;
      await new Promise(resolve=>setTimeout(resolve,delay));
    } catch(error) {
      if(needsConsent(error)||!retry||attempt===2)throw error;
      await new Promise(resolve=>setTimeout(resolve,200*(attempt+1)));
    }
  }
  throw new DomainError('Jira is temporarily unavailable.');
}
export type JiraStatus = {id:string;key:string;state:'NOT_STARTED'|'IN_PROGRESS'|'COMPLETED'|'UNKNOWN';updated:string|null};
export async function canCreateWorkspace() {
  const response=await readJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  return response.ok && (await response.json()).permissions?.ADMINISTER?.havePermission===true;
}
export async function verifyMember(id: string) {
  const response=await readJira(route`/rest/api/3/user?accountId=${id}`);
  if (!response.ok) throw new DomainError('Jira account could not be verified.');
  const info=await response.json();
  if(!isActiveJiraPerson(info)||info.accountId!==id) throw new DomainError('Select an active Jira user.');
  return directoryPerson(info);
}
export async function memberDisplayName(id:string):Promise<string|null> {
  try {
    const response=await readJira(route`/rest/api/3/user?accountId=${id}`,false);
    if(!response.ok)return null;
    const info=await response.json();
    return info.accountId===id&&info.active===true&&info.accountType==='atlassian'&&typeof info.displayName==='string'
      ? info.displayName.trim().slice(0,160)||null : null;
  } catch { return null; }
}
function statusOf(data:{id?:unknown;key?:unknown;fields?:{status?:{statusCategory?:{key?:string}};updated?:unknown}}):JiraStatus|null {
  if(typeof data.id!=='string'||typeof data.key!=='string')return null;
  const category=data.fields?.status?.statusCategory?.key;
  return {id:data.id,key:data.key,updated:typeof data.fields?.updated==='string'?data.fields.updated:null,
    state:category==='done'?'COMPLETED':category==='indeterminate'?'IN_PROGRESS':category==='new'?'NOT_STARTED':'UNKNOWN'};
}
/** Caller-scoped batch read. Issues the caller cannot browse are simply absent from the result. */
export async function issues(ids:string[]):Promise<Map<string,JiraStatus>> {
  const unique=[...new Set(ids)];
  if(unique.length>100||unique.some(id=>!/^\d{1,18}$/.test(id)))throw new DomainError('Use up to 100 linked Jira issue IDs.');
  const found=new Map<string,JiraStatus>();
  for(let offset=0;offset<unique.length;offset+=50) {
    const chunk=unique.slice(offset,offset+50);
    let token:string|undefined;
    for(let page=0;page<3;page++) {
      let response=await api.asUser().requestJira(route`/rest/api/3/search/jql`,{method:'POST',headers,
        body:JSON.stringify({jql:`id in (${chunk.join(',')})`,fields:['status','updated'],maxResults:50,...(token?{nextPageToken:token}:{})})});
      if(retryable.has(response.status)){
        await new Promise(resolve=>setTimeout(resolve,400));
        response=await api.asUser().requestJira(route`/rest/api/3/search/jql`,{method:'POST',headers,
          body:JSON.stringify({jql:`id in (${chunk.join(',')})`,fields:['status','updated'],maxResults:50,...(token?{nextPageToken:token}:{})})});
      }
      if(retryable.has(response.status))throw new DomainError('Jira is temporarily unavailable. Try refreshing later.');
      // JQL rejects the whole query when an ID no longer exists; fall back to individual reads.
      if(response.status===400){
        for(const id of chunk)if(!found.has(id)){const single=await issue(id);if(single)found.set(id,single);}
        break;
      }
      if(!response.ok)throw new DomainError('Jira issue status is unavailable.');
      const json=await response.json();
      for(const row of Array.isArray(json.issues)?json.issues:[]){const status=statusOf(row);if(status&&chunk.includes(status.id))found.set(status.id,status);}
      token=typeof json.nextPageToken==='string'&&json.isLast!==true?json.nextPageToken:undefined;
      if(!token)break;
    }
  }
  return found;
}
type JiraPerson = {accountId:string;displayName?:unknown;emailAddress?:unknown;active:true;accountType:'atlassian'};
export type MemberLookupMode = 'name' | 'email' | 'accountId';

function isActiveJiraPerson(value:unknown):value is JiraPerson {
  const user=value as Partial<JiraPerson>|null;
  return user?.accountType==='atlassian'&&user.active===true&&typeof user.accountId==='string'&&Boolean(user.accountId);
}
function directoryPerson(user:JiraPerson) {
  return {accountId:user.accountId,
    displayName:typeof user.displayName==='string'?user.displayName.trim().slice(0,160)||'Jira user':'Jira user'};
}
async function requireDirectoryPermission() {
  const permissions=await readJira(route`/rest/api/3/mypermissions?permissions=USER_PICKER`);
  if(!permissions.ok)throw new DomainError('Could not check Jira directory permissions. Try again.');
  if((await permissions.json()).permissions?.USER_PICKER?.havePermission!==true)
    throw new DomainError('Your Jira account needs the Browse users and groups permission to search the directory.');
}

/** Caller-scoped discovery. The result contains account IDs and display names, with no email fields. */
export async function searchUsers(query:string,mode:MemberLookupMode='email') {
  const term=query.trim();
  if(mode==='accountId') {
    if(term.length>128)throw new DomainError('Enter a valid Atlassian account ID.');
    const id=account(term);
    await requireDirectoryPermission();
    return [await verifyMember(id)];
  }
  if(mode==='email'&&!/^[^\s@]+@[^\s@]+$/.test(term))
    throw new DomainError('Enter a full Atlassian account email address.');
  if(mode==='name'&&term.length<2)throw new DomainError('Enter at least two characters of the person’s name.');
  const response=await readJira(route`/rest/api/3/user/search?query=${term}&maxResults=10`);
  if(!response.ok)throw new DomainError('Jira user search is unavailable. Check your Browse users and groups permission and try again.');
  const rows:unknown=await response.json();
  if(!Array.isArray(rows))throw new DomainError('Jira returned an invalid directory response. Try again.');
  const normalized=term.toLowerCase();
  const users=rows.filter(isActiveJiraPerson).filter(user=>{
    if(mode==='email')return typeof user.emailAddress==='string'&&user.emailAddress.toLowerCase()===normalized;
    return typeof user.displayName==='string'&&normalized.split(/\s+/).every(word=>String(user.displayName).toLowerCase().includes(word));
  });
  const people=[...new Map(users.map(user=>[user.accountId,directoryPerson(user)])).values()];
  if(mode==='email'&&people.length>1)
    throw new DomainError('Jira returned more than one account for that email. Search by the verified Atlassian account ID instead.');
  // An empty Jira search can also mean the caller cannot browse the directory.
  if(!people.length)await requireDirectoryPermission();
  return people;
}

export async function issue(id: string): Promise<JiraStatus|null> {
  if(!/^(?:[A-Z][A-Z0-9_]*-\d+|\d+)$/.test(id)) throw new DomainError('Use a Jira issue key or ID.');
  const response=await readJira(route`/rest/api/3/issue/${id}?fields=status,updated`);
  if(retryable.has(response.status))throw new DomainError('Jira is temporarily unavailable. Try refreshing later.');
  if(!response.ok) return null;
  return statusOf(await response.json());
}
export async function projects(start:number) {
  const response=await readJira(route`/rest/api/3/project/search?startAt=${start}&maxResults=25`);
  if(!response.ok) throw new DomainError('Jira projects unavailable.');
  const json=await response.json();
  return {rows:json.values.map(({key,name}:{key:string;name:string})=>({key,name})),more:json.isLast===false};
}
export async function types(project:string,start:number) {
  const response=await readJira(route`/rest/api/3/issue/createmeta/${project}/issuetypes?startAt=${start}&maxResults=25`);
  if(!response.ok) throw new DomainError('Jira issue types unavailable. Check Create Issues permission.');
  const json=await response.json();
  return {rows:(json.values ?? json.issueTypes ?? []).filter((x:{subtask:boolean})=>!x.subtask)
    .map(({id,name}:{id:string;name:string})=>({id,name})),more:json.startAt+json.maxResults<json.total};
}
async function metadata(project:string,type:string) {
  const ids=new Set<string>();
  const required=new Set<string>();
  let start=0;
  for(let page=0;page<10;page++) {
    const response=await api.asUser().requestJira(
      route`/rest/api/3/issue/createmeta/${project}/issuetypes/${type}?startAt=${start}&maxResults=50`);
    if(!response.ok) throw new DomainError('Jira creation metadata unavailable.');
    const result=await response.json();
    const rows=result.fields??result.values??[];
    for(const field of rows) {
      const key=field.fieldId??field.key;
      ids.add(key);
      if (field.required&&!field.hasDefaultValue) required.add(key);
    }
    start+=rows.length;
    if(!rows.length||start>=result.total||result.isLast===true) return {ids,required};
  }
  throw new DomainError('Jira returned too many create fields.');
}
export async function assignable(project:string,query:string,start:number) {
  const response=await readJira(route`/rest/api/3/user/assignable/search?project=${project}&query=${query}&startAt=${start}&maxResults=25`);
  if(!response.ok) throw new DomainError('Assignable users unavailable.');
  const rows=await response.json();
  return rows.filter((x:{active:boolean})=>x.active).map(({accountId,displayName}:{accountId:string;displayName:string})=>({accountId,displayName}));
}
export async function prepareCreate(project:string,type:string,summary:string,due?:string|null,assignee?:string,description?:string) {
  const {ids,required}=await metadata(project,type);
  if (assignee) {
    const response=await readJira(route`/rest/api/3/user/assignable/search?project=${project}&accountId=${assignee}`);
    if(!ids.has('assignee')||!response.ok||!(await response.json()).some((x:{accountId:string})=>x.accountId===assignee))
      throw new DomainError('The chosen account cannot be assigned for this Jira issue.');
  }
  const fields:Record<string,unknown>={project:{key:project},issuetype:{id:type},summary};
  if (due && ids.has('duedate')) fields.duedate=due;
  if (assignee) fields.assignee={accountId:assignee};
  if(description&&ids.has('description')) fields.description={type:'doc',version:1,content:[
    {type:'paragraph',content:[{type:'text',text:description}]}]};
  if([...required].some(x=>!Object.hasOwn(fields,x)))
    throw new DomainError('This Jira issue type requires fields decifold cannot fill. Create it in Jira and link it here.');
  return fields;
}
export async function send(fields:Record<string,unknown>,marker:string):Promise<{state:'DONE'|'UNCERTAIN'|'FAILED';id?:string; consent?:NeedsAuthenticationError}> {
  try {
    const response=await api.asUser().requestJira(route`/rest/api/3/issue`,{method:'POST',headers,
      body:JSON.stringify({fields,properties:[{key:'decifold.operation',value:{id:marker}}]})});
    if(response.status===201) {
      const result=await response.json();
      return typeof result.id==='string'&&/^\d+$/.test(result.id)?{state:'DONE',id:result.id}:{state:'UNCERTAIN'};
    }
    return [400,401,403,404,422,429].includes(response.status)?{state:'FAILED'}:{state:'UNCERTAIN'};
  } catch (error) {
    if(needsConsent(error)) return {state:'FAILED',consent:error};
    return {state:'UNCERTAIN'};
  }
}
export async function matchesOperation(issueId:string,operation:string) {
  let response=await readJira(route`/rest/api/3/issue/${issueId}/properties/decifold.operation`);
  if(response.status===404)response=await readJira(route`/rest/api/3/issue/${issueId}/properties/commitflow.operation`);
  return response.ok&&(await response.json()).value?.id===operation;
}
