// Optional serial lab controller. Call only from an approved isolated execution context.
export function createLab({V86,terminal,images,wasmBytes,memoryMiB=64,maxOutputBytes=4*1024*1024,onLimit=()=>{},onSerial=()=>{}}){
 if(typeof V86!=="function"||!terminal||!images||!(wasmBytes instanceof ArrayBuffer))throw Error("Approved local emulator, terminal and WASM required");
 if(!Number.isInteger(memoryMiB)||memoryMiB<32||memoryMiB>128)throw Error("Memory limit");
 if(!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<1||maxOutputBytes>16*1024*1024)throw Error("Output limit");
 const buffer=(x,max)=>{if(!(x instanceof ArrayBuffer)||x.byteLength<1||x.byteLength>max)throw Error("Invalid local image");return {buffer:x.slice(0)}};
 const opts={wasm_fn:async imports=>(await WebAssembly.instantiate(wasmBytes.slice(0),imports)).instance.exports,bios:buffer(images.bios,2*1024*1024),vga_bios:buffer(images.vgaBios,2*1024*1024),bzimage:buffer(images.kernel,32*1024*1024),initrd:buffer(images.initrd,64*1024*1024),cmdline:"console=tty0 console=ttyS0,115200 earlyprintk=serial,ttyS0,115200 loglevel=7 rdinit=/init",memory_size:memoryMiB*1024*1024,autostart:false,disable_keyboard:true,disable_mouse:true,disable_speaker:true};
 // No network relay, network backend, 9p filesystem or host bridge passed.
 let vm=null,input=null,listener=null,count=0,limited=false,closed=false,ready=false,cancelLoad=null;
 async function start(){if(closed||vm)throw Error("Already started or disposed");vm=new V86(opts);listener=b=>{if(closed||limited)return;if(++count>maxOutputBytes){limited=true;Promise.resolve(vm.stop()).catch(()=>{});onLimit();return}onSerial(b);terminal.write(Uint8Array.of(b));};vm.add_listener("serial0-output-byte",listener);input=terminal.onData(s=>{if(ready&&!closed&&!limited&&typeof s==="string"&&s.length<=65536)vm.serial0_send(s);});try{await new Promise((resolve,reject)=>{const loaded=()=>{ready=true;cleanup();resolve()};const cleanup=()=>{clearTimeout(timer);vm?.remove_listener("emulator-loaded",loaded);cancelLoad=null};const timer=setTimeout(()=>{cleanup();reject(Error("Emulator initialization timeout"))},30000);cancelLoad=()=>{cleanup();reject(Error("Lab disposed"))};vm.add_listener("emulator-loaded",loaded);});if(closed)throw Error("Lab disposed");await vm.run();}catch(e){await dispose();throw e;}}
 async function dispose(){if(closed)return;closed=true;cancelLoad?.();input?.dispose();if(vm){if(listener)vm.remove_listener("serial0-output-byte",listener);if(ready)await vm.destroy();vm=null;}}
 function diagnostics(){return {ready,closed,limited,serialBytes:count,running:vm?.is_running?.()??null,instructions:vm?.get_instruction_counter?.()??null,vga:vm?.screen_adapter?.get_text_screen?.()?.join('\n')??null};}
 return {start,dispose,diagnostics};
}
