// Universal pause for generated games, injected into every /games/*.html at serve time.
// It works without the game's cooperation: while paused it holds requestAnimationFrame
// callbacks and timers, freezes performance.now()/Date.now(), suspends Web Audio, and
// swallows input. On resume the clocks skip the paused time, so frame deltas and
// round timers continue as if nothing happened.
// Pauses on: the ⏸ button (right edge, 70px down), P or Esc, and automatically when the tab is hidden
// (e.g. switching back to the group chat).
export const PAUSE_SCRIPT = `<script>(function(){
var paused=false,pausedAt=0,offset=0,held=[];
var pn=performance.now.bind(performance),dn=Date.now.bind(Date);
var raf=window.requestAnimationFrame.bind(window);
var st=window.setTimeout.bind(window),si=window.setInterval.bind(window);
performance.now=function(){return (paused?pausedAt:pn())-offset;};
Date.now=function(){return Math.round(dn()-offset-(paused?pn()-pausedAt:0));};
window.requestAnimationFrame=function(cb){return raf(function(t){if(paused){held.push(function(){window.requestAnimationFrame(cb);});return;}cb(t-offset);});};
window.setTimeout=function(fn){var a=[].slice.call(arguments,2),args=arguments;if(typeof fn!=='function')return st.apply(window,args);
  var run=function(){if(paused){held.push(run);return;}fn.apply(window,a);};return st.apply(window,[run].concat([].slice.call(args,1)));};
window.setInterval=function(fn){var a=[].slice.call(arguments,2),args=arguments;if(typeof fn!=='function')return si.apply(window,args);
  return si.apply(window,[function(){if(!paused)fn.apply(window,a);}].concat([].slice.call(args,1)));};
var AC=window.AudioContext||window.webkitAudioContext,ctxs=[];
if(AC){var W=function(o){var c=new AC(o);ctxs.push(c);return c;};W.prototype=AC.prototype;window.AudioContext=W;if(window.webkitAudioContext)window.webkitAudioContext=W;}

var btn,overlay;
function pause(){if(paused)return;paused=true;pausedAt=pn();
  ctxs.forEach(function(c){try{c.suspend();}catch(e){}});
  if(overlay)overlay.style.display='flex';if(btn)btn.style.display='none';}
function resume(){if(!paused)return;offset+=pn()-pausedAt;paused=false;
  ctxs.forEach(function(c){try{c.resume();}catch(e){}});
  if(overlay)overlay.style.display='none';if(btn)btn.style.display='flex';
  var h=held;held=[];h.forEach(function(f){f();});}
window.gcPause={pause:pause,resume:resume,toggle:function(){paused?resume():pause();},get paused(){return paused;}};

window.addEventListener('keydown',function(e){
  if(e.key==='p'||e.key==='P'||e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();paused?resume():pause();return;}
  if(paused){e.preventDefault();e.stopImmediatePropagation();if(e.key===' '||e.key==='Enter')resume();}
},true);
window.addEventListener('keyup',function(e){if(paused){e.stopImmediatePropagation();}},true);
document.addEventListener('visibilitychange',function(){if(document.hidden)pause();});

function stop(e){e.stopPropagation();}
function mount(){
  var css=document.createElement('style');
  css.textContent='#gc-pause-btn{position:fixed;top:calc(env(safe-area-inset-top,0px) + 70px);right:10px;z-index:2147483646;width:40px;height:40px;border-radius:50%;border:0;background:rgba(0,0,0,.3);color:#fff;font:18px system-ui;display:flex;align-items:center;justify-content:center;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}'+
  '#gc-pause-ov{position:fixed;inset:0;z-index:2147483647;display:none;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:rgba(15,12,25,.72);color:#fff;font:700 18px system-ui;cursor:pointer;-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);touch-action:manipulation;user-select:none;-webkit-user-select:none}'+
  '#gc-pause-ov b{font-size:44px}#gc-pause-ov span{opacity:.75;font-weight:500;font-size:15px}';
  document.head.appendChild(css);
  btn=document.createElement('button');btn.id='gc-pause-btn';btn.setAttribute('aria-label','Pause');btn.textContent='\\u23F8';
  overlay=document.createElement('div');overlay.id='gc-pause-ov';overlay.setAttribute('role','button');
  overlay.innerHTML='<b>\\u23F8 paused</b><span>tap anywhere to keep playing</span>';
  ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend'].forEach(function(t){btn.addEventListener(t,stop);overlay.addEventListener(t,stop);});
  btn.addEventListener('click',function(e){e.stopPropagation();pause();});
  overlay.addEventListener('click',function(e){e.stopPropagation();resume();});
  document.body.appendChild(btn);document.body.appendChild(overlay);
  if(paused){overlay.style.display='flex';btn.style.display='none';}
}
if(document.body)mount();else document.addEventListener('DOMContentLoaded',mount);
})();</script>`;

export function injectPause(html) {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + PAUSE_SCRIPT) : PAUSE_SCRIPT + html;
}
