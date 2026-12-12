const canvas = document.getElementById('wheelCanvas');
const ctx = canvas.getContext('2d');
const centerX = canvas.width / 2, centerY = canvas.height / 2, radius = 140;

function drawWheel() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const items = appState.wheelItems;
    if(items.length === 0) return;
    const anglePerItem = (Math.PI * 2) / items.length;
    for (let i = 0; i < items.length; i++) {
        const startAngle = i * anglePerItem;
        ctx.beginPath(); ctx.fillStyle = items[i].color;
        ctx.moveTo(centerX, centerY); ctx.arc(centerX, centerY, radius, startAngle, startAngle + anglePerItem);
        ctx.fill(); ctx.strokeStyle = '#1c1c1e'; ctx.lineWidth = 2; ctx.stroke();
        ctx.save(); ctx.translate(centerX, centerY); ctx.rotate(startAngle + anglePerItem / 2);
        ctx.textAlign = 'right'; ctx.fillStyle = 'white'; ctx.font = 'bold 12px sans-serif';
        ctx.fillText(items[i].label, radius - 10, 5); ctx.restore();
    }
    ctx.beginPath(); ctx.fillStyle = '#1c1c1e'; ctx.arc(centerX, centerY, 30, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'var(--accent)'; ctx.lineWidth = 4; ctx.stroke();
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
    document.getElementById('upgrade-title').textContent='Апгрейд x'+Math.pow(2,pendingWheel.level+1);
    const needle=document.getElementById('gamble-needle');
    needle.style.transition='none'; needle.style.transform='translateX(-50%) rotate(0deg)';
    document.getElementById('gamble-spin-btn').disabled=false;
}
async function runGamble() {
    if (!pendingWheel || wheelBusy) return;
    wheelBusy=true;
    const btn=document.getElementById('gamble-spin-btn'); btn.disabled=true;
    try {
        const attemptedX = 2 ** (pendingWheel.level + 1);
        const d=await wheelApi('gamble',{spin_id:pendingWheel.spin_id,level:pendingWheel.level});
        pendingWheel=d.pending;
        const needle=document.getElementById('gamble-needle');
        needle.style.transition='transform 4s cubic-bezier(0.1, 0.8, 0.2, 1)';
        needle.style.transform=`translateX(-50%) rotate(${1800+(d.won?0:180)+5+Math.random()*170}deg)`;
        await new Promise(r=>setTimeout(r,4000));
        document.getElementById('gamble-game-modal').classList.remove('open');
        if (d.won) showPending(d.pending);
        else { tg.showAlert('Вы потеряли этот выигрыш.'); recordWheelToHistory('Апгрейд Lose ×'+attemptedX); loadTransactions(); }
    } catch(e) { tg.showAlert(e.message); }
    finally { wheelBusy=false; btn.disabled=false; }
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
