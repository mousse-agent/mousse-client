// The applet document, after the desktop's src/shared/appletDocument.ts: the same CSP, host styles,
// appearance tokens, icons and `window.mousseApplet` API. The desktop runs it in a separate sandboxed
// renderer and reads events from console lines; the phone runs it in an iframe sandboxed to
// `allow-scripts` only (an opaque origin with no access to the app, its storage or the network) and
// reads events posted to the parent. Everything the document posts is untrusted.
import { APPLET_APPEARANCE_TOKENS, validateAppletAppearance, type AppletAppearance } from './appletAppearance'
import { APPLET_HOST_STYLES, DEFAULT_APPLET_APPEARANCE } from './appletAppearanceStyles'
import { APPLET_ICON_ALIASES, APPLET_ICON_GEOMETRY } from './appletIcons'

export interface AppletSource {
  html: string
  css: string
  js: string
  data?: unknown
}

/** Tags the document's own events, and the host's appearance updates, apart from other messages. */
export const APPLET_EVENT = '__mousseAppletEvent'
export const APPLET_APPEARANCE = '__mousseAppletAppearance'

export const APPLET_CSP = (nonce: string) =>
  `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`

export function appletDocument(source: AppletSource, state?: unknown, appearance?: AppletAppearance): string {
  const nonce = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), (value) => value.toString(16).padStart(2, '0')).join('')
  const initialAppearance = validateAppletAppearance(appearance ?? DEFAULT_APPLET_APPEARANCE)
  const json = (value: unknown) => JSON.stringify(value ?? null).replace(/</g, '\\u003c')
  const script = source.js.replace(/<\/script/gi, '<\\/script')
  const css = source.css.replace(/<\/style/gi, '<\\/style')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${APPLET_CSP(nonce)}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>@layer mousse-applet-scrollbars;</style><style>${css}</style><style id="mousse-applet-host-style">${APPLET_HOST_STYLES}</style><script nonce="${nonce}">
(()=>{
 for(const key of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','WebTransport'])Object.defineProperty(window,key,{value:undefined,writable:false,configurable:false});
 for(const [key,value] of Object.entries({alert:()=>{},confirm:()=>false,prompt:()=>null,print:()=>{}}))Object.defineProperty(window,key,{value,writable:false,configurable:false});
 const host=window.parent,post=host.postMessage.bind(host);let count=0;setInterval(()=>count=0,1000);
 const send=(type,payload)=>{if(++count>30)return;try{const message=JSON.stringify({type,payload});if(message.length<=65536)post({${json(APPLET_EVENT)}:message},toHost)}catch{}};
 // The browser itself tells the app with each event whether the person just pressed in here; the count tells one press from the next.
 const toHost='userActivation' in MessageEvent.prototype?{targetOrigin:'*',includeUserActivation:true}:'*';let press=0;
 for(const type of ['pointerdown','keydown'])addEventListener(type,event=>{if(event.isTrusted&&!event.repeat)press++},true);
 // A finger pulling the page down scrolls the conversation, whose own listeners never see it. On screen: the frame moves along with it.
 let pull,told=0;const passive={capture:true,passive:true};
 addEventListener('touchstart',event=>{const touch=event.touches[0];pull=event.touches.length===1?{x:touch.screenX,top:touch.screenY,down:false}:undefined},passive);
 for(const type of ['touchmove','touchend','touchcancel'])addEventListener(type,event=>{
  if(!pull)return;const touch=event.touches[0];
  if(touch){pull.top=Math.min(pull.top,touch.screenY);const down=touch.screenY-pull.top;pull.down=down>8&&down>Math.abs(touch.screenX-pull.x)}
  if(pull.down&&(!touch||Date.now()-told>=100)){told=Date.now();send('pulled',null)}
  if(!touch)pull=undefined;
 },passive);
 const appearanceTokens=${json(APPLET_APPEARANCE_TOKENS)},defaultAppearance=${json(DEFAULT_APPLET_APPEARANCE)};let currentAppearance;
 const applyAppearance=value=>{
  if(!value||typeof value!=='object'||!['dark','light'].includes(value.colorScheme)||typeof value.theme!=='string'||!/^[a-z0-9-]{1,40}$/.test(value.theme)||typeof value.reducedMotion!=='boolean')return false;
  const safe=v=>typeof v==='string'&&v.length<=512&&!/[<>;{}@\\u0000-\\u001f]/.test(v)&&!/url\\s*\\(|expression\\s*\\(/i.test(v);
  if(!safe(value.fontFamily)||!safe(value.fontSize)||!value.tokens||typeof value.tokens!=='object'||Array.isArray(value.tokens))return false;
  const tokens={};for(const key of appearanceTokens){const token=value.tokens[key];if(token!==undefined){if(!safe(token))return false;tokens[key]=token}}
  currentAppearance=Object.freeze({theme:value.theme,colorScheme:value.colorScheme,fontFamily:value.fontFamily,fontSize:value.fontSize,reducedMotion:value.reducedMotion,tokens:Object.freeze(tokens)});
  const fallback={...defaultAppearance.tokens,...(value.colorScheme==='light'?{'--surface-base':'#ffffff','--surface-strong':'#f4f4f7','--surface-soft':'#ececf2','--surface-muted':'#e8e8ee','--surface-elevated':'#ffffff','--bg-primary':'#ffffff','--bg-secondary':'#f4f4f7','--bg-tertiary':'#ececf2','--text-primary':'#20212a','--text-secondary':'#515360','--text-muted':'#777987','--border':'#d7d8e0'}:{})};
  const root=document.documentElement;for(const key of appearanceTokens){const token=tokens[key]??fallback[key];if(token!==undefined)root.style.setProperty(key,token);else root.style.removeProperty(key)}
  root.style.setProperty('--mousse-color-scheme',value.colorScheme);root.style.setProperty('--mousse-font-family',value.fontFamily);root.style.setProperty('--mousse-font-size',value.fontSize);root.dataset.theme=value.theme;root.dataset.mousseReducedMotion=String(value.reducedMotion);
  document.dispatchEvent(new CustomEvent('mousse-appearance-change',{detail:currentAppearance}));return true;
 };
 applyAppearance(${json(initialAppearance)});
 addEventListener('message',event=>{if(event.source===host&&event.data&&typeof event.data==='object'&&${json(APPLET_APPEARANCE)} in event.data)applyAppearance(event.data[${json(APPLET_APPEARANCE)}])});
 const iconGeometry=${json(APPLET_ICON_GEOMETRY)},missingIcon=[["circle",{cx:12,cy:12,r:8,strokeDasharray:"2 3"}]],iconAliases=${json(APPLET_ICON_ALIASES)},iconNames=Object.freeze(Object.keys(iconGeometry));
 const makeIcon=(name,options={})=>{
  // A name this phone does not know draws a dotted circle, as on the desktop: a missing icon never stops the applet.
  const known=Object.hasOwn(iconGeometry,name)?name:Object.hasOwn(iconAliases,name)?iconAliases[name]:undefined,canonical=known&&Object.hasOwn(iconGeometry,known)?known:undefined;
  const size=typeof options.size==='number'&&Number.isFinite(options.size)?Math.min(128,Math.max(8,options.size)):16;
  const stroke=typeof options.strokeWidth==='number'&&Number.isFinite(options.strokeWidth)?Math.min(4,Math.max(.5,options.strokeWidth)):1.5;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');for(const [key,value] of Object.entries({width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':stroke,'stroke-linecap':'round','stroke-linejoin':'round','data-icon-library':'hugeicons','data-mousse-icon-name':canonical??'missing',class:'mousse-icon',focusable:'false'}))svg.setAttribute(key,String(value));
  const label=typeof options.label==='string'?options.label.slice(0,160):'';if(label){svg.setAttribute('role','img');svg.setAttribute('aria-label',label)}else svg.setAttribute('aria-hidden','true');
  for(const [tag,attributes] of canonical?iconGeometry[canonical]:missingIcon){const node=document.createElementNS(ns,tag);for(const [key,value] of Object.entries(attributes)){if(key==='key'||key==='strokeWidth')continue;const attr=key.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase());node.setAttribute(attr,String(value))}svg.appendChild(node)}return svg;
 };
 Object.defineProperty(window,'mousseApplet',{value:Object.freeze({get appearance(){return currentAppearance},icon:makeIcon,iconNames,data:${json(source.data)},state:${json(state)},saveState:value=>send('state',value),resize:height=>send('resize',height),reportError:message=>send('error',String(message).slice(0,2000)),requestConversationInput:text=>send('conversation-input',{text:String(text).slice(0,4000),press})}),writable:false,configurable:false});
 // The browser's "ResizeObserver loop" notice is harmless, not an applet failure.
 addEventListener('error',event=>{event.preventDefault();const message=String(event.message);if(message.startsWith('ResizeObserver loop'))return;send('error',message.slice(0,2000))});
 addEventListener('unhandledrejection',event=>{event.preventDefault();send('error','An applet promise failed.')});
 // Links and forms would leave the sandboxed document; applets have no way out.
 document.addEventListener('click',event=>{const link=event.target instanceof Element&&event.target.closest('a[href]');if(link&&!link.getAttribute('href').startsWith('#'))event.preventDefault()},true);
 document.addEventListener('submit',event=>event.preventDefault(),true);
 addEventListener('DOMContentLoaded',()=>{
  const timers=new WeakMap();document.addEventListener('scroll',event=>{const node=event.target===document?document.documentElement:event.target;if(!(node instanceof Element))return;node.classList.add('mousse-scrolling');clearTimeout(timers.get(node));timers.set(node,setTimeout(()=>{node.classList.remove('mousse-scrolling');timers.delete(node)},900))},true);
  const decorate=root=>{if(!(root instanceof Element))return;const nodes=[...(root.matches('[data-mousse-icon]')?[root]:[]),...root.querySelectorAll('[data-mousse-icon]')].slice(0,256);for(const node of nodes){const name=node.getAttribute('data-mousse-icon'),key=JSON.stringify([name,node.getAttribute('data-icon-size'),node.getAttribute('data-icon-label')]);if(node.dataset.mousseIconRendered===key)continue;try{node.replaceChildren(makeIcon(name,{size:Number(node.getAttribute('data-icon-size'))||16,label:node.getAttribute('data-icon-label')||''}));node.dataset.mousseIconRendered=key}catch{}}};decorate(document.body);new MutationObserver(records=>{for(const record of records){if(record.type==='attributes')decorate(record.target);else for(const node of record.addedNodes)decorate(node)}}).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-mousse-icon','data-icon-size','data-icon-label']});
  setTimeout(()=>send('ready',null),0);
  // The page's own height, as on the desktop (scrollHeight is never less than the frame's). A change that only follows
  // the frame's own height is not sent: an applet sized to its frame would shrink or grow without end.
  let sizeTimer,sized,changed=true;
  const reportSize=()=>{if(!innerWidth)return;const height=Math.ceil(document.documentElement.getBoundingClientRect().height),width=innerWidth,viewport=innerHeight;if(sized&&height===sized.height)return;if(sized&&!changed&&width===sized.width&&viewport!==sized.viewport)return;changed=false;sized={height,width,viewport};send('resize',height)};
  const ownMark=record=>record.type==='attributes'&&(record.attributeName==='data-mousse-icon-rendered'||record.attributeName==='class'&&String(record.oldValue??'').split(/\\s+/).filter(name=>name&&name!=='mousse-scrolling').join(' ')===[...record.target.classList].filter(name=>name!=='mousse-scrolling').join(' '));
  new MutationObserver(records=>{if(records.some(record=>!ownMark(record)))changed=true}).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeOldValue:true,characterData:true});
  for(const type of ['load','transitionend','animationend'])document.addEventListener(type,()=>{changed=true},true);
  new ResizeObserver(()=>{clearTimeout(sizeTimer);if(sized)sizeTimer=setTimeout(reportSize,100);else reportSize()}).observe(document.documentElement)});
})();</script></head><body>${source.html}<style id="mousse-applet-final-style">${APPLET_HOST_STYLES}</style><script nonce="${nonce}">${script}</script></body></html>`
}
