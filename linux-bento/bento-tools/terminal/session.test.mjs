import {createLab} from './session.mjs';
async function labSmoke(){
 let opts,listener,input,stopped=false,destroyed=false,sent="",writes=[];
 class Fake {constructor(o){opts=o}add_listener(n,f){if(n==="emulator-loaded")f();else listener=f}remove_listener(n){if(n==="serial0-output-byte")listener=null}async run(){}async stop(){stopped=true}async destroy(){destroyed=true}serial0_send(s){sent=s}}
 const bytes=new ArrayBuffer(8);let disposed=false;
 const lab=createLab({V86:Fake,terminal:{write:b=>writes.push(b[0]),onData:f=>{input=f;return{dispose:()=>{disposed=true}}}},images:{bios:bytes,vgaBios:bytes,kernel:bytes,initrd:bytes},wasmBytes:bytes,maxOutputBytes:2});
 await lab.start();input("id\n");listener(65);listener(66);listener(67);
 if(sent!=="id\n"||writes.join(",")!=="65,66"||!stopped||opts.autostart||"network_relay_url"in opts||"filesystem"in opts||"net_device"in opts)throw Error("lab smoke failed");
 await lab.dispose();if(!destroyed||!disposed)throw Error("cleanup failed");
}
await labSmoke();console.log('terminal controller mock test passed');
