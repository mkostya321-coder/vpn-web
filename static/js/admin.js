function handleAdminAuthClick() {
    if (appState.isAdmin) {
        fetch('/api/admin/logout', {method:'POST'}).catch(console.error);
        ncAdminSession = '';
        appState.isAdmin = false;
        document.getElementById('admin-menu').style.display = 'none';
        document.getElementById('admin-auth-btn').innerHTML = '⚙️ Войти в АдмПрофиль';
        document.getElementById('tab-admin-list').style.display = 'none';
        switchTab('home');
    } else {
        if (appState.isOwner) {
            appState.isAdmin = true;
            applyAdminPermissions();
            document.getElementById('admin-menu').style.display = 'block';
            document.getElementById('admin-auth-btn').innerHTML = '🚪 Выйти из АдмПрофиль';
            document.getElementById('tab-admin-list').style.display = 'flex';
            tg.showAlert('Вы вошли как владелец');
            switchTab('home');
        } else {
            switchTab('admin-login');
        }
    }
}

async function checkAdminLogin() {
    const login = document.getElementById('admin-login').value.trim();
    const pass = document.getElementById('admin-pass').value.trim();
    const tgUsername = appState.user.tg_username.replace('@', '').toLowerCase();
    
    if (!login || !pass) return tg.showAlert('Введите логин и пароль');
    
    try {
        const res = await fetch('/api/admin/login', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ tg_username: tgUsername, login: login, password: pass })
        });
        const data = await res.json();
        if (data.ok) {
            ncAdminSession = data.session;
            appState.permissions = data.permissions || [];
            applyAdminPermissions();
            appState.isAdmin = true;
            applyAdminPermissions();
            document.getElementById('admin-menu').style.display = 'block';
            document.getElementById('admin-auth-btn').innerHTML = '🚪 Выйти из АдмПрофиль';
            tg.showAlert(`Добро пожаловать, ${data.name}!`);
            switchTab('home');
        } else {
            tg.showAlert(data.error || 'Неверные данные');
        }
    } catch(e) { tg.showAlert('Ошибка сети'); }
}

async function fetchAdminUsers() {
    const list = document.getElementById('admin-users-list');
    document.getElementById('nc-message-all').style.display=appState.isOwner?'block':'none';
    list.innerHTML = 'Загрузка...';
    try {
        const res = await fetch('/api/users/all');
        const data = await res.json();
        if (data.ok) { appState.allUsers = data.users; renderAdminUsers(); }
    } catch(e) { list.innerHTML = 'Ошибка'; }
}

function renderAdminUsers() {
    const search = (document.getElementById('admin-search-user')?.value || '').toLowerCase();
    const list = document.getElementById('admin-users-list');
    const filtered = appState.allUsers.filter(u => u.username && u.username.toLowerCase().includes(search));
    list.innerHTML = filtered.length === 0 ? '<div style="text-align:center;">Никого не найдено</div>' : filtered.map(u => {
        const isSel = appState.selectedUserId === u.id;
        return `
        <div class="user-row ${u.is_blocked ? 'blocked' : ''} ${isSel ? 'selected' : ''}" onclick="selectAdminUser(${u.id})">
            <div>
                <div style="font-size:14px; font-weight:bold;">${ncAdminEscape(u.username)} ${u.is_blocked ? '(БАН)' : ''}</div>
                <div style="font-size:11px; color:var(--text-muted);">${ncAdminEscape(u.nickname)} (ID: ${u.id})</div>
            </div>
            <div>
                <span style="color:${u.is_blocked ? 'var(--danger)' : 'var(--success)'}; font-weight:bold;">${u.balance.toFixed(2)} ₽</span>
                ${isSel ? `<button class="btn" style="width:auto; padding:5px 10px; margin-left:10px;" onclick="event.stopPropagation(); openUserModal(${u.id})">Открыть</button>` : ''}
            </div>
        </div>`;
    }).join('');
}

function selectAdminUser(id) {
    appState.selectedUserId = (appState.selectedUserId === id) ? null : id;
    renderAdminUsers();
}

async function openUserModal(id) {
    const user = appState.allUsers.find(u => u.id === id);
    if (!user) return;
    document.getElementById('manage-username').textContent = `${user.username} (${user.nickname})`;
    document.getElementById('add-balance-input').value = '';
    document.getElementById('set-balance-input').value = '';
    document.getElementById('admin-promo-for-user').value = '';
    const select = document.getElementById('admin-tariff-select');
    select.innerHTML = appState.tariffs.map(t => `<option value="${t.id}">${ncAdminEscape(t.desc)} (${t.price}₽)</option>`).join('');
    window.currentManageUser = user;
    document.getElementById('nc-user-owner-actions').style.display=appState.isOwner?'block':'none';
    document.getElementById('nc-pay-details').open=false;
    document.getElementById('nc-pay-amount').value='';
    document.getElementById('nc-pay-reference').value='';
    document.getElementById('nc-pay-confirmed').checked=false;
    document.getElementById('nc-pay-status').textContent='';
    
    const res = await fetch(`/api/admin/user_promos/${id}`);
    const data = await res.json();
    const promosDiv = document.getElementById('user-promos-in-modal');
    if (data.ok && data.user_promos.length > 0) {
        promosDiv.innerHTML = data.user_promos.map(up => `
            <div style="display:flex; justify-content:space-between; padding:5px 0; border-bottom:1px solid var(--border);">
                <span>${ncAdminEscape(up.promo_code)}</span>
                <button class="btn btn-danger" style="width:auto; padding:3px 8px; font-size:11px;" onclick="adminRemovePromo(${up.id})">✕</button>
            </div>`).join('');
    } else promosDiv.innerHTML = '<div style="color:var(--text-muted); font-size:12px;">Нет</div>';
    
    document.getElementById('user-manage-modal').classList.add('open');
}

function closeUserModal() {
    document.getElementById('user-manage-modal').classList.remove('open');
}

async function adminAddBal() {
    if (!window.currentManageUser) return;
    const amount = parseFloat(document.getElementById('add-balance-input').value);
    if (isNaN(amount) || amount <= 0) return tg.showAlert('Введите сумму');
    await fetch('/api/admin/add_balance', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({tg_id: window.currentManageUser.id, amount})
    });
    tg.showAlert('Баланс пополнен!');
    fetchAdminUsers();
    closeUserModal();
}

async function adminSetBal() {
    if (!window.currentManageUser) return;
    const newBalance = parseFloat(document.getElementById('set-balance-input').value);
    if (isNaN(newBalance) || newBalance < 0) return tg.showAlert('Введите корректный баланс');
    await fetch('/api/admin/set_balance', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({tg_id: window.currentManageUser.id, new_balance: newBalance, is_blocked: window.currentManageUser.is_blocked})
    });
    tg.showAlert('Баланс изменён!');
    fetchAdminUsers();
    closeUserModal();
}

async function adminResetUserCd() {
    if (!window.currentManageUser) return;
    await fetch('/api/admin/reset_cooldown', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({tg_id: window.currentManageUser.id})
    });
    tg.showAlert('Кулдаун сброшен!');
    fetchAdminUsers();
    closeUserModal();
}

async function adminCancelUserTariff() {
    if (!window.currentManageUser) return;
    tg.showConfirm('Снять тариф с пользователя БЕЗ возврата денег?', async (ok) => {
        if (!ok) return;
        await fetch('/api/admin/cancel_tariff', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ tg_id: window.currentManageUser.id })
        });
        tg.showAlert('Тариф снят');
        fetchAdminUsers();
        closeUserModal();
    });
}

async function adminGiveTariff() {
    if (!window.currentManageUser) return;
    const tariffId = parseInt(document.getElementById('admin-tariff-select').value);
    await fetch('/api/admin/grant_tariff', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({tg_id: window.currentManageUser.id, tariff_id: tariffId})
    });
    tg.showAlert('Тариф выдан!');
    closeUserModal();
}

async function adminActivatePromoOnUser() {
    if (!window.currentManageUser) return;
    const code = document.getElementById('admin-promo-for-user').value.trim().toUpperCase();
    if (!code) return tg.showAlert('Введите код');
    const res = await fetch('/api/promo/activate', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({user_id: window.currentManageUser.id, code})
    });
    const data = await res.json();
    if (data.ok) {
        tg.showAlert('Активировано!');
        fetchAdminUsers();
        closeUserModal();
    } else tg.showAlert(data.error);
}

async function adminRemovePromo(id) {
    await fetch(`/api/admin/user_promos/${id}`, {method: 'DELETE'});
    tg.showAlert('Промокод снят');
    openUserModal(window.currentManageUser.id);
}

// Тарифы
function renderAdminTariffs() {
    const list = document.getElementById('admin-tariffs-list');
    list.innerHTML = appState.tariffs.map(t => `
        <div class="user-row" style="justify-content:flex-start;">
            <div style="flex:1;">
                <div style="font-weight:bold; color:var(--success);">${t.price} ₽ (${t.days}дн., ${t.devices}устр.)</div>
                <div style="font-size:12px; color:var(--text-muted);">${ncAdminEscape(t.desc)} | Лимит: ${t.limit_count} | Продано: ${t.sold_count}</div>
            </div>
            <button class="btn btn-danger" style="width:auto; padding:5px 10px; font-size:12px;" onclick="deleteTariff(${t.id})">Удалить</button>
        </div>
    `).join('');
}

async function addNewTariff() {
    const price = document.getElementById('new-tariff-price').value;
    const desc = document.getElementById('new-tariff-desc').value;
    const days = document.getElementById('new-tariff-days').value;
    const devices = document.getElementById('new-tariff-devices').value;
    const limit = document.getElementById('new-tariff-limit').value || 0;
    if (!price || !desc || !days || !devices) return tg.showAlert('Заполните поля!');
    await fetch('/api/tariffs', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({price: parseInt(price), desc, days: parseInt(days), devices: parseInt(devices), limit_count: parseInt(limit)})
    });
    const res = await fetch('/api/tariffs');
    const data = await res.json();
    appState.tariffs = data.tariffs;
    renderAdminTariffs();
    tg.showAlert('Добавлено!');
}

async function deleteTariff(id) {
    await fetch(`/api/tariffs/${id}`, {method: 'DELETE'});
    const res = await fetch('/api/tariffs');
    const data = await res.json();
    appState.tariffs = data.tariffs;
    renderAdminTariffs();
}

// Колесо
function toggleWheelValueInput() {
    const type = document.getElementById('new-wheel-type').value;
    const val = document.getElementById('new-wheel-value');
    if (type === 'other') { val.value = '0'; val.disabled = true; val.style.opacity = '0.5'; }
    else { val.disabled = false; val.style.opacity = '1'; }
}

let ncSectorBusy=false,ncSectorDrag=null;
function ncSectorStatus(message){document.getElementById('nc-sector-status').textContent=message;}
function ncSectorIds(){return [...document.getElementById('admin-wheel-list').querySelectorAll('.wheel-item-row')].map(e=>Number(e.dataset.id));}
function ncSectorColor(color){if(/^#[a-f0-9]{6}$/i.test(color||''))return color;if(/^#[a-f0-9]{3}$/i.test(color||''))return '#'+[...color.slice(1)].map(c=>c+c).join('');return '#42688d';}
async function ncAdminJson(url,options){
 const r=await fetch(url,options);let d;try{d=await r.json();}catch(e){throw Error('Ошибка ответа сервера');}
 if(!r.ok||!d.ok)throw Error(typeof d.error==='string'?d.error:typeof d.detail==='string'?d.detail:'Ошибка сервера');
 return d;
}
function ncJsonPost(body){return {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};}
async function ncReloadSectors(){
 const d=await ncAdminJson('/api/wheel_items');appState.wheelItems=d.items;renderAdminWheelList();drawWheel();
}
function renderAdminWheelList(){
 if(ncSectorDrag)return;
 const list=document.getElementById('admin-wheel-list');list.replaceChildren();
 const count=document.getElementById('nc-sector-count');count.textContent='('+appState.wheelItems.length+')';
 for(const item of appState.wheelItems){
   const row=document.createElement('div');row.className='wheel-item-row';row.dataset.id=String(item.id);row.style.setProperty('--sector',ncSectorColor(item.color));
   const remove=document.createElement('button');remove.type='button';remove.className='nc-sector-delete';remove.textContent='✕';remove.setAttribute('aria-label','Удалить '+item.label);remove.onclick=()=>deleteWheelItem(item.id);
   const handle=document.createElement('button');handle.type='button';handle.className='nc-sector-handle';handle.setAttribute('aria-label','Переместить '+item.label+' (стрелки вверх/вниз на клавиатуре)');handle.append(document.createElement('i'));
   const desc=document.createElement('div');desc.className='nc-sector-desc';const name=document.createElement('strong');name.textContent=item.label;
   const val=document.createElement('small');val.textContent=item.prize_type==='other'?'Приз / заявка':item.value+' ₽';desc.append(name,val);
   const swatch=document.createElement('span');swatch.className='nc-sector-swatch';row.append(remove,handle,desc,swatch);list.append(row);
   handle.onpointerdown=e=>ncSectorDragStart(e,list,row);
   handle.onkeydown=e=>{
     if(ncSectorBusy||ncSectorDrag||!['ArrowUp','ArrowDown'].includes(e.key))return;
     e.preventDefault();const before=ncSectorIds();
     if(e.key==='ArrowUp'&&row.previousElementSibling)list.insertBefore(row,row.previousElementSibling);
     else if(e.key==='ArrowDown'&&row.nextElementSibling)list.insertBefore(row.nextElementSibling,row);
     else return;
     ncSaveSectorOrder(before);
   };
 }
 list.onpointermove=ncSectorDragMove;list.onpointerup=e=>ncSectorDragEnd(e,false);list.onpointercancel=e=>ncSectorDragEnd(e,true);
 list.onlostpointercapture=e=>{if(ncSectorDrag&&e.pointerId===ncSectorDrag.id)ncSectorDragEnd(e,true);};
 list.oncontextmenu=e=>{if(ncSectorDrag||e.target.closest('.nc-sector-handle'))e.preventDefault();};
}
function ncSectorScrollParent(el){
 for(let p=el.parentElement;p&&p!==document.body;p=p.parentElement){const style=getComputedStyle(p);if(/auto|scroll/.test(style.overflowY)&&p.scrollHeight>p.clientHeight+1)return p;}
 return document.scrollingElement||document.documentElement;
}
function ncSectorDragStart(e,list,row){
 if(ncSectorBusy||ncSectorDrag||e.button!==0)return;
 e.preventDefault();
 const rect=row.getBoundingClientRect(),ghost=row.cloneNode(true);
 ghost.classList.add('nc-sector-floating');ghost.removeAttribute('data-id');ghost.setAttribute('aria-hidden','true');
 ghost.querySelectorAll('button').forEach(b=>b.tabIndex=-1);
 ghost.style.width=rect.width+'px';ghost.style.height=rect.height+'px';ghost.style.left=rect.left+'px';ghost.style.top=rect.top+'px';
 const d={id:e.pointerId,list,row,ghost,before:ncSectorIds(),x:e.clientX,y:e.clientY,dx:e.clientX-rect.left,dy:e.clientY-rect.top,scroller:ncSectorScrollParent(list),raf:0};
 try{list.setPointerCapture(e.pointerId);}catch(err){return;}
 ncSectorDrag=d;row.classList.add('nc-sector-placeholder');document.body.append(ghost);
 ncSectorStatus('Перемещение…');
 d.raf=requestAnimationFrame(ncSectorDragFrame);
}
function ncSectorDragLayout(d){
 d.ghost.style.left=(d.x-d.dx)+'px';d.ghost.style.top=(d.y-d.dy)+'px';
 // Move only after crossing a neighbouring row centre. The ghost never snaps to the list.
 let next=d.row.nextElementSibling;
 while(next){const r=next.getBoundingClientRect();if(d.y<=r.top+r.height/2)break;d.list.insertBefore(next,d.row);next=d.row.nextElementSibling;}
 let prev=d.row.previousElementSibling;
 while(prev){const r=prev.getBoundingClientRect();if(d.y>=r.top+r.height/2)break;d.list.insertBefore(d.row,prev);prev=d.row.previousElementSibling;}
}
function ncSectorDragMove(e){
 const d=ncSectorDrag;if(!d||e.pointerId!==d.id)return;
 e.preventDefault();d.x=e.clientX;d.y=e.clientY;ncSectorDragLayout(d);
}
function ncSectorDragFrame(){
 const d=ncSectorDrag;if(!d)return;
 const doc=d.scroller===document.scrollingElement||d.scroller===document.documentElement;
 const rect=doc?{top:0,bottom:window.innerHeight}:d.scroller.getBoundingClientRect();
 const top=Math.max(0,rect.top),bottom=Math.min(window.innerHeight,rect.bottom);
 const edge=Math.min(65,Math.max(20,(bottom-top)/4));
 let delta=0;if(d.y<top+edge)delta=-Math.min(16,(top+edge-d.y)/3);else if(d.y>bottom-edge)delta=Math.min(16,(d.y-(bottom-edge))/3);
 if(delta){if(doc)window.scrollBy(0,delta);else d.scroller.scrollTop+=delta;ncSectorDragLayout(d);}
 d.raf=requestAnimationFrame(ncSectorDragFrame);
}
function ncSectorRestoreOrder(ids){
 const list=document.getElementById('admin-wheel-list'),map=new Map([...list.children].map(r=>[Number(r.dataset.id),r]));
 for(const id of ids){const row=map.get(id);if(row)list.append(row);}
}
function ncSectorDragEnd(e,cancel){
 const d=ncSectorDrag;if(!d||e.pointerId!==d.id)return;
 ncSectorDrag=null;cancelAnimationFrame(d.raf);d.ghost.remove();d.row.classList.remove('nc-sector-placeholder');
 if(d.list.hasPointerCapture(d.id))d.list.releasePointerCapture(d.id);
 if(cancel){ncSectorRestoreOrder(d.before);ncSectorStatus('Перемещение отменено');return;}
 ncSaveSectorOrder(d.before);
}
async function ncSaveSectorOrder(before){
 const ids=ncSectorIds();
 if(ids.join(',')===before.join(',')){ncSectorStatus('Порядок не изменён');return;}
 if(ncSectorBusy){ncSectorRestoreOrder(before);return;}
 ncSectorBusy=true;ncSectorStatus('Сохраняем порядок…');
 try{
   await ncAdminJson('/api/wheel_items/order',ncJsonPost({items:ids}));
   const map=new Map(appState.wheelItems.map(i=>[i.id,i]));appState.wheelItems=ids.map(id=>map.get(id));drawWheel();ncSectorStatus('Порядок сохранён ✓');
 }catch(e){ncSectorRestoreOrder(before);ncSectorStatus('Не удалось сохранить порядок');try{await ncReloadSectors();}catch(_){ }tg.showAlert(e.message);}
 finally{ncSectorBusy=false;}
}
async function addWheelItem(){
 if(ncSectorBusy||ncSectorDrag)return;
 const label=document.getElementById('new-wheel-label').value.trim(),type=document.getElementById('new-wheel-type').value,field=document.getElementById('new-wheel-value'),value=type==='other'?0:Number(field.value),color=document.getElementById('new-wheel-color').value;
 if(!label||label.length>80||!Number.isInteger(value)||value<0||value>1000000||type==='topup'&&field.value==='')return tg.showAlert('Введите название и корректную целую сумму');
 const btn=document.getElementById('nc-sector-add-button');ncSectorBusy=true;btn.disabled=true;
 try{await ncAdminJson('/api/wheel_items',ncJsonPost({label,color,value,prize_type:type}));await ncReloadSectors();document.getElementById('new-wheel-label').value='';field.value=type==='other'?'0':'';ncSectorStatus('Сектор добавлен ✓');}
 catch(e){tg.showAlert(e.message);}finally{btn.disabled=false;ncSectorBusy=false;}
}
async function deleteWheelItem(id){
 if(ncSectorBusy||ncSectorDrag)return;
 if(!await ncConfirm('Удалить этот сектор?'))return;
 if(ncSectorBusy||ncSectorDrag)return;
 ncSectorBusy=true;
 try{await ncAdminJson('/api/wheel_items/'+id,{method:'DELETE'});await ncReloadSectors();ncSectorStatus('Сектор удалён');}
 catch(e){tg.showAlert(e.message);}finally{ncSectorBusy=false;}
}

function toggleWheelVisibility() {
    appState.wheelEnabled = !appState.wheelEnabled;
    const btn = document.getElementById('wheel-toggle-btn');
    btn.textContent = appState.wheelEnabled ? 'Отключить колесо' : 'Включить колесо';
    btn.className = appState.wheelEnabled ? 'btn btn-danger' : 'btn btn-success';
    updateWheelState();
}

async function resetAllCooldownsAdmin() {
    tg.showConfirm('Сбросить кулдаун ВСЕМ пользователям?', async (ok) => {
        if (!ok) return;
        await fetch('/api/admin/reset_all_cooldowns', {method: 'POST'});
        appState.user.lastSpin = 0;
        localStorage.setItem('nc_vpn_lastSpin', 0);
        updateCooldownUI();
        tg.showAlert('Кулдаун сброшен всем!');
    });
}

// Промокоды
async function fetchAdminPromos() {
    const res = await fetch('/api/admin/promos');
    const data = await res.json();
    if (data.ok) {
        const list = document.getElementById('admin-promos-list');
        if (data.promos.length === 0) { list.innerHTML = '<div style="color:var(--text-muted);">Пусто</div>'; return; }
        list.innerHTML = data.promos.map(p => `
            <div class="user-row">
                <div>
                    <b>${ncAdminEscape(p.code)}</b> 
                    ${p.discount_percent > 0 ? `| Скидка ${p.discount_percent}% (${p.valid_days}дн.)` : ''}
                    ${p.balance_bonus > 0 ? `| Бонус ${p.balance_bonus}₽` : ''}
                    | ${p.used_count}/${p.usage_limit || '∞'}
                </div>
                <button class="btn btn-danger" style="width:auto; padding:5px 10px; font-size:12px;" onclick="deletePromoCode(${p.id})">Удалить</button>
            </div>
        `).join('');
    }
}

async function createPromoCode() {
    const code = document.getElementById('new-promo-code').value.trim().toUpperCase();
    const discount = parseInt(document.getElementById('new-promo-discount').value) || 0;
    const bonus = parseFloat(document.getElementById('new-promo-bonus').value) || 0;
    const limit = parseInt(document.getElementById('new-promo-limit').value) || 0;
    const days = parseInt(document.getElementById('new-promo-days').value) || 0;
    if (!code) return tg.showAlert('Введите код');
    const res = await fetch('/api/admin/promos', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({code, discount_percent: discount, balance_bonus: bonus, usage_limit: limit, valid_days: days})
    });
    const data = await res.json();
    if (data.ok) {
        tg.showAlert('Промокод создан!');
        fetchAdminPromos();
        document.getElementById('new-promo-code').value = '';
    } else tg.showAlert(data.error);
}

async function deletePromoCode(id) {
    await fetch(`/api/admin/promos/${id}`, {method: 'DELETE'});
    fetchAdminPromos();
}

// Админы
async function fetchAdminList() {
 const root=document.getElementById('admin-list-content'); root.textContent='Загрузка...';
 const r=await fetch(`/api/admin/list?requester_id=${appState.user.tg_id}`); const d=await r.json(); root.textContent='';
 if(!d.ok){root.textContent=d.error;return;}
 for(const a of d.admins){
 const card=document.createElement('div');card.className='card';root.append(card);
 const title=document.createElement('h3');title.textContent=a.name+' · '+a.login;card.append(title);
 const id=document.createElement('input');id.placeholder='Telegram ID (число)';id.value=a.tg_id||'';card.append(id);
 const checks={};for(const [key,label] of Object.entries(ncPermissions)){const l=document.createElement('label');l.style.display='block';const c=document.createElement('input');c.type='checkbox';c.style.width='auto';c.checked=a.permissions.includes(key);checks[key]=c;l.append(c,document.createTextNode(' '+label));card.append(l);}
 const save=document.createElement('button');save.className='btn';save.textContent='Сохранить права / отозвать сессии';card.append(save);save.onclick=async()=>{const n=Number(id.value);if(!Number.isSafeInteger(n)||n<=0)return tg.showAlert('Введите Telegram ID');const r=await fetch('/api/admin/acl',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({admin_id:a.id,tg_id:n,permissions:Object.keys(checks).filter(k=>checks[k].checked)})});const d=await r.json();tg.showAlert(d.ok?'Сохранено':d.error||'Ошибка');};
 const del=document.createElement('button');del.className='btn btn-danger';del.textContent='Удалить';del.onclick=()=>deleteAdminById(a.id);card.append(del);
 }
}

async function createNewAdmin() {
    const name = document.getElementById('new-admin-name').value.trim();
    const tgUser = document.getElementById('new-admin-tg').value.trim();
    const login = document.getElementById('new-admin-login').value.trim();
    const password = document.getElementById('new-admin-password').value.trim();
    
    if (!name || !tgUser || !login || !password) return tg.showAlert('Заполните все поля!');
    
    try {
        const res = await fetch('/api/admin/create', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                requester_id: appState.user.tg_id,
                name, tg_username: tgUser, login, password
            })
        });
        const data = await res.json();
        if (data.ok) {
            tg.showAlert('✅ Админ создан!');
            document.getElementById('new-admin-name').value = '';
            document.getElementById('new-admin-tg').value = '';
            document.getElementById('new-admin-login').value = '';
            document.getElementById('new-admin-password').value = '';
            fetchAdminList();
        } else tg.showAlert('❌ ' + data.error);
    } catch(e) { tg.showAlert('Ошибка сети'); }
}

async function deleteAdminById(id) {
    tg.showConfirm('Удалить админа?', async (ok) => {
        if (!ok) return;
        const res = await fetch(`/api/admin/${id}?requester_id=${appState.user.tg_id}`, {method: 'DELETE'});
        const data = await res.json();
        if (data.ok) { tg.showAlert('Удалён!'); fetchAdminList(); }
        else tg.showAlert(data.error);
    });
}

let ncSubscriptionDraft=null;
async function loadSubscriptionEditor(){
 const root=document.getElementById('nc-sub-editor'); root.textContent='Загрузка…'; ncSubscriptionDraft=null;
 try {const r=await fetch('/api/subscription-content?editor=1',{cache:'no-store'}), d=await r.json(); if(!r.ok||!d.ok)throw Error(); ncSubscriptionDraft=d.content; renderSubscriptionEditor();}catch(e){root.textContent='Ошибка загрузки';}
}
function renderSubscriptionEditor(){
 const c=ncSubscriptionDraft, root=document.getElementById('nc-sub-editor'); if(!c)return; root.replaceChildren();
 const preview=ncContentNode('div');
 function refresh(){preview.replaceChildren(ncContentNode('small',c.slogan),ncContentNode('h3',c.title)); const body=ncContentNode('div'); renderSubscriptionContent(c,body); preview.append(body);}
 function field(parent,obj,key,label,max,multi=false){const wrap=ncContentNode('label',label,'nc-editor-label'), el=ncContentNode(multi?'textarea':'input'); el.value=obj[key]; el.maxLength=max; el.oninput=()=>{obj[key]=el.value;refresh();}; wrap.append(el);parent.append(wrap);}
 function button(parent,label,fn){const b=ncContentNode('button',label,'btn');b.type='button';b.onclick=fn;parent.append(b);return b;}
 function order(parent,arr,i){const row=ncContentNode('div',null,'nc-editor-actions');button(row,'↑',()=>{if(i>0){[arr[i-1],arr[i]]=[arr[i],arr[i-1]];renderSubscriptionEditor();}}).disabled=i===0;button(row,'↓',()=>{if(i<arr.length-1){[arr[i+1],arr[i]]=[arr[i],arr[i+1]];renderSubscriptionEditor();}}).disabled=i===arr.length-1;button(row,'Удалить',()=>{arr.splice(i,1);renderSubscriptionEditor();});parent.append(row);}
 field(root,c,'title','Заголовок',120);field(root,c,'slogan','Слоган',200);field(root,c,'terms','Условия',4000,true);
 root.append(ncContentNode('h3','Серверы'));
 const codes='AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ');
 const names=typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(['ru'],{type:'region'}):null;
 c.servers.forEach((s,i)=>{const box=ncContentNode('div',null,'card');const select=ncContentNode('select');for(const code of codes){const flag=String.fromCodePoint(...[...code].map(x=>127397+x.charCodeAt(0)));const o=ncContentNode('option',flag+' '+(names?names.of(code):code));o.value=flag;select.append(o);}select.value=s.flag;select.onchange=()=>{s.flag=select.value;refresh();};box.append(ncContentNode('label','Флаг страны'),select);field(box,s,'country','Страна',100);field(box,s,'name','Название сервера',150);field(box,s,'description','Описание',1000,true);const status=ncContentNode('select');for(const [k,v] of Object.entries(ncServerStatuses)){const o=ncContentNode('option',v);o.value=k;status.append(o);}status.value=s.status;status.onchange=()=>{s.status=status.value;refresh();};box.append(status);const vis=ncContentNode('label',' Показывать пользователям','nc-editor-check');const cb=ncContentNode('input');cb.type='checkbox';cb.checked=s.visible;cb.onchange=()=>{s.visible=cb.checked;refresh();};vis.prepend(cb);box.append(vis);order(box,c.servers,i);root.append(box);});
 button(root,'+ Добавить сервер',()=>{if(c.servers.length<50){c.servers.push({flag:'🇩🇪',country:'Германия',name:'Новый сервер',description:'',status:'soon',visible:false});renderSubscriptionEditor();}});
 root.append(ncContentNode('h3','Преимущества'));c.benefits.forEach((b,i)=>{const box=ncContentNode('div',null,'card');field(box,b,'icon','Иконка / эмодзи',24);field(box,b,'text','Надпись',300,true);order(box,c.benefits,i);root.append(box);});button(root,'+ Добавить преимущество',()=>{if(c.benefits.length<50){c.benefits.push({icon:'✨',text:'Новое преимущество'});renderSubscriptionEditor();}});
 root.append(ncContentNode('h3','Предпросмотр'),preview);refresh();const save=button(root,'Сохранить изменения',async()=>{save.disabled=true;try{const r=await fetch('/api/admin/subscription-content',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(c)}),d=await r.json();if(!r.ok||!d.ok)throw Error(typeof d.error==='string'?d.error:typeof d.detail==='string'?d.detail:'Ошибка сохранения');tg.showAlert('Изменения сохранены');}catch(e){tg.showAlert(e.message);}finally{save.disabled=false;}});save.classList.add('btn-success');
}

const ncPermissions={users:'Просмотр пользователей',add:'Пополнение баланса',set:'Изменение баланса',block:'Блокировка',grant:'Выдача и снятие тарифов',tariffs:'Тарифы',promos:'Промокоды',wheel:'Колесо',cooldown:'Сброс кулдауна',subscription:'Подписка и серверы',analytics:'Финансовая статистика',monitoring:'Мониторинг'};
const ncTabPermissions={'admin-users':'users','admin-tariffs':'tariffs','admin-wheel':'wheel','admin-promos':'promos','admin-subscription':'subscription','admin-analytics':'analytics','admin-monitoring':'monitoring'};
function applyAdminPermissions(){document.getElementById('tab-admin-backup').style.display=appState.isOwner?'flex':'none';for(const [tab,p] of Object.entries(ncTabPermissions)){const el=document.getElementById('tab-'+tab);if(el)el.style.display=appState.isOwner||(appState.permissions||[]).includes(p)?'flex':'none';}const el=document.getElementById('tab-admin-audit');if(el)el.style.display=appState.isOwner?'flex':'none';}
async function loadAdminAudit(){const root=document.getElementById('nc-audit');root.textContent='Загрузка...';const r=await fetch('/api/admin/audit');const d=await r.json();root.textContent='';for(const a of d.items||[]){const el=document.createElement('div');el.className='card';el.textContent=a.created+' UTC · '+a.actor+' · '+a.action+' · '+a.details;root.append(el);}}
async function ncBlock(){const u=window.currentManageUser;if(!u)return;const r=await fetch('/api/admin/block',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({tg_id:u.id,is_blocked:!u.is_blocked})});const d=await r.json();tg.showAlert(d.ok?'Статус изменён':d.error||'Ошибка');if(d.ok){closeUserModal();fetchAdminUsers();}}

function ncAdminEscape(v){const e=document.createElement("span");e.textContent=String(v??"");return e.innerHTML;}

async function loadNcBackups(){
 const status=document.getElementById('nc-backup-status'), list=document.getElementById('nc-backup-list');
 status.textContent='Загрузка...'; list.replaceChildren();
 try{const r=await fetch('/api/admin/backup'),d=await r.json();if(!r.ok||!d.ok)throw Error('Нет доступа');
 status.textContent=(d.configured?'Шифрование настроено':'Добавьте NC_BACKUP_KEY')+'\nРасписание: 00:00, 06:00, 12:00, 18:00 МСК\nХранение: 30 дней\nСледующая копия: '+(d.next_run?new Date(d.next_run).toLocaleString():'—')+'\n'+(d.error?'Последняя ошибка: '+d.error:'Копий: '+d.files.length);
 document.getElementById('nc-backup-create').disabled=!d.configured;
 const toggle=document.getElementById('nc-backup-auto');toggle.checked=Boolean(d.delivery.enabled);toggle.disabled=!d.delivery.group_configured;
 document.getElementById('nc-backup-delivery-status').textContent=(d.delivery.group_configured?'Группа настроена':'Укажите NC_BACKUP_CHAT_ID в Amvera')+'\nПоследняя автоотправка: '+(d.delivery.last_sent?new Date(d.delivery.last_sent).toLocaleString():'—')+(d.delivery.error?'\n'+d.delivery.error:'');
 for(const f of d.files){const card=document.createElement('div');card.className='card';const label=document.createElement('p');label.textContent=new Date(f.created).toLocaleString()+' · '+Math.ceil(f.size/1024)+' КБ';const b=document.createElement('button');b.className='btn';b.textContent='Сохранить на компьютер';b.onclick=async()=>{if(typeof window.showSaveFilePicker!=='function'){tg.showAlert('Сохраните документ из группы NC Backup. Нажмите «Отправить в группу».');return;}try{const handle=await window.showSaveFilePicker({suggestedName:f.name});const res=await fetch('/api/admin/backup/download?name='+encodeURIComponent(f.name));if(!res.ok)throw Error('Не удалось получить копию');const writer=await handle.createWritable();await writer.write(await res.blob());await writer.close();tg.showAlert('Копия сохранена');}catch(e){if(e.name!=='AbortError')tg.showAlert('Не удалось сохранить файл. Используйте отправку в группу.');}};const send=document.createElement('button');send.className='btn btn-success';send.style.marginTop='8px';send.disabled=!d.delivery.group_configured;send.textContent='📨 Отправить в группу';send.onclick=async()=>{send.disabled=true;try{const res=await fetch('/api/admin/backup/send?name='+encodeURIComponent(f.name),{method:'POST'});const d=await res.json();if(!res.ok||!d.ok)throw Error(typeof d.detail==='string'?d.detail:typeof d.error==='string'?d.error:'Не удалось отправить файл');tg.showAlert('Копия отправлена в группу NC Backup');}catch(e){tg.showAlert(e.message||'Ошибка отправки');}finally{send.disabled=false;}};card.append(label,send,b);b.style.marginTop='8px';list.append(card);}
 }catch(e){status.textContent='Ошибка загрузки';}
}
async function ncCreateBackup(){const b=document.getElementById('nc-backup-create');b.disabled=true;try{const r=await fetch('/api/admin/backup',{method:'POST'});const d=await r.json();if(!r.ok||!d.ok)throw Error();tg.showAlert('Копия создана');}catch(e){console.error(e);}finally{await loadNcBackups();}}

async function ncSaveBackupAuto(){
 const c=document.getElementById('nc-backup-auto');c.disabled=true;
 try{const r=await fetch('/api/admin/backup/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:c.checked})});const d=await r.json();if(!r.ok||!d.ok)throw Error();tg.showAlert('Настройка сохранена');}catch(e){tg.showAlert('Не удалось сохранить настройку');}finally{await loadNcBackups();}
}

let ncAnalyticsData = null;
const ncMoney = n => Number(n||0).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽';
async function loadNcAnalytics(){
 const root=document.getElementById('nc-analytics-results'); root.textContent='Загрузка…';
 try {
 const r=await fetch('/api/admin/analytics?period='+document.getElementById('nc-analytics-period').value+'&full='+document.getElementById('nc-analytics-full').checked); const d=await r.json(); if(!r.ok||!d.ok)throw Error(); ncAnalyticsData=d;
 const t=d.totals, expenses=d.expenses.reduce((n,x)=>n+x.amount/100,0), paid=(t.payment_confirmed||0)+(t.payment_manual||0);
 const metrics=[['Реальные пополнения',paid],['PAY (вручную)',t.payment_manual||0],['Расходы компании',expenses],['Денежный результат',paid-expenses],['Баланс клиентов',d.balance],['Баланс сотрудников',d.staff_balance],['Ежедневные списания',-(t.daily_charge||0)],['Покупки тарифов',-(t.tariff_buy||0)],['Выигрыши',t.wheel_win||0],['Промокоды',t.promo_bonus||0],['Ручные пополнения',t.admin_add||0],['Ручные изменения (нетто)',t.admin_set||0],['Тестовые пополнения',t.topup||0],['Возвраты на баланс',t.tariff_cancel||0]];
 root.innerHTML='<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">'+metrics.map(([k,v])=>`<div class="card" style="padding:12px;margin:0"><small>${k}</small><h3 style="overflow-wrap:anywhere;margin-top:8px">${ncMoney(v)}</h3></div>`).join('')+'</div><div class="card" style="margin-top:12px">Всего: '+d.total+' · Активные по балансу/тарифу: '+d.active+' · Неактивные: '+d.inactive+' · Заблокированы: '+d.blocked+'</div><div class="card"><h3>Динамика операций</h3><div id="nc-analytics-chart"></div></div><div class="card"><h3>Расходы</h3>'+d.expenses.map(x=>`<p>${ncAdminEscape(x.day)} · ${ncAdminEscape(x.label)} — ${ncMoney(x.amount/100)}</p>`).join('')+'</div>';
 const chart=document.getElementById('nc-analytics-chart'), points=d.series.slice(-90), max=Math.max(1,...points.flatMap(x=>[x.payments,x.charges]));
 chart.innerHTML=points.map(x=>`<div style="margin:8px 0"><small>${x.day} · ${ncMoney(x.payments)} / ${ncMoney(x.charges)}</small><div style="height:5px;background:#34c759;width:${100*x.payments/max}%"></div><div style="height:5px;background:#007aff;width:${100*x.charges/max}%"></div></div>`).join('')||'Нет операций';
 document.getElementById('nc-analytics-owner').style.display=appState.isOwner?'block':'none'; renderNcAnalyticsStaff(); renderNcResetDates(d);
 }catch(e){ncAnalyticsData=null;root.textContent='Не удалось загрузить статистику';}
}
function renderNcAnalyticsStaff(){const root=document.getElementById('nc-analytics-staff');root.replaceChildren();if(!ncAnalyticsData)return;const q=document.getElementById('nc-analytics-search').value.toLowerCase().replace(/^@/,'');for(const u of ncAnalyticsData.users.filter(u=>u.excluded||(u.username||'').toLowerCase().replace(/^@/,'').includes(q))){const l=document.createElement('label');l.style.cssText='display:flex;align-items:center;gap:8px;margin:10px 0';const c=document.createElement('input');c.type='checkbox';c.style.cssText='width:auto;margin:0';c.checked=u.excluded;c.onchange=async()=>{c.disabled=true;try{const r=await fetch('/api/admin/analytics/exclusion',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid:u.id,excluded:c.checked})});if(!r.ok)throw Error();await loadNcAnalytics();}catch(e){c.checked=!c.checked;c.disabled=false;}};l.append(c,document.createTextNode((u.username||'Без username')+' · '+u.id));root.append(l);}}
async function ncAddExpense(){try{const r=await fetch('/api/admin/analytics/expense',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({label:document.getElementById('nc-expense-label').value,amount:Number(document.getElementById('nc-expense-amount').value),day:document.getElementById('nc-expense-day').value})});if(r.ok){document.getElementById('nc-expense-amount').value='';await loadNcAnalytics();}}catch(e){}}
function ncExportAnalytics(){if(!ncAnalyticsData)return;const d=ncAnalyticsData;const blob=new Blob([JSON.stringify({period:document.getElementById('nc-analytics-period').value,...d,users:undefined},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download='nc-analytics.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}

function renderNcResetDates(d){
 const root=document.getElementById('nc-reset-dates'); root.replaceChildren();
 const resets=d.resets||{};
 for(const c of document.querySelectorAll('#nc-reset-options input')){
  const r=resets[c.value]; if(!r)continue;
  const line=document.createElement('div'); line.textContent=c.parentElement.textContent.trim()+': '+new Date(r.reset_at).toLocaleString('ru-RU'); root.append(line);
 }
 if(!root.childNodes.length)root.textContent='Сбросов пока не было';
}
async function ncResetAnalytics(){
 if(!appState.isOwner)return;
 const b=document.getElementById('nc-reset-submit');
 const kinds=Array.from(document.querySelectorAll('#nc-reset-options input:checked'),c=>c.value);
 if(!kinds.length)return tg.showAlert('Выберите показатели');
 b.disabled=true;
 tg.showConfirm('Обнулить выбранные показатели ('+kinds.length+')? Балансы и история сохранятся.',async ok=>{
  try{if(!ok)return;
   const r=await fetch('/api/admin/analytics/reset',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kinds})});
   const d=await r.json(); if(!r.ok||!d.ok)throw Error(d.error||d.detail||'Ошибка сброса');
   document.getElementById('nc-analytics-full').checked=false; await loadNcAnalytics(); tg.showAlert('Статистика сброшена');
  }catch(e){tg.showAlert(e.message||'Ошибка сети');}finally{b.disabled=false;}
 });
}

function ncMonitorChart(history, key, label, unit, fixedMax, color){
 const now=Math.floor(Date.now()/1000), start=now-86400;
 const points=history.filter(p=>Number.isFinite(p[key]));
 const max=fixedMax||Math.max(1,...points.map(p=>p[key]));
 const x=p=>Math.max(0,Math.min(300,(p.stamp-start)/86400*300));
 const y=p=>100-Math.max(0,Math.min(100,p[key]/max*100));
 let path='',prev=null;
 for(const p of points){path+=(prev&&p.stamp-prev.stamp<=300?' L':' M')+x(p).toFixed(2)+' '+y(p).toFixed(2);prev=p;}
 return `<div style="margin:18px 0"><b>${label}</b><small style="float:right">${max.toFixed(1)} ${unit}</small><svg viewBox="0 0 300 100" width="100%" height="100" preserveAspectRatio="none" style="background:#ffffff08;border-bottom:1px solid var(--border)"><path d="M0 50 H300" stroke="#ffffff22"/><path d="${path}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>${points.map(p=>`<circle cx="${x(p)}" cy="${y(p)}" r="1.5" fill="${color}"/>`).join('')}</svg><small style="color:var(--text-muted)">${points.length?'−24 ч. · Сейчас':'Ожидание данных'}</small></div>`;
}
let ncSelectedNode=1, ncNodes=[], ncMonitorBusy=false;
async function loadNcMonitoring(){
 if(ncMonitorBusy)return; ncMonitorBusy=true;
 const root=document.getElementById('nc-monitor-results');
 try{await ncLoadNodes(); const r=await fetch('/api/admin/monitoring?node='+ncSelectedNode);if(!r.ok)throw Error();const d=await r.json();
 const s=d.sample; const esc=ncAdminEscape; const gib=n=>(n/1073741824).toFixed(2)+' ГиБ';
 root.innerHTML='<div class="card"><h3>'+({waiting:'Ожидание агента',stale:'Нет свежих данных',warning:'Внимание',online:'Телеметрия поступает'}[d.state]||'Неизвестно')+'</h3>'+ (d.stamp?'<p>Обновлено: '+new Date(d.stamp*1000).toLocaleString()+'</p>':'')+'</div>';
 if(s){const metric=(name,pct,detail)=>`<div style="margin:14px 0">${name}: ${detail}<div style="background:var(--border);height:7px;border-radius:8px;margin-top:6px"><div style="background:var(--accent);height:7px;border-radius:8px;width:${Math.max(0,Math.min(100,pct))}%"></div></div></div>`;
 root.innerHTML+='<div class="card">'+metric('CPU · '+s.cores+' vCPU',s.cpu||0,s.cpu===null?'Нет данных':s.cpu.toFixed(1)+'%')+metric('RAM',100*s.ram_used/s.ram_total,gib(s.ram_used)+' / '+gib(s.ram_total))+metric('Диск',100*s.disk_used/s.disk_total,gib(s.disk_used)+' / '+gib(s.disk_total))+'<p>RX: '+gib(s.rx)+' · TX: '+gib(s.tx)+'</p><small>Счётчики интерфейсов с запуска, не только VPN.</small><p>Uptime: '+Math.floor(s.uptime/3600)+' ч.</p></div><div class="card"><h3>Контейнеры</h3>'+Object.entries(s.services).map(([k,v])=>'<p>'+esc(k)+': '+esc(v)+'</p>').join('')+'<small>Статус процесса не гарантирует доступность VPN.</small></div>';}
 const q=d.quota||{},p=d.probes||{},rem=d.remote;
 const tb=n=>Number.isFinite(n)?(n/1e12).toFixed(3)+' ТБ':'—';
 const probeLabel=x=>!x?'Не настроено':!x.fresh?'Нет свежих данных':x.ok?'Доступен':'Ошибка';
 const health='<div class="card"><h3>Диагностика сервера</h3><div class="nc-health-grid"><div class="nc-health-stat"><small>Пользователи онлайн</small><b>'+esc(String(rem?.online??'—'))+'</b></div><div class="nc-health-stat"><small>Remnawave</small><b style="font-size:15px">'+(rem?rem.disabled?'Отключена':rem.connected===true?'Подключена':rem.connected===false?'Нет связи':'Неизвестно':'Не сопоставлена / нет API')+'</b></div></div><p>Интернет VPS: '+probeLabel(p.egress)+'</p><p>Внешний тест VPN: '+probeLabel(p.vpn)+'</p><p>Load avg 1 мин: '+(p.egress?.fresh&&Number.isFinite(p.egress.load1)?p.egress.load1.toFixed(2):'—')+'</p><p class="nc-health-note">Проверки интернета требуют установки дополнительного агента. Онлайн — данные Remnawave, не счётчик TCP-соединений.</p>'+ (d.issues||[]).map(x=>'<div class="nc-health-issue">'+esc(x)+'</div>').join('')+'</div>';
 const traffic='<div class="card"><h3>Трафик за '+esc(q.month||'')+'</h3><div class="nc-health-grid"><div class="nc-health-stat"><small>Использовано (оценка)</small><b style="font-size:19px">'+tb(q.used_bytes)+'</b></div><div class="nc-health-stat"><small>Лимит</small><b style="font-size:19px">'+(q.limit_tb?q.limit_tb+' ТБ':'—')+'</b></div></div>'+(q.limit_tb&&Number.isFinite(q.used_bytes)?'<p>Осталось по оценке: '+tb(Math.max(0,q.limit_tb*1e12-q.used_bytes))+'</p>':'')+'<p class="nc-health-note">RX + TX по счётчикам VPS. Это не данные биллинга хостинга.'+(q.incomplete?' Возможны пропуски; сверяйте и задавайте начальное значение из ЛК провайдера.':' Сверяйте с личным кабинетом хостинга.')+'</p></div>';
 root.innerHTML+=health+traffic;
 const fmt=n=>Number.isFinite(n)?n.toFixed(2):'—';
 if(s)root.innerHTML+=`<div class="card"><h3>Скорость сети</h3><p style="margin-top:12px">↓ RX: ${fmt(d.state==='stale'?null:s.rx_mbps)} Мбит/с</p><p>↑ TX: ${fmt(d.state==='stale'?null:s.tx_mbps)} Мбит/с</p><small>Средняя скорость между отправками агента, весь VPS.</small></div>`;
 const history=d.history||[], stats=d.stats||{};
 root.innerHTML+='<div class="card"><h3>Нагрузка за 24 часа</h3><small>Средние значения за 5 минут. Пропуски не заполняются.</small>'+[['cpu','CPU','%',100,'#429aff'],['ram','RAM','%',100,'#34c759'],['rx','RX','Мбит/с',null,'#429aff'],['tx','TX','Мбит/с',null,'#ff9500']].map(([k,l,u,m,c])=>ncMonitorChart(history,k,l,u,m,c)+`<small>Среднее: ${fmt(stats[k+'_avg'])} · Пик: ${fmt(stats[k+'_max'])} ${u}</small>`).join('')+'</div>';
 root.innerHTML+='<div class="card"><h3>История событий</h3>'+ (d.events||[]).map(e=>'<p>'+new Date(e.stamp*1000).toLocaleString()+' — '+esc(e.state)+'</p>').join('')+'</div>';
 }catch(e){root.textContent='Не удалось загрузить мониторинг';}finally{ncMonitorBusy=false;}
}
setInterval(()=>{const v=document.getElementById('view-admin-monitoring');if(appState.isAdmin&&v&&v.style.display==='block')loadNcMonitoring();},30000);

async function ncLoadNodes(){
 const r=await fetch('/api/admin/monitoring/nodes'); if(!r.ok)throw Error(); const overview=await r.json(); ncNodes=overview.nodes;
 const root=document.getElementById('nc-node-list'); root.replaceChildren();
 const panel=overview.panel||{};
 const stats=document.createElement('div');stats.className='nc-health-grid';
 for(const [label,value] of [['Уникальных онлайн',panel.unique_online],['Онлайн по нодам',panel.total_online]]){
   const el=document.createElement('div');el.className='nc-health-stat';const cap=document.createElement('small');cap.textContent=label;const num=document.createElement('b');num.textContent=value??'—';el.append(cap,num);stats.append(el);
 }
 root.append(stats);
 const hint=document.createElement('p');hint.className='nc-health-note';hint.textContent=(panel.stats_ok?'Remnawave: данные обновлены':'Remnawave: нет свежей статистики')+' · '+(overview.alerts_configured?'Группа аварий настроена':'Укажите NC_ALERT_CHAT_ID');root.append(hint);
 const fresh=ncNodes.filter(n=>n.mode==='active'&&['online','warning'].includes(n.state));
 const sum=k=>fresh.reduce((v,n)=>v+(Number.isFinite(n.sample?.[k])?n.sample[k]:0),0).toFixed(2);
 const info=document.createElement('p');info.textContent=`Серверов: ${ncNodes.length} · Свежие данные: ${fresh.length} · RX/TX: ${sum('rx_mbps')} / ${sum('tx_mbps')} Мбит/с (известные значения)`;root.append(info);
 for(const n of ncNodes){const b=document.createElement('button');b.className='btn';b.style.marginTop='8px';b.textContent=`${n.flag} ${n.name} · ${n.country} · ${n.mode==='active'?({online:'Данные поступают',warning:'Внимание',stale:'Нет связи',waiting:'Ожидание'}[n.state]||n.state):n.mode}`;b.onclick=()=>{ncSelectedNode=n.id;loadNcMonitoring();};if(n.id===ncSelectedNode)b.style.outline='2px solid white';root.append(b);}
 document.getElementById('nc-node-owner').style.display=appState.isOwner?'block':'none';
}
function ncCancelNode(){
 if(document.getElementById("nc-node-save").disabled)return;
 document.getElementById("nc-node-form").style.display="none";
 document.getElementById("nc-node-rotate").checked=false;document.getElementById("nc-node-used").value="";
 for(const k of ["name","country","flag","ip"])document.getElementById("nc-node-"+k).value="";
}
function ncEditNode(add){
 if(document.getElementById("nc-node-save").disabled)return;
 document.getElementById("nc-node-title").textContent=add?"Добавление сервера":"Настройки сервера";
 const n=add?{}:ncNodes.find(n=>n.id===ncSelectedNode)||{};
 document.getElementById('nc-node-id').value=n.id||0;
 for(const k of ['name','country','flag','ip','mode'])document.getElementById('nc-node-'+k).value=n[k]||({flag:'🌐',mode:'active'}[k]||'');
 document.getElementById('nc-node-rw-ref').value=n.rw_ref||'';
 document.getElementById('nc-node-public-name').value=n.public_name||'';
 document.getElementById('nc-node-quota').value=n.quota_tb||0;
 document.getElementById('nc-node-used').value='';
 document.getElementById('nc-node-probe').checked=Boolean(n.probe_required);
 document.getElementById('nc-node-rotate').checked=false;document.getElementById('nc-node-form').style.display='block';
}
async function ncSaveNode(){
 const b=document.getElementById('nc-node-save');b.disabled=true;
 try{const data={id:Number(document.getElementById('nc-node-id').value),rotate:document.getElementById('nc-node-rotate').checked};for(const k of ['name','country','flag','ip','mode'])data[k]=document.getElementById('nc-node-'+k).value.trim();
 data.rw_ref=document.getElementById('nc-node-rw-ref').value.trim();
 data.public_name=document.getElementById('nc-node-public-name').value.trim();
 data.quota_tb=Number(document.getElementById('nc-node-quota').value||0);
 const used=document.getElementById('nc-node-used').value.trim();
 data.quota_used_tb=used===''?null:Number(used);
 data.probe_required=document.getElementById('nc-node-probe').checked;
 if(!Number.isFinite(data.quota_tb)||data.quota_tb<0||(data.quota_used_tb!==null&&(!Number.isFinite(data.quota_used_tb)||data.quota_used_tb<0))){tg.showAlert('Введите корректный объём трафика');return;}
 if(data.rotate&&!window.confirm('Старый ключ перестанет работать. Продолжить?'))return;
 const r=await fetch('/api/admin/monitoring/nodes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const d=await r.json();if(!r.ok||!d.ok)throw Error();
 document.getElementById('nc-node-form').style.display='none';const key=document.getElementById('nc-node-key');key.style.display=d.key?'block':'none';key.value=d.key||'';if(d.key)tg.showAlert('Скопируйте новый ключ. Повторно он не отображается.');await loadNcMonitoring();
 }catch(e){tg.showAlert('Не удалось сохранить сервер');}finally{b.disabled=false;}
}

async function ncTestGroups(button){
 button.disabled=true;
 try{
  const r=await fetch('/api/admin/monitoring/test-groups',{method:'POST'});
  if(!r.ok)throw Error('Нет доступа или ошибка сервера');
  const d=await r.json();
  tg.showAlert('NC Alerts: '+(d.alerts?'доставлено':'не доставлено')+'\nNC Backup: '+(d.backups?'доставлено':'не доставлено'));
 }catch(e){tg.showAlert(e.message);}finally{button.disabled=false;}
}

function ncConfirm(message){
 return new Promise(resolve=>{if(typeof tg.showConfirm==='function'){try{tg.showConfirm(message,resolve);}catch(e){resolve(window.confirm(message));}}else resolve(window.confirm(message));});
}
async function ncPayTopup(){
 const user=window.currentManageUser;if(!appState.isOwner||!user)return;
 const amount=Number(document.getElementById('nc-pay-amount').value),reference=document.getElementById('nc-pay-reference').value.trim(),confirmed=document.getElementById('nc-pay-confirmed').checked;
 if(!Number.isFinite(amount)||amount<=0||amount>1000000||Math.abs(amount*100-Math.round(amount*100))>1e-6||!reference||!confirmed)return tg.showAlert('Введите сумму, номер платежа и подтвердите получение оплаты');
 const btn=document.getElementById('nc-pay-submit');if(btn.disabled)return;
 btn.disabled=true;
 try{
  if(!await ncConfirm('Зачислить '+amount.toFixed(2)+' ₽ пользователю '+user.username+' как полученную оплату PAY? Это даст право участия в колесе при достаточной сумме.'))return;
  const d=await ncAdminJson('/api/admin/pay_topup',ncJsonPost({tg_id:user.id,amount,reference,confirmed:true}));
  user.balance=d.balance;
  if(window.currentManageUser?.id===user.id){
    document.getElementById('nc-pay-status').textContent=(d.duplicate?'Этот платёж уже учтён.':'PAY зачислено ✓')+' Баланс '+ncMoney(d.balance);
    document.getElementById('nc-pay-amount').value='';document.getElementById('nc-pay-reference').value='';document.getElementById('nc-pay-confirmed').checked=false;
  }
  await fetchAdminUsers();tg.showAlert(d.duplicate?'Этот платёж уже был зачислен. Повторного списания/зачисления нет.':'PAY пополнение зачислено');
 }catch(e){tg.showAlert(e.message+'\nЕсли не знаете результат, повторите с тем же номером платежа.');}
 finally{btn.disabled=false;}
}

let ncMessageTarget=null,ncMessageRequestId='',ncMessageBusy=false,ncMessageEligible=0,ncMessageReady=false;
function ncMessageId(){return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');}
function ncMessagePreview(){
 document.getElementById('nc-message-preview-title').textContent='NC VPN · '+(document.getElementById('nc-message-title').value.trim()||'Заголовок');
 const body=document.getElementById('nc-message-body').value;
 document.getElementById('nc-message-preview-body').textContent=body||'Текст сообщения';
 document.getElementById('nc-message-count').textContent=body.length+' / 3000 символов';
}
function openNcMessage(target){
 if(!appState.isOwner||ncMessageBusy)return;
 ncMessageTarget=target;ncMessageRequestId=ncMessageId();ncMessageEligible=0;ncMessageReady=false;
 const user=appState.allUsers.find(x=>x.id===target);
 document.getElementById('nc-message-recipient').textContent=target===null?'Всем пользователям (кроме заблокированных в NC)':'Получатель: '+(user?.username||target);
 document.getElementById('nc-message-title').value='';document.getElementById('nc-message-body').value='';document.getElementById('nc-message-feedback').textContent='';
 document.getElementById('nc-message-send').disabled=target===null;ncMessagePreview();document.getElementById('nc-message-modal').classList.add('open');loadNcMessages();
}
function closeNcMessage(){if(!ncMessageBusy)document.getElementById('nc-message-modal').classList.remove('open');}
async function loadNcMessages(){
 if(!appState.isOwner)return;
 const list=document.getElementById('nc-message-jobs');
 try{
  const d=await ncAdminJson('/api/admin/messages');ncMessageReady=true;ncMessageEligible=d.eligible;
  if(ncMessageTarget===null){document.getElementById('nc-message-recipient').textContent='Всем незаблокированным: '+d.eligible+' получателей';if(!ncMessageBusy)document.getElementById('nc-message-send').disabled=!d.eligible;}
  list.replaceChildren();
  if(!d.jobs.length){list.textContent='Пока сообщений нет';return;}
  for(const job of d.jobs){
    const row=document.createElement('div');row.className='nc-message-job';
    const title=document.createElement('strong');title.textContent=job.title;
    const meta=document.createElement('small');meta.textContent=(job.target===null?'Всем':'ID '+job.target)+' · '+job.created+' UTC';
    const stat=document.createElement('small');stat.textContent='Отправлено: '+job.sent+'/'+job.total+' · В очереди: '+job.pending+' · Ошибок: '+job.failed+' · Не подтверждено: '+job.unknown+' · Отменено: '+job.cancelled;
    row.append(title,meta,stat);
    if(job.pending){const cancel=document.createElement('button');cancel.className='btn nc-upgrade-secondary';cancel.style.marginTop='5px';cancel.textContent='Отменить оставшиеся';cancel.onclick=async()=>{if(!await ncConfirm('Отменить неотправленные сообщения? Уже отправленные не удалятся.'))return;cancel.disabled=true;try{await ncAdminJson('/api/admin/messages/'+encodeURIComponent(job.id)+'/cancel',{method:'POST'});await loadNcMessages();}catch(e){tg.showAlert(e.message);cancel.disabled=false;}};row.append(cancel);}
    list.append(row);
  }
 }catch(e){list.textContent='Не удалось загрузить отправки';}
}
async function sendNcMessage(){
 if(!appState.isOwner||ncMessageBusy||(ncMessageTarget===null&&!ncMessageReady))return;
 const title=document.getElementById('nc-message-title').value.trim(),body=document.getElementById('nc-message-body').value.trim();
 if(!title||!body||title.length>100||body.length>3000)return tg.showAlert('Введите заголовок и текст');
 const target=ncMessageTarget,btn=document.getElementById('nc-message-send');ncMessageBusy=true;btn.disabled=true;
 try{
  if(!await ncConfirm(target===null?'Отправить сообщение всем '+ncMessageEligible+' незаблокированным пользователям?':'Отправить сообщение выбранному пользователю?'))return;
  const d=await ncAdminJson('/api/admin/messages',ncJsonPost({title,body,target_id:target,request_id:ncMessageRequestId,confirmed:true}));
  document.getElementById('nc-message-feedback').textContent=d.duplicate?'Отправка уже была создана.':'Сообщение поставлено в очередь. Следите за результатами ниже.';
  document.getElementById('nc-message-title').value='';document.getElementById('nc-message-body').value='';ncMessageRequestId=ncMessageId();ncMessagePreview();await loadNcMessages();
 }catch(e){document.getElementById('nc-message-feedback').textContent=e.message+'\nЕсли статус неизвестен, повторите с тем же текстом.';}
 finally{ncMessageBusy=false;btn.disabled=false;}
}
setInterval(()=>{if(appState.isOwner&&document.getElementById('nc-message-modal')?.classList.contains('open'))loadNcMessages();},5000);
