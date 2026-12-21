function changeNickname() {
    const newNick = window.prompt("Введите новый никнейм:", appState.user.nickname);
    if (newNick && newNick.trim() !== '') {
        appState.user.nickname = newNick.trim();
        localStorage.setItem('nc_vpn_nickname', appState.user.nickname);
        document.getElementById('welcome-message').textContent = `Привет, ${appState.user.nickname}! Рады видеть тебя в NC VPN.`;
        updateUI();
    }
}

function selectDailyPlan(devices, priceDay) {
    appState.user.selectedDevices = devices;
    appState.user.selectedPriceDay = priceDay;
    updateUI();
}

// ===== ПОПОЛНЕНИЕ БАЛАНСА =====
function formatTopupMoney(value) {
    return Number(value).toLocaleString('ru-RU', {maximumFractionDigits: 2}) + ' ₽';
}
function topUpBalance() {
    if (appState.user.is_blocked) return tg.showAlert('Ваш аккаунт заблокирован!');
    const user = appState.user;
    document.getElementById('topup-current-balance').textContent = Number(user.balance).toLocaleString('ru-RU', {minimumFractionDigits: 2, maximumFractionDigits: 2}) + ' ₽';
    const eligible = (user.activeFixed && user.activeFixed.expires > Date.now()) || user.balance >= user.selectedPriceDay;
    const status = document.getElementById('topup-status');
    status.textContent = eligible ? '◉ Доступ по тарифу доступен' : '○ Недостаточно средств';
    status.classList.toggle('eligible', Boolean(eligible));
    setTopupAmount(300);
    document.getElementById('topup-modal').classList.add('open');
    ncLoadPayments(false);
}
function closeTopupModal() {
    document.getElementById('topup-modal').classList.remove('open');
}
function setTopupAmount(a) {
    document.getElementById('topup-amount-input').value = a;
    refreshTopupAmount();
}
function refreshTopupAmount() {
    const input = document.getElementById('topup-amount-input');
    const amount = input.valueAsNumber;
    const valid = Number.isFinite(amount) && input.validity.valid && amount >= 10 && amount <= 10000;
    document.querySelectorAll('.nc-topup-presets button').forEach(button => {
        const selected = Number(button.dataset.amount) === amount;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    document.getElementById('topup-total').textContent = valid ? formatTopupMoney(amount) : '—';
    const pay = document.getElementById('topup-pay');
    pay.textContent = valid ? 'Пополнить на ' + formatTopupMoney(amount) : 'Введите сумму';
    pay.disabled = !valid || ncPayBusy || !ncPayAvailable;
}
let ncPayBusy=false, ncPayAvailable=false, ncPayLoading=false;
const ncPayStatus={CREATING:'Создаётся',PENDING:'Ожидает оплаты',CONFIRMED:'Оплата подтверждена',CANCELED:'Отменён',CANCELLED:'Отменён',EXPIRED:'Истекло',FAILED:'Не оплачен',UNKNOWN:'Требуется проверка',REVIEW:'Требуется сверка',DISPUTED:'На проверке',REFUNDED:'Возврат',PARTIALLY_REFUNDED:'Частичный возврат',CHARGEBACKED:'Оспорен'};
function ncPayFeedback(message){document.getElementById('nc-payment-feedback').textContent=message;}
function ncPayRequestId(amount){
 const k='nc_payment_request_'+appState.user.tg_id+'_'+Math.round(amount*100);
 let id=sessionStorage.getItem(k);
 if(!id){id=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');sessionStorage.setItem(k,id);}
 return {id,k};
}
function ncOpenPayment(url){
 try{const u=new URL(url);if(u.protocol!=='https:')throw Error();tg.openLink(u.href);}catch(e){ncPayFeedback('Не удалось открыть форму. Проверьте последние платежи.');}
}
async function confirmTopup() {
 if (appState.user.is_blocked) return tg.showAlert('Ваш аккаунт заблокирован!');
 if(ncPayBusy || !ncPayAvailable)return;
 const input=document.getElementById('topup-amount-input'), amount=input.valueAsNumber;
 if (!input.validity.valid || !Number.isFinite(amount) || amount<10 || amount>10000) return tg.showAlert('Введите сумму от 10 до 10 000 ₽');
 ncPayBusy=true;refreshTopupAmount();ncPayFeedback('Создаём защищённую ссылку оплаты…');
 try{
   const {id,k}=ncPayRequestId(amount);
   const response=await fetch('/api/payments/create',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({amount,request_id:id})});
   const data=await response.json();
   if(!data.ok)throw Error(data.error||'Ошибка платежа');
   if(data.order.url){sessionStorage.removeItem(k);ncPayFeedback('Оплатите на странице платёжной системы. После возврата нажмите «Проверить оплату».');ncOpenPayment(data.order.url);}
   else{ncPayFeedback('Платёж уже создан. Проверьте статус ниже.');}
   await ncLoadPayments(false);
 }catch(e){ncPayFeedback('Проверьте статус последнего платежа. Не повторяйте оплату, если деньги уже списаны.');await ncLoadPayments(false);}
 finally{ncPayBusy=false;refreshTopupAmount();}
}
async function ncLoadPayments(check=false){
 if(ncPayLoading)return;ncPayLoading=true;
 const root=document.getElementById('nc-payment-orders');
 try{
  let resp=await fetch('/api/payments',{cache:'no-store'}),d=await resp.json();
  if(!resp.ok||!d.ok)throw Error();
  ncPayAvailable=Boolean(d.enabled);refreshTopupAmount();
  if(!ncPayAvailable)ncPayFeedback('Пополнение пока недоступно.');
  if(check){
   const pending=d.orders.filter(x=>['PENDING','CREATING','UNKNOWN'].includes(x.status)).slice(0,3);
   await Promise.allSettled(pending.map(x=>fetch('/api/payments/'+encodeURIComponent(x.id)+'/check',{method:'POST'})));
   resp=await fetch('/api/payments',{cache:'no-store'});d=await resp.json();if(!resp.ok||!d.ok)throw Error();
   const a=await fetch('/api/user/'+appState.user.tg_id,{cache:'no-store'}),b=await a.json();
   if(a.ok&&b.ok){appState.user.balance=b.user.balance;document.getElementById('topup-current-balance').textContent=formatTopupMoney(b.user.balance);updateUI();loadTransactions();}
   if(ncPayAvailable)ncPayFeedback('Статус платежей обновлён. Баланс пополняется только после подтверждения.');
  }
  root.replaceChildren();
  for(const order of d.orders){
   const card=document.createElement('div');card.className='card';card.style.cssText='padding:12px;margin:12px 0 0';
   const headline=document.createElement('strong');headline.textContent=formatTopupMoney(order.amount)+' · '+(ncPayStatus[order.status]||'Проверяется');
   const note=document.createElement('p');note.className='nc-topup-muted';note.style.marginTop='5px';note.textContent=new Date(order.created*1000).toLocaleString('ru-RU')+(order.credited?' · зачислено':'');
   card.append(headline,note);
   if(order.url&&!order.credited){const button=document.createElement('button');button.className='btn nc-upgrade-secondary';button.style.marginTop='9px';button.textContent='Открыть оплату';button.onclick=()=>ncOpenPayment(order.url);card.append(button);}
   root.append(card);
  }
 }catch(e){ncPayAvailable=false;refreshTopupAmount();ncPayFeedback('Не удалось проверить платежи. Попробуйте позже.');}
 finally{ncPayLoading=false;}
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&document.getElementById('topup-modal').classList.contains('open'))ncLoadPayments(true);});

// ===== ПОДКЛЮЧЕНИЕ VPN =====
async function connectVpn() {
    if (appState.user.is_blocked) return tg.showAlert('Аккаунт заблокирован!');
    const devicesToUse = (appState.user.activeFixed && appState.user.activeFixed.expires > Date.now())
        ? appState.user.activeFixedDevices : appState.user.selectedDevices;
    
    switchTab('connect');
    const linkEl = document.getElementById('sub-link');
    linkEl.textContent = 'Получение...';

    try {
        const res = await fetch('/api/create-vpn', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({telegram_id: appState.user.tg_id, devices: devicesToUse})
        });
        
        // Если сервер вернул 500 или другую ошибку (не 200)
        if (!res.ok) {
            throw new Error(`Сервер вернул код ${res.status}`);
        }

        const data = await res.json();
        if(data.ok) {
            linkEl.textContent = data.subscription_url;
        } else {
            linkEl.textContent = 'Ошибка';
            tg.showAlert('❌ ' + data.error);
        }
    } catch(e) { 
        linkEl.textContent = 'Ошибка';
        tg.showAlert('❌ Сбой: ' + e.message); // Покажет реальную причину
    }
}

function copyLink() {
    const link = document.getElementById('sub-link').textContent;
    if (link && !link.includes('Ошибка') && !link.includes('Получение'))
        navigator.clipboard.writeText(link).then(() => tg.showAlert('Скопировано!'));
}

// ===== ПОДДЕРЖКА =====
async function sendSupport() {
    const subject = document.getElementById('support-subject').value;
    const msg = document.getElementById('support-msg').value;
    if (!subject || !msg) return tg.showAlert('Заполните поля!');
    try {
        const res = await fetch('/api/support', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({user_id: appState.user.tg_id, username: appState.user.tg_username, subject, message: msg})
        });
        const data = await res.json();
        if (data.ok) {
            tg.showAlert('Отправлено!');
            document.getElementById('support-subject').value = '';
            document.getElementById('support-msg').value = '';
        } else tg.showAlert('Ошибка: ' + data.error);
    } catch(e) { tg.showAlert('Ошибка сети'); }
}

// ===== ПРОМОКОДЫ =====
function openPromoModal() {
    document.getElementById('promo-code-input').value = '';
    document.getElementById('promo-modal').classList.add('open');
}
function closePromoModal() {
    document.getElementById('promo-modal').classList.remove('open');
}
async function activatePromo() {
    const code = document.getElementById('promo-code-input').value.trim().toUpperCase();
    if (!code) return tg.showAlert('Введите код');
    try {
        const res = await fetch('/api/promo/activate', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({user_id: appState.user.tg_id, code})
        });
        const data = await res.json();
        if (data.ok) {
            tg.showAlert('✅ Промокод активирован!');
            closePromoModal();
            await loadInitialData();
        } else tg.showAlert('❌ ' + data.error);
    } catch(e) { tg.showAlert('Ошибка сети'); }
}

// ===== ТАРИФЫ =====
function renderUserTariffsList() {
    const discount = appState.user.activeDiscount || 0;
    document.getElementById('user-tariffs-list').innerHTML = appState.tariffs.map(t => {
        const isSoldOut = t.limit_count > 0 && t.sold_count >= t.limit_count;
        const finalPrice = discount > 0 ? Math.round(t.price * (1 - discount / 100) * 10) / 10 : t.price;
        const priceHtml = discount > 0
            ? `<span style="text-decoration:line-through; color:var(--text-muted); font-size:16px;">${t.price} ₽</span> <span style="color:var(--success); font-size:18px; font-weight:bold;">${finalPrice} ₽</span>`
            : `<span style="color:var(--success); font-size:18px; font-weight:bold;">${t.price} ₽</span>`;
        return `
        <div class="card" style="padding:15px; display:flex; justify-content:space-between; align-items:center; ${isSoldOut ? 'opacity:0.6;' : ''}">
            <div>
                <div>${priceHtml}</div>
                <div style="font-size:13px; color:var(--text-muted);">${ncAdminEscape(t.desc)}</div>
                ${t.limit_count > 0 ? `<div style="font-size:11px; color:var(--promo); margin-top:5px;">Осталось: ${t.limit_count - t.sold_count} из ${t.limit_count}</div>` : ''}
            </div>
            <button class="btn ${isSoldOut ? '' : 'btn-success'}" style="width:auto; padding:10px;"
                ${isSoldOut || appState.user.activeFixed ? 'disabled' : ''}
                onclick="buyFixedTariff(${t.id})">
                ${isSoldOut ? 'Распродан' : 'Купить'}
            </button>
        </div>`;
    }).join('');
}

async function buyFixedTariff(id) {
    if (appState.user.activeFixed) return tg.showAlert('У вас уже есть активный пакет.');
    const tariff = appState.tariffs.find(t => t.id === id);
    const discount = appState.user.activeDiscount || 0;
    const finalPrice = discount > 0 ? Math.round(tariff.price * (1 - discount / 100) * 10) / 10 : tariff.price;
    if (appState.user.balance < finalPrice) return tg.showAlert('Недостаточно средств!');
    tg.showConfirm(`Купить "${tariff.desc}" за ${finalPrice} ₽?`, async (ok) => {
        if (!ok) return;
        const res = await fetch('/api/tariff/buy', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({tg_id: appState.user.tg_id, tariff_id: id})
        });
        const data = await res.json();
        if (data.ok) {
            appState.user.balance = data.balance;
            appState.user.activeFixed = {desc: tariff.desc, expires: Date.now() + tariff.days * 86400000};
            appState.user.activeFixedDevices = tariff.devices;
            tg.showAlert('Куплено!');
            switchTab('home');
        } else tg.showAlert(data.error);
    });
}

async function cancelTariff() {
    tg.showConfirm('Отменить тариф? Вернём деньги за неиспользованные дни.', async (ok) => {
        if (!ok) return;
        const res = await fetch('/api/tariff/cancel', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({tg_id: appState.user.tg_id})
        });
        const data = await res.json();
        if (data.ok) {
            appState.user.balance = data.balance;
            appState.user.activeFixed = null;
            tg.showAlert(`Отменено. Возврат: ${data.refund} ₽`);
            switchTab('home');
        } else tg.showAlert(data.error);
    });
}

function ncContentNode(tag, text, cls) {
    const el = document.createElement(tag); if (text != null) el.textContent = text; if(cls) el.className=cls; return el;
}
const ncServerStatuses = {active:'Работает',maintenance:'На обслуживании',soon:'Скоро открытие',offline:'Недоступен'};
function renderSubscriptionContent(c, root) {
    root.replaceChildren();
    for(const s of c.servers.filter(s=>s.visible)) {
        const card=ncContentNode('div',null,'card nc-server-card');
        card.append(ncContentNode('div',s.flag+'  '+s.country,'nc-server-country'),ncContentNode('strong',s.name),ncContentNode('p',s.description));
        const status=ncContentNode('span','● '+ncServerStatuses[s.status],'nc-server-status'); status.dataset.status=s.status; card.append(status); root.append(card);
    }
    const grid=ncContentNode('div',null,'nc-benefit-grid');
    for(const b of c.benefits) grid.append(ncContentNode('div',b.icon+' '+b.text));
    root.append(grid,ncContentNode('p',c.terms,'nc-content-terms'));
}
async function openSubscriptionBenefits() {
    const dialog=document.getElementById('nc-benefits'), root=document.getElementById('nc-sub-public');
    document.getElementById('nc-sub-title').textContent='Преимущества подписки'; document.getElementById('nc-sub-slogan').textContent='NC VPN';
    root.textContent='Загрузка…'; dialog.showModal();
    try {const r=await fetch('/api/subscription-content',{cache:'no-store'}); const d=await r.json(); if(!r.ok||!d.ok) throw Error(); document.getElementById('nc-sub-title').textContent=d.content.title; document.getElementById('nc-sub-slogan').textContent=d.content.slogan; renderSubscriptionContent(d.content,root);} catch(e){root.textContent='Не удалось загрузить. Закройте и попробуйте снова.';}
}
