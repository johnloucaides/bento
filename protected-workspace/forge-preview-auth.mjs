// Offline provisioning contract. Never contacts Keycloak or KAS, never
// consumes credentials. Apply only on a disposable Forge qualification realm.
export const CLIENT = 'bento-tdf-preview';
const subject = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const attr = s => typeof s === 'string' && /^https:\/\/bento-preview\.forge\.lan\/attr\/qualification\/value\/(Control|Restricted)$/.test(s);
const assert = (ok, message) => { if (!ok) throw Error(message); };
const same = (a,b) => Array.isArray(a) && a.length===b.length && new Set(a).size===a.length && b.every(x=>a.includes(x));
export function previewPlan({redirect, entitled, unentitled}) {
  assert(subject(entitled)&&subject(unentitled)&&entitled!==unentitled,'distinct test subjects required');
  assert(typeof redirect==='string'&&/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/bento-callback$/.test(redirect),'exact native loopback callback required');
  const port=Number(new URL(redirect).port); assert(port>=1024&&port<=65535,'unprivileged explicit callback port required');
  const client={clientId:CLIENT,protocol:'openid-connect',enabled:false,publicClient:true,standardFlowEnabled:true,implicitFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:false,fullScopeAllowed:false,redirectUris:[redirect],webOrigins:[],defaultClientScopes:['roles'],optionalClientScopes:[],attributes:{'dpop.bound.access.tokens':'true','pkce.code.challenge.method':'S256','access.token.lifespan':'300','access.token.signed.response.alg':'RS256','use.refresh.tokens':'false'},protocolMappers:[{name:'bento-opentdf-audience',protocol:'openid-connect',protocolMapper:'oidc-audience-mapper',config:{'included.client.audience':'opentdf','access.token.claim':'true','id.token.claim':'false'}}]};
  const condition=(selector,values)=>({subjectExternalSelectorValue:selector,operator:'SUBJECT_MAPPING_OPERATOR_ENUM_IN',subjectExternalValues:values});
  const mapping=(value,subjects)=>({attribute:'https://bento-preview.forge.lan/attr/qualification/value/'+value,subjectSets:[{conditionGroups:[{booleanOperator:'CONDITION_BOOLEAN_TYPE_ENUM_AND',conditions:[condition('.sub',subjects),condition('.azp',[CLIENT]),condition('.realm_access.roles[]',['opentdf-standard'])]}]}]});
  return {client,realmRoleScope:['opentdf-standard'],namespace:'bento-preview.forge.lan',attribute:'qualification',rule:'ALL_OF',mappings:[mapping('Control',[entitled,unentitled]),mapping('Restricted',[entitled])],subjects:[entitled,unentitled]};
}
// Checks normalized read-back evidence, not a signed attestation or a proof
// of effective permissions. Unknown/unaccounted policy mappings fail closed.
export function verifyPreviewReadback(plan, evidence) {
  const c=evidence?.client, expected=plan.client;
  assert(c&&evidence.existingClientCount===1,'exactly one preview client required');
  for(const k of ['clientId','protocol','enabled','publicClient','standardFlowEnabled','implicitFlowEnabled','directAccessGrantsEnabled','serviceAccountsEnabled','fullScopeAllowed']) assert(c[k]===expected[k],'client setting mismatch: '+k);
  for(const k of ['redirectUris','webOrigins','defaultClientScopes','optionalClientScopes']) assert(same(c[k],expected[k]),'client list mismatch: '+k);
  for(const [k,v] of Object.entries(expected.attributes)) assert(c.attributes?.[k]===v,'client attribute mismatch: '+k);
  assert(!Object.hasOwn(c,'secret')||!c.secret,'unexpected client secret');
  assert(c.protocolMappers?.length===1,'unexpected direct protocol mappers');
  const m=c.protocolMappers[0], p=expected.protocolMappers[0];
  assert(m.name===p.name&&m.protocol===p.protocol&&m.protocolMapper===p.protocolMapper,'audience mapper mismatch');
  for(const [k,v] of Object.entries(p.config)) assert(m.config?.[k]===v,'audience mapper config mismatch');
  assert(same(evidence.realmRoleScope,plan.realmRoleScope),'unexpected realm role scope');
  assert(Array.isArray(evidence.users)&&evidence.users.length===2,'two user records required');
  for(const s of plan.subjects){const matches=evidence.users.filter(u=>u.subject===s);assert(matches.length===1,'subject mismatch');const u=matches[0];assert(u.enabled===true&&u.serviceAccount===false&&same(u.effectiveOpenTDFRoles,['opentdf-standard']),'non-admin user required');}
  assert(evidence.namespace===plan.namespace&&evidence.rule===plan.rule&&evidence.attribute===plan.attribute,'policy namespace/rule mismatch');
  assert(Array.isArray(evidence.mappings)&&evidence.mappings.length===2,'unexpected subject mappings');
  for(const want of plan.mappings){const rows=evidence.mappings.filter(m=>m.attribute===want.attribute);assert(attr(want.attribute)&&rows.length===1,'mapping mismatch');const sets=rows[0].subjectSets;assert(Array.isArray(sets)&&sets.length===1&&sets[0].conditionGroups?.length===1,'unexpected subject sets');const group=sets[0].conditionGroups[0], target=want.subjectSets[0].conditionGroups[0];assert(group.booleanOperator===target.booleanOperator&&group.conditions?.length===3,'unexpected subject condition group');for(const wc of target.conditions){const found=group.conditions.filter(x=>x.subjectExternalSelectorValue===wc.subjectExternalSelectorValue);assert(found.length===1&&found[0].operator===wc.operator&&same(found[0].subjectExternalValues,wc.subjectExternalValues),'subject condition mismatch');}}
  return {status:'CONFIG_READBACK_MATCH',liveQualification:false};
}
