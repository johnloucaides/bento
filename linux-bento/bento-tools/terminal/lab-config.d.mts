export interface LabDependency {name:string;encoding?:'base64'|'b91-json';parts:string[]}
export interface LabConfig {format:'bento/linux-lab';version:1;setup:string;distro:string;downloaded:{id:string;encoding?:'base64'|'b91-json';parts:string[]}[];packages:string[];dependencies:LabDependency[]}
export function dependencyFromBytes(name:string,bytes:Uint8Array):LabDependency
export function normalizeLabConfig(raw:unknown):LabConfig
export function appendLabOverlay(base:ArrayBuffer,raw:unknown,catalog?:Record<string,{path:string;data?:string|Uint8Array;link?:string}[]>):ArrayBuffer

export const LAB_PACKAGES:ReadonlyArray<Readonly<{id:string;name:string;version:string;description:string;download?:boolean}>>

export const DISTROS:ReadonlyArray<Readonly<{id:string;name:string}>>
