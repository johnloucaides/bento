import type {Review,Decisions,HistoryCommit} from './bento-model.mjs';
export interface Workspace {
 init(doc:unknown,message?:string):Promise<void>;
 createBranch(name:string,doc:unknown):void;
 checkout(name:string,doc:unknown,options?:{discard?:boolean}):unknown;
 commit(doc:unknown,message:string):Promise<string>;
 review(source:string,doc:unknown):Review;
 merge(review:Review,decisions:Decisions,doc:unknown,message:string):Promise<unknown>;
 restore(id:string,doc:unknown,message:string):Promise<unknown>;
 dirty(doc:unknown):boolean;
 exportWorkspace(doc:unknown):unknown;
 importWorkspace(input:unknown,doc:unknown):Promise<void>;
 exportProposal(source:string,doc:unknown):unknown;
 importProposal(input:unknown,name:string,doc:unknown):Promise<{source:string;branch:string;head:string}>;
 reviewDocuments(review:Review,doc:unknown):{target:unknown;source:unknown};
 active():string|undefined;
 branches():Record<string,string>;
 history():HistoryCommit[];
}
export function makeWorkspace(digest?:((text:string)=>Promise<string>),validateNative?:(doc:unknown)=>void):Workspace;
