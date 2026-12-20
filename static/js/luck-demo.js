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
function ncLuckSlots(items){
    // Round-robin prize categories, with Lose distributed evenly throughout the ring.
    const winners=items.filter(i=>i.key!=='Lose'),lose=items.find(i=>i.key==='Lose'),w=[];
    for(let n=0;n<Math.max(...winners.map(i=>i.count));n++)
        for(const i of winners)if(n<i.count)w.push({...i,occurrence:n});
    const total=w.length+lose.count,out=[];let wi=0,li=0;
    for(let n=0;n<total;n++){
        const needWin=Math.floor((n+1)*w.length/total)>Math.floor(n*w.length/total);
        out.push(needWin?w[wi++]:{...lose,occurrence:li++});
    }
    return out;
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
        const font=Math.max(12,Math.min(34,Math.floor(step*R*.64*.8)));
        ctx.font='800 '+font+'px Arial,sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.fillStyle=ncWheelText(s.color);ctx.fillText((s.key==='Lose'?'LOSE':s.multiplier?'×'+s.multiplier:s.key)+' · '+ncLuckPct(s.chance),0,0,R*.65);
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
    if(draw)ncLuckDraw(d.items);ncLuckOdds(d.items,'nc-luck-odds');ncLuckOdds(d.items,'nc-shop-odds');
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
    ncL('nc-shop-grant').textContent=d.can_grant?'Получить 150 бесплатных DEMO COIN':'Бесплатные монеты получены сегодня';
    ncL('nc-shop-buy').disabled=ncLuckBusy||!d.available||d.coins<d.price;
    ncL('nc-shop-buy').textContent='Получить билет · '+ncLuckFmt(d.price)+' DEMO COIN';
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
    if(!await ncConfirm('Получить один тестовый билет за '+ncLuckState.price+' бесплатных DEMO NC COIN? Реальный баланс не изменится.'))return;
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
function ncGameScene(kind,stage,reveal){
    const arena=ncL('nc-game-bonus-arena');arena.replaceChildren();
    const picked=reveal?.choice;
    if(kind==='NC Step'){
        const mascot=document.createElement('div');mascot.className='nc-step-mascot';mascot.id='nc-game-mascot';mascot.setAttribute('aria-label','Чапа — временный маскот NC');
        mascot.innerHTML='<span class="nc-step-face">••</span><span class="nc-step-nose"></span>';arena.append(mascot);
        const row=document.createElement('div');row.className='nc-bonus-choices';
        for(let i=0;i<3;i++){const b=ncGameChoiceButton(i,reveal?'×'+reveal.values[i]:'?','Платформа '+(i+1),()=>ncLuckAction('choose',i));if(picked===i)b.classList.add('nc-picked');if(reveal)b.disabled=true;row.append(b);}arena.append(row);
    }else if(kind==='Fast Pig'){
        const race=document.createElement('div');race.className='nc-pig-race';
        for(let i=0;i<4;i++){const lane=document.createElement('button');lane.type='button';lane.className='nc-pig-lane';lane.dataset.slot=i;lane.setAttribute('aria-label','Свинья '+(i+1));lane.disabled=!!reveal||ncLuckBusy||ncLuckState?.active?.status!=='choice';lane.onclick=()=>ncLuckAction('choose',i);
            const pig=document.createElement('span');pig.className='nc-pig-runner';pig.textContent='🐖';const mark=document.createElement('small');mark.textContent=reveal?'×'+reveal.values[i]:'№ '+(i+1);pig.append(mark);lane.append(pig);if(picked===i)lane.classList.add('nc-picked');race.append(lane);}
        arena.append(race);
    }else if(kind==='Deadly Doors'){
        const row=document.createElement('div');row.className='nc-bonus-choices';
        for(let i=0;i<3;i++){const v=reveal?reveal.values[i]:null,b=ncGameChoiceButton(i,reveal?(v?'×'+v:'✕'):'?','Дверь '+(i+1),()=>ncLuckAction('choose',i),'nc-door');if(picked===i)b.classList.add('nc-picked');if(reveal)b.disabled=true;row.append(b);}arena.append(row);
    }else if(kind==='NC Round'){
        const dice=document.createElement('div');dice.className='nc-dice-grid';
        for(const n of reveal?.dice||['?','?','?']){const d=document.createElement('div');d.className='nc-die';d.textContent=n;dice.append(d);}arena.append(dice);
    }
}
function ncGameRenderBonus(){
    const a=ncLuckState?.active;if(!a||!ncGameTitles[a.kind]){ncGameBonusClose();return;}
    if(!ncL('nc-game-bonus-modal').classList.contains('open'))return;
    ncLuckSet('nc-game-bonus-title',a.kind);
    const hints={'NC Step':'Выберите одну из трёх платформ.','Fast Pig':'Выберите участника забега. Первое место удваивает его множитель.','Deadly Doors':'Этап '+a.stage+' из 2. '+(a.stage===2?'Первый множитель ×'+a.reveal.first+'. Крест сохраняет его.':'Выберите первую дверь.'),'NC Round':'Три кубика. Сумма значений, три одинаковых — ×24.'};
    ncLuckSet('nc-game-bonus-hint',hints[a.kind]);
    clearInterval(ncGameClock);ncLuckSet('nc-game-bonus-clock','');ncLuckSet('nc-game-bonus-result','');
    if(a.status==='pending'){
        ncGameScene(a.kind,a.stage,a.reveal);ncLuckSet('nc-game-bonus-result','×'+(a.reveal.multiplier||a.prize/a.price)+' · '+ncLuckFmt(a.prize)+' DEMO COIN');return;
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
    ncGameScene(kind,reveal.stage||1,kind==='NC Step'?null:reveal);
    if(kind==='NC Step'){
        const mascot=ncL('nc-game-mascot'),arena=ncL('nc-game-bonus-arena'),target=arena.querySelector('[data-slot="'+reveal.choice+'"]');
        if(mascot&&target){target.classList.add('nc-picked');const dx=target.getBoundingClientRect().left+target.offsetWidth/2-mascot.getBoundingClientRect().left-mascot.offsetWidth/2;requestAnimationFrame(()=>mascot.style.transform='translate('+dx+'px,15px)');}await ncLuckWait(740);
        [...arena.querySelectorAll('.nc-bonus-choice')].forEach((b,i)=>{b.firstChild.textContent='×'+reveal.values[i];b.disabled=true;});
    }else if(kind==='Fast Pig'){
        const lanes=[...ncL('nc-game-bonus-arena').querySelectorAll('.nc-pig-lane')];
        lanes.forEach((lane,i)=>{const pig=lane.querySelector('.nc-pig-runner'),rank=reveal.order.indexOf(i);pig.style.transitionDuration=(1.65+rank*.40)+'s';const distance=Math.max(0,lane.clientWidth*.89-pig.offsetWidth-5);requestAnimationFrame(()=>pig.style.transform='translateX('+distance+'px)');});
        await ncLuckWait(3000);ncLuckSet('nc-game-bonus-result','Победитель — свинья № '+(reveal.order[0]+1));
    }else if(kind==='NC Round'){
        const dice=[...ncL('nc-game-bonus-arena').querySelectorAll('.nc-die')];
        dice.forEach(d=>{d.textContent='?';d.classList.add('nc-rolling');});await ncLuckWait(900);dice.forEach((d,i)=>{d.textContent=reveal.dice[i];d.classList.remove('nc-rolling');});
    }else await ncLuckWait(700);
    if(reveal.multiplier)ncLuckSet('nc-game-bonus-result','Итог ×'+reveal.multiplier+(reveal.auto?' · автоматический выбор':''));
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
        }else if(action==='claim')ncLuckSet('nc-luck-result','Зачислено '+ncLuckFmt(result.prize)+' DEMO NC COIN');
        else if(action==='buy')ncLuckSet('nc-shop-status','Тестовый билет получен.');
        else ncLuckSet('nc-shop-status','150 бесплатных DEMO NC COIN получены.');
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
        else if(showFinal){if(ncLuckState?.pending)ncLuckSet('nc-game-bonus-result','Итог: '+ncLuckFmt(ncLuckState.pending.prize)+' DEMO NC COIN');}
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
        const stats=[['Игроков',d.players],['Вращений',d.spins],['Призов выдано',d.won],['Проиграно билетов',d.lost_rounds],['Сумма проигранных билетов',d.lost_stakes],['Расход игроков',d.spent],['Незавершённых раундов',d.unfinished],['Результат DEMO',d.net]];
        for(const [label,value] of stats){
            const box=document.createElement('div');box.className='nc-game-stat';
            const name=document.createElement('span'),val=document.createElement('strong');name.textContent=label;val.textContent=(label==='Результат DEMO'&&value>0?'+':'')+ncLuckFmt(value);
            if(label==='Результат DEMO')val.className=value>0?'nc-positive':value<0?'nc-negative':'';
            box.append(name,val);root.append(box);
        }
        const detail=ncL('nc-game-stats-detail');detail.replaceChildren();
        for(const i of d.categories){const p=document.createElement('p');p.textContent=i.kind+' — '+i.spins+' вращений · '+ncLuckFmt(i.paid)+' DEMO COIN выдано';detail.append(p);}
    }catch(e){ncLuckSet('nc-game-stats-detail',e.message);}
}
