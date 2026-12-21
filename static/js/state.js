const tg = Telegram.WebApp;
tg.ready();
tg.expand();
let ncAdminSession = '';
const ncOriginalFetch = window.fetch.bind(window);
window.fetch = function(input, options = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === location.origin && url.pathname.startsWith('/api/')) {
        const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
        headers.set('X-Telegram-Init-Data', tg.initData);
        if (ncAdminSession) headers.set('X-NC-Admin-Session', ncAdminSession);
        options = {...options, headers};
    }
    return ncOriginalFetch(input, options).then(async response => {
        if (url.origin === location.origin && url.pathname.startsWith('/api/') && !response.ok && (options.method || 'GET') !== 'GET' && !url.pathname.endsWith('/login')) {
            const d=await response.clone().json().catch(()=>({})); tg.showAlert(d.error || 'Операция отклонена'); throw new Error('API rejected');
        } return response;
    });
};

['nc_vpn_wheel_history','nc_vpn_lastSpin'].forEach(k=>localStorage.removeItem(k));
const savedNickname = localStorage.getItem('nc_vpn_nickname');
const tgFirstName = tg.initDataUnsafe?.user?.first_name || 'User';

let showAllTransactions = false;

let appState = {
    isAdmin: false,
    isOwner: false,
    selectedUserId: null,
    user: {
        tg_id: tg.initDataUnsafe?.user?.id || 123456789,
        tg_username: tg.initDataUnsafe?.user?.username ? '@' + tg.initDataUnsafe.user.username : '@no_username',
        nickname: savedNickname || tgFirstName,
        balance: 0,
        is_blocked: false,
        selectedDevices: 1,
        selectedPriceDay: 5,
        activeFixed: null,
        activeFixedDevices: 1,
        activeDiscount: 0,
        discountExpires: null
    },
    allUsers: [],
    tariffs: [],
    dailyPlans: [
        { devices: 1, priceDay: 5, priceMonth: 155 },
        { devices: 2, priceDay: 6, priceMonth: 186 },
        { devices: 3, priceDay: 7, priceMonth: 217 },
        { devices: 4, priceDay: 7, priceMonth: 217, promo: true },
        { devices: 5, priceDay: 8, priceMonth: 248 },
        { devices: 6, priceDay: 9, priceMonth: 279 },
        { devices: 7, priceDay: 10, priceMonth: 310 },
        { devices: 8, priceDay: 11, priceMonth: 341 },
        { devices: 9, priceDay: 12, priceMonth: 372 },
        { devices: 10, priceDay: 13, priceMonth: 403 }
    ]
};

document.getElementById('welcome-message').textContent = `Привет, ${appState.user.nickname}! Рады видеть тебя в NC VPN.`;

async function loadInitialData() {
    try {
        const syncResponse = await fetch('/api/user/sync', {
            method: 'POST', headers: {'Content-Type': 'application/json', 'X-Telegram-Init-Data': tg.initData},
            body: JSON.stringify({tg_id: appState.user.tg_id, username: appState.user.tg_username, nickname: appState.user.nickname})
        });

        if (!syncResponse.ok) throw new Error("Telegram authorization failed");
        const synced = await syncResponse.json();
        if (!synced.ok || typeof synced.username !== "string") throw new Error("Username sync failed");
        appState.user.tg_username = synced.username;
        const ownerRes = await fetch(`/api/owner/check/${appState.user.tg_id}`);
        const ownerData = await ownerRes.json();
        if (ownerData.ok) appState.isOwner = ownerData.is_owner;

        const resUser = await fetch(`/api/user/${appState.user.tg_id}`);
        const dataUser = await resUser.json();
        if (!resUser.ok || !dataUser.ok || !dataUser.user) throw new Error("User data unavailable");
        if (dataUser.ok) {
            appState.user.balance = dataUser.user.balance;
            const savedPlan = appState.dailyPlans.find(p => p.devices === dataUser.user.selected_devices);
            if (savedPlan) { appState.user.selectedDevices = savedPlan.devices; appState.user.selectedPriceDay = savedPlan.priceDay; }
            appState.user.is_blocked = dataUser.user.is_blocked;
            appState.user.activeFixed = dataUser.user.active_fixed_expires 
                ? { expires: new Date(dataUser.user.active_fixed_expires).getTime(), desc: dataUser.user.active_fixed_desc } 
                : null;
            appState.user.activeFixedDevices = dataUser.user.active_fixed_devices || 1;
            appState.user.activeDiscount = dataUser.user.active_discount || 0;
            appState.user.discountExpires = dataUser.user.discount_expires || null;
        }

        const resTariffs = await fetch('/api/tariffs');
        const dataTariffs = await resTariffs.json();
        if (dataTariffs.ok) appState.tariffs = dataTariffs.tariffs;

        updateUI();
        loadTransactions();
        return true;
    } catch(e) { console.error(e); return false; }
}

async function loadTransactions() {
    try {
        const res = await fetch(`/api/user/${appState.user.tg_id}/transactions`);
        const data = await res.json();
        const list = document.getElementById('transactions-history');
        const btn = document.getElementById('show-all-transactions');
        
        if (!data.ok || !data.transactions || data.transactions.length === 0) {
            list.innerHTML = '<li style="color:var(--text-muted);">Пока пусто</li>';
            btn.style.display = 'none';
            return;
        }
        
        const icons = { topup: '💰 Пополнение', admin_add: '👑 Адм. пополнение', admin_set: '👑 Адм. изменение',
                        wheel_win: 'Архивный бонус', tariff_buy: '💳 Покупка', tariff_cancel: '↩️ Возврат', promo_bonus: '🎁 Промокод' };
        
        let items = data.transactions;
        if (!showAllTransactions && items.length > 4) items = items.slice(0, 4);
        
        list.innerHTML = items.map(t => {
            const d = new Date(t.created_at).toLocaleDateString();
            const sign = t.amount >= 0 ? '+' : '';
            const color = t.amount >= 0 ? 'var(--success)' : 'var(--danger)';
            let label = icons[t.type] || t.type;
            if (t.type === 'wheel_lose' || t.type === 'wheel_other' || /^wheel_upgrade_lose_\d+$/.test(t.type)) label = 'Архивная операция (бонус)';
            if (t.type === 'payment_confirmed') label = '💰 Пополнение';
            if (t.type === 'payment_manual') label = '💰 Пополнение PAY';
            if (t.type && t.type.startsWith('promo_discount_')) {
                const pct = t.type.replace('promo_discount_', '');
                label = `🎁 Промокод (Скид. ${pct}%)`;
            }
            label = ncAdminEscape(label);
            const amountHtml = t.amount !== 0 ? ` <b style="color:${color};">${sign}${t.amount.toFixed(2)} ₽</b>` : '';
            return `<li><span>${d} — ${label}</span>${amountHtml}</li>`;
        }).join('');
        
        btn.style.display = data.transactions.length > 4 ? 'block' : 'none';
        btn.textContent = showAllTransactions ? 'Свернуть' : 'Показать все';
    } catch(e) { console.error(e); }
}

function toggleAllTransactions() {
    showAllTransactions = !showAllTransactions;
    loadTransactions();
}

async function closeWelcome() {
    const screen = document.getElementById('welcome-screen');
    const button = screen.querySelector('.btn-main');
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = 'Загрузка...';
    try {
        if (!(await loadInitialData())) {
            tg.showAlert('Не удалось загрузить профиль. Попробуйте ещё раз.');
            return;
        }
        screen.style.opacity = '0';
        setTimeout(() => { screen.style.display = 'none'; }, 500);
    } finally {
        button.disabled = false;
        button.textContent = 'Продолжить';
    }
}

function toggleMenu() {
    document.getElementById('sidebar').classList.toggle('open');
    document.getElementById('overlay').classList.toggle('open');
}

function switchTab(tab) {
    const adminTabs = ['admin-users', 'admin-tariffs', 'admin-promos', 'admin-list', 'admin-subscription', 'admin-audit', 'admin-backup', 'admin-analytics', 'admin-monitoring'];
    if (adminTabs.includes(tab) && !appState.isAdmin) return tg.showAlert('Доступ запрещен.');
    if (['admin-list','admin-audit','admin-backup'].includes(tab) && !appState.isOwner) return tg.showAlert('Только для владельца');

    if (!appState.isOwner && typeof ncTabPermissions !== 'undefined' && ncTabPermissions[tab] && !(appState.permissions||[]).includes(ncTabPermissions[tab])) return tg.showAlert('Недостаточно прав');
    if (!document.getElementById('view-' + tab)) return;
    document.querySelectorAll('.main-content > div').forEach(el => el.style.display = 'none');
    document.querySelectorAll('.menu-item').forEach(el => el.classList.remove('active'));
    
    document.getElementById('view-' + tab).style.display = 'block';
    if(document.getElementById('tab-' + tab)) document.getElementById('tab-' + tab).classList.add('active');
    
    const titles = { home: 'Главная', profile: 'Профиль', tariffs: 'Тарифы',
                     support: 'Поддержка', promo: 'Промокод', 'admin-login': 'Вход',
                     'admin-users': 'Пользователи', 'admin-tariffs': 'Тарифы',
                     'admin-promos': 'Промокоды',
                     'admin-monitoring': 'Мониторинг', 'admin-analytics': 'Статистика', 'admin-backup': 'Резервные копии', 'admin-list': 'Админы', 'admin-subscription': 'Подписка', connect: 'Подключение' };
    document.getElementById('header-title').textContent = titles[tab] || '';

    if (tab === 'connect' || tab.includes('admin-')) {
        document.getElementById('burger-btn').style.display = 'none';
        document.getElementById('back-btn').style.display = 'block';
    } else {
        document.getElementById('burger-btn').style.display = 'block';
        document.getElementById('back-btn').style.display = 'none';
    }
    if (document.getElementById('sidebar').classList.contains('open')) toggleMenu();
    
    if(tab === 'admin-users') fetchAdminUsers();
    if(tab === 'admin-tariffs') renderAdminTariffs();
    if(tab === 'admin-promos') fetchAdminPromos();
    if(tab === 'admin-list') fetchAdminList();
    if(tab === 'admin-monitoring') loadNcMonitoring();
    if(tab === 'admin-analytics') {loadNcAnalytics(); if(appState.isOwner)ncPayAdminLoad();}
    if(tab === 'admin-backup') loadNcBackups();
    if(tab === 'admin-audit') loadAdminAudit();
    if(tab === 'admin-subscription') loadSubscriptionEditor();
    if(tab === 'tariffs') renderUserTariffsList();
    if(tab === 'profile') loadTransactions();
    updateUI();
}

function updateUI() {
    document.getElementById('home-balance').textContent = appState.user.balance.toFixed(2) + ' ₽';
    document.getElementById('user-nickname').textContent = appState.user.nickname;
    document.getElementById('user-tg-username').textContent = appState.user.tg_username;

    // Скидка
    const discountCard = document.getElementById('discount-card');
    if (appState.user.activeDiscount > 0 && discountCard) {
        discountCard.style.display = 'block';
        const exp = appState.user.discountExpires ? new Date(appState.user.discountExpires).toLocaleDateString() : '';
        document.getElementById('discount-info').innerHTML = `Скидка <b>${appState.user.activeDiscount}%</b> на тарифы${exp ? ` до ${exp}` : ''}`;
    } else if (discountCard) {
        discountCard.style.display = 'none';
    }

    const now = Date.now();
    if (appState.user.activeFixed && appState.user.activeFixed.expires > now) {
        document.getElementById('active-fixed-card').style.display = 'block';
        document.getElementById('daily-block').style.display = 'none';
        const daysLeft = Math.ceil((appState.user.activeFixed.expires - now) / (1000 * 60 * 60 * 24));
        document.getElementById('fixed-name').textContent = appState.user.activeFixed.desc;
        document.getElementById('fixed-days').textContent = daysLeft;
    } else {
        document.getElementById('active-fixed-card').style.display = 'none';
        document.getElementById('daily-block').style.display = 'block';
        const days = Math.floor(appState.user.balance / appState.user.selectedPriceDay);
        document.getElementById('days-left').textContent = days + ' дней';
        const mainPlans = document.getElementById('user-plans-container');
        mainPlans.innerHTML = appState.dailyPlans.map((t) => `
            <div class="plan-btn ${t.devices === appState.user.selectedDevices ? 'active' : ''}" onclick="selectDailyPlan(${t.devices}, ${t.priceDay})">
                <div class="plan-devices">${t.devices} устр.</div>
                <div class="plan-price-day">${t.priceDay} ₽/день</div>
            </div>
        `).join('');
    }
}
