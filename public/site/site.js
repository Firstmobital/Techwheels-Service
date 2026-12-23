/* Public website (service.techwheels.in). Staff app lives at /home. See DBL-0274. */
{
const API='https://jmdndcphkmaljhwgzqxq.supabase.co',KEY='sb_publishable_-RQ_gn1XWZuwGEP52Z2vMQ_nyiASrb1'; // public browser key
const $=i=>document.getElementById(i),qa=s=>[...document.querySelectorAll(s)],esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const models=['Nexon','Punch','Punch CNG','Tiago','Tigor','Altroz','Harrier','Safari','Curvv','Hexa','Sierra','Nexon EV','Punch EV','Tigor EV','Harrier EV','Curvv EV','Xpres T EV','Other'];
const TYPES={'First free service':'First Free Service','Second free service':'Second Free Service','Third free service':'Third Free Service','Paid service':'Paid Service','Mini paid service':'Mini Paid Service','Repair or problem':'Running Repairs','Accident repair':'Accident','Update':'Updation','Campaign':'Campaign'};
const SLOTS={'9 to 10 am':'9:00 – 10:00','10 to 11 am':'10:00 – 11:00','11 am to 12 pm':'11:00 – 12:00','12 to 1 pm':'12:00 – 13:00','2 to 3 pm':'14:00 – 15:00','3 to 4 pm':'15:00 – 16:00','4 to 5 pm':'16:00 – 17:00'};
// Next six working days in India (Sunday closed).
const DAYS={};
{const t=new Date(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})+'T00:00:00Z');
while(Object.keys(DAYS).length<6){t.setUTCDate(t.getUTCDate()+1);if(t.getUTCDay())DAYS[t.toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'})]=t.toISOString().slice(0,10)}}
const O={svc:Object.keys(TYPES),br:['Sitapura','Ajmer Road','Shahpura'],day:Object.keys(DAYS),slot:Object.keys(SLOTS),cov:['Extended warranty','Insurance renewal']};
const S={svc:'Paid service',br:'Sitapura',day:O.day[0],slot:'10 to 11 am',cov:'Extended warranty'};

async function rpc(fn,p){
  let r;
  try{r=await fetch(`${API}/rest/v1/rpc/${fn}`,{method:'POST',headers:{apikey:KEY,'Content-Type':'application/json'},body:JSON.stringify({p})})}
  catch{throw new Error('No connection. Please check your internet and try again, or call us.')}
  const j=await r.json().catch(()=>null);
  if(!r.ok)throw new Error(j?.code==='P0001'?j.message:'Something went wrong at our end. Please call us on 70451 81062.');
  return j;
}
const shrink=f=>new Promise((ok,no)=>{const u=URL.createObjectURL(f),i=new Image();i.onload=()=>{const k=Math.min(1,1600/Math.max(i.width,i.height)),c=document.createElement('canvas');c.width=Math.round(i.width*k);c.height=Math.round(i.height*k);c.getContext('2d').drawImage(i,0,0,c.width,c.height);URL.revokeObjectURL(u);c.toBlob(b=>b?ok(b):no(new Error('photo')),'image/jpeg',.82)};i.onerror=()=>no(new Error('photo'));i.src=u});
async function sendPhotos(token,files){
  let n=0;
  for(const[i,f]of files.entries())try{const r=await fetch(`${API}/storage/v1/object/website-enquiries/${token}/${i+1}.jpg`,{method:'POST',headers:{apikey:KEY,'Content-Type':'image/jpeg'},body:await shrink(f)});if(r.ok)n++}catch{/* counted below */}
  return n;
}
const say=(m,t,bad)=>{m.textContent=t;m.classList.toggle('err',!!bad);if(t)m.scrollIntoView({block:'nearest'})};
const phoneOk=v=>/^[6-9]\d{9}$/.test(v.replace(/\D/g,'').slice(-10));

const svcs=[['Periodic service','Free, paid and mini paid services for every Tata model.','book','Paid service'],['Repair','Tell us the problem. We inspect and give an estimate.','book','Repair or problem'],['Accident repair','Denting, painting and the insurance claim together.','accident'],['Electric cars','Service for Tata EVs.','services'],['Car care','Interior cleaning, polish, engine coating and anti-rust.','services'],['Spare parts','Send a part number or a photo.','parts'],['Warranty and insurance','Extend the warranty or renew the policy.','cover'],['Updates and campaigns','Find out what is pending for your car.','book','Update'],['Breakdown help','Call first. We guide you from there.','help']];
$('sv').innerHTML=svcs.map(s=>`<a href="#${s[2]}" data-s="${s[3]||''}"><h3>${s[0]}</h3><p>${s[1]}</p></a>`).join('');
$('sv').onclick=e=>{const a=e.target.closest('a');if(a?.dataset.s){S.svc=a.dataset.s;draw()}};
$('brs').innerHTML=O.br.map(b=>`<div class="st"><h2>${b}</h2><dl><dt>Open</dt><dd>Monday to Saturday, 9 am to 6 pm</dd><dt>Phone</dt><dd><a href="tel:+917045181062">70451 81062</a></dd></dl><a class="btn line" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`Techwheels Tata Motors service ${b} Jaipur`)}">Find on Google Maps</a><a class="btn dark" href="#book" data-b="${b}">Book at ${b}</a></div>`).join('');
$('brs').onclick=e=>{const a=e.target.closest('[data-b]');if(a){S.br=a.dataset.b;draw()}};
const opts=a=>a.map(m=>`<option>${m}`).join('');
['bm','emo','pmo'].forEach(i=>$(i).innerHTML=opts(models));
$('es').innerHTML=opts(['Paid service','Mini paid service','First free service','Second free service','Third free service','Repair or problem']);
$('ai').innerHTML=opts(['Not sure','ACKO','Bajaj General','Chola MS','Go Digit','HDFC ERGO','ICICI Lombard','IFFCO Tokio','National Insurance','New India','Oriental Insurance','Reliance General','Royal Sundaram','SBI General','Shriram General','Tata AIG','United India','Universal Sompo','Zurich Kotak','Another company']);
$('ao').innerHTML=[['Car received','Photos of all sides'],['Estimate','Parts, labour and paint'],['Survey and approval','Insurer’s surveyor and you'],['Repair','Denting, painting and fitting'],['Quality check','Finish, gaps and road test'],['Bill and delivery','Gate pass issued']].map(x=>`<li><div><b>${x[0]}</b><span>${x[1]}</span></div></li>`).join('');

function rows(){return [['Car',$('breg').value.toUpperCase()||'Not entered'],['Model',$('bm').value],['Work',S.svc],['Branch',S.br],['When',S.day+', '+S.slot],['Pick-up',$('bp').checked?($('bad').value||'Yes'):'No, I will bring it']].map(r=>`<dt>${r[0]}</dt><dd>${esc(r[1])}</dd>`).join('')}
function draw(){
  qa('.opts[data-k]').forEach(d=>{const k=d.dataset.k,f=d.contains(document.activeElement)&&document.activeElement.textContent;d.innerHTML=O[k].map(o=>`<button type="button" aria-pressed="${S[k]===o}">${o}</button>`).join('');if(f)[...d.children].find(b=>b.textContent===f)?.focus()});
  const p=$('bp').checked;$('ad').hidden=!p;$('ad').style.display=p?'block':'none';$('bad').required=p;$('bs').innerHTML=rows();
}
document.addEventListener('click',e=>{const b=e.target.closest('.opts button');if(b){S[b.parentNode.dataset.k]=b.textContent;draw()}});
['breg','bm','bp','bad'].forEach(i=>$(i).addEventListener('input',draw));
$('hf').onsubmit=e=>{e.preventDefault();const v=e.submitter?.value||'book';$('breg').value=$('tr').value=$('hreg').value;$('bform').hidden=false;$('bdone').hidden=true;draw();location.hash=v};

let busy=false;
$('bf').onsubmit=async e=>{
  e.preventDefault();if(busy)return;const m=$('berr');
  if(!phoneOk($('bmob').value)){say(m,'Please enter a 10-digit mobile number.',1);$('bmob').focus();return}
  busy=true;$('bgo').disabled=true;$('bgo').textContent='Booking';say(m,'',1);
  try{
    const r=await rpc('website_submit_booking',{reg_number:$('breg').value,model:$('bm').value==='Other'?'':$('bm').value,name:$('bn').value,phone:$('bmob').value,service_type:TYPES[S.svc],branch:S.br,date:DAYS[S.day],slot:SLOTS[S.slot],note:$('bt').value,pickup:$('bp').checked,pickup_address:$('bad').value,website:$('bw').value});
    $('bref').textContent=r.ref;$('bd').innerHTML=rows();$('bform').hidden=true;$('bdone').hidden=false;scrollTo(0,0);$('bdone').focus();
  }catch(x){say(m,x.message,1)}
  busy=false;$('bgo').disabled=false;$('bgo').textContent='Book service';
};
$('again').onclick=()=>{$('bf').reset();$('bform').hidden=false;$('bdone').hidden=true;draw();scrollTo(0,0)};

qa('form[data-e]').forEach(f=>f.onsubmit=async e=>{
  e.preventDefault();const m=f.querySelector('.msg'),b=f.querySelector('button:not([type])'),d=new FormData(f);if(b.disabled)return;
  if(!phoneOk(d.get('phone'))){say(m,'Please enter a 10-digit mobile number.',1);f.elements.phone.focus();return}
  const files=d.getAll('photos').filter(x=>x.size).slice(0,6);
  let kind=f.dataset.e;if(kind==='cover')kind=S.cov==='Extended warranty'?'warranty':'insurance';
  if(kind==='parts'&&!d.get('d_part_number').trim()&&!d.get('message').trim()&&!files.length){say(m,'Please enter the part number, describe the part or add a photo.',1);return}
  const p={kind,details:{}};
  for(const[k,v]of d)if(typeof v==='string'){if(k.startsWith('d_'))p.details[k.slice(2)]=v;else p[k]=v}
  const t=b.textContent;b.disabled=true;b.textContent='Sending';say(m,'');
  try{
    const r=await rpc('website_submit_enquiry',p),n=files.length?await sendPhotos(r.upload,files):0;
    f.reset();say(m,`Received. Your reference number is ${r.ref}. We will call you.`+(n<files.length?` ${files.length-n} of ${files.length} photos could not be sent, so please keep them ready.`:''));
  }catch(x){say(m,x.message,1)}
  b.disabled=false;b.textContent=t;
});

$('menu').onclick=()=>$('menu').setAttribute('aria-expanded',$('nav').classList.toggle('open'));
function go(){let h=location.hash.slice(1);if(!/^[a-z]+$/.test(h)||!$('p-'+h))h='home';qa('main>section').forEach(s=>s.classList.toggle('on',s.id==='p-'+h));qa('nav a').forEach(a=>a.hash==='#'+h?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));$('nav').classList.remove('open');$('menu').setAttribute('aria-expanded',false);scrollTo(0,0)}
addEventListener('hashchange',go);draw();go();
}
