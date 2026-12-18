const canvas = document.getElementById('wheelCanvas');
const ctx = canvas.getContext('2d');
const centerX = 150, centerY = 150, radius = 148;
const wheelLights = document.getElementById('nc-wheel-lights');
if (wheelLights) {
    for (let i=0;i<24;i++) {
        const lamp=document.createElement('span');
        lamp.className='nc-wheel-light';
        const a=i*Math.PI/12;
        lamp.style.left=(50+48*Math.cos(a))+'%';
        lamp.style.top=(50+48*Math.sin(a))+'%';
        wheelLights.appendChild(lamp);
    }
}
function ncWheelColor(c) {
    if (/^#[0-9a-f]{3}$/i.test(c||'')) return '#'+[...c.slice(1)].map(x=>x+x).join('');
    return /^#[0-9a-f]{6}$/i.test(c||'') ? c : '#305274';
}
function ncWheelText(c) {
    const n=parseInt(c.slice(1),16);
    const linear=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;};
    const luminance=.2126*linear(n>>16)+.7152*linear((n>>8)&255)+.0722*linear(n&255);
    return luminance>.179?'#071421':'#f9fcff';
}
function drawWheel() {
    ctx.setTransform(canvas.width/300,0,0,canvas.height/300,0,0);
    ctx.clearRect(0,0,300,300);
    const items=appState.wheelItems;
    if (!items.length) return;
    const step=Math.PI*2/items.length;
    for(let i=0;i<items.length;i++){
        const a=i*step,b=a+step,color=ncWheelColor(items[i].color),ink=ncWheelText(color);
        ctx.beginPath();ctx.moveTo(centerX,centerY);ctx.arc(centerX,centerY,radius,a,b);ctx.closePath();
        ctx.fillStyle=color;ctx.fill();
        const shade=ctx.createRadialGradient(centerX,centerY,25,centerX,centerY,radius);
        shade.addColorStop(0,'rgba(0,0,0,.24)');shade.addColorStop(.64,'rgba(255,255,255,.07)');shade.addColorStop(1,'rgba(0,0,0,.10)');
        ctx.fillStyle=shade;ctx.fill();
        ctx.strokeStyle='rgba(230,245,255,.73)';ctx.lineWidth=1.1;ctx.stroke();
        ctx.save();ctx.translate(centerX,centerY);ctx.rotate(a+step/2);
        // Keep text radial and retain the actual administrator-supplied label.
        const flip=Math.cos(a+step/2)<0;
        if(flip)ctx.rotate(Math.PI);
        ctx.textAlign=flip?'left':'right';ctx.textBaseline='middle';
        ctx.fillStyle=ink;
        const maxFont=Math.max(8,Math.min(17,Math.floor(step*93*.67)));
        ctx.font='800 '+maxFont+'px -apple-system,BlinkMacSystemFont,Arial,sans-serif';
        ctx.fillText(String(items[i].label),flip?-(radius-14):radius-14,0,radius-51);
        ctx.restore();
    }
    ctx.beginPath();ctx.arc(centerX,centerY,radius-1,0,2*Math.PI);ctx.strokeStyle='#d9e8f7';ctx.lineWidth=2;ctx.stroke();
    ctx.beginPath();ctx.arc(centerX,centerY,31,0,2*Math.PI);ctx.fillStyle='#111a27';ctx.fill();
}

function updateCooldownUI() {
    const wrapper = document.getElementById('wheel-wrapper');
    let existingOverlay = document.getElementById('cooldown-overlay');
    const now = Date.now();
    const timeLeft = (7 * 24 * 60 * 60 * 1000) - (now - appState.user.lastSpin);

    if (!appState.wheelEnabled) return;
    
    // Если колесо прямо сейчас крутится (идет анимация), не трогаем текст кнопки
    if (appState.isSpinning) return; 

    if (wheelPaid === null || wheelPaid < 100) {
        if (existingOverlay) existingOverlay.remove();
        document.getElementById('spin-btn').disabled = true;
        document.getElementById('spin-btn').textContent = wheelPaid === null ? 'Проверка доступа...' : 'Пополните баланс от 100 ₽';
        return;
    }
    if (appState.user.lastSpin > 0 && timeLeft > 0) {
        if (!existingOverlay) {
            const overlay = document.createElement('div');
            overlay.id = 'cooldown-overlay';
            overlay.className = 'cooldown-overlay';
            overlay.innerHTML = '<div style="font-size:14px; color:var(--text-muted); margin-bottom:5px;">Кулдаун:</div><div id="cooldown-time" style="font-size:22px; font-weight:bold; color:var(--promo); font-family:monospace;">00:00:00</div>';
            wrapper.appendChild(overlay);
        }
        const h = Math.floor(timeLeft / (1000 * 60 * 60));
        const m = Math.floor((timeLeft % (1000 * 60 * 60)) / (1000 * 60));
        const s = Math.floor((timeLeft % (1000 * 60)) / 1000);
        const timeEl = document.getElementById('cooldown-time');
        if(timeEl) timeEl.textContent = `${h}ч.${m.toString().padStart(2, '0')}м.${s.toString().padStart(2, '0')}с`;
        
        document.getElementById('spin-btn').disabled = true;
        document.getElementById('spin-btn').textContent = 'Кулдаун';
    } else {
        if (existingOverlay) existingOverlay.remove();
        document.getElementById('spin-btn').disabled = false;
        document.getElementById('spin-btn').textContent = 'Крутить';
    }
}
setInterval(updateCooldownUI, 1000);

let currentRotation = 0;

let pendingWheel = null;
let wheelPaid = null;
let wheelBusy = false;
async function wheelApi(path, body) {
    const response = await fetch('/api/wheel/' + path, body ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({tg_id:appState.user.tg_id,...body})} : {});
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'Ошибка сервера');
    return data;
}
function showPending(p) {
    pendingWheel = p;
    if (!p) return;
    appState.currentPendingWin = p.amount;
    appState.upgradeLevel = p.level;
    document.getElementById('win-amount').textContent = p.amount + ' ₽';
    document.getElementById('nc-upgrade-next').textContent = p.level<10 ? (p.amount*2)+' ₽' : '—';
    document.getElementById('nc-upgrade-start').disabled=p.level>=10;
    document.getElementById('nc-upgrade-risk').textContent=p.level>=10?'Достигнут лимит удвоений. Заберите выигрыш.':'Шанс удвоения 50%. При неудаче этот выигрыш теряется.';
    document.getElementById('gamble-modal').classList.add('open');
}
async function restoreWheel() {
    if (wheelBusy || appState.isSpinning || !appState.user.tg_id) return;
    try {
        const d = await wheelApi('status');
        if (wheelBusy || appState.isSpinning) return;
        wheelPaid = d.paid_30d;
        const info = document.getElementById('wheel-payment-info');
        if(info) info.textContent = `Пополнения за 30 дней: ${wheelPaid.toFixed(2)} / 100 ₽`;
        appState.user.lastSpin = d.last_spin ? Date.parse(d.last_spin) : 0;
        if (d.pending && !pendingWheel) showPending(d.pending);
        updateCooldownUI();
    } catch(e) { console.warn(e); }
}
setTimeout(restoreWheel, 2500);
setInterval(restoreWheel, 15000);
async function spinWheel() {
    if (!appState.wheelEnabled || appState.isSpinning || wheelBusy) return;
    wheelBusy = true; appState.isSpinning = true;
    const btn = document.getElementById('spin-btn');
    btn.disabled = true; btn.textContent = 'Крутится...';
    try {
        const d = await wheelApi('spin', {});
        appState.user.lastSpin = Date.parse(d.last_spin);
        appState.wheelItems = d.items; drawWheel();
        const prize = d.items[d.index];
        const slice = 360 / d.items.length;
        const target = 270 - (d.index + 0.5) * slice;
        currentRotation += 1800 + ((target - currentRotation % 360 + 720) % 360);
        canvas.style.transform = `rotate(${currentRotation}deg)`;
        await new Promise(r=>setTimeout(r,7000));
        if (d.pending) showPending(d.pending);
        else if (prize.prize_type === 'other') { tg.showAlert('Вы выиграли: ' + prize.label + '. Ожидайте выдачу.'); recordWheelToHistory(prize.label); }
        else { tg.showAlert('В следующий раз повезёт!'); recordWheelToHistory('Lose'); loadTransactions(); }
    } catch(e) { tg.showAlert(e.message); }
    finally { wheelBusy=false; appState.isSpinning=false; updateCooldownUI(); }
}
async function claimWin() {
    if (!pendingWheel || wheelBusy) return;
    wheelBusy=true;
    try {
        const d=await wheelApi('claim',{spin_id:pendingWheel.spin_id,level:pendingWheel.level});
        pendingWheel=null;
        appState.user.balance=d.balance;
        document.getElementById('gamble-modal').classList.remove('open');
        document.getElementById('gamble-game-modal').classList.remove('open');
        recordWheelToHistory('+'+d.amount+' ₽');
        loadTransactions();
    } catch(e) { tg.showAlert(e.message); }
    finally { wheelBusy=false; }
}
function startGamble() {
    if (!pendingWheel || wheelBusy) return;
    if (pendingWheel.level>=10) return claimWin();
    document.getElementById('gamble-modal').classList.remove('open');
    document.getElementById('gamble-game-modal').classList.add('open');
    document.getElementById('upgrade-title').textContent='Апгрейд ×'+Math.pow(2,pendingWheel.level+1);
    document.getElementById('nc-gamble-amount').textContent=pendingWheel.amount+' ₽';
    document.getElementById('nc-gamble-target').textContent=(pendingWheel.amount*2)+' ₽';
    document.getElementById('nc-upgrade-panel').dataset.result='';
    document.getElementById('nc-gamble-status').textContent='При неудаче приз теряется. Баланс не списывается.';
    document.getElementById('nc-gamble-back').disabled=false;
    document.getElementById('gamble-spin-btn').textContent='Начать апгрейд';
    const needle=document.getElementById('gamble-needle');
    needle.style.transition='none'; needle.style.transform='translateX(-50%) rotate(0deg)'; void needle.offsetWidth;
    document.getElementById('gamble-spin-btn').disabled=false;
}
function ncGambleBack(){if(wheelBusy||!pendingWheel)return;document.getElementById('gamble-game-modal').classList.remove('open');showPending(pendingWheel);}
async function runGamble() {
    if (!pendingWheel || wheelBusy) return;
    wheelBusy=true;
    const btn=document.getElementById('gamble-spin-btn'); btn.disabled=true;btn.textContent='Определяем результат…';document.getElementById('nc-gamble-back').disabled=true;
    try {
        const attemptedX = 2 ** (pendingWheel.level + 1);
        const d=await wheelApi('gamble',{spin_id:pendingWheel.spin_id,level:pendingWheel.level});
        pendingWheel=d.pending;
        const needle=document.getElementById('gamble-needle');
        needle.style.transition='transform 4s cubic-bezier(0.1, 0.8, 0.2, 1)';
        needle.style.transform=`translateX(-50%) rotate(${1800+(d.won?0:180)+5+Math.random()*170}deg)`;
        await new Promise(r=>setTimeout(r,4000));
        document.getElementById('nc-upgrade-panel').dataset.result=d.won?'win':'lose';
        document.getElementById('nc-gamble-status').textContent=d.won?'Выигрыш удвоен':'Выигрыш потерян';
        await new Promise(r=>setTimeout(r,500));
        document.getElementById('gamble-game-modal').classList.remove('open');
        if (d.won) showPending(d.pending);
        else { tg.showAlert('Вы потеряли этот выигрыш.'); recordWheelToHistory('Апгрейд Lose ×'+attemptedX); loadTransactions(); }
    } catch(e) { tg.showAlert(e.message); }
    finally { wheelBusy=false; btn.disabled=false;btn.textContent='Начать апгрейд';document.getElementById('nc-gamble-back').disabled=false; }
}

function recordWheelToHistory(text) {
    const dateStr = new Date().toLocaleDateString();
    appState.user.wheelHistory.unshift({ date: dateStr, prize: text });
    localStorage.setItem('nc_vpn_wheel_history', JSON.stringify(appState.user.wheelHistory));
    updateUI();
}

function updateWheelState() {
    const wrapper = document.getElementById('wheel-wrapper');
    let disabledOverlay = document.getElementById('wheel-disabled-overlay');
    if (!appState.wheelEnabled) {
        if(!disabledOverlay) {
            const overlay = document.createElement('div');
            overlay.id = 'wheel-disabled-overlay';
            overlay.className = 'cooldown-overlay';
            overlay.innerHTML = '<div style="text-align:center; padding:20px; font-weight:bold; color:var(--danger);">Колесо временно недоступно</div>';
            wrapper.appendChild(overlay);
        }
    } else {
        if(disabledOverlay) disabledOverlay.remove();
    }
}
