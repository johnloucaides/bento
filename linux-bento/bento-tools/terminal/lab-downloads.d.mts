export type BundleMeta=Record<string,{url:string;size:number;sha256:string}>
export type DownloadBundle={id:string;encoding?:'base64'|'b91-json';parts:string[]}
export function requiredDownloads(c:{distro:string;packages:string[]}):string[]
export function bundleFromBytes(id:string,bytes:Uint8Array,manifest:BundleMeta):Promise<DownloadBundle>
export function bundleBytes(bundle:DownloadBundle,manifest:BundleMeta):Promise<Uint8Array>
export function fetchBundle(id:string,manifest:BundleMeta):Promise<DownloadBundle>
export function resolveBundles(config:{distro:string;packages:string[];downloaded:DownloadBundle[]},manifest:BundleMeta):Promise<Record<string,Uint8Array>>
