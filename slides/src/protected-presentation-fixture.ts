// Explicit dev-only fixture; never imported by the shipped standalone entry.
import { newDoc, defaultText, defaultShape, defaultImage, emptySlide } from './model'
import { mountProtectedPresentation, renderProtectedPresentation } from './protected-presentation'
const check=(ok:unknown)=>{if(!ok)throw Error('fixture assertion failed')}
const root=document.querySelector<HTMLElement>('#fixture')!
try{
  const doc=newDoc()
  doc.slides=[
    emptySlide({elements:[defaultText({html:'<b>Protected</b> text'}),defaultShape('triangle'),defaultImage('https://invalid.example/must-not-load')]}),
    emptySlide({hidden:true,elements:[defaultText({html:'HIDDEN FIXTURE'})]}),
    emptySlide({elements:[defaultText({html:'Visible next slide'})]}),
  ]
  const before=JSON.stringify(doc)
  const first=renderProtectedPresentation(doc,0)
  check(first.omitted===1&&first.surface.querySelector('.bento-el-shape svg')&&first.surface.textContent?.includes('Protected'))
  check(!first.surface.querySelector('img,iframe,a,video,audio'))
  check(JSON.stringify(doc)===before)
  let active=false
  const panel=mountProtectedPresentation(root,()=>doc,()=>0,{start:'Present',stop:'Stop',previous:'Previous',next:'Next',restricted:'Restricted',omitted:'Omitted',unavailable:'Unavailable'},v=>active=v)
  const buttons=root.querySelectorAll('button');buttons[0].click()
  check(active&&root.textContent?.includes('Protected')&&root.textContent?.includes('Omitted 1'))
  buttons[3].click();check(root.textContent?.includes('Visible next slide')&&!root.textContent?.includes('HIDDEN FIXTURE'))
  panel.refresh();check(!active&&!root.textContent?.includes('Visible next slide'))
  panel.close();check(!root.childNodes.length&&JSON.stringify(doc)===before)
  document.body.textContent='PROTECTED_PRESENTATION_PASS'
}catch{document.body.textContent='PROTECTED_PRESENTATION_FAIL'}
