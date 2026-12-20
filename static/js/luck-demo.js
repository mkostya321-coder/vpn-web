/* NC Luck: isolated demonstration; never writes to the paid balance. */
let ncLuckState=null,ncLuckBusy=false,ncLuckRead=0,ncLuckRetry=null,ncLuckRotation=0,ncLuckSide='weekly',ncLuckAdminRevision=null;
const ncL=id=>document.getElementById(id);
const ncLuckPct=value=>Number(value).toLocaleString('ru-RU',{maximumFractionDigits:2})+'%';
const ncLuckFmt=n=>Number(n||0).toLocaleString('ru-RU');
const ncLuckWait=ms=>new Promise(r=>setTimeout(r,ms));
function ncLuckID(){return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');}
function ncLuckSet(id,value){ncL(id).textContent=value;}
async function ncLuckFetch(url,body){
    const headers={'X-Telegram-Init-Data':tg.initData};
    if(ncAdminSession)headers['X-NC-Admin-Session']=ncAdminSession;
    if(body)headers['Content-Type']='application/json';
    const res=await ncOriginalFetch(url,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,cache:'no-store'});
    let d;try{d=await res.json();}catch(e){throw Error('Не удалось получить подтверждение сервера');}
    if(!res.ok||!d.ok){
        const err=Error(typeof d.error==='string'?d.error:typeof d.detail==='string'?d.detail:'Ошибка сервера');
        err.definite=res.status>=400&&res.status<500;throw err;
    }
    return d;
}
function ncLuckSelect(side){
    if(ncLuckBusy&&side!==ncLuckSide)return;
    ncLuckSide=side;
    ncL('nc-luck-weekly').style.display=side==='weekly'?'block':'none';
    ncL('nc-luck-demo').style.display=side==='demo'?'block':'none';
    ncL('nc-luck-weekly-tab').setAttribute('aria-pressed',String(side==='weekly'));
    ncL('nc-luck-demo-tab').setAttribute('aria-pressed',String(side==='demo'));
    if(side==='demo')ncLuckRefresh();
}
const ncLuckLayouts=new Map();
function ncLuckSlots(items){
    // Fixed layout for each configuration: distribute repeated colors and rare bonuses across the circle.
    const cacheKey=JSON.stringify(items.map(i=>[i.key,i.count]));
    let layout=ncLuckLayouts.get(cacheKey);
    if(!layout){
        const groups=items.map((item,k)=>({key:item.key,count:item.count,k}));
        const total=groups.reduce((sum,g)=>sum+g.count,0);
        const bonus=g=>!['Lose','2','3','7'].includes(g.key);
        const out=groups.flatMap(g=>Array.from({length:g.count},(_,occurrence)=>({k:g.k,occurrence,target:(occurrence+((g.k*.61803398875+.19)%1))/g.count}))).sort((a,b)=>a.target-b.target);
        function gapCost(positions){
            if(positions.length<2)return 0;
            const ideal=total/positions.length;
            return positions.reduce((v,p,i)=>v+Math.pow(((positions[(i+1)%positions.length]-p+total)%total)/ideal-1,2),0);
        }
        function score(){
            const pos=groups.map(()=>[]),bp=[];let cost=0;
            for(let i=0;i<total;i++){
                const k=out[i].k,prev=out[(i+total-1)%total].k;pos[k].push(i);
                if(k===prev)cost+=10;
                if(bonus(groups[k])){bp.push(i);if(bonus(groups[prev]))cost+=6;}
            }
            return cost+pos.reduce((n,p)=>n+gapCost(p),0)+3*gapCost(bp);
        }
        let best=score(),seed=982451653;
        function next(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/4294967296*total);}
        for(let i=0;i<2600;i++){
            const a=next(),b=next();if(a===b||out[a].k===out[b].k)continue;
            [out[a],out[b]]=[out[b],out[a]];const q=score();
            if(q>best+1e-8)[out[a],out[b]]=[out[b],out[a]];else best=q;
        }
        layout=out.map(x=>({k:x.k,occurrence:x.occurrence}));
        if(ncLuckLayouts.size>16)ncLuckLayouts.clear();ncLuckLayouts.set(cacheKey,layout);
    }
    return layout.map(x=>({...items[x.k],occurrence:x.occurrence}));
}
function ncLuckDraw(items){
    const c=ncL('nc-luck-canvas'),ctx=c.getContext('2d'),slots=ncLuckSlots(items),R=490,step=Math.PI*2/slots.length;
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,1000,1000);
    for(let i=0;i<slots.length;i++){
        const s=slots[i],start=i*step,end=start+step,mid=start+step/2;
        ctx.beginPath();ctx.moveTo(500,500);ctx.arc(500,500,R,start,end);ctx.closePath();
        ctx.fillStyle=s.color;ctx.fill();
        const g=ctx.createRadialGradient(500,500,50,500,500,R);g.addColorStop(0,'#0006');g.addColorStop(.64,'#ffffff0d');g.addColorStop(1,'#0004');ctx.fillStyle=g;ctx.fill();
        ctx.strokeStyle='#e2f1ff88';ctx.lineWidth=2;ctx.stroke();
        ctx.save();ctx.translate(500,500);ctx.rotate(mid);ctx.translate(R*.64,0);
        if(Math.cos(mid)<0)ctx.rotate(Math.PI);
        // Keep the text centered in the wedge, rather than at its outer end.
        const font=Math.max(12,Math.min(42,Math.floor(step*R*.64*.83)));
        ctx.font='800 '+font+'px Arial,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.fillStyle=ncWheelText(s.color);ctx.fillText((s.key==='Lose'?'LOSE':s.multiplier?'×'+s.multiplier:s.key),0,0,R*.65);
        ctx.restore();
    }
    ctx.beginPath();ctx.arc(500,500,R,0,Math.PI*2);ctx.strokeStyle='#c8e5fb';ctx.lineWidth=3;ctx.stroke();
    ctx.beginPath();ctx.arc(500,500,100,0,Math.PI*2);ctx.fillStyle='#132031';ctx.fill();
    return slots;
}
for(let n=0;n<40;n++){
    const a=2*Math.PI*n/40,el=document.createElement('span');
    el.style.left=50+48.3*Math.cos(a)+'%';el.style.top=50+48.3*Math.sin(a)+'%';ncL('nc-luck-lamps').appendChild(el);
}
let ncGameClock=null,ncGameOffset=0,ncGameModalBusy=false,ncGameLastReveal='';
const ncGameTitles={'NC Step':'NC Step','Fast Pig':'Fast Pig','Deadly Doors':'Deadly Doors','NC Round':'NC Round'};
function ncLuckOdds(items,parent){
    const root=ncL(parent);root.replaceChildren();
    for(const i of items){
        const el=document.createElement('div'),strong=document.createElement('strong'),small=document.createElement('small');
        el.style.borderTop='3px solid '+i.color;el.dataset.lose=String(i.key==='Lose');
        strong.textContent=i.key==='Lose'?'LOSE':i.multiplier?'×'+i.multiplier:i.key;
        small.textContent=ncLuckPct(i.chance)+' · '+i.count;el.append(strong,small);root.appendChild(el);
    }
}
function ncLuckRender(draw=true){
    if(!ncLuckState)return;const d=ncLuckState;const active=d.active;
    for(const id of ['nc-luck-coins','nc-shop-coins'])ncLuckSet(id,ncLuckFmt(d.coins));
    for(const id of ['nc-luck-tickets','nc-shop-tickets'])ncLuckSet(id,ncLuckFmt(d.tickets));
    ncLuckSet('nc-shop-price',ncLuckFmt(d.price));
    if(draw)ncLuckDraw(d.items);ncLuckOdds(d.items,'nc-shop-odds');
    const spin=ncL('nc-luck-spin');
    spin.disabled=ncLuckBusy||!d.available||!!active;
    spin.textContent=active?'Завершите текущий раунд':!d.available?'Тестовый режим закрыт':d.tickets?'Крутить · 1 билет':'Перейти в магазин';
    ncL('nc-game-resume').style.display=active&&active.status!=='pending'?'block':'none';
    ncL('nc-game-resume').disabled=ncLuckBusy;
    ncL('nc-luck-pending').style.display=d.pending?'grid':'none';
    ncL('nc-luck-pending').querySelectorAll('button').forEach(b=>b.disabled=ncLuckBusy);
    ncL('nc-luck-upgrade-btn').disabled=ncLuckBusy||!d.pending||d.pending.level>=10;
    if(d.pending)ncLuckSet('nc-luck-result','Тестовый приз: '+ncLuckFmt(d.pending.prize)+' NC COIN');
    ncL('nc-shop-grant').disabled=ncLuckBusy||!d.available||!d.can_grant;
    ncL('nc-shop-grant').textContent=d.can_grant?'Получить 150 бесплатных NC COIN':'Бесплатные монеты получены сегодня';
    ncL('nc-shop-buy').disabled=ncLuckBusy||!d.available||d.coins<d.price;
    ncL('nc-shop-buy').textContent='Получить билет · '+ncLuckFmt(d.price)+' NC COIN';
    if(!d.available)ncLuckSet('nc-shop-status','Тест пока доступен только владельцу.');
}
async function ncLuckRefresh(){
    if(ncLuckBusy)return;
    const seq=++ncLuckRead;
    try{const d=await ncLuckFetch('/api/demo_luck');if(seq!==ncLuckRead||ncLuckBusy)return;
        ncLuckState=d;ncGameOffset=d.server_time-Date.now()/1000;ncLuckRender();
        if(!d.available&&!d.active)ncLuckSet('nc-luck-result','Тест пока доступен только владельцу.');
        if(ncL('nc-game-bonus-modal').classList.contains('open')&&!ncGameModalBusy)ncGameRenderBonus();
    }catch(e){if(seq===ncLuckRead){ncLuckSet('nc-luck-result',e.message);ncLuckSet('nc-shop-status',e.message);}}
}
function ncLuckSpin(){
    if(ncLuckBusy||!ncLuckState||ncLuckState.active||!ncLuckState.available)return;
    if(!ncLuckState.tickets){switchTab('shop');setTimeout(()=>ncL('nc-luck-shop-card').scrollIntoView({block:'start',behavior:'smooth'}),30);return;}
    ncLuckAction('spin');
}
async function ncLuckBuy(){
    if(ncLuckBusy||!ncLuckState||!ncLuckState.available)return;
    if(!await ncConfirm('Получить один тестовый билет за '+ncLuckState.price+' бесплатных NC COIN? Реальный баланс не изменится.'))return;
    ncLuckAction('buy');
}
function ncLuckUpgradeOpen(){
    if(ncLuckBusy||!ncLuckState?.pending||ncLuckState.pending.level>=10)return;
    const p=ncLuckState.pending;ncLuckSet('nc-luck-upgrade-current',ncLuckFmt(p.prize));ncLuckSet('nc-luck-upgrade-target',ncLuckFmt(p.prize*2));
    ncLuckSet('nc-luck-upgrade-status','Шанс ×2 — 50%. При неудаче тестовый приз теряется.');
    const arrow=ncL('nc-luck-upgrade-arrow');arrow.style.transition='none';arrow.style.transform='rotate(0deg)';void arrow.offsetWidth;
    ncL('nc-luck-upgrade-run').disabled=false;ncL('nc-luck-upgrade-back').disabled=false;
    ncL('nc-luck-upgrade-modal').classList.add('open');
}
function ncLuckUpgradeClose(){if(!ncLuckBusy)ncL('nc-luck-upgrade-modal').classList.remove('open');}
function ncGameBonusClose(){
    if(ncLuckBusy||ncGameModalBusy)return;
    clearInterval(ncGameClock);ncL('nc-game-bonus-modal').classList.remove('open');
}
function ncGameBonusOpen(){
    if(ncLuckBusy||!ncLuckState?.active)return;
    ncL('nc-game-bonus-modal').classList.add('open');ncGameRenderBonus();
}
function ncGameChoiceButton(i,symbol,label,handler,extra=''){
    const b=document.createElement('button');b.type='button';b.className='nc-bonus-choice '+extra;b.dataset.slot=i;b.textContent=symbol;
    const sub=document.createElement('small');sub.textContent=label;b.append(sub);
    b.disabled=ncLuckBusy||ncGameModalBusy||ncLuckState?.active?.status!=='choice';b.onclick=handler;return b;
}
function ncGameDie(n){
    const d=document.createElement('div');d.className='nc-die'+(n?'':' nc-blank');
    const faces={1:[4],2:[0,8],3:[0,4,8],4:[0,2,6,8],5:[0,2,4,6,8],6:[0,2,3,5,6,8]};
    for(let i=0;i<9;i++){const dot=document.createElement('span');dot.className='nc-die-dot'+(faces[n]?.includes(i)?'':' off');d.append(dot);}
    d.setAttribute('aria-label',n?'Кубик '+n:'Кубик');return d;
}
function ncGameStepJump(mascot,target,animated=true){
    if(!mascot||!target)return;
    const m=mascot.getBoundingClientRect(),t=target.getBoundingClientRect();
    const dx=t.left+t.width/2-(m.left+m.width/2),dy=t.top+t.height*.22-m.bottom;
    const end='translate(calc(-50% + '+dx+'px), '+dy+'px)';
    if(animated&&mascot.animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        mascot.animate([{transform:'translateX(-50%)'},{transform:'translate(calc(-50% + '+dx*.55+'px), '+(dy*.55-40)+'px)'},{transform:end}],{duration:740,easing:'ease-in-out',fill:'forwards'});
    }
    mascot.style.transform=end;
}
function ncGameDuelResult(r){
    if(!r.player_dice)return 'Итог ×'+ncLuckFmt(r.multiplier);
    const msg=r.winner==='player'?'Вы победили':r.winner==='chapa'?'Чапа победил':'Ничья';
    return msg+' · '+r.player_sum+' : '+r.chapa_sum+' · ×'+ncLuckFmt(r.multiplier);
}
function ncGameScene(kind,stage,reveal,animate=false){
    const arena=ncL('nc-game-bonus-arena');arena.replaceChildren();
    const picked=reveal?.choice;
    if(kind==='NC Step'){
        const scene=document.createElement('div');scene.className='nc-bonus-scene nc-step-scene';
        scene.innerHTML='<div class="nc-step-cliff"></div><div class="nc-step-ground"></div><div class="nc-step-caption">Выберите платформу над пропастью</div>';
        const row=document.createElement('div');row.className='nc-step-platforms';scene.append(row);
        for(let i=0;i<3;i++){
            const b=document.createElement('button');b.type='button';b.className='nc-step-platform';b.dataset.slot=i;b.textContent=reveal?'×'+reveal.values[i]:'?';
            b.setAttribute('aria-label','Платформа '+(i+1));b.disabled=!!reveal||ncLuckBusy||ncGameModalBusy||ncLuckState?.active?.status!=='choice';b.onclick=()=>ncLuckAction('choose',i);
            if(picked===i)b.classList.add('nc-picked');row.append(b);
        }
        const mascot=document.createElement('div');mascot.className='nc-step-avatar';mascot.id='nc-game-mascot';mascot.setAttribute('aria-label','Чапа, вид со спины');
        mascot.innerHTML='<span class="back-antenna"></span><span class="back-arm"></span><span class="back-arm right"></span><span class="back-foot"></span><span class="back-foot right"></span><span class="back-body"></span><span class="back-shirt">NC</span>';
        scene.append(mascot);arena.append(scene);
        if(reveal)requestAnimationFrame(()=>ncGameStepJump(mascot,row.children[picked],false));
    }else if(kind==='Fast Pig'){
        const race=document.createElement('div');race.className='nc-pig-race';
        for(let i=0;i<4;i++){const lane=document.createElement('button');lane.type='button';lane.className='nc-pig-lane';lane.dataset.slot=i;lane.setAttribute('aria-label','Свинья '+(i+1));lane.disabled=!!reveal||ncLuckBusy||ncLuckState?.active?.status!=='choice';lane.onclick=()=>ncLuckAction('choose',i);
            const pig=document.createElement('span');pig.className='nc-pig-runner';pig.textContent='🐖';const mark=document.createElement('small');mark.textContent=reveal?'×'+reveal.values[i]:'№ '+(i+1);pig.append(mark);lane.append(pig);if(picked===i)lane.classList.add('nc-picked');race.append(lane);}
        arena.append(race);
    }else if(kind==='Deadly Doors'){
        const scene=document.createElement('div');scene.className='nc-bonus-scene nc-door-scene';
        const row=document.createElement('div');row.className='nc-door-hall';scene.append(row);
        for(let i=0;i<3;i++){
            const b=document.createElement('button');b.type='button';b.dataset.slot=i;b.className='nc-door-frame';b.setAttribute('aria-label','Дверь '+(i+1));
            const reward=document.createElement('span');reward.className='nc-door-reward';reward.textContent=reveal?(reveal.values[i]?'×'+reveal.values[i]:'✕'):'';
            const leaf=document.createElement('span');leaf.className='nc-door-leaf';leaf.innerHTML='<strong>?</strong><small>Дверь '+(i+1)+'</small>';b.append(reward,leaf);
            if(picked===i)b.classList.add('nc-picked');if(reveal&&!animate)b.classList.add('nc-open');
            b.disabled=!!reveal||ncLuckBusy||ncGameModalBusy||ncLuckState?.active?.status!=='choice';b.onclick=()=>ncLuckAction('choose',i);row.append(b);
        }arena.append(scene);
    }else if(kind==='NC Round'){
        const scene=document.createElement('div');scene.className='nc-bonus-scene nc-duel-room';
        scene.innerHTML='<div class="nc-duel-chair"></div><div class="nc-chapa-figure"><img src="/static/img/nc-chapa.webp" alt="Чапа"></div><div class="nc-duel-table"></div>';
        for(const who of ['chapa','player']){
            const label=document.createElement('div');label.className='nc-duel-label '+who;label.textContent=who==='chapa'?'Чапа':'Вы';scene.append(label);
            const row=document.createElement('div');row.className='nc-duel-row '+who;const values=animate?null:reveal?.[who+'_dice']||(who==='player'?reveal?.dice:null);
            for(let i=0;i<3;i++)row.append(ncGameDie(values?.[i]));
            if(values)label.textContent+=' · '+values.reduce((a,b)=>a+b,0);
            scene.append(row);
        }
        arena.append(scene);
    }
}
function ncGameRenderBonus(){
    const a=ncLuckState?.active;if(!a||!ncGameTitles[a.kind]){ncGameBonusClose();return;}
    if(!ncL('nc-game-bonus-modal').classList.contains('open'))return;
    ncLuckSet('nc-game-bonus-title',a.kind);
    const hints={'NC Step':'Выберите одну из трёх платформ.','Fast Pig':'Выберите участника забега. Первое место удваивает его множитель.','Deadly Doors':'Этап '+a.stage+' из 2. '+(a.stage===2?'Первый множитель ×'+a.reveal.first+'. Крест сохраняет его.':'Выберите первую дверь.'),'NC Round':'Вы и Чапа бросаете по три кубика. Победа — ваш бросок плюс половина броска Чапы, поражение — половина общей суммы, ничья — ваш результат.'};
    ncLuckSet('nc-game-bonus-hint',hints[a.kind]);
    clearInterval(ncGameClock);ncLuckSet('nc-game-bonus-clock','');ncLuckSet('nc-game-bonus-result','');
    if(a.status==='pending'){
        ncGameScene(a.kind,a.stage,a.reveal);ncLuckSet('nc-game-bonus-result',(a.kind==='NC Round'?ncGameDuelResult(a.reveal):'×'+ncLuckFmt(a.reveal.multiplier||a.prize/a.price))+' · '+ncLuckFmt(a.prize)+' NC COIN');return;
    }
    ncGameScene(a.kind,a.stage,null);
    if(a.status==='ready'){
        ncLuckSet('nc-game-bonus-clock','Подготовка…');
        if(!ncLuckBusy)setTimeout(()=>{if(ncL('nc-game-bonus-modal').classList.contains('open')&&ncLuckState?.active?.status==='ready')ncLuckAction('start');},70);
        return;
    }
    const tick=()=>{
        if(ncLuckState?.active?.status!=='choice'){clearInterval(ncGameClock);return;}
        const seconds=Math.max(0,Math.ceil(a.deadline-(Date.now()/1000+ncGameOffset)));
        ncLuckSet('nc-game-bonus-clock',seconds+' с');
        if(seconds===0&&!ncLuckBusy){clearInterval(ncGameClock);ncLuckRefresh();}
    };tick();ncGameClock=setInterval(tick,250);
}
async function ncGameAnimate(kind,reveal){
    ncGameModalBusy=true;clearInterval(ncGameClock);
    ncL('nc-game-bonus-modal').classList.add('open');ncLuckSet('nc-game-bonus-title',kind);
    ncLuckSet('nc-game-bonus-clock','');ncLuckSet('nc-game-bonus-result','');
    ncGameScene(kind,reveal.stage||1,kind==='NC Step'?null:reveal,true);
    if(kind==='NC Step'){
        const mascot=ncL('nc-game-mascot'),arena=ncL('nc-game-bonus-arena'),target=arena.querySelector('[data-slot="'+reveal.choice+'"]');
        if(mascot&&target){target.classList.add('nc-picked');ncGameStepJump(mascot,target);}await ncLuckWait(760);
        [...arena.querySelectorAll('.nc-step-platform')].forEach((b,i)=>{b.textContent='×'+reveal.values[i];b.disabled=true;});
    }else if(kind==='Fast Pig'){
        const lanes=[...ncL('nc-game-bonus-arena').querySelectorAll('.nc-pig-lane')];
        lanes.forEach((lane,i)=>{const pig=lane.querySelector('.nc-pig-runner'),rank=reveal.order.indexOf(i);pig.style.transitionDuration=(1.65+rank*.40)+'s';const distance=Math.max(0,lane.clientWidth*.89-pig.offsetWidth-5);requestAnimationFrame(()=>pig.style.transform='translateX('+distance+'px)');});
        await ncLuckWait(3000);ncLuckSet('nc-game-bonus-result','Победитель — свинья № '+(reveal.order[0]+1));
    }else if(kind==='NC Round'){
        const scene=ncL('nc-game-bonus-arena');
        for(const who of ['player','chapa']){
            const values=reveal[who+'_dice']||(who==='player'?reveal.dice:null);if(!values)continue;
            const row=scene.querySelector('.nc-duel-row.'+who),label=scene.querySelector('.nc-duel-label.'+who);
            const name=who==='player'?'Вы':'Чапа';
            label.textContent=name+' · бросок…';
            row.replaceChildren(...values.map(()=>{const die=ncGameDie(6);die.classList.add('nc-rolling');return die;}));
            await ncLuckWait(880);
            row.replaceChildren(...values.map(ncGameDie));label.textContent=name+' · '+values.reduce((a,b)=>a+b,0);
            await ncLuckWait(380);
        }
    }else if(kind==='Deadly Doors'){
        await ncLuckWait(140);ncL('nc-game-bonus-arena').querySelectorAll('.nc-door-frame').forEach(b=>b.classList.add('nc-open'));await ncLuckWait(780);
    }else await ncLuckWait(700);
    if(kind==='NC Round')ncLuckSet('nc-game-bonus-result',ncGameDuelResult(reveal));
    else if(reveal.multiplier)ncLuckSet('nc-game-bonus-result','Итог ×'+ncLuckFmt(reveal.multiplier)+(reveal.auto?' · автоматический выбор':''));
    else if(kind==='Deadly Doors')ncLuckSet('nc-game-bonus-result','Первый множитель ×'+reveal.first);
    await ncLuckWait(650);ncGameModalBusy=false;
}
async function ncLuckAction(action,choice=-1){
    if(ncLuckBusy||!ncLuckState)return;
    const a=ncLuckState.active;
    if(['claim','upgrade','start','choose'].includes(action)&&!a)return;
    let packet={action,request_id:ncLuckID(),revision:ncLuckState.revision,round_id:a?.round_id||'',level:a?.level||0,stage:a?.stage||0,choice};
    if(ncLuckRetry){
        if(ncLuckRetry.action!==action){tg.showAlert('Повторите предыдущую операцию, чтобы узнать результат.');return;}
        packet=ncLuckRetry;
    }
    ncLuckRetry=packet;ncLuckBusy=true;++ncLuckRead;ncLuckRender(false);
    ncL('nc-luck-upgrade-run').disabled=true;ncL('nc-luck-upgrade-back').disabled=true;
    ncL('nc-game-bonus-arena').querySelectorAll('button').forEach(b=>b.disabled=true);
    let nextBonus=false,showFinal=false;
    try{
        const d=await ncLuckFetch('/api/demo_luck/action',packet),result=d.result;
        const offset=d.server_time-Date.now()/1000;
        ncLuckRetry=null;
        if(action==='spin'){
            const slots=ncLuckDraw(result.items),index=slots.findIndex(s=>s.key===result.key&&s.occurrence===result.occurrence);
            if(index<0)throw Error('Результат сохранён, но сектор не отобразился');
            const canvas=ncL('nc-luck-canvas'),target=270-(index+.5)*360/slots.length;
            ncLuckSet('nc-luck-result','Вращение…');
            canvas.style.transition='transform 4.1s cubic-bezier(.12,.77,.13,1)';
            ncLuckRotation+=1800+((target-ncLuckRotation%360+720)%360);canvas.style.transform='rotate('+ncLuckRotation+'deg)';
            await ncLuckWait(4150);
            ncLuckSet('nc-luck-result',result.key==='Lose'?'LOSE · В этот раз без приза':result.prize?'Тестовый приз: '+ncLuckFmt(result.prize)+' NC COIN':result.key+' · бонусный раунд');
            if(result.key==='NC Round'&&d.active?.round_id===result.round_id){
                await ncGameAnimate(result.key,result.reveal);showFinal=true;
            }else if(d.active&&ncGameTitles[d.active.kind])nextBonus=true;
        }else if(action==='choose'){
            await ncGameAnimate(result.kind,result.reveal);
            if(d.active?.status==='ready')nextBonus=true;else showFinal=true;
        }else if(action==='start'){nextBonus=true;
        }else if(action==='upgrade'){
            const arrow=ncL('nc-luck-upgrade-arrow');arrow.style.transition='transform 2.8s cubic-bezier(.15,.77,.15,1)';
            arrow.style.transform='rotate('+(1440+(result.won?0:180)+8+Math.random()*164)+'deg)';
            await ncLuckWait(2850);ncLuckSet('nc-luck-upgrade-status',result.won?'Тестовый приз удвоен!':'Тестовый приз потерян');await ncLuckWait(500);
            ncL('nc-luck-upgrade-modal').classList.remove('open');ncLuckSet('nc-luck-result',result.won?'Тестовый приз: '+ncLuckFmt(result.prize)+' NC COIN':'Апгрейд · LOSE');
        }else if(action==='claim')ncLuckSet('nc-luck-result','Зачислено '+ncLuckFmt(result.prize)+' NC COIN');
        else if(action==='buy')ncLuckSet('nc-shop-status','Тестовый билет получен.');
        else ncLuckSet('nc-shop-status','150 бесплатных NC COIN получены.');
        ncLuckState=d;ncGameOffset=offset;
        // The user receives a full 15-second choice window only after opening the bonus.
    }catch(e){
        if(e.definite)ncLuckRetry=null;
        ncLuckSet('nc-luck-result',e.message);ncLuckSet('nc-shop-status',e.message);tg.showAlert(e.definite?e.message:'Статус не подтверждён. Повторите эту же операцию.');
        if(e.definite)setTimeout(ncLuckRefresh,100);
    }finally{
        ncLuckBusy=false;ncL('nc-luck-upgrade-run').disabled=false;ncL('nc-luck-upgrade-back').disabled=false;
        ncLuckRender(action!=='spin');
        if(nextBonus){ncL('nc-game-bonus-modal').classList.add('open');ncGameRenderBonus();}
        else if(showFinal){if(ncLuckState?.pending)ncLuckSet('nc-game-bonus-result',(ncLuckState.pending.kind==='NC Round'?ncGameDuelResult(ncLuckState.pending.reveal)+' · ':'Итог: ')+ncLuckFmt(ncLuckState.pending.prize)+' NC COIN');}
        else if(!ncLuckRetry&&action!=='spin'&&action!=='start')ncLuckRefresh();
        if(appState.isOwner&&ncL('view-admin-wheel').style.display!=='none')ncGameStats();
    }
}

async function ncLuckAdminLoad(){
    const section=ncL('nc-luck-admin');section.style.display=appState.isOwner?'block':'none';
    if(!appState.isOwner)return;
    try{
        const d=await ncLuckFetch('/api/admin/demo_luck');
        ncLuckAdminRevision=d.revision;ncL('nc-luck-public').checked=d.public;ncL('nc-luck-price').value=d.price;
        const root=ncL('nc-luck-admin-sectors');root.replaceChildren();
        for(const i of d.items){
            const row=document.createElement('div');row.className='nc-luck-config-row';row.dataset.key=i.key;
            const heading=document.createElement('h4');heading.textContent=i.key;row.appendChild(heading);
            const grid=document.createElement('div');grid.className='nc-luck-fields';
            for(const [field,title,type,value,min,max,step] of [
                ['multiplier','Множитель','number',i.multiplier,0,100,1],
                ['count','Ячеек','number',i.count,1,80,1],
                ['color','Цвет','color',i.color,null,null,null]
            ]){
                const label=document.createElement('label'),input=document.createElement('input');label.textContent=title;input.type=type;input.value=value;input.dataset.field=field;input.required=true;
                if(min!==null){input.min=min;input.max=max;input.step=step;}
                if(field==='multiplier'&&!['2','3','7'].includes(i.key))input.disabled=true;
                input.addEventListener('input',ncLuckAdminTotal);label.append(input);grid.append(label);
            }
            const chance=document.createElement('p');chance.className='nc-luck-note';chance.dataset.chance='1';row.append(grid,chance);root.append(row);
        }
        ncL('nc-luck-admin-fields').style.display='block';ncLuckAdminTotal();ncLuckSet('nc-luck-admin-status','');
        ncGameStats();
    }catch(e){ncLuckSet('nc-luck-admin-status',e.message);}
}
function ncLuckAdminTotal(){
    const rows=[...ncL('nc-luck-admin-sectors').children];const total=rows.reduce((n,r)=>n+Number(r.querySelector('[data-field=count]').value),0);
    rows.forEach(r=>r.querySelector('[data-chance]').textContent='Вероятность: '+ncLuckPct(total?100*Number(r.querySelector('[data-field=count]').value)/total:0));
    ncLuckSet('nc-luck-admin-total','Всего: '+total+' ячеек · '+(total<=100&&total>0?'100%':'Не более 100 ячеек'));
    return total<=100&&total>0;
}
async function ncLuckAdminSave(){
    if(!appState.isOwner||ncLuckAdminRevision===null)return;
    const button=ncL('nc-luck-admin-save');if(button.disabled)return;
    const fields=[...ncL('nc-luck-admin-fields').querySelectorAll('input:not(:disabled)')];
    if(fields.some(i=>!i.checkValidity())||!ncLuckAdminTotal()){ncLuckSet('nc-luck-admin-status','Проверьте значения.');return;}
    const items=[...ncL('nc-luck-admin-sectors').children].map(r=>{const field=n=>r.querySelector('[data-field='+n+']').value;return {key:r.dataset.key,count:Number(field('count')),multiplier:Number(field('multiplier')),color:field('color')};});
    button.disabled=true;
    try{const d=await ncLuckFetch('/api/admin/demo_luck',{revision:ncLuckAdminRevision,public:ncL('nc-luck-public').checked,price:Number(ncL('nc-luck-price').value),items});ncLuckAdminRevision=d.revision;ncLuckSet('nc-luck-admin-status','Сохранено ✓');ncLuckRefresh();}
    catch(e){ncLuckSet('nc-luck-admin-status',e.message);}finally{button.disabled=false;}
}
async function ncGameStats(){
    if(!appState.isOwner)return;
    try{
        const d=await ncLuckFetch('/api/admin/demo_luck/stats'),root=ncL('nc-game-stats');root.replaceChildren();
        const stats=[['Игроков',d.players],['Вращений',d.spins],['Призов выдано',d.won],['Проиграно билетов',d.lost_rounds],['Сумма проигранных билетов',d.lost_stakes],['Расход игроков',d.spent],['Незавершённых раундов',d.unfinished],['Результат теста',d.net]];
        for(const [label,value] of stats){
            const box=document.createElement('div');box.className='nc-game-stat';
            const name=document.createElement('span'),val=document.createElement('strong');name.textContent=label;val.textContent=(label==='Результат теста'&&value>0?'+':'')+ncLuckFmt(value);
            if(label==='Результат теста')val.className=value>0?'nc-positive':value<0?'nc-negative':'';
            box.append(name,val);root.append(box);
        }
        const detail=ncL('nc-game-stats-detail');detail.replaceChildren();
        for(const i of d.categories){const p=document.createElement('p');p.textContent=i.kind+' — '+i.spins+' вращений · '+ncLuckFmt(i.paid)+' NC COIN выдано';detail.append(p);}
    }catch(e){ncLuckSet('nc-game-stats-detail',e.message);}
}
