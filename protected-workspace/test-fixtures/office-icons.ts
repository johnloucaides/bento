// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors (original icon paths).
// Static inline SVG; selected paths from Bento type/slides icons.ts, plus
// additional matching office controls. No external font, image or dependency.
const paths={
 undo:'<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
 redo:'<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
 save:'<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
 bold:'<path d="M6 4h8a4 4 0 0 1 0 8H6z"/><path d="M6 12h9a4 4 0 0 1 0 8H6z"/>',
 italic:'<line x1="19" y1="4" x2="10" y2="4"/><line x1="14" y1="20" x2="5" y2="20"/><line x1="15" y1="4" x2="9" y2="20"/>',
 underline:'<path d="M6 4v6a6 6 0 0 0 12 0V4"/><line x1="4" y1="21" x2="20" y2="21"/>',
 strike:'<path d="M16 4H9a3 3 0 0 0-2 5"/><path d="M14 12a3 3 0 0 1-2 5H8"/><line x1="3" y1="12" x2="21" y2="12"/>',
 code:'<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
 bullets:'<line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="4.5" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.4" fill="currentColor" stroke="none"/>',
 numbers:'<line x1="10" y1="6" x2="20" y2="6"/><line x1="10" y1="12" x2="20" y2="12"/><line x1="10" y1="18" x2="20" y2="18"/><path d="M3 8V4l-1 .8"/><path d="M2 12h3l-3 4h3" stroke-width="1.6"/>',
 table:'<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="9" y1="10" x2="9" y2="20"/><line x1="15" y1="10" x2="15" y2="20"/>',
 text:'<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/>',
 shapes:'<rect x="3" y="3" width="10" height="10" rx="1.5"/><circle cx="16.5" cy="16.5" r="4.5"/>',
 eye:'<path d="M2 12 C5 6.5 9 4.5 12 4.5 C15 4.5 19 6.5 22 12 C19 17.5 15 19.5 12 19.5 C9 19.5 5 17.5 2 12 Z"/><circle cx="12" cy="12" r="3"/>',
 review:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
 lineHeight:'<path d="M3 4h18"/><path d="M3 20h18"/><path d="M12 8v8"/><path d="m9 11 3-3 3 3"/><path d="m9 13 3 3 3-3"/>',
 plus:'<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
 trash:'<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
 notes:'<path d="M5 3h14a2 2 0 0 1 2 2v9l-7 7H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M21 14h-5a2 2 0 0 0-2 2v5"/><line x1="7.5" y1="8" x2="16.5" y2="8"/><line x1="7.5" y1="12" x2="12" y2="12"/>',
 panelRight:'<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="15" y1="4" x2="15" y2="20"/>',
 panelLeft:'<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/>',
 left:'<path d="M4 5h16M4 10h11M4 15h16M4 20h11"/>',center:'<path d="M4 5h16M7 10h10M4 15h16M7 20h10"/>',right:'<path d="M4 5h16M9 10h11M4 15h16M9 20h11"/>',justify:'<path d="M4 5h16M4 10h16M4 15h16M4 20h16"/>',
 clear:'<path d="M3 4h13M9 4v12M6 16h6M15 12l6 6m0-6-6 6"/>',
 select:'<path d="M8 3H3v5m13-5h5v5m-18 8v5h5m13-5v5h-5"/><path d="M7 9h10M7 13h10M7 17h6"/>',
 color:'<path d="m5 16 6-12 6 12M7 12h8"/><path d="M3 21h18" stroke-width="3"/>',
 highlight:'<path d="m4 14 10-10 6 6-10 10H4v-6ZM10 8l6 6M3 22h18"/>',
 page:'<path d="M5 3h10l4 4v14H5zM15 3v5h4M8 11h8M8 15h8"/>',
 margins:'<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M8 6v12M16 6v12M7 7h10M7 17h10" stroke-dasharray="2 2"/>',
 furniture:'<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M7 7h10M7 17h10"/><path d="M8 11h8M8 13h8" opacity=".45"/>',
 paragraph:'<path d="M16 4H9a5 5 0 0 0 0 10h2M11 4v16M16 4v16M16 4h4"/>',
 back:'<path d="m14 6-6 6 6 6M8 12h13"/>',next:'<path d="m9 6 6 6-6 6"/>',prev:'<path d="m15 6-6 6 6 6"/>',
 download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
 deck:'<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3M7 8h10M7 12h6"/>',
 copy:'<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
 up:'<path d="m6 10 6-6 6 6M12 4v16"/>',down:'<path d="m6 14 6 6 6-6M12 4v16"/>',
 alignLeft:'<path d="M3 3v18M6 7h11v4H6zm0 7h7v4H6z"/>',alignCenter:'<path d="M12 3v18M5 7h14v4H5zm3 7h8v4H8z"/>',alignRight:'<path d="M21 3v18M7 7h11v4H7zm4 7h7v4h-7z"/>',
 alignTop:'<path d="M3 3h18M7 6v11h4V6zm7 0v7h4V6z"/>',alignMiddle:'<path d="M3 12h18M7 5v14h4V5zm7 3v8h4V8z"/>',alignBottom:'<path d="M3 21h18M7 7v11h4V7zm7 4v7h4v-7z"/>',
 front:'<rect x="7" y="7" width="13" height="13" rx="1"/><path d="M4 14V4h10"/>',backLayer:'<rect x="4" y="4" width="13" height="13" rx="1"/><path d="M20 10v10H10"/>',
 check:'<path d="m5 12 4 4L19 6"/>',
 rowAdd:'<rect x="3" y="4" width="18" height="13" rx="1"/><path d="M3 10h18M9 4v13M15 4v13M12 19v4M10 21h4"/>',
 colAdd:'<rect x="3" y="4" width="13" height="16" rx="1"/><path d="M9 4v16M3 12h13M20 9v6M17 12h6"/>',
 rowRemove:'<rect x="3" y="4" width="18" height="13" rx="1"/><path d="M3 10h18M9 4v13M15 4v13M9 21h6"/>',
 colRemove:'<rect x="3" y="4" width="13" height="16" rx="1"/><path d="M9 4v16M3 12h13M17 12h6"/>',
} as const;
export type OfficeIcon=keyof typeof paths;
export function iconMarkup(name:OfficeIcon){return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+paths[name]+'</svg>';}
const tools:Record<string,OfficeIcon>={'Undo':'undo','Redo':'redo','Save revision':'save','Close':'back','Select all document text':'select','Bold':'bold','Italic':'italic','Underline':'underline','Strike':'strike','Code':'code','Clear text formatting':'clear','Add paragraph':'paragraph','Insert table':'table','Add table row':'rowAdd','Add table column':'colAdd','Delete table row':'rowRemove','Delete table column':'colRemove','Delete table':'trash','Reset page layout':'undo','Apply header and footer':'check','Clear headers and footers':'trash','Previous slide':'prev','Next slide':'next','Add text':'text','Add shape':'shapes','Insert PNG image':'shapes','Duplicate object':'copy','Align object left':'alignLeft','Align object center':'alignCenter','Align object right':'alignRight','Align object top':'alignTop','Align object middle':'alignMiddle','Align object bottom':'alignBottom','Bring forward':'up','Send backward':'down','Bring to front':'front','Send to back':'backLayer','Delete object':'trash','Confirm object deletion':'check','Apply geometry':'check','Apply geometry Text':'check','Apply text':'check','New document':'page','New presentation':'deck','Save workspace HTML':'download','View':'eye','Edit':'review'};
const compact=new Set(['Undo','Redo','Select all document text','Bold','Italic','Underline','Strike','Code','Clear text formatting','Previous slide','Next slide','Add table row','Add table column','Delete table row','Delete table column']);
const shortcut:Record<string,string>={Bold:'Ctrl/⌘+B',Italic:'Ctrl/⌘+I',Underline:'Ctrl/⌘+U',Undo:'Ctrl/⌘+Z',Redo:'Ctrl/⌘+Shift+Z','Select all document text':'Ctrl/⌘+A'};
export function decorateTool(b:HTMLButtonElement){
 const name=b.getAttribute('aria-label')??b.textContent??'';if(!Object.hasOwn(tools,name)||b.dataset.icon)return;
 setIcon(b,tools[name],name,compact.has(name),shortcut[name]);
}
export function setIcon(b:HTMLButtonElement,name:OfficeIcon,label:string,iconOnly=false,key?:string){
 b.dataset.icon=name;b.classList.add('office-icon-tool');if(iconOnly)b.classList.add('office-icon-only');
 b.setAttribute('aria-label',label);b.title=label+(key?' ('+key+')':'');
 // Static trusted SVG only; dynamic labels never enter markup.
 const glyph=b.ownerDocument.createElement('span');glyph.className='office-glyph';glyph.innerHTML=iconMarkup(name);
 const caption=b.ownerDocument.createElement('span');caption.className='office-caption';caption.textContent=label;
 b.replaceChildren(glyph,caption);
}
export function iconLabel(node:HTMLElement,name:OfficeIcon,label:string){
 const glyph=node.ownerDocument.createElement('span');glyph.className='office-glyph';glyph.innerHTML=iconMarkup(name);
 node.prepend(glyph);node.title=label;node.classList.add('office-icon-label');
}
