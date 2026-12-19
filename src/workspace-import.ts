import {DomainError} from './domain';
import {buildSample,sampleTemplate} from './sample';

/** A bounded, versioned tutorial template. Uploaded exports and identity/permission fields are never trusted. */
export function importTutorial(input:unknown,actor:string,now:string){
  if(typeof input!=='string'||input.length>4096)throw new DomainError('Choose a tutorial JSON file under 4 KB.');
  let data:unknown;
  try{data=JSON.parse(input);}catch{throw new DomainError('The file is not valid JSON.');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw new DomainError('Choose a supported Decifold tutorial JSON file.');
  const value=data as Record<string,unknown>;
  if(Object.keys(value).length!==3||value.format!=='decifold-tutorial'||value.version!==1||value.template!==sampleTemplate)
    throw new DomainError('Unsupported workspace JSON. Use the Northwind tutorial template. Workspace backup imports are not supported.');
  return buildSample(actor,now);
}
