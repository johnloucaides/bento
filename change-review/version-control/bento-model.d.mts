export interface ReviewSlot { present:boolean; value?:unknown }
export interface ReviewChange {id:string;path:string[];base:ReviewSlot;target:ReviewSlot;source:ReviewSlot;conflict:boolean}
export interface Review {target:string;source:string;targetHead:string;sourceHead:string;base:string;changes:ReviewChange[]}
export type Decisions=Record<string,'accept'|'reject'>;
export interface HistoryCommit {id:string;message:string;parents:string[];snapshot:string;version:number}
export interface Repository {
  init(doc:unknown,message?:string):Promise<string>;
  branch(name:string,from?:string):string;
  head(name:string):string;
  branches():Record<string,string>;
  history(name:string):HistoryCommit[];
  read(id:string):unknown;
  commit(name:string,expected:string,doc:unknown,message:string):Promise<string>;
  review(target:string,source:string):Review;
  merge(review:Review,decisions:Decisions,message:string):Promise<string>;
  exportArchive():unknown;
  importArchive(archive:unknown):Promise<void>;
}
export function encodeDocument(doc:unknown):unknown;
export function decodeDocument(doc:unknown):unknown;
export function makeBentoRepository(digest?:((text:string)=>Promise<string>),validateNative?:(doc:unknown)=>void):Repository;
