// Explicit, inert history block for a portable working copy. Ordinary saves strip it at boot.
import {canonical} from './core.mjs';
export const HISTORY_TYPE='application/bento-version-history+json';
export const HISTORY_ID='bento-version-history';
export function embedHistory(html,archive){
  if(typeof html!=='string'||!html.startsWith('<!DOCTYPE html>')||html.includes(' id="'+HISTORY_ID+'"'))throw Error('Expected clean serialized Bento HTML');
  const head=/<head(?:\s[^>]*)?>/i.exec(html);
  if(!head)throw Error('Missing HTML head');
  const json=canonical(archive).replace(/</g,'\\u003c');
  if(new TextEncoder().encode(json).length>64*1024*1024)throw Error('Embedded history exceeds 64 MiB');
  const at=head.index+head[0].length;
  return html.slice(0,at)+'<script id="'+HISTORY_ID+'" type="'+HISTORY_TYPE+'">'+json+'</script>'+html.slice(at);
}
