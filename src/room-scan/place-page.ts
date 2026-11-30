/**
 * The page on which the user clicks where the speakers and the microphone are
 * in a room scan. One HTML file that needs no network and sends nothing: the
 * user copies the line it makes and pastes it into the chat.
 */

import { round, type RoomScan } from './scan-room.js';
import { dot, type Vec3 } from './surfaces.js';

/** Marks a page this server wrote, so it only ever overwrites its own. */
export const PAGE_MARKER = '<!-- rew-mcp room scan page -->';

/** Millimetres as int16, so ±32 m about the centre. */
const LIMIT_MM = 32_000;

export function placePage(scan: RoomScan): string {
  const { points, normals, colors } = scan.samples;
  const centre = points.reduce<Vec3>((s, p) => [s[0] + p[0] / points.length, s[1] + p[1] / points.length, s[2] + p[2] / points.length], [0, 0, 0]);
  const positions = Buffer.alloc(points.length * 6);
  const facing = Buffer.alloc(points.length * 3);
  const shade = Buffer.alloc(points.length * 3);
  points.forEach((p, i) => {
    for (let k = 0; k < 3; k++) {
      positions.writeInt16LE(Math.max(-LIMIT_MM, Math.min(LIMIT_MM, Math.round((p[k] - centre[k]) * 1000))), i * 6 + k * 2);
      facing.writeInt8(Math.round(normals[i][k] * 127), i * 3 + k);
      shade.writeUInt8(colors ? colors[i][k] : Math.round(120 + 100 * Math.abs(normals[i][k])), i * 3 + k);
    }
  });
  const level = points.map(p => dot(p, scan.up)).sort((a, b) => a - b);
  // Surfaces are largest first
  const floor = scan.surfaces.find(s => dot(s.normal, scan.up) > 0.94);
  const data = {
    scan: scan.scan_id,
    up: scan.up_axis === 'y' ? 1 : 2,
    centre: centre.map(c => round(c, 4)),
    floor: round(floor ? dot(floor.centre, scan.up) : level[Math.floor(0.02 * level.length)]),
    // Dots just wide enough to touch
    dot: round(1.1 * Math.sqrt(scan.samples.area_per_sample_m2), 4),
    top: round(level[Math.floor(0.98 * level.length)]),
    positions: positions.toString('base64'),
    facing: facing.toString('base64'),
    shade: shade.toString('base64')
  };
  return `<!doctype html>${PAGE_MARKER}
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Room scan: where things are</title>
<style>
:root{--bg:#f6f6f3;--panel:#fff;--ink:#1d1f1e;--dim:#5d6360;--line:#d5d8d4;--accent:#0b6b50}
@media (prefers-color-scheme:dark){:root{--bg:#171918;--panel:#212423;--ink:#ecefed;--dim:#a2aaa6;--line:#3a3f3d;--accent:#54c79f}}
*{box-sizing:border-box}
body{margin:0;height:100vh;display:grid;grid-template-columns:1fr 340px;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,sans-serif}
#view{position:relative;min-width:0;min-height:0;overflow:hidden}
canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair}
aside{padding:20px;background:var(--panel);border-left:1px solid var(--line);overflow:auto}
h1{font-size:18px;margin:0 0 6px}p{margin:0 0 14px;color:var(--dim)}
label{display:block;margin:14px 0 4px;color:var(--dim)}input[type=range]{width:100%}
.point{display:grid;grid-template-columns:1fr 96px 24px;gap:8px;align-items:center;margin:6px 0}
button{font:inherit;color:inherit;background:none;border:1px solid var(--line);border-radius:6px;padding:8px 10px;cursor:pointer;text-align:left}
button[aria-pressed=true]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
button.main{width:100%;background:var(--accent);border-color:var(--accent);color:var(--panel);text-align:center;font-weight:600}
button:disabled{opacity:.45;cursor:default}
input[type=number]{font:inherit;width:100%;padding:7px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:inherit}
.swatch{width:14px;height:14px;border-radius:50%;border:2px solid var(--line)}
textarea{width:100%;height:110px;margin-top:10px;font:12px/1.4 ui-monospace,monospace;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:inherit;padding:8px}
@media (max-width:760px){body{grid-template-columns:1fr;grid-template-rows:55vh auto;height:auto}aside{border-left:0;border-top:1px solid var(--line)}}
</style></head><body>
<div id="view"><canvas id="c"></canvas></div>
<aside>
<h1>Where are things?</h1>
<p>Drag to turn, scroll to zoom, right-drag or shift-drag to move. Pick a name, then click that spot: the middle of each speaker's front, and the microphone (or where your ears are).</p>
<label for="cut">Cut away everything above</label><input id="cut" type="range" min="0" max="100" value="85">
<label>Points, with height above the floor (m)</label><div id="points"></div>
<p style="margin-top:14px">If the microphone was not in the scan, click the seat and type its height.</p>
<button class="main" id="copy" disabled>Copy for the chat</button>
<textarea id="out" readonly aria-label="Text to paste into the chat"></textarea>
</aside>
<script>
const D=${JSON.stringify(data)};
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0)).buffer;
const P=new Int16Array(bytes(D.positions)),F=new Int8Array(bytes(D.facing)),S=new Uint8Array(bytes(D.shade)),N=P.length/3;
// Display axes: X, Y horizontal, Z up
const ax=D.up===2?[0,1,2]:[2,0,1];
const C=document.getElementById('c'),G=C.getContext('2d');
let yaw=.7,pitch=.9,zoom=0,ox=0,oy=0,cut=.85,W,H,ids,frame=0;
const KEYS=[['L','Left speaker','#e0533d'],['R','Right speaker','#3d7fe0'],['listener','Microphone','#12a150'],['Sub','Sub (optional)','#b06be0'],['C','Centre (optional)','#d9a21b']];
const picked={};let active='L';
const floorAt=D.floor-D.centre[D.up],topAt=D.top-D.centre[D.up];
function basis(){const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
 return{r:[cy,sy,0],u:[-sy*sp,cy*sp,cp],d:[sy*cp,-cy*cp,sp]}}
const three=(a,i,s)=>[a[3*i+ax[0]]*s,a[3*i+ax[1]]*s,a[3*i+ax[2]]*s];
const dp=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function project(p,b){return[W/2+ox+dp(p,b.r)*zoom,H/2+oy-dp(p,b.u)*zoom,dp(p,b.d)]}
function draw(){frame=0;const b=basis(),img=G.createImageData(W,H),depth=new Float32Array(W*H).fill(-1e9);ids=new Int32Array(W*H).fill(-1);
 const limit=floorAt+(topAt-floorAt)*cut+(cut>=1?1e6:0),size=Math.max(2,Math.round(zoom*D.dot));
 for(let i=0;i<N;i++){const p=three(P,i,.001);if(p[2]>limit)continue;if(dp(three(F,i,1),b.d)<-12)continue;
  const[x,y,z]=project(p,b),x0=Math.round(x-size/2),y0=Math.round(y-size/2);
  for(let v=y0;v<y0+size;v++){if(v<0||v>=H)continue;for(let h=x0;h<x0+size;h++){if(h<0||h>=W)continue;const k=v*W+h;if(z<=depth[k])continue;depth[k]=z;ids[k]=i;
   img.data[4*k]=S[3*i];img.data[4*k+1]=S[3*i+1];img.data[4*k+2]=S[3*i+2];img.data[4*k+3]=255}}}
 G.putImageData(img,0,0);
 for(const[key,,color]of KEYS){const q=picked[key];if(!q)continue;const[x,y]=project(q,b);G.beginPath();G.arc(x,y,8,0,7);G.fillStyle=color;G.fill();G.lineWidth=3;G.strokeStyle='#fff';G.stroke();G.font='600 15px system-ui';G.strokeText(key==='listener'?'Mic':key,x+13,y+5);G.fillText(key==='listener'?'Mic':key,x+13,y+5)}}
const redraw=()=>{if(!frame)frame=requestAnimationFrame(draw)};
function fit(){const r=C.parentElement.getBoundingClientRect();W=C.width=Math.max(1,Math.round(r.width));H=C.height=Math.max(1,Math.round(r.height));if(!zoom)zoom=Math.min(W,H)/5;redraw()}
function round(v){return Math.round(v*1000)/1000}
function text(){const at={};for(const[key]of KEYS){const q=picked[key];if(!q)continue;const p=[0,0,0];for(let k=0;k<3;k++)p[ax[k]]=round(q[k]+D.centre[ax[k]]);at[key]=p}
 const{listener,...speakers}=at;return'My room scan points: '+JSON.stringify({scan_id:D.scan,up_axis:D.up===1?'y':'z',points:{listener,speakers}})}
function panel(){const box=document.getElementById('points');box.textContent='';
 for(const[key,name,color]of KEYS){const row=document.createElement('div');row.className='point';
  const pick=document.createElement('button');pick.textContent=name;pick.setAttribute('aria-pressed',key===active);pick.onclick=()=>{active=key;panel()};
  const height=document.createElement('input');height.type='number';height.step='0.01';height.disabled=!picked[key];height.setAttribute('aria-label',name+' height above the floor, metres');
  if(picked[key])height.value=(picked[key][2]-floorAt).toFixed(2);
  height.onchange=()=>{const v=parseFloat(height.value);if(Number.isFinite(v)){picked[key][2]=floorAt+v;panel();redraw()}};
  const dot=document.createElement('span');dot.className='swatch';if(picked[key]){dot.style.background=color;dot.style.borderColor=color}
  row.append(pick,height,dot);box.append(row)}
 const ready=picked.listener&&KEYS.some(([k])=>k!=='listener'&&picked[k]);
 document.getElementById('copy').disabled=!ready;document.getElementById('out').value=ready?text():''}
function pickAt(x,y){let best=-1,bd=1e9;for(let dy=-8;dy<=8;dy++)for(let dx=-8;dx<=8;dx++){const u=x+dx,v=y+dy;if(u<0||v<0||u>=W||v>=H)continue;const i=ids[v*W+u],d=dx*dx+dy*dy;if(i>=0&&d<bd){bd=d;best=i}}
 if(best<0)return;picked[active]=three(P,best,.001);const next=['L','R','listener'].find(k=>!picked[k]);if(next)active=next;panel();redraw()}
let drag=null;
C.onpointerdown=e=>{C.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,moved:0,pan:e.button===2||e.shiftKey}};
C.onpointermove=e=>{if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.moved+=Math.abs(dx)+Math.abs(dy);drag.x=e.clientX;drag.y=e.clientY;
 if(drag.moved<5)return;if(drag.pan){ox+=dx;oy+=dy}else{yaw-=dx*.008;pitch=Math.max(-.2,Math.min(1.57,pitch+dy*.008))}redraw()};
C.onpointerup=e=>{if(drag&&drag.moved<5&&!drag.pan){const r=C.getBoundingClientRect();pickAt(Math.round(e.clientX-r.left),Math.round(e.clientY-r.top))}drag=null};
C.oncontextmenu=e=>e.preventDefault();
C.onwheel=e=>{e.preventDefault();zoom=Math.max(10,Math.min(3000,zoom*Math.exp(-e.deltaY*.0015)));redraw()};
document.getElementById('cut').oninput=e=>{cut=e.target.value/100;redraw()};
document.getElementById('copy').onclick=async e=>{const o=document.getElementById('out');o.select();try{await navigator.clipboard.writeText(o.value)}catch{document.execCommand('copy')}e.target.textContent='Copied: paste it into the chat'};
addEventListener('resize',fit);panel();fit();
</script></body></html>
`;
}
