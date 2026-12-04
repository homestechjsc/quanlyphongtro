import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase, ref, onValue, set, push, update, remove } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";

const firebaseConfig = {
    apiKey: "AIzaSyD0fDuyWWC51ih0qfl3QBAFJY6NOC-5hTA",
    authDomain: "quanlyphongtro-4bef6.firebaseapp.com",
    databaseURL: "https://quanlyphongtro-4bef6-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "quanlyphongtro-4bef6",
    storageBucket: "quanlyphongtro-4bef6.firebasestorage.app",
    messagingSenderId: "484406201867",
    appId: "1:484406201867:web:2abef5338a77487776010e",
    measurementId: "G-SJZ1SE8JF5"
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

let rooms = [];
let allBills = [];
let allTransactions = [];
let allMaintenances = [];
let config = { electric: 3500, water: 15000, internet: 50000, garbage: 30000, parking: 100000 };
let teleConfig = { botToken: "", chatId: "", botUsername: "NexaHouse_Bot" };
let bankConfig = { bankId: "", accountNo: "", accountName: "", template: "compact2" };
let defaultBillTemplate = "【NEXA HOUSE】Chào {ten}, hệ thống gửi bạn hóa đơn tiền phòng {phong} tháng {thang} với tổng số tiền cần thanh toán là: {tien}đ. Vui lòng thanh toán trước ngày 05 hàng tháng. Cảm ơn bạn!";

const VIETQR_BANKS = [
    { id: "MB", name: "MBBank (Quân Đội)" },
    { id: "VCB", name: "Vietcombank" },
    { id: "TCB", name: "Techcombank" },
    { id: "BIDV", name: "BIDV" },
    { id: "ICB", name: "VietinBank" },
    { id: "ACB", name: "ACB (Á Châu)" },
    { id: "VPB", name: "VPBank" },
    { id: "TPB", name: "TPBank" },
    { id: "STB", name: "Sacombank" },
    { id: "VIB", name: "VIB" },
    { id: "HDB", name: "HDBank" },
    { id: "SHB", name: "SHB" },
    { id: "OCB", name: "OCB" },
    { id: "MSB", name: "MSB" },
    { id: "VBA", name: "Agribank" },
    { id: "CAKE", name: "CAKE by VPBank" },
    { id: "TIMO", name: "Timo Digital Bank" }
];

function isElectricOrWaterService(key) {
    if (!key) return false;
    const cleanKey = key.toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z]/g, "");
    
    const isElectric = cleanKey.includes('dien') || cleanKey.includes('electric');
    const isWater = cleanKey.includes('nuoc') || cleanKey.includes('water');
    return isElectric || isWater;
}

function roundThousand(amount) {
    return Math.max(0, Math.round((Number(amount) || 0) / 1000) * 1000);
}

function getMergedSubRooms(mainRoomId) {
    return rooms.filter(r => r.status === 'occupied' && r.mergedInto === mainRoomId);
}

function getRoomCluster(mainRoom) {
    if (!mainRoom) return [];
    const subRooms = getMergedSubRooms(mainRoom.id);
    return [mainRoom, ...subRooms];
}

function getClusterRoomLabel(mainRoom) {
    const cluster = getRoomCluster(mainRoom);
    return cluster.map(r => r.roomNumber).join(' + ');
}

// Tạo URL mã VietQR động
function buildVietQRUrl(amount, addInfo) {
    if (!bankConfig?.bankId || !bankConfig?.accountNo) return "";
    const cleanAmount = Math.max(0, Math.round(Number(amount) || 0));
    const cleanInfo = encodeURIComponent((addInfo || "Thanh toan tien phong").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D"));
    const cleanAccName = encodeURIComponent(bankConfig.accountName || "");
    const tpl = bankConfig.template || "compact2";
    return `https://img.vietqr.io/image/${bankConfig.bankId}-${bankConfig.accountNo}-${tpl}.png?amount=${cleanAmount}&addInfo=${cleanInfo}&accountName=${cleanAccName}`;
}

// Tạo Deep Link kết nối Telegram 1 chạm cho từng phòng
function getTelegramOneTapLink(roomId) {
    const botUser = (teleConfig?.botUsername || "NexaHouse_Bot").replace(/^@/, "");
    return `https://t.me/${botUser}?start=ROOM_${roomId}`;
}

// Đồng bộ tự động Chat ID từ lệnh /start ROOM_<id> qua Telegram getUpdates
window.syncTelegramConnections = async (silent = false) => {
    if (!teleConfig?.botToken) {
        if (!silent) alert("Chưa cấu hình Bot Token trong Cài đặt -> Telegram!");
        return 0;
    }

    try {
        const res = await fetch(`https://api.telegram.org/bot${teleConfig.botToken}/getUpdates?limit=100`);
        const data = await res.json();
        if (!data.ok || !Array.isArray(data.result)) {
            if (!silent) alert("Không đọc được dữ liệu từ Telegram Bot. Kiểm tra lại Bot Token!");
            return 0;
        }

        const matchedMap = {};
        let maxUpdateId = 0;

        data.result.forEach(upd => {
            if (upd.update_id > maxUpdateId) maxUpdateId = upd.update_id;
            const msg = upd.message;
            if (!msg || !msg.text || !msg.chat?.id) return;

            const text = msg.text.trim();
            // Khớp định dạng "/start ROOM_<roomId>"
            const match = text.match(/^\/start\s+ROOM_([a-zA-Z0-9_-]+)/i);
            if (match && match[1]) {
                const rId = match[1];
                matchedMap[rId] = {
                    chatId: String(msg.chat.id),
                    teleName: [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || msg.from?.username || ""
                };
            }
        });

        let linkedCount = 0;
        for (const rId of Object.keys(matchedMap)) {
            const targetRoom = rooms.find(r => r.id === rId);
            if (targetRoom && targetRoom.tenantTeleChatId !== matchedMap[rId].chatId) {
                await update(ref(db, `rooms/${rId}`), {
                    tenantTeleChatId: matchedMap[rId].chatId,
                    tenantTeleName: matchedMap[rId].teleName
                });
                linkedCount++;

                // Gửi tin nhắn xác nhận tự động cho khách
                await fetch(`https://api.telegram.org/bot${teleConfig.botToken}/sendMessage`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        chat_id: matchedMap[rId].chatId,
                        text: `✅ *KẾT NỐI THÀNH CÔNG!*\nPhòng *P.${targetRoom.roomNumber}* (${targetRoom.tenantName || 'Cư dân'}) đã liên kết với hệ thống *NEXA HOUSE*.\nBạn sẽ nhận được thông báo hóa đơn tiền điện nước tự động tại đây mỗi tháng.`,
                        parse_mode: "Markdown"
                    })
                });
            }
        }

        if (!silent) {
            if (linkedCount > 0) {
                alert(`🎉 Đã tự động liên kết thành công ${linkedCount} phòng mới với Telegram!`);
            } else {
                alert("Đã kiểm tra xong. Không có yêu cầu kết nối Telegram mới nào (hoặc các phòng đã được liên kết trước đó).");
            }
        }
        return linkedCount;
    } catch (err) {
        if (!silent) alert("Lỗi đồng bộ Telegram: " + err.message);
        return 0;
    }
};

// Hàm gửi thông báo hóa đơn chốt sổ qua @NexaHouse_Bot tới Telegram khách thuê
async function sendTelegramBillToTenant(mainRoom, billData) {
    if (!teleConfig?.botToken || !mainRoom?.tenantTeleChatId) return false;

    const baseUrl = window.location.href.substring(0, window.location.href.lastIndexOf('/') + 1);
    const portalLink = `${baseUrl}khachthuephong.html?room=${encodeURIComponent(mainRoom.roomNumber)}`;
    const totalFormatted = roundThousand(billData.totalAmount).toLocaleString();
    const isPaid = billData.status === 'paid';

    const lines = [
        `🧾 *THÔNG BÁO TIỀN PHÒNG THÁNG ${billData.month}/${billData.year}*`,
        `• Phòng: *P.${billData.roomNumber}* (${mainRoom.tenantName || 'Cư dân'})`,
        `• Tiền phòng (${billData.prepaidMonths || 1} tháng): ${Number(billData.roomAmount || 0).toLocaleString()}đ`,
        `• Tiền điện (${billData.electric?.usage || 0} kWh): ${Number(billData.electric?.cost || 0).toLocaleString()}đ`,
        `• Tiền nước: ${Number(billData.water?.cost || 0).toLocaleString()}đ`
    ];

    if (Number(billData.servicesAmount || 0) > 0) {
        lines.push(`• Dịch vụ khác: ${Number(billData.servicesAmount).toLocaleString()}đ`);
    }
    if (Number(billData.discount || 0) > 0) {
        lines.push(`• Giảm trừ: -${Number(billData.discount).toLocaleString()}đ`);
    }

    lines.push(
        `━━━━━━━━━━━━━━━━━━`,
        `💰 *TỔNG CỘNG: ${totalFormatted}đ*`,
        `📌 Trạng thái: ${isPaid ? '✅ Đã thanh toán' : '⏳ Chưa thanh toán (Hạn 01 - 05 đầu tháng)'}`
    );

    if (!isPaid && bankConfig?.bankId && bankConfig?.accountNo) {
        lines.push(`🏦 Chuyển khoản: *${bankConfig.bankId}* - \`${bankConfig.accountNo}\` (${bankConfig.accountName || ''})`);
        lines.push(`📝 Nội dung: \`P${billData.roomNumber.replace(/\s+/g, '')} T${billData.month}\``);
    }

    lines.push(`👉 Xem phiếu thu & quét mã VietQR: ${portalLink}`);

    try {
        const res = await fetch(`https://api.telegram.org/bot${teleConfig.botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                chat_id: mainRoom.tenantTeleChatId,
                text: lines.join('\n'),
                parse_mode: "Markdown"
            })
        });
        const data = await res.json();
        return Boolean(data.ok);
    } catch (err) {
        console.warn("Lỗi gửi Telegram hóa đơn cho khách:", err);
        return false;
    }
}

window.toggleWaterInputType = (type) => {
    const label = document.getElementById('ci-water-label');
    if (!label) return;
    if (type === 'person') label.innerText = 'Giá nước (đ/người/tháng)';
    else if (type === 'room') label.innerText = 'Giá nước trọn gói (đ/phòng/tháng)';
    else label.innerText = 'Giá nước (đ/m³)';
};

// --- 1. LẮNG NGHE FIREBASE REAL-TIME ---
onValue(ref(db, 'settings'), (snapshot) => {
    if (snapshot.exists()) {
        config = snapshot.val();
        renderConfigSettings();
    }
});

onValue(ref(db, 'system_settings'), (snapshot) => {
    if (snapshot.exists()) {
        const val = snapshot.val();
        if (val.tele) {
            teleConfig = { botUsername: "NexaHouse_Bot", ...val.tele };
            const tUser = document.getElementById('cfg-tele-username');
            const tToken = document.getElementById('cfg-tele-token');
            const tChat = document.getElementById('cfg-tele-chatid');
            if (tUser) tUser.value = teleConfig.botUsername || "NexaHouse_Bot";
            if (tToken) tToken.value = teleConfig.botToken || "";
            if (tChat) tChat.value = teleConfig.chatId || "";
        }
        if (val.bank) {
            bankConfig = { template: "compact2", ...val.bank };
        }
        if (val.template) {
            defaultBillTemplate = val.template;
            const tArea = document.getElementById('cfg-bill-template');
            if (tArea) tArea.value = defaultBillTemplate;
        }
        renderBankSettingsUI();
    } else {
        renderBankSettingsUI();
    }
});

onValue(ref(db, 'rooms'), (snapshot) => {
    const data = snapshot.val();
    rooms = [];
    if (data) {
        Object.keys(data).forEach(key => { rooms.push({ id: key, ...data[key] }); });
        rooms.sort((a, b) => a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true }));
    }
    renderRooms();
    renderRoomsManagementList();
    updateDashboardMetrics();
});

onValue(ref(db, 'transactions'), (snapshot) => {
    const data = snapshot.val();
    allTransactions = [];
    if (data) {
        Object.keys(data).forEach(key => {
            allTransactions.push({ id: key, ...data[key] });
        });
        allTransactions.sort((a, b) => b.timestamp - a.timestamp);
    }
    renderTransactionsList();
    updateDashboardMetrics();
});

onValue(ref(db, 'bills'), (snapshot) => {
    const data = snapshot.val();
    allBills = [];
    if (data) {
        Object.keys(data).forEach(year => {
            Object.keys(data[year]).forEach(month => {
                Object.keys(data[year][month]).forEach(id => {
                    allBills.push({ id, ...data[year][month][id] });
                });
            });
        });
        allBills.sort((a, b) => b.timestamp - a.timestamp);
    }
    filterBills();
    updateDashboardMetrics();
});

onValue(ref(db, 'maintenance_requests'), (snapshot) => {
    const data = snapshot.val();
    allMaintenances = [];
    if (data) {
        Object.keys(data).forEach(key => {
            allMaintenances.push({ id: key, ...data[key] });
        });
        allMaintenances.sort((a, b) => b.timestamp - a.timestamp);
    }
    renderAdminMaintenanceList();
    renderDashboardMaintenanceAlert();
});

// Đồng bộ dữ liệu ngân hàng vào các ô input của tab #setting-sec-bank trong index.html
function renderBankSettingsUI() {
    const oldInjectedBox = document.getElementById('vietqr-bank-config-box');
    if (oldInjectedBox) oldInjectedBox.remove();

    const bankIdInput = document.getElementById('cfg-bank-id');
    const bankAccInput = document.getElementById('cfg-bank-account');
    const bankNameInput = document.getElementById('cfg-bank-name');

    if (bankIdInput) bankIdInput.value = bankConfig.bankId || "";
    if (bankAccInput) bankAccInput.value = bankConfig.accountNo || "";
    if (bankNameInput) bankNameInput.value = bankConfig.accountName || "";
}

window.saveBankSettings = async () => {
    const rawBank = document.getElementById('cfg-bank-id')?.value.trim() || "";
    const accountNo = document.getElementById('cfg-bank-account')?.value.trim() || "";
    const accountName = document.getElementById('cfg-bank-name')?.value.trim().toUpperCase() || "";

    if (!rawBank || !accountNo) {
        return alert("Vui lòng chọn Ngân hàng và nhập Số tài khoản!");
    }

    const bankAliasMap = {
        "mbbank": "MB",
        "vietcombank": "VCB",
        "techcombank": "TCB",
        "vietinbank": "ICB",
        "agribank": "VBA",
        "sacombank": "STB",
        "vpbank": "VPB",
        "tpbank": "TPB",
        "hdbank": "HDB"
    };
    const normalizedKey = rawBank.toLowerCase().replace(/\s+/g, '');
    const bankId = bankAliasMap[normalizedKey] || rawBank.toUpperCase();

    try {
        await update(ref(db, 'system_settings/bank'), {
            bankId,
            accountNo,
            accountName,
            template: "compact2"
        });
        bankConfig = { bankId, accountNo, accountName, template: "compact2" };

        const bankIdInput = document.getElementById('cfg-bank-id');
        if (bankIdInput) bankIdInput.value = bankId;

        alert(`✅ Đã lưu tài khoản ${bankId} - ${accountNo}! Mã VietQR động sẽ tự động hiện trên phiếu thu.`);
    } catch (e) {
        alert("Lỗi lưu cấu hình VietQR: " + e.message);
    }
};

// --- 2. QUẢN LÝ TABS & SUB-TABS ---
window.switchTab = (tab) => {
    const views = ['dashboard', 'rooms', 'tenants', 'finance', 'settings'];
    views.forEach(v => {
        const el = document.getElementById(`view-${v}`);
        if (el) el.classList.toggle('hidden', v !== tab);
    });

    if (tab === 'dashboard') {
        updateDashboardMetrics();
        renderDashboardMaintenanceAlert();
    }
    if (tab === 'settings') {
        renderAdminMaintenanceList();
        renderConfigSettings();
        renderRoomsManagementList();
        renderTransactionsList();
        renderBankSettingsUI();
    }
    if (tab === 'finance') {
        syncTelegramConnections(true); // Tự động đồng bộ kết nối Telegram ngầm khi mở tab tính tiền
        renderFinance();
    }
    if (tab === 'tenants') filterBills();
    if (tab === 'rooms') renderRooms();
};

window.switchSettingSubTab = (sub) => {
    const subs = ['maintenance', 'services', 'rooms_mgr', 'ledger', 'bank', 'telegram', 'template'];
    subs.forEach(s => {
        const el = document.getElementById(`setting-sec-${s}`);
        const btn = document.getElementById(`subtab-${s}`);
        if (el) el.classList.toggle('hidden', s !== sub);
        if (btn) {
            if (s === sub) {
                btn.className = "flex-1 py-2 px-1.5 rounded-xl bg-white text-indigo-600 shadow-sm transition-all text-center relative whitespace-nowrap";
            } else {
                btn.className = "flex-1 py-2 px-1.5 rounded-xl text-slate-500 transition-all text-center relative whitespace-nowrap";
            }
        }
    });
    if (sub === 'ledger') renderTransactionsList();
    if (sub === 'maintenance') renderAdminMaintenanceList();
    if (sub === 'bank') renderBankSettingsUI();
};

// --- 3. DASHBOARD METRICS ---
window.updateDashboardMetrics = function updateDashboardMetrics() {
    const total = rooms.length;
    const occupied = rooms.filter(r => r.status === 'occupied').length;
    const empty = rooms.filter(r => r.status === 'empty').length;
    const deposit = rooms.filter(r => r.status === 'deposit').length;

    if (document.getElementById('stat-total')) document.getElementById('stat-total').innerText = total;
    if (document.getElementById('stat-occupied')) document.getElementById('stat-occupied').innerText = occupied;
    if (document.getElementById('stat-empty')) document.getElementById('stat-empty').innerText = empty;
    if (document.getElementById('stat-deposit')) document.getElementById('stat-deposit').innerText = deposit;

    const periodFilter = document.getElementById('dashFilterPeriod')?.value || 'all';
    const currentMonth = new Date().getMonth() + 1;
    const currentYear = new Date().getFullYear();

    let realRevenue = 0;
    let unpaidRevenue = 0;

    allBills.forEach(b => {
        const bMonth = Number(b.month);
        const bYear = Number(b.year);
        
        let isMatch = true;
        if (periodFilter === 'current') {
            isMatch = (bMonth === currentMonth && bYear === currentYear);
        } else if (periodFilter !== 'all') {
            isMatch = (bMonth === Number(periodFilter) && bYear === currentYear);
        }

        if (isMatch) {
            const amount = roundThousand(b.totalAmount);
            if (b.status === 'paid') realRevenue += amount;
            else unpaidRevenue += amount;
        }
    });

    let totalExpense = 0;
    let otherIncome = 0;
    allTransactions.forEach(t => {
        let tMonth, tYear;
        if (t.date && typeof t.date === 'string' && t.date.includes('-')) {
            const parts = t.date.split('-');
            tYear = Number(parts[0]);
            tMonth = Number(parts[1]);
        } else {
            const tDate = new Date(t.timestamp || Date.now());
            tMonth = tDate.getMonth() + 1;
            tYear = tDate.getFullYear();
        }

        let isMatch = true;
        if (periodFilter === 'current') {
            isMatch = (tMonth === currentMonth && tYear === currentYear);
        } else if (periodFilter !== 'all') {
            isMatch = (tMonth === Number(periodFilter) && tYear === currentYear);
        }

        if (isMatch) {
            if (t.type === 'expense') totalExpense += Number(t.amount || 0);
            else if (t.type === 'income') otherIncome += Number(t.amount || 0);
        }
    });

    const totalActualIncome = realRevenue + otherIncome;
    const netProfit = totalActualIncome - totalExpense;

    if (document.getElementById('dash-real-revenue')) document.getElementById('dash-real-revenue').innerText = `${totalActualIncome.toLocaleString()}đ`;
    if (document.getElementById('dash-total-expense')) document.getElementById('dash-total-expense').innerText = `${totalExpense.toLocaleString()}đ`;
    if (document.getElementById('dash-net-profit')) document.getElementById('dash-net-profit').innerText = `${netProfit.toLocaleString()}đ`;
    if (document.getElementById('dash-unpaid-revenue')) document.getElementById('dash-unpaid-revenue').innerText = `${unpaidRevenue.toLocaleString()}đ`;

    renderDueRooms();
};

function renderDueRooms() {
    const list = document.getElementById('dueRoomsList');
    const badge = document.getElementById('due-count-badge');
    if (!list) return;

    const occupiedRooms = rooms.filter(r => r.status === 'occupied' && !r.mergedInto);
    const today = new Date();
    
    const dueList = occupiedRooms.filter(r => {
        if (Number(r.debtAmount || 0) > 0) return true;
        if (!r.nextPaymentDate) return true;
        const nextPay = new Date(r.nextPaymentDate);
        const diffDays = Math.ceil((nextPay - today) / (1000 * 60 * 60 * 24));
        return diffDays <= 5;
    });

    if (badge) badge.innerText = `${dueList.length} hộ/phòng`;

    if (dueList.length === 0) {
        list.innerHTML = `<p class="text-[11px] text-slate-400 text-center py-2 font-medium">Tất cả khách trọ đều đã thanh toán đúng hạn!</p>`;
        return;
    }

    list.innerHTML = dueList.map(r => {
        const hasDebt = Number(r.debtAmount || 0) > 0;
        const label = getClusterRoomLabel(r);
        return `
        <div class="flex items-center justify-between p-2.5 bg-slate-50 hover:bg-slate-100 rounded-2xl border border-slate-100 transition-all">
            <div class="flex items-center gap-2.5">
                <span class="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse"></span>
                <div>
                    <h5 class="text-xs font-bold text-slate-800">P.${label} - ${r.tenantName || 'Khách thuê'}</h5>
                    <p class="text-[9px] ${hasDebt ? 'text-rose-600 font-extrabold' : 'text-slate-400 font-semibold'}">
                        ${hasDebt ? `Đang nợ T${r.debtMonth || ''}: ${roundThousand(r.debtAmount).toLocaleString()}đ` : `Hạn đóng: ${r.nextPaymentDate || 'Chưa cập nhật'}`}
                    </p>
                </div>
            </div>
            <button onclick="sendTenantReminderSMS('${r.id}')" class="bg-indigo-50 text-indigo-600 hover:bg-indigo-100 px-2.5 py-1.5 rounded-xl font-bold text-[10px] flex items-center gap-1 active:scale-95 transition-all">
                <i class="fa-solid fa-paper-plane"></i> Gửi mẫu
            </button>
        </div>
    `}).join('');
}

function renderDashboardMaintenanceAlert() {
    const box = document.getElementById('dashMaintenanceBox');
    const list = document.getElementById('dashMaintenanceList');
    const navDot = document.getElementById('nav-maint-dot');
    const subDot = document.getElementById('maint-badge-dot');

    const activeReqs = allMaintenances.filter(m => m.status !== 'done');

    if (navDot) navDot.classList.toggle('hidden', activeReqs.length === 0);
    if (subDot) subDot.classList.toggle('hidden', activeReqs.length === 0);

    if (!box || !list) return;

    if (activeReqs.length === 0) {
        box.classList.add('hidden');
        return;
    }

    box.classList.remove('hidden');
    list.innerHTML = activeReqs.slice(0, 3).map(m => `
        <div onclick="navigateTab('settings'); switchSettingSubTab('maintenance');" class="bg-white p-2.5 rounded-2xl border border-amber-200/80 flex justify-between items-center cursor-pointer hover:bg-amber-50/40 transition-all">
            <div class="overflow-hidden pr-2">
                <div class="flex items-center gap-1.5">
                    <span class="text-[10px] font-black text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded">P.${m.roomNumber}</span>
                    <span class="text-xs font-bold text-slate-800 truncate">${m.category}</span>
                </div>
                <p class="text-[10px] text-slate-500 truncate mt-0.5">${m.description}</p>
            </div>
            <span class="text-[9px] font-black uppercase px-2 py-0.5 rounded-md shrink-0 ${m.status === 'processing' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-800'}">
                ${m.status === 'processing' ? 'Đang sửa' : 'Mới'}
            </span>
        </div>
    `).join('');
}

// --- 4. SƠ ĐỒ PHÒNG (TAB 2) ---
function renderRooms() {
    const grid = document.getElementById('roomGrid');
    if (!grid) return;

    const zones = [...new Set(rooms.map(r => r.zone))];
    
    grid.innerHTML = zones.map(z => {
        const zoneRooms = rooms.filter(r => r.zone === z);
        return `
        <div class="col-span-2 mt-4 first:mt-0 flex items-center justify-between">
            <div class="flex items-center gap-2">
                <span class="w-2 h-4 bg-indigo-600 rounded-full"></span>
                <h4 class="text-xs font-black uppercase text-slate-700 tracking-wider">${z}</h4>
            </div>
            <span class="text-[10px] font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">${zoneRooms.length} phòng</span>
        </div>

        ${zoneRooms.map(r => {
            const hasDebt = (Number(r.debtAmount || 0) > 0);
            const subRooms = getMergedSubRooms(r.id);
            const parentRoom = r.mergedInto ? rooms.find(item => item.id === r.mergedInto) : null;

            let theme = {
                cardBg: "bg-white border-slate-200/80 hover:border-emerald-300 hover:shadow-md",
                iconBg: "bg-emerald-50 text-emerald-600",
                icon: "fa-door-open",
                badgeBg: "bg-emerald-100 text-emerald-700",
                badgeText: "Trống",
                subText: `<span class="text-slate-500 font-medium">${Number(r.basePrice || 0).toLocaleString()}đ/tháng</span>`
            };

            if (hasDebt && !parentRoom) {
                theme = {
                    cardBg: "bg-rose-50/40 border-rose-300 shadow-sm",
                    iconBg: "bg-rose-100 text-rose-600 animate-pulse",
                    icon: "fa-circle-exclamation",
                    badgeBg: "bg-rose-500 text-white",
                    badgeText: `Nợ T${r.debtMonth || ''}`,
                    subText: `<span class="text-rose-600 font-extrabold">${roundThousand(r.debtAmount).toLocaleString()}đ</span>`
                };
            } else if (r.status === 'occupied') {
                if (parentRoom) {
                    theme = {
                        cardBg: "bg-purple-50/40 border-purple-200 shadow-sm hover:border-purple-400",
                        iconBg: "bg-purple-600 text-white shadow-md shadow-purple-200",
                        icon: "fa-link",
                        badgeBg: "bg-purple-100 text-purple-700",
                        badgeText: `Gộp → P.${parentRoom.roomNumber}`,
                        subText: `<span class="text-purple-700 font-bold truncate block">${parentRoom.tenantName || r.tenantName || 'Khách thuê'}</span>`
                    };
                } else {
                    theme = {
                        cardBg: "bg-indigo-50/30 border-indigo-200 shadow-sm hover:border-indigo-400",
                        iconBg: "bg-indigo-600 text-white shadow-md shadow-indigo-200",
                        icon: subRooms.length > 0 ? "fa-layer-group" : "fa-user-check",
                        badgeBg: subRooms.length > 0 ? "bg-indigo-600 text-white" : "bg-indigo-100 text-indigo-700",
                        badgeText: subRooms.length > 0 ? `Gộp ${subRooms.length + 1}P` : "Đang ở",
                        subText: `<span class="text-indigo-700 font-bold truncate block">${r.tenantName || 'Khách thuê'}</span>`
                    };
                }
            } else if (r.status === 'deposit') {
                theme = {
                    cardBg: "bg-amber-50/40 border-amber-300 shadow-sm",
                    iconBg: "bg-amber-500 text-white shadow-md shadow-amber-200",
                    icon: "fa-hand-holding-dollar",
                    badgeBg: "bg-amber-100 text-amber-800",
                    badgeText: "Đã cọc",
                    subText: `<span class="text-amber-700 font-bold truncate block">${r.booking?.name || 'Khách cọc'}</span>`
                };
            } else if (r.status === 'maintenance') {
                theme = {
                    cardBg: "bg-slate-100 border-slate-300 opacity-90",
                    iconBg: "bg-slate-300 text-slate-700",
                    icon: "fa-wrench",
                    badgeBg: "bg-slate-200 text-slate-700",
                    badgeText: "Bảo trì",
                    subText: `<span class="text-slate-500 font-medium">Đang sửa chữa</span>`
                };
            }

            return `
            <div onclick="openModal('detail', '${r.id}')" 
                class="group p-3.5 rounded-3xl border ${theme.cardBg} transition-all duration-200 active:scale-95 cursor-pointer flex flex-col justify-between h-[115px] relative">
                
                <div class="flex items-start justify-between">
                    <div class="flex items-center gap-2">
                        <div class="w-8 h-8 rounded-xl ${theme.iconBg} flex items-center justify-center text-xs transition-transform group-hover:scale-110">
                            <i class="fa-solid ${theme.icon}"></i>
                        </div>
                        <div>
                            <span class="text-base font-black text-slate-800 block leading-tight">P.${r.roomNumber}</span>
                            <span class="text-[9px] font-semibold text-slate-400">${r.zone || 'Khu vực'}</span>
                        </div>
                    </div>

                    <div class="flex items-center gap-1">
                        ${r.tenantTeleChatId && !parentRoom ? `<i class="fa-brands fa-telegram text-sky-500 text-xs" title="Đã liên kết Telegram"></i>` : ''}
                        <span class="text-[8px] font-black px-2 py-0.5 rounded-lg uppercase tracking-wider ${theme.badgeBg}">
                            ${theme.badgeText}
                        </span>
                    </div>
                </div>

                <div class="pt-2 border-t border-slate-100/80 flex items-center justify-between text-xs">
                    <div class="overflow-hidden pr-1">
                        ${theme.subText}
                    </div>
                    <div class="text-slate-300 group-hover:text-indigo-600 transition-colors">
                        <i class="fa-solid fa-chevron-right text-[10px]"></i>
                    </div>
                </div>

            </div>`;
        }).join('')}
        `;
    }).join('');
}

// --- 5. TÍNH TIỀN & CHỐT SỔ (CHỐT LẺ + CHỐT HÀNG LOẠT DẠNG BẢNG) ---
let currentFinanceMode = 'single'; // 'single' | 'batch'

function renderFinance() {
    const container = document.getElementById('view-finance'); 
    if (!container) return;
    
    const activeMainRooms = rooms.filter(r => r.status === 'occupied' && !r.mergedInto);
    const currentMonth = new Date().getMonth() + 1;
    const currentYear = new Date().getFullYear();

    container.innerHTML = `
        <div class="space-y-4 animate-in fade-in duration-300">
            <div class="flex items-center justify-between px-1">
                <div>
                    <h2 class="font-extrabold text-slate-800 text-base">Tính tiền & Chốt sổ</h2>
                    <p class="text-[10px] text-slate-400 font-semibold uppercase">Hỗ trợ chốt lẻ & ghi điện nước hàng loạt</p>
                </div>
                <button onclick="syncTelegramConnections(false)" class="bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 px-2.5 py-1.5 rounded-xl font-bold text-[10px] flex items-center gap-1">
                    <i class="fa-brands fa-telegram text-sky-500"></i> Đồng bộ Tele
                </button>
            </div>

            <div class="bg-white p-4 rounded-3xl shadow-sm border border-slate-200/80 space-y-4">
                <div class="grid grid-cols-2 gap-3">
                    <div class="space-y-1">
                        <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Tháng chốt sổ</label>
                        <select id="financeMonth" onchange="onFinancePeriodChange()" class="w-full p-2.5 bg-slate-50 rounded-2xl border border-slate-200/80 font-bold text-slate-700 text-xs outline-none">
                            ${[...Array(12).keys()].map(i => `<option value="${i+1}" ${i+1 === currentMonth ? 'selected' : ''}>Tháng ${i+1}</option>`).join('')}
                        </select>
                    </div>
                    <div class="space-y-1">
                        <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Năm</label>
                        <input type="number" id="financeYear" value="${currentYear}" onchange="onFinancePeriodChange()" class="w-full p-2.5 bg-slate-50 rounded-2xl border border-slate-200/80 font-bold text-slate-700 text-xs outline-none">
                    </div>
                </div>

                <!-- Chuyển chế độ Chốt lẻ / Chốt hàng loạt -->
                <div class="flex bg-slate-100 p-1 rounded-2xl gap-1 text-[11px] font-bold">
                    <button type="button" id="btn-fin-mode-single" onclick="switchFinanceMode('single')" class="flex-1 py-2 rounded-xl transition-all ${currentFinanceMode === 'single' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}">
                        <i class="fa-solid fa-door-closed mr-1"></i> Chốt lẻ từng phòng
                    </button>
                    <button type="button" id="btn-fin-mode-batch" onclick="switchFinanceMode('batch')" class="flex-1 py-2 rounded-xl transition-all ${currentFinanceMode === 'batch' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}">
                        <i class="fa-solid fa-table-list mr-1"></i> Ghi hàng loạt (${activeMainRooms.length})
                    </button>
                </div>

                <!-- KHUNG 1: CHỐT LẺ TỪNG PHÒNG -->
                <div id="fin-single-wrapper" class="${currentFinanceMode === 'single' ? '' : 'hidden'} space-y-3">
                    <div class="space-y-1">
                        <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Chọn phòng / Cụm phòng cần tính tiền</label>
                        <select id="selectRoomFinance" class="w-full p-3 bg-indigo-50/70 border border-indigo-100 rounded-2xl font-bold text-indigo-600 text-xs outline-none" onchange="renderSpecificRoomFinance(this.value)">
                            <option value="">-- Click để chọn phòng --</option>
                            ${activeMainRooms.map(r => {
                                const clusterLabel = getClusterRoomLabel(r);
                                const isMerged = clusterLabel.includes('+');
                                const hasTele = r.tenantTeleChatId ? ' ✈️' : '';
                                return `<option value="${r.id}">Phòng ${clusterLabel} ${isMerged ? '[Gộp]' : ''} - ${r.tenantName}${hasTele}</option>`;
                            }).join('')}
                        </select>
                    </div>
                    <div id="roomFinanceDetail" class="min-h-[5px]"></div>
                </div>

                <!-- KHUNG 2: BẢNG GHI ĐIỆN NƯỚC & CHỐT SỔ HÀNG LOẠT -->
                <div id="fin-batch-wrapper" class="${currentFinanceMode === 'batch' ? '' : 'hidden'}"></div>
            </div>
        </div>
    `;

    if (currentFinanceMode === 'batch') {
        renderBatchFinanceTable();
    }
}

window.switchFinanceMode = (mode) => {
    currentFinanceMode = mode;
    const btnSingle = document.getElementById('btn-fin-mode-single');
    const btnBatch = document.getElementById('btn-fin-mode-batch');
    const wrapSingle = document.getElementById('fin-single-wrapper');
    const wrapBatch = document.getElementById('fin-batch-wrapper');

    if (btnSingle) btnSingle.className = `flex-1 py-2 rounded-xl transition-all ${mode === 'single' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`;
    if (btnBatch) btnBatch.className = `flex-1 py-2 rounded-xl transition-all ${mode === 'batch' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`;
    if (wrapSingle) wrapSingle.classList.toggle('hidden', mode !== 'single');
    if (wrapBatch) wrapBatch.classList.toggle('hidden', mode !== 'batch');

    if (mode === 'batch') {
        renderBatchFinanceTable();
    }
};

window.onFinancePeriodChange = () => {
    if (currentFinanceMode === 'batch') {
        renderBatchFinanceTable();
    } else {
        const selId = document.getElementById('selectRoomFinance')?.value;
        if (selId) renderSpecificRoomFinance(selId);
    }
};

// Render Bảng ghi điện nước & chốt sổ hàng loạt
window.renderBatchFinanceTable = () => {
    const wrapBatch = document.getElementById('fin-batch-wrapper');
    if (!wrapBatch) return;

    const activeMainRooms = rooms.filter(r => r.status === 'occupied' && !r.mergedInto);
    if (activeMainRooms.length === 0) {
        wrapBatch.innerHTML = `<p class="text-xs text-slate-400 text-center py-6">Chưa có phòng nào đang cho thuê để chốt sổ.</p>`;
        return;
    }

    const month = parseInt(document.getElementById('financeMonth')?.value) || (new Date().getMonth() + 1);
    const year = parseInt(document.getElementById('financeYear')?.value) || new Date().getFullYear();
    const otherServices = Object.keys(config).filter(k => !isElectricOrWaterService(k));

    let defaultServicesTotal = 0;
    otherServices.forEach(k => { defaultServicesTotal += Number(config[k] || 0); });

    const rowsHTML = activeMainRooms.map(r => {
        const cluster = getRoomCluster(r);
        const clusterLabel = getClusterRoomLabel(r);
        const alreadyBilled = allBills.some(b => b.roomId === r.id && Number(b.month) === month && Number(b.year) === year);

        let baseRoomTotal = 0;
        let totalMembers = 0;
        cluster.forEach(rm => {
            baseRoomTotal += Number(rm.basePrice || 0);
            totalMembers += (Array.isArray(rm.members) && rm.members.length > 0) ? rm.members.length : 1;
        });

        const waterMode = r.waterCalcType || 'm3';
        const rateW = Number(r.waterRate || config.water || 15000);
        const lastW = Number(r.lastWater || 0);

        let defaultWaterCost = 0;
        let waterInputHTML = "";
        if (waterMode === 'person') {
            defaultWaterCost = totalMembers * rateW;
            waterInputHTML = `
                <div class="text-[10px] text-slate-500 font-semibold">${totalMembers} người × ${rateW.toLocaleString()}đ</div>
                <input type="number" id="batch-w-fixed-${r.id}" value="${defaultWaterCost}" oninput="recalcBatchRow('${r.id}')"
                    class="w-full mt-1 p-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-blue-600 outline-none">
            `;
        } else if (waterMode === 'room') {
            defaultWaterCost = cluster.length * rateW;
            waterInputHTML = `
                <div class="text-[10px] text-slate-500 font-semibold">Khoán ${cluster.length} phòng</div>
                <input type="number" id="batch-w-fixed-${r.id}" value="${defaultWaterCost}" oninput="recalcBatchRow('${r.id}')"
                    class="w-full mt-1 p-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-blue-600 outline-none">
            `;
        } else {
            waterInputHTML = `
                <div class="flex justify-between text-[9px] text-slate-400 font-bold">
                    <span>Nước cũ: ${lastW}</span>
                    <span id="batch-w-diff-${r.id}" class="text-blue-600">0 m³</span>
                </div>
                <input type="number" id="batch-w-new-${r.id}" data-old="${lastW}" data-rate="${rateW}" oninput="recalcBatchRow('${r.id}')"
                    placeholder="Số nước mới" class="w-full mt-1 p-1.5 bg-white border border-slate-200 rounded-lg text-xs font-black text-blue-600 outline-none">
            `;
        }

        const electricInputsHTML = cluster.map(rm => {
            const lastE = Number(rm.lastElectric || 0);
            const rateE = Number(rm.electricRate || config.electric || 3500);
            return `
                <div class="bg-white p-2 rounded-xl border border-slate-200/80">
                    <div class="flex justify-between text-[9px] text-slate-500 font-bold">
                        <span>Điện P.${rm.roomNumber} (Cũ: ${lastE})</span>
                        <span id="batch-e-diff-${rm.id}" class="text-amber-600">0 kWh</span>
                    </div>
                    <input type="number" id="batch-e-new-${rm.id}" data-main-id="${r.id}" data-room-id="${rm.id}" data-room-num="${rm.roomNumber}" data-old="${lastE}" data-rate="${rateE}"
                        oninput="recalcBatchRow('${r.id}')" placeholder="Nhập số điện mới..."
                        class="batch-elec-input-${r.id} w-full mt-1 p-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-black text-indigo-600 outline-none">
                </div>
            `;
        }).join('');

        return `
            <div id="batch-card-${r.id}" data-room-id="${r.id}" data-base-price="${baseRoomTotal}" data-water-mode="${waterMode}"
                class="batch-room-card p-3.5 rounded-2xl border ${alreadyBilled ? 'bg-emerald-50/30 border-emerald-200' : 'bg-slate-50 border-slate-200/90'} space-y-2.5 transition-all">
                
                <div class="flex items-center justify-between gap-2">
                    <label class="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" id="batch-check-${r.id}" ${alreadyBilled ? '' : 'checked'} onchange="recalcBatchGrandTotal()"
                            class="batch-select-cb w-4 h-4 text-indigo-600 rounded border-slate-300" value="${r.id}">
                        <div>
                            <div class="flex items-center gap-1.5">
                                <span class="text-xs font-black text-slate-800">P.${clusterLabel}</span>
                                <span class="text-[11px] font-bold text-slate-600">- ${r.tenantName || 'Khách thuê'}</span>
                                ${r.tenantTeleChatId ? `<i class="fa-brands fa-telegram text-sky-500 text-xs" title="Sẽ gửi Telegram"></i>` : ''}
                            </div>
                            <span class="text-[9px] text-slate-400 font-semibold">Tiền phòng: ${baseRoomTotal.toLocaleString()}đ • Dịch vụ: <span id="batch-srv-disp-${r.id}">${defaultServicesTotal.toLocaleString()}</span>đ</span>
                        </div>
                    </label>
                    <div class="text-right">
                        ${alreadyBilled ? `<span class="text-[8px] font-black uppercase bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded block mb-0.5">Đã chốt T${month}</span>` : ''}
                        <span id="batch-row-total-${r.id}" class="text-sm font-black text-indigo-600">${roundThousand(baseRoomTotal + defaultWaterCost + defaultServicesTotal).toLocaleString()}đ</span>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div class="space-y-1.5">${electricInputsHTML}</div>
                    <div class="bg-white p-2 rounded-xl border border-slate-200/80 flex flex-col justify-between">
                        ${waterInputHTML}
                    </div>
                </div>
            </div>
        `;
    }).join('');

    wrapBatch.innerHTML = `
        <div class="space-y-3 pt-1">
            <!-- Tùy chọn dịch vụ áp dụng chung -->
            <div class="bg-indigo-50/60 p-3 rounded-2xl border border-indigo-100 space-y-2">
                <div class="flex justify-between items-center">
                    <span class="text-[10px] font-extrabold uppercase text-indigo-800">Dịch vụ phụ trợ áp dụng cho các phòng:</span>
                    <button type="button" onclick="toggleAllBatchCheckboxes()" class="text-[10px] font-bold text-indigo-600 underline">Chọn / Bỏ chọn tất cả</button>
                </div>
                <div class="flex flex-wrap gap-2">
                    ${otherServices.length > 0 ? otherServices.map(k => `
                        <label class="inline-flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-xl border border-indigo-100 text-[10px] font-bold text-slate-700 cursor-pointer">
                            <input type="checkbox" checked onchange="recalcAllBatchRows()" class="batch-srv-cb w-3.5 h-3.5 text-indigo-600 rounded" data-key="${k}" data-val="${config[k]}">
                            <span class="uppercase">${k.replace(/_/g, ' ')} (${Number(config[k]).toLocaleString()}đ)</span>
                        </label>
                    `).join('') : '<span class="text-[10px] text-slate-400 italic">Không có dịch vụ phụ trợ</span>'}
                </div>
            </div>

            <div class="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                ${rowsHTML}
            </div>

            <div class="p-3.5 bg-slate-900 text-white rounded-2xl flex justify-between items-center shadow-md">
                <div>
                    <span class="text-[10px] font-bold text-slate-400 uppercase block">Tổng dự thu các phòng đã chọn</span>
                    <span id="batch-selected-count" class="text-[11px] font-semibold text-emerald-400">0 phòng được chọn</span>
                </div>
                <span id="batch-grand-total" class="text-lg font-black text-amber-400">0đ</span>
            </div>

            <div class="grid grid-cols-2 gap-2">
                <button type="button" onclick="submitBatchBills(false)" class="py-3.5 bg-amber-500 hover:bg-amber-600 text-white rounded-2xl font-black text-xs uppercase shadow-md active:scale-95 transition-all">
                    <i class="fa-solid fa-paper-plane mr-1"></i> Chốt Ghi Nợ & Gửi Tele
                </button>
                <button type="button" onclick="submitBatchBills(true)" class="py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-xs uppercase shadow-md active:scale-95 transition-all">
                    <i class="fa-solid fa-check-double mr-1"></i> Chốt Đã Thu Tất Cả
                </button>
            </div>
        </div>
    `;

    recalcAllBatchRows();
};

window.toggleAllBatchCheckboxes = () => {
    const cbs = document.querySelectorAll('.batch-select-cb');
    const anyUnchecked = Array.from(cbs).some(cb => !cb.checked);
    cbs.forEach(cb => { cb.checked = anyUnchecked; });
    recalcBatchGrandTotal();
};

window.recalcBatchRow = (mainRoomId) => {
    const card = document.getElementById(`batch-card-${mainRoomId}`);
    if (!card) return;

    const basePrice = Number(card.getAttribute('data-base-price')) || 0;
    const waterMode = card.getAttribute('data-water-mode') || 'm3';

    let eCost = 0;
    document.querySelectorAll(`.batch-elec-input-${mainRoomId}`).forEach(inp => {
        const subId = inp.getAttribute('data-room-id');
        const oldE = Number(inp.getAttribute('data-old')) || 0;
        const rateE = Number(inp.getAttribute('data-rate')) || 3500;
        const newE = inp.value !== "" ? Number(inp.value) : oldE;
        const diff = Math.max(0, newE - oldE);
        eCost += diff * rateE;

        const diffEl = document.getElementById(`batch-e-diff-${subId}`);
        if (diffEl) {
            diffEl.innerText = `${diff} kWh`;
            diffEl.className = (inp.value !== "" && Number(inp.value) < oldE) ? "text-rose-600 font-black" : "text-amber-600";
        }
    });

    let wCost = 0;
    if (waterMode === 'person' || waterMode === 'room') {
        wCost = Number(document.getElementById(`batch-w-fixed-${mainRoomId}`)?.value) || 0;
    } else {
        const wInp = document.getElementById(`batch-w-new-${mainRoomId}`);
        const oldW = Number(wInp?.getAttribute('data-old')) || 0;
        const rateW = Number(wInp?.getAttribute('data-rate')) || 15000;
        const newW = (wInp && wInp.value !== "") ? Number(wInp.value) : oldW;
        const diffW = Math.max(0, newW - oldW);
        wCost = diffW * rateW;

        const wDiffEl = document.getElementById(`batch-w-diff-${mainRoomId}`);
        if (wDiffEl) wDiffEl.innerText = `${diffW} m³`;
    }

    let srvTotal = 0;
    document.querySelectorAll('.batch-srv-cb:checked').forEach(cb => {
        srvTotal += Number(cb.getAttribute('data-val')) || 0;
    });

    const srvDisp = document.getElementById(`batch-srv-disp-${mainRoomId}`);
    if (srvDisp) srvDisp.innerText = srvTotal.toLocaleString();

    const rowTotal = roundThousand(basePrice + eCost + wCost + srvTotal);
    const totalEl = document.getElementById(`batch-row-total-${mainRoomId}`);
    if (totalEl) totalEl.innerText = `${rowTotal.toLocaleString()}đ`;

    recalcBatchGrandTotal();
};

window.recalcAllBatchRows = () => {
    document.querySelectorAll('.batch-room-card').forEach(card => {
        const rId = card.getAttribute('data-room-id');
        if (rId) recalcBatchRow(rId);
    });
};

window.recalcBatchGrandTotal = () => {
    let grand = 0;
    let count = 0;
    document.querySelectorAll('.batch-select-cb:checked').forEach(cb => {
        const rId = cb.value;
        const txt = document.getElementById(`batch-row-total-${rId}`)?.innerText || "0";
        const val = Number(txt.replace(/[^\d]/g, '')) || 0;
        grand += val;
        count++;
    });

    const cntEl = document.getElementById('batch-selected-count');
    const grandEl = document.getElementById('batch-grand-total');
    if (cntEl) cntEl.innerText = `${count} hộ/phòng được chọn`;
    if (grandEl) grandEl.innerText = `${grand.toLocaleString()}đ`;
};

window.submitBatchBills = async (isPaid) => {
    const selectedCbs = Array.from(document.querySelectorAll('.batch-select-cb:checked'));
    if (selectedCbs.length === 0) {
        return alert("Vui lòng tích chọn ít nhất 1 phòng để chốt sổ!");
    }

    const month = parseInt(document.getElementById('financeMonth').value);
    const year = parseInt(document.getElementById('financeYear').value);

    const servicesDetail = [];
    let totalServices = 0;
    document.querySelectorAll('.batch-srv-cb:checked').forEach(cb => {
        const key = cb.getAttribute('data-key');
        const val = Number(cb.getAttribute('data-val')) || 0;
        servicesDetail.push({ name: key, price: val });
        totalServices += val;
    });

    // Kiểm tra hợp lệ toàn bộ trước khi ghi
    const preparedList = [];
    for (const cb of selectedCbs) {
        const mainRoomId = cb.value;
        const r = rooms.find(rm => rm.id === mainRoomId);
        if (!r) continue;

        const cluster = getRoomCluster(r);
        const clusterLabel = getClusterRoomLabel(r);

        const electricMeters = [];
        let totalEUsage = 0;
        let totalECost = 0;

        const eInputs = document.querySelectorAll(`.batch-elec-input-${mainRoomId}`);
        for (const inp of eInputs) {
            const subId = inp.getAttribute('data-room-id');
            const subNum = inp.getAttribute('data-room-num');
            const oldVal = Number(inp.getAttribute('data-old')) || 0;
            const rateVal = Number(inp.getAttribute('data-rate')) || 3500;
            if (inp.value === "") {
                return alert(`Phòng ${subNum} chưa nhập chỉ số Điện mới!`);
            }
            const newVal = Number(inp.value);
            if (newVal < oldVal) {
                return alert(`Chỉ số điện mới của Phòng ${subNum} (${newVal}) nhỏ hơn số cũ (${oldVal})!`);
            }
            const usage = newVal - oldVal;
            const cost = usage * rateVal;
            totalEUsage += usage;
            totalECost += cost;
            electricMeters.push({ roomId: subId, roomNumber: subNum, old: oldVal, new: newVal, usage, rate: rateVal, cost });
        }

        const waterMode = r.waterCalcType || 'm3';
        const lastW = Number(r.lastWater || 0);
        let rateW = Number(r.waterRate || config.water || 15000);
        let diffW = 0;
        let waterCost = 0;
        let finalCurW = lastW;

        let totalMembers = 0;
        let baseRoomTotal = 0;
        cluster.forEach(rm => {
            baseRoomTotal += Number(rm.basePrice || 0);
            totalMembers += (Array.isArray(rm.members) && rm.members.length > 0) ? rm.members.length : 1;
        });

        if (waterMode === 'person' || waterMode === 'room') {
            waterCost = Number(document.getElementById(`batch-w-fixed-${mainRoomId}`)?.value) || 0;
        } else {
            const wInp = document.getElementById(`batch-w-new-${mainRoomId}`);
            if (!wInp || wInp.value === "") {
                return alert(`Phòng ${clusterLabel} chưa nhập chỉ số Nước mới!`);
            }
            finalCurW = Number(wInp.value);
            if (finalCurW < lastW) {
                return alert(`Chỉ số nước mới của Phòng ${clusterLabel} (${finalCurW}) nhỏ hơn số cũ (${lastW})!`);
            }
            diffW = finalCurW - lastW;
            waterCost = diffW * rateW;
        }

        const totalAmount = roundThousand(baseRoomTotal + totalECost + waterCost + totalServices);
        const primaryMeter = electricMeters[0] || { old: 0, new: 0, usage: 0, rate: 3500, cost: 0 };

        preparedList.push({
            mainRoom: r,
            electricMeters,
            waterMode,
            finalCurW,
            billData: {
                roomId: mainRoomId,
                roomNumber: clusterLabel,
                mergedRoomIds: cluster.map(rm => rm.id),
                roomBreakdown: cluster.map(rm => ({ roomNumber: rm.roomNumber, basePrice: Number(rm.basePrice || 0) })),
                tenantName: r.tenantName || 'Khách thuê',
                tenantPhone: r.tenantPhone || '',
                month,
                year,
                basePrice: baseRoomTotal,
                roomAmount: baseRoomTotal,
                electric: {
                    old: primaryMeter.old,
                    new: primaryMeter.new,
                    usage: totalEUsage,
                    rate: primaryMeter.rate,
                    cost: totalECost,
                    meters: electricMeters
                },
                water: {
                    type: waterMode,
                    old: lastW,
                    new: finalCurW,
                    usage: diffW,
                    rate: rateW,
                    cost: waterCost,
                    note: waterMode === 'person' ? `${totalMembers} người` : (waterMode === 'room' ? `Khoán ${cluster.length} phòng` : `${diffW} m³`)
                },
                services: servicesDetail,
                servicesAmount: totalServices,
                discount: 0,
                prepaidMonths: 1,
                totalAmount,
                status: isPaid ? 'paid' : 'unpaid',
                timestamp: Date.now()
            }
        });
    }

    if (!confirm(`Xác nhận chốt sổ đồng loạt cho ${preparedList.length} hộ/phòng (Tháng ${month}/${year})?`)) return;

    let teleSentCount = 0;
    try {
        for (const item of preparedList) {
            await push(ref(db, `bills/${year}/${month}`), item.billData);

            const startDate = item.mainRoom.checkInDate ? new Date(item.mainRoom.checkInDate) : new Date(year, month - 1, 1);
            let nextPayDate = new Date(year, month - 1, startDate.getDate());
            nextPayDate.setMonth(nextPayDate.getMonth() + 1);
            const nextPayStr = nextPayDate.toISOString().split('T')[0];

            for (const meter of item.electricMeters) {
                const isMain = (meter.roomId === item.mainRoom.id);
                const updates = {
                    lastElectric: meter.new,
                    nextPaymentDate: nextPayStr,
                    debtAmount: isMain ? (isPaid ? 0 : item.billData.totalAmount) : 0,
                    debtMonth: isMain ? (isPaid ? null : month) : null
                };
                if (isMain && item.waterMode === 'm3') {
                    updates.lastWater = item.finalCurW;
                }
                await update(ref(db, `rooms/${meter.roomId}`), updates);
            }

            const sent = await sendTelegramBillToTenant(item.mainRoom, item.billData);
            if (sent) teleSentCount++;
        }

        alert(`🎉 Đã chốt sổ thành công ${preparedList.length} phòng!\n✈️ Đã tự động gửi thông báo Telegram tới ${teleSentCount} khách thuê đã liên kết.`);
        renderFinance();
    } catch (e) {
        alert("Lỗi khi chốt hàng loạt: " + e.message);
    }
};

window.renderSpecificRoomFinance = (id) => {
    const detailContainer = document.getElementById('roomFinanceDetail');
    if (!id) { detailContainer.innerHTML = ''; return; }
    
    const r = rooms.find(room => room.id === id);
    if (!r) return;

    const cluster = getRoomCluster(r);
    const isMerged = cluster.length > 1;

    const month = parseInt(document.getElementById('financeMonth').value) || (new Date().getMonth() + 1);
    const year = parseInt(document.getElementById('financeYear').value) || new Date().getFullYear();
    const daysInMonth = new Date(year, month, 0).getDate();

    let totalFirstMonthPrice = 0;
    let totalBaseClusterPrice = 0;
    let prorateNotes = [];

    cluster.forEach(rm => {
        const rmBase = Number(rm.basePrice) || 0;
        totalBaseClusterPrice += rmBase;

        const rmStart = rm.checkInDate ? new Date(rm.checkInDate) : new Date(year, month - 1, 1);
        if (rmStart.getMonth() + 1 === month && rmStart.getFullYear() === year && rmStart.getDate() > 1) {
            const stayDays = daysInMonth - rmStart.getDate() + 1;
            const prorated = roundThousand((rmBase / daysInMonth) * stayDays);
            totalFirstMonthPrice += prorated;
            prorateNotes.push(`P.${rm.roomNumber} (${stayDays} ngày)`);
        } else {
            totalFirstMonthPrice += rmBase;
        }
    });

    const waterCalcType = r.waterCalcType || 'm3';
    const otherServices = Object.keys(config).filter(k => !isElectricOrWaterService(k));

    const electricCardsHTML = cluster.map((rm) => {
        const lastE = Number(rm.lastElectric || 0);
        const rateElectric = Number(rm.electricRate || config.electric || config.gia_dien || config.dien || 3500);
        return `
            <div class="bg-slate-50 p-3 rounded-2xl border border-slate-200/80 space-y-1.5">
                <div class="flex justify-between items-center text-[10px] text-slate-600 font-bold uppercase">
                    <span><i class="fa-solid fa-bolt text-amber-500 mr-1"></i>Điện P.${rm.roomNumber} (Cũ: ${lastE})</span>
                    <span id="diff-e-badge-${rm.id}" class="text-indigo-600 font-extrabold">0 kWh</span>
                </div>
                <input type="number" id="cur-e-${rm.id}" data-room-id="${rm.id}" data-room-num="${rm.roomNumber}" data-old="${lastE}" data-rate="${rateElectric}" oninput="updateLiveTotal('${id}')" 
                    class="fin-electric-input w-full p-2.5 bg-white rounded-xl border border-slate-200 font-black text-indigo-600 text-sm outline-none" placeholder="Nhập số điện mới P.${rm.roomNumber}">
                <div class="flex justify-between text-[10px] text-slate-400 font-semibold pt-0.5">
                    <span>${rateElectric.toLocaleString()}đ/kWh</span>
                    <span id="cost-e-display-${rm.id}" class="font-extrabold text-slate-700">0đ</span>
                </div>
            </div>
        `;
    }).join('');

    detailContainer.innerHTML = `
        <div class="mt-4 pt-4 border-t border-slate-100 space-y-4 animate-in fade-in">
            ${isMerged ? `
                <div class="bg-purple-50 border border-purple-200 p-3 rounded-2xl flex items-center justify-between text-xs">
                    <div class="flex items-center gap-2">
                        <i class="fa-solid fa-layer-group text-purple-600"></i>
                        <div>
                            <span class="font-black text-purple-900 block">Hóa đơn gộp ${cluster.length} phòng: P.${getClusterRoomLabel(r)}</span>
                            <span class="text-[10px] text-purple-600 font-semibold">${cluster.map(rm => `P.${rm.roomNumber}: ${Number(rm.basePrice || 0).toLocaleString()}đ`).join(' • ')}</span>
                        </div>
                    </div>
                </div>
            ` : ''}

            ${r.tenantTeleChatId ? `
                <div class="bg-sky-50 border border-sky-200 px-3 py-2 rounded-2xl flex items-center justify-between text-[11px] text-sky-800">
                    <span class="font-bold flex items-center gap-1.5"><i class="fa-brands fa-telegram text-sky-500 text-sm"></i> Sẽ tự động gửi hóa đơn qua @NexaHouse_Bot</span>
                    <span class="text-[10px] font-mono bg-white px-2 py-0.5 rounded border border-sky-200">${r.tenantTeleChatId}</span>
                </div>
            ` : ''}

            <div class="bg-gradient-to-r from-indigo-600 to-blue-600 p-4 rounded-2xl text-white shadow-md space-y-3">
                <div class="flex justify-between items-center">
                    <div>
                        <p class="text-[10px] font-semibold opacity-90 uppercase">Số tháng thanh toán</p>
                        <input type="number" id="prepaidMonths" value="1" min="1" oninput="updateLiveTotal('${id}')"
                            class="w-16 p-1.5 bg-white/20 rounded-xl border-none font-bold text-center text-white outline-none mt-0.5">
                    </div>
                    <div class="text-right">
                        <div class="flex items-center justify-end gap-1 flex-wrap">
                            <p class="text-[10px] font-semibold opacity-80 uppercase">Tiền phòng (T${month}/${year})</p>
                            ${prorateNotes.length > 0 ? `<span class="text-[8px] bg-amber-400 text-slate-900 font-extrabold px-1.5 py-0.2 rounded">Tính lẻ: ${prorateNotes.join(', ')}</span>` : ''}
                        </div>
                        <p id="display-first-month" data-first="${totalFirstMonthPrice}" data-base="${totalBaseClusterPrice}" class="text-lg font-black mt-0.5">
                            ${totalFirstMonthPrice.toLocaleString()}đ
                        </p>
                    </div>
                </div>

                <div class="pt-2 border-t border-white/20 flex justify-between items-center">
                    <label class="text-[10px] font-semibold uppercase text-amber-200">Giảm trừ trực tiếp</label>
                    <div class="flex items-center gap-1.5">
                        <input type="number" id="discountAmount" value="0" oninput="updateLiveTotal('${id}')"
                            class="w-24 p-1.5 bg-white/20 rounded-xl border-none font-bold text-right text-white outline-none" placeholder="0">
                        <span class="text-xs font-semibold">đ</span>
                    </div>
                </div>
            </div>

            <div class="space-y-2">
                <span class="text-[10px] font-extrabold uppercase text-slate-400 ml-1">Chỉ số đồng hồ điện (${cluster.length} đồng hồ)</span>
                <div class="${isMerged ? 'space-y-2.5' : ''}">
                    ${electricCardsHTML}
                </div>
            </div>

            <div class="bg-slate-50 p-3 rounded-2xl border border-slate-200/80 space-y-1.5">
                <div class="flex justify-between items-center text-[10px] text-slate-500 font-bold uppercase">
                    <span><i class="fa-solid fa-droplet text-blue-500 mr-1"></i>Tiền Nước</span>
                    <select id="fin-water-type" onchange="changeFinanceWaterMode('${id}', this.value)" class="bg-blue-100/80 text-blue-700 text-[9px] font-extrabold px-1.5 py-0.5 rounded-lg outline-none cursor-pointer">
                        <option value="m3" ${waterCalcType === 'm3' ? 'selected' : ''}>Theo m³</option>
                        <option value="person" ${waterCalcType === 'person' ? 'selected' : ''}>Theo người</option>
                        <option value="room" ${waterCalcType === 'room' ? 'selected' : ''}>Khoán cố định</option>
                    </select>
                </div>
                <div id="fin-water-body"></div>
            </div>

            <div class="space-y-1.5">
                <span class="text-[10px] font-extrabold uppercase text-slate-400 ml-1">Dịch vụ phụ trợ</span>
                <div id="serviceList" class="grid grid-cols-2 gap-2">
                    ${otherServices.length > 0 ? otherServices.map(key => `
                        <label class="flex flex-col p-2.5 bg-slate-50 border border-slate-200/70 rounded-xl cursor-pointer hover:bg-slate-100 transition-all">
                            <div class="flex items-center gap-2 mb-1">
                                <input type="checkbox" checked onchange="updateLiveTotal('${id}')" class="service-check w-4 h-4 text-indigo-600 rounded-md border-slate-300" data-key="${key}" data-val="${config[key]}">
                                <span class="text-[10px] font-bold text-slate-700 uppercase truncate">${key.replace(/_/g, ' ')}</span>
                            </div>
                            <span class="text-xs font-bold text-indigo-600">${Number(config[key] || 0).toLocaleString()}đ</span>
                        </label>
                    `).join('') : '<p class="text-[11px] text-slate-400 col-span-2 italic text-center py-2">Không có dịch vụ phát sinh</p>'}
                </div>
            </div>

            <div class="p-4 bg-slate-100 rounded-2xl flex justify-between items-center">
                <div>
                    <span class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Tổng cộng tháng</span>
                    <span class="text-[9px] text-slate-400 font-medium">(Đã làm tròn hàng nghìn)</span>
                </div>
                <span id="liveTotal" class="text-xl font-black text-indigo-600">0đ</span>
            </div>

            <div class="grid grid-cols-2 gap-2 pt-1">
                <button onclick="finalizeBill('${id}', false)" class="py-3 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl font-bold text-xs uppercase active:scale-95 transition-all">
                    <i class="fa-solid fa-clock mr-1"></i> Ghi nợ
                </button>
                <button onclick="finalizeBill('${id}', true)" class="py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs uppercase shadow-md shadow-indigo-100 active:scale-95 transition-all">
                    <i class="fa-solid fa-check mr-1"></i> Thu tiền
                </button>
            </div>
        </div>
    `;

    changeFinanceWaterMode(id, waterCalcType);
};

window.changeFinanceWaterMode = (roomId, mode) => {
    const r = rooms.find(room => room.id === roomId);
    const body = document.getElementById('fin-water-body');
    if (!r || !body) return;

    const cluster = getRoomCluster(r);
    const lastW = Number(r.lastWater || 0);
    const rateWater = Number(r.waterRate || config.water || config.gia_nuoc || config.nuoc || 15000);
    
    let totalMembers = 0;
    cluster.forEach(rm => {
        totalMembers += (Array.isArray(rm.members) && rm.members.length > 0) ? rm.members.length : 1;
    });

    if (mode === 'person') {
        const defaultTotal = totalMembers * rateWater;
        body.innerHTML = `
            <div class="space-y-1">
                <input type="number" id="cur-w-fixed" value="${defaultTotal}" oninput="updateLiveTotal('${roomId}')" 
                    class="w-full p-2.5 bg-white rounded-xl border border-slate-200 font-black text-blue-600 text-sm outline-none" placeholder="Nhập tiền nước">
                <div class="flex justify-between text-[10px] text-slate-400 font-semibold pt-0.5">
                    <span>${totalMembers} người × ${rateWater.toLocaleString()}đ</span>
                    <span id="cost-w-display" class="font-extrabold text-slate-700">${defaultTotal.toLocaleString()}đ</span>
                </div>
            </div>
        `;
    } else if (mode === 'room') {
        const defaultTotal = rateWater * cluster.length;
        body.innerHTML = `
            <div class="space-y-1">
                <input type="number" id="cur-w-fixed" value="${defaultTotal}" oninput="updateLiveTotal('${roomId}')" 
                    class="w-full p-2.5 bg-white rounded-xl border border-slate-200 font-black text-blue-600 text-sm outline-none" placeholder="Nhập tiền nước">
                <div class="flex justify-between text-[10px] text-slate-400 font-semibold pt-0.5">
                    <span>Khoán ${cluster.length} phòng × ${rateWater.toLocaleString()}đ</span>
                    <span id="cost-w-display" class="font-extrabold text-slate-700">${defaultTotal.toLocaleString()}đ</span>
                </div>
            </div>
        `;
    } else {
        body.innerHTML = `
            <div class="space-y-1">
                <div class="flex justify-between text-[9px] text-slate-400 font-bold">
                    <span>Cũ: ${lastW}</span>
                    <span id="diff-w-badge" class="text-blue-600">0 m³</span>
                </div>
                <input type="number" id="cur-w" data-old="${lastW}" data-rate="${rateWater}" oninput="updateLiveTotal('${roomId}')" 
                    class="w-full p-2 bg-white rounded-xl border border-slate-200 font-black text-blue-600 text-sm outline-none" placeholder="Nhập số nước mới">
                <div class="flex justify-between items-center text-[10px] text-slate-400 font-semibold pt-0.5">
                    <div class="flex items-center gap-0.5">
                        <input type="number" id="fin-w-rate" value="${rateWater}" oninput="updateLiveTotal('${roomId}')" class="w-14 bg-white border border-slate-200 rounded px-1 py-0.5 text-[10px] font-bold text-slate-700 outline-none">
                        <span>đ/m³</span>
                    </div>
                    <span id="cost-w-display" class="font-extrabold text-slate-700">0đ</span>
                </div>
            </div>
        `;
    }
    updateLiveTotal(roomId);
};

window.updateLiveTotal = (roomId) => {
    const r = rooms.find(room => room.id === roomId);
    if (!r) return;

    const prepaidMonths = Math.max(1, Number(document.getElementById('prepaidMonths')?.value) || 1);
    const discount = Number(document.getElementById('discountAmount')?.value) || 0;
    
    let totalECost = 0;
    document.querySelectorAll('.fin-electric-input').forEach(elE => {
        const subId = elE.getAttribute('data-room-id');
        const lastE = Number(elE.getAttribute('data-old') || 0);
        const rateE = Number(elE.getAttribute('data-rate') || 3500);
        const curEVal = elE.value;
        const curE = (curEVal !== "" && curEVal !== undefined) ? Number(curEVal) : lastE;
        const diffE = Math.max(0, curE - lastE);
        const eCost = diffE * rateE;
        totalECost += eCost;

        const diffBadge = document.getElementById(`diff-e-badge-${subId}`);
        const costDisp = document.getElementById(`cost-e-display-${subId}`);
        if (diffBadge) diffBadge.innerText = `${diffE} kWh`;
        if (costDisp) costDisp.innerText = `${eCost.toLocaleString()}đ`;
    });

    const mode = document.getElementById('fin-water-type')?.value || 'm3';
    let wCost = 0;

    if (mode === 'person' || mode === 'room') {
        wCost = Number(document.getElementById('cur-w-fixed')?.value) || 0;
    } else {
        const elW = document.getElementById('cur-w');
        const lastW = Number(elW?.getAttribute('data-old') || 0);
        const rateW = Number(document.getElementById('fin-w-rate')?.value ?? elW?.getAttribute('data-rate') ?? r.waterRate ?? 15000);
        const curWVal = elW?.value;
        const curW = (curWVal !== "" && curWVal !== undefined) ? Number(curWVal) : lastW;
        const diffW = Math.max(0, curW - lastW);
        wCost = diffW * rateW;

        const diffWBadge = document.getElementById('diff-w-badge');
        if (diffWBadge) diffWBadge.innerText = `${diffW} m³`;
    }

    const costWDisplay = document.getElementById('cost-w-display');
    if (costWDisplay) costWDisplay.innerText = `${wCost.toLocaleString()}đ`;

    const displayEl = document.getElementById('display-first-month');
    const firstMonthPrice = Number(displayEl?.getAttribute('data-first')) || 0;
    const basePrice = Number(displayEl?.getAttribute('data-base')) || 0;
    const roomTotal = firstMonthPrice + (basePrice * (prepaidMonths - 1));

    let servicesTotal = 0;
    document.querySelectorAll('.service-check:checked').forEach(cb => {
        servicesTotal += Number(cb.getAttribute('data-val')) || 0;
    });

    const rawTotal = (roomTotal + totalECost + wCost + servicesTotal) - discount;
    const finalTotal = roundThousand(rawTotal);
    
    const liveTotalEl = document.getElementById('liveTotal');
    if (liveTotalEl) liveTotalEl.innerText = finalTotal.toLocaleString() + 'đ';
};

window.finalizeBill = async (roomId, isPaid) => {
    const r = rooms.find(room => room.id === roomId);
    if (!r) return;

    const cluster = getRoomCluster(r);
    const clusterLabel = getClusterRoomLabel(r);

    const electricMeters = [];
    let totalElectricUsage = 0;
    let totalElectricCost = 0;

    const electricInputs = document.querySelectorAll('.fin-electric-input');
    for (const elE of electricInputs) {
        const subId = elE.getAttribute('data-room-id');
        const subNum = elE.getAttribute('data-room-num');
        const oldVal = Number(elE.getAttribute('data-old') || 0);
        const rateVal = Number(elE.getAttribute('data-rate') || 3500);
        const newValStr = elE.value;

        if (newValStr === "") {
            return alert(`Vui lòng nhập chỉ số Điện mới cho Phòng ${subNum}!`);
        }
        const newVal = Number(newValStr);
        if (newVal < oldVal) {
            return alert(`Chỉ số điện mới của Phòng ${subNum} (${newVal}) không được nhỏ hơn chỉ số cũ (${oldVal})!`);
        }

        const usage = newVal - oldVal;
        const cost = usage * rateVal;
        totalElectricUsage += usage;
        totalElectricCost += cost;

        electricMeters.push({
            roomId: subId,
            roomNumber: subNum,
            old: oldVal,
            new: newVal,
            usage,
            rate: rateVal,
            cost
        });
    }

    const month = parseInt(document.getElementById('financeMonth').value);
    const year = parseInt(document.getElementById('financeYear').value);
    const prepaidMonths = Math.max(1, Number(document.getElementById('prepaidMonths').value) || 1);
    const discount = Number(document.getElementById('discountAmount').value) || 0;

    const lastW = Number(r.lastWater || 0);
    const waterCalcType = document.getElementById('fin-water-type')?.value || r.waterCalcType || 'm3';
    
    let totalMembers = 0;
    cluster.forEach(rm => {
        totalMembers += (Array.isArray(rm.members) && rm.members.length > 0) ? rm.members.length : 1;
    });

    let diffW = 0;
    let waterCost = 0;
    let finalCurW = lastW;
    let finalRateW = Number(r.waterRate || config.water || config.gia_nuoc || 15000);

    if (waterCalcType === 'person' || waterCalcType === 'room') {
        waterCost = Number(document.getElementById('cur-w-fixed')?.value) || 0;
        finalRateW = waterCalcType === 'person' && totalMembers > 0 ? Math.round(waterCost / totalMembers) : waterCost;
    } else {
        const curWVal = document.getElementById('cur-w')?.value;
        if (curWVal === "") return alert("Vui lòng nhập chỉ số Nước mới!");
        finalCurW = Number(curWVal);
        if (finalCurW < lastW) {
            return alert(`Chỉ số nước mới (${finalCurW}) không được nhỏ hơn chỉ số cũ (${lastW})!`);
        }
        finalRateW = Number(document.getElementById('fin-w-rate')?.value ?? finalRateW);
        diffW = finalCurW - lastW;
        waterCost = diffW * finalRateW;
    }
    
    const displayEl = document.getElementById('display-first-month');
    const firstMonthPrice = Number(displayEl?.getAttribute('data-first')) || 0;
    const basePrice = Number(displayEl?.getAttribute('data-base')) || 0;
    const totalRoomPrice = firstMonthPrice + (basePrice * (prepaidMonths - 1));

    const servicesDetail = [];
    let totalServices = 0;
    document.querySelectorAll('.service-check:checked').forEach(cb => {
        const key = cb.getAttribute('data-key');
        if (isElectricOrWaterService(key)) return;
        const val = Number(cb.getAttribute('data-val')) || 0;
        servicesDetail.push({ name: key, price: val });
        totalServices += val;
    });

    const rawTotal = (totalRoomPrice + totalElectricCost + waterCost + totalServices) - discount;
    const totalAmount = roundThousand(rawTotal);

    const primaryMeter = electricMeters[0] || { old: 0, new: 0, usage: 0, rate: 3500, cost: 0 };

    const billData = {
        roomId, 
        roomNumber: clusterLabel,
        mergedRoomIds: cluster.map(rm => rm.id),
        roomBreakdown: cluster.map(rm => ({ roomNumber: rm.roomNumber, basePrice: Number(rm.basePrice || 0) })),
        tenantName: r.tenantName || 'Khách thuê',
        tenantPhone: r.tenantPhone || '',
        month, 
        year, 
        basePrice,
        roomAmount: totalRoomPrice,
        electric: { 
            old: primaryMeter.old, 
            new: primaryMeter.new, 
            usage: totalElectricUsage, 
            rate: primaryMeter.rate, 
            cost: totalElectricCost,
            meters: electricMeters
        },
        water: { 
            type: waterCalcType,
            old: lastW, 
            new: finalCurW, 
            usage: diffW, 
            rate: finalRateW, 
            cost: waterCost,
            note: waterCalcType === 'person' ? `${totalMembers} người` : (waterCalcType === 'room' ? `Khoán ${cluster.length} phòng` : `${diffW} m³`)
        },
        services: servicesDetail,
        servicesAmount: totalServices,
        discount,
        prepaidMonths,
        totalAmount, 
        status: isPaid ? 'paid' : 'unpaid',
        timestamp: Date.now()
    };

    try {
        const newBillRef = await push(ref(db, `bills/${year}/${month}`), billData);
        
        const startDate = r.checkInDate ? new Date(r.checkInDate) : new Date(year, month - 1, 1);
        let nextPayDate = new Date(year, month - 1, startDate.getDate());
        nextPayDate.setMonth(nextPayDate.getMonth() + prepaidMonths);
        const nextPayStr = nextPayDate.toISOString().split('T')[0];

        for (const meter of electricMeters) {
            const isMain = (meter.roomId === roomId);
            const updates = {
                lastElectric: meter.new,
                nextPaymentDate: nextPayStr,
                debtAmount: isMain ? (isPaid ? 0 : totalAmount) : 0,
                debtMonth: isMain ? (isPaid ? null : month) : null
            };
            if (isMain && waterCalcType === 'm3') {
                updates.lastWater = finalCurW;
            }
            await update(ref(db, `rooms/${meter.roomId}`), updates);
        }

        const sentTele = await sendTelegramBillToTenant(r, billData);
        const teleNotice = sentTele
            ? "\n✈️ Đã tự động gửi thông báo hóa đơn qua @NexaHouse_Bot tới Telegram của khách!"
            : "";

        alert(`Đã ${isPaid ? 'thu tiền' : 'lưu nợ'} P.${clusterLabel} (${totalAmount.toLocaleString()}đ) thành công!${teleNotice}`);
        renderFinance();
        if (newBillRef && newBillRef.key) {
            viewBillDetailModal(year, month, newBillRef.key, false);
        }
    } catch (e) {
        alert("Lỗi lưu dữ liệu: " + e.message);
    }
};

// --- 6. QUẢN LÝ HÓA ĐƠN & PHIẾU THU ẢNH TÍCH HỢP MÃ VIETQR ĐỘNG (TAB 4) ---
window.setQuickFilter = (type) => {
    const now = new Date();
    const btnThisMonth = document.getElementById('btn-flt-thisMonth');
    const btnUnpaid = document.getElementById('btn-flt-unpaid');
    const btnAll = document.getElementById('btn-flt-all');

    if (btnThisMonth) btnThisMonth.className = "py-2 bg-slate-100 text-slate-600 rounded-xl text-[10px] font-bold uppercase transition-all";
    if (btnUnpaid) btnUnpaid.className = "py-2 bg-slate-100 text-slate-600 rounded-xl text-[10px] font-bold uppercase transition-all";
    if (btnAll) btnAll.className = "py-2 bg-slate-100 text-slate-600 rounded-xl text-[10px] font-bold uppercase transition-all";

    if (type === 'thisMonth') {
        if (btnThisMonth) btnThisMonth.className = "py-2 bg-indigo-50 text-indigo-600 rounded-xl text-[10px] font-bold uppercase transition-all";
        const mSelect = document.getElementById('billFilterMonth');
        if (mSelect) mSelect.value = (now.getMonth() + 1).toString();
        const sSelect = document.getElementById('billFilterStatus');
        if (sSelect) sSelect.value = "";
    } else if (type === 'unpaid') {
        if (btnUnpaid) btnUnpaid.className = "py-2 bg-rose-50 text-rose-600 rounded-xl text-[10px] font-bold uppercase transition-all";
        const sSelect = document.getElementById('billFilterStatus');
        if (sSelect) sSelect.value = "unpaid";
        const mSelect = document.getElementById('billFilterMonth');
        if (mSelect) mSelect.value = "";
    } else if (type === 'all') {
        if (btnAll) btnAll.className = "py-2 bg-indigo-50 text-indigo-600 rounded-xl text-[10px] font-bold uppercase transition-all";
        const mSelect = document.getElementById('billFilterMonth');
        if (mSelect) mSelect.value = "";
        const sSelect = document.getElementById('billFilterStatus');
        if (sSelect) sSelect.value = "";
    }
    filterBills();
};

window.filterBills = () => {
    const keyword = (document.getElementById('searchBill')?.value || '').toLowerCase();
    const filterMonth = document.getElementById('billFilterMonth')?.value;
    const filterStatus = document.getElementById('billFilterStatus')?.value;
    const container = document.getElementById('tenantList');
    if (!container) return;

    const filtered = allBills.filter(b => {
        const matchKeyword = (b.tenantName || '').toLowerCase().includes(keyword) || (b.roomNumber || '').toString().toLowerCase().includes(keyword);
        const matchMonth = !filterMonth || b.month.toString() === filterMonth;
        const matchStatus = !filterStatus || b.status === filterStatus;
        return matchKeyword && matchMonth && matchStatus;
    });

    if (filtered.length === 0) {
        container.innerHTML = `
            <div class="bg-white p-8 rounded-3xl border border-slate-200/80 text-center space-y-2">
                <i class="fa-solid fa-receipt text-slate-300 text-3xl"></i>
                <p class="text-xs font-bold text-slate-400 uppercase">Không tìm thấy hóa đơn phù hợp</p>
            </div>
        `;
        return;
    }

    container.innerHTML = filtered.map(b => {
        const isPaid = b.status === 'paid';
        const dateStr = new Date(b.timestamp).toLocaleDateString('vi-VN');
        const roundedTotal = roundThousand(b.totalAmount);
        
        let waterUsageText = '---';
        if (b.water) {
            if (b.water.type === 'person') waterUsageText = 'Theo người';
            else if (b.water.type === 'room') waterUsageText = 'Khoán';
            else waterUsageText = `${b.water.usage} m³`;
        }

        return `
        <div class="bg-white p-4 rounded-3xl shadow-sm border border-slate-200/80 space-y-3 hover:border-indigo-200 transition-all">
            <div class="flex justify-between items-start">
                <div class="flex items-center gap-2.5">
                    <div class="w-10 h-10 ${isPaid ? 'bg-emerald-50 text-emerald-600 border border-emerald-200' : 'bg-rose-50 text-rose-600 border border-rose-200'} rounded-2xl flex items-center justify-center text-sm shadow-inner">
                        <i class="fa-solid ${isPaid ? 'fa-check' : 'fa-clock'}"></i>
                    </div>
                    <div>
                        <h4 class="font-black text-slate-800 text-xs uppercase tracking-tight">Phòng ${b.roomNumber} - ${b.tenantName}</h4>
                        <p class="text-[10px] text-slate-400 font-semibold">Kỳ: Tháng ${b.month}/${b.year} • Ngày lập: ${dateStr}</p>
                    </div>
                </div>
                <div class="text-right">
                    <span class="text-sm font-black ${isPaid ? 'text-emerald-600' : 'text-rose-600'} block">
                        ${roundedTotal.toLocaleString()}đ
                    </span>
                    <span class="text-[8px] font-black px-2 py-0.5 rounded-md uppercase tracking-wider ${isPaid ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">
                        ${isPaid ? 'Đã thanh toán' : 'Chưa thanh toán'}
                    </span>
                </div>
            </div>

            <div class="grid grid-cols-3 gap-1 py-2 px-3 bg-slate-50 rounded-2xl text-[10px] text-slate-500 font-semibold border border-slate-100">
                <div>Phòng: <span class="text-slate-800 font-bold">${Number(b.roomAmount || b.basePrice || 0).toLocaleString()}đ</span></div>
                <div>Điện: <span class="text-slate-800 font-bold">${b.electric ? `${b.electric.usage} kWh` : '---'}</span></div>
                <div>Nước: <span class="text-slate-800 font-bold">${waterUsageText}</span></div>
            </div>

            <div class="flex items-center gap-1.5 pt-1 border-t border-slate-100 text-xs font-bold">
                <button onclick="viewBillDetailModal('${b.year}', '${b.month}', '${b.id}')" class="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl flex items-center justify-center gap-1 transition-all">
                    <i class="fa-solid fa-qrcode text-indigo-500"></i> Phiếu thu QR
                </button>
                
                ${!isPaid ? `
                    <button onclick="payQuick('${b.year}', '${b.month}', '${b.id}')" class="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl flex items-center justify-center gap-1 shadow-sm shadow-emerald-100 active:scale-95 transition-all">
                        <i class="fa-solid fa-dollar-sign"></i> Thu
                    </button>
                ` : `
                    <button onclick="viewBillDetailModal('${b.year}', '${b.month}', '${b.id}', true)" class="flex-1 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded-xl flex items-center justify-center gap-1 transition-all">
                        <i class="fa-solid fa-share-nodes"></i> Gửi ảnh
                    </button>
                `}

                <button onclick="openEditBillModal('${b.year}', '${b.month}', '${b.id}')" title="Sửa hóa đơn" class="w-9 h-9 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 rounded-xl flex items-center justify-center active:scale-90 transition-all">
                    <i class="fa-solid fa-pen-to-square text-xs"></i>
                </button>
                <button onclick="deleteBill('${b.year}', '${b.month}', '${b.id}')" title="Xóa hóa đơn" class="w-9 h-9 bg-rose-50 hover:bg-rose-100 text-rose-500 rounded-xl flex items-center justify-center active:scale-90 transition-all">
                    <i class="fa-solid fa-trash text-xs"></i>
                </button>
            </div>
        </div>
        `;
    }).join('');
};

window.viewBillDetailModal = (year, month, billId, autoExport = false) => {
    const bill = allBills.find(b => b.id === billId);
    if (!bill) return;

    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    const e = bill.electric || { old: 0, new: 0, usage: 0, cost: 0, rate: 0 };
    const w = bill.water || { old: 0, new: 0, usage: 0, cost: 0, rate: 0, type: 'm3' };
    const services = Array.isArray(bill.services) ? bill.services : [];
    const isPaid = bill.status === 'paid';
    const roundedTotal = roundThousand(bill.totalAmount);
    const targetRoom = rooms.find(rm => rm.id === bill.roomId);

    const transferContent = `P${bill.roomNumber.replace(/\s+/g, '')} T${bill.month}`;
    const vietQrUrl = (!isPaid && roundedTotal > 0) ? buildVietQRUrl(roundedTotal, transferContent) : "";

    let waterDetailSub = `Số cũ: ${w.old} → Số mới: ${w.new} (${Number(w.rate || 0).toLocaleString()}đ/m³)`;
    let waterTitle = `Tiền nước (${w.usage} m³)`;
    if (w.type === 'person') {
        waterTitle = `Tiền nước (Theo đầu người)`;
        waterDetailSub = w.note || `${Number(w.rate || 0).toLocaleString()}đ/người`;
    } else if (w.type === 'room') {
        waterTitle = `Tiền nước (Trọn gói phòng)`;
        waterDetailSub = w.note || `Khoán cố định theo tháng`;
    }

    const roomSubLine = (Array.isArray(bill.roomBreakdown) && bill.roomBreakdown.length > 1)
        ? `<p class="text-[9px] text-slate-400 font-medium">${bill.roomBreakdown.map(rb => `P.${rb.roomNumber}: ${Number(rb.basePrice).toLocaleString()}đ`).join(' + ')}</p>`
        : '';

    const hasMultiMeters = Array.isArray(e.meters) && e.meters.length > 1;
    const electricSubLines = hasMultiMeters
        ? e.meters.map(m => `<p class="text-[9px] text-slate-400 font-medium">• P.${m.roomNumber}: ${m.old} → ${m.new} (${m.usage} kWh × ${Number(m.rate).toLocaleString()}đ = ${Number(m.cost).toLocaleString()}đ)</p>`).join('')
        : `<p class="text-[9px] text-slate-400 font-medium">${e.old} → ${e.new} (${Number(e.rate || 0).toLocaleString()}đ/kWh)</p>`;

    content.innerHTML = `
        <div class="space-y-3 text-slate-800 max-h-[88vh] overflow-y-auto pr-0.5">
            <div id="billReceiptCard" class="bg-white p-5 rounded-2xl border-2 border-slate-200 space-y-3.5">
                <div class="flex items-center justify-between border-b border-slate-200 pb-3">
                    <div class="flex items-center gap-2">
                        <div class="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-black text-xs">NH</div>
                        <div>
                            <h4 class="font-black text-xs text-slate-800 uppercase tracking-tight">NEXA HOUSE</h4>
                            <p class="text-[9px] font-bold text-slate-400 uppercase">Hệ thống quản lý lưu trú</p>
                        </div>
                    </div>
                    <div class="text-right">
                        <span class="px-2.5 py-1 rounded-md text-[9px] font-black uppercase ${isPaid ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">
                            ${isPaid ? 'ĐÃ THANH TOÁN' : 'CHƯA THANH TOÁN'}
                        </span>
                    </div>
                </div>

                <div class="text-center">
                    <h3 class="text-base font-black uppercase text-indigo-700 tracking-wide">PHIẾU THU TIỀN PHÒNG</h3>
                    <p class="text-[11px] font-bold text-slate-500">Kỳ thanh toán: Tháng ${bill.month}/${bill.year}</p>
                </div>

                <div class="bg-slate-50 p-3 rounded-xl border border-slate-200/70 text-xs space-y-1">
                    <div class="flex justify-between"><span class="text-slate-500">Phòng thuê:</span><span class="font-black text-slate-900">Phòng ${bill.roomNumber}</span></div>
                    <div class="flex justify-between"><span class="text-slate-500">Khách thuê:</span><span class="font-bold text-slate-800">${bill.tenantName}</span></div>
                    <div class="flex justify-between"><span class="text-slate-500">Ngày lập phiếu:</span><span class="font-semibold text-slate-700">${new Date(bill.timestamp).toLocaleDateString('vi-VN')}</span></div>
                </div>

                <div class="space-y-2 text-xs">
                    <div class="flex justify-between font-extrabold border-b border-slate-200 pb-1 text-slate-500 text-[10px] uppercase">
                        <span>Chi tiết khoản thu</span>
                        <span>Thành tiền</span>
                    </div>
                    
                    <div class="flex justify-between items-start">
                        <div>
                            <span class="font-medium text-slate-700">1. Tiền phòng (${bill.prepaidMonths || 1} tháng)</span>
                            ${roomSubLine}
                        </div>
                        <span class="font-bold text-slate-900">${Number(bill.roomAmount || bill.basePrice || 0).toLocaleString()}đ</span>
                    </div>

                    <div class="flex justify-between items-start">
                        <div>
                            <span class="font-medium text-slate-700">2. Tiền điện (${e.usage} kWh)</span>
                            ${electricSubLines}
                        </div>
                        <span class="font-bold text-slate-900">${Number(e.cost || 0).toLocaleString()}đ</span>
                    </div>

                    <div class="flex justify-between items-start">
                        <div>
                            <span class="font-medium text-slate-700">3. ${waterTitle}</span>
                            <p class="text-[9px] text-slate-400 font-medium">${waterDetailSub}</p>
                        </div>
                        <span class="font-bold text-slate-900">${Number(w.cost || 0).toLocaleString()}đ</span>
                    </div>

                    ${services.map((s, idx) => `
                        <div class="flex justify-between items-center text-slate-700">
                            <span class="capitalize font-medium">${idx + 4}. ${s.name.replace(/_/g, ' ')}</span>
                            <span class="font-bold text-slate-900">${Number(s.price || 0).toLocaleString()}đ</span>
                        </div>
                    `).join('')}

                    ${bill.discount > 0 ? `
                        <div class="flex justify-between text-amber-600 font-bold">
                            <span>* Giảm trừ trực tiếp</span>
                            <span>-${Number(bill.discount).toLocaleString()}đ</span>
                        </div>
                    ` : ''}

                    <div class="flex justify-between items-center pt-2.5 border-t-2 border-dashed border-slate-300 text-sm font-black text-indigo-700">
                        <span>TỔNG CỘNG:</span>
                        <span class="text-base">${roundedTotal.toLocaleString()}đ</span>
                    </div>
                </div>

                ${vietQrUrl ? `
                    <div class="bg-indigo-50/50 border border-indigo-100 rounded-xl p-2.5 flex items-center gap-3">
                        <img src="${vietQrUrl}" crossorigin="anonymous" alt="VietQR" class="w-24 h-24 rounded-lg bg-white p-1 border border-slate-200 object-contain shrink-0">
                        <div class="text-[10px] space-y-1 leading-tight">
                            <span class="font-black text-indigo-700 uppercase block">Quét mã VietQR để thanh toán</span>
                            <p class="text-slate-600">Ngân hàng: <strong class="text-slate-900">${bankConfig.bankId}</strong></p>
                            <p class="text-slate-600">STK: <strong class="text-slate-900">${bankConfig.accountNo}</strong></p>
                            ${bankConfig.accountName ? `<p class="text-slate-600">Chủ TK: <strong class="text-slate-900">${bankConfig.accountName}</strong></p>` : ''}
                            <p class="text-slate-600">Nội dung: <strong class="text-rose-600">${transferContent}</strong></p>
                        </div>
                    </div>
                ` : ''}

                <div class="pt-1.5 border-t border-slate-100 text-center">
                    <p class="text-[9px] text-slate-400 font-semibold">Vui lòng thanh toán trước ngày 05 hàng tháng. Xin cảm ơn!</p>
                </div>
            </div>

            <div class="grid grid-cols-2 gap-2 pt-1">
                <button onclick="exportBillImage('${bill.roomNumber}', '${bill.month}', 'copy')" class="py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs uppercase flex items-center justify-center gap-1.5 shadow-md active:scale-95 transition-all">
                    <i class="fa-solid fa-copy"></i> Copy ảnh (Dán Zalo)
                </button>
                <button onclick="exportBillImage('${bill.roomNumber}', '${bill.month}', 'download')" class="py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-xs uppercase flex items-center justify-center gap-1.5 shadow-md active:scale-95 transition-all">
                    <i class="fa-solid fa-download"></i> Tải ảnh PNG
                </button>
            </div>

            ${targetRoom?.tenantTeleChatId ? `
                <button onclick="resendBillToTenantTelegram('${billId}')" class="w-full py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl font-bold text-xs uppercase flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition-all">
                    <i class="fa-brands fa-telegram text-sm"></i> Gửi lại qua @NexaHouse_Bot
                </button>
            ` : ''}
            
            <button onclick="closeModal()" class="w-full py-2 bg-slate-100 text-slate-500 rounded-xl font-bold text-xs uppercase">
                Đóng
            </button>
        </div>
    `;

    if (autoExport) {
        setTimeout(() => exportBillImage(bill.roomNumber, bill.month, 'copy'), 400);
    }
};

window.resendBillToTenantTelegram = async (billId) => {
    const bill = allBills.find(b => b.id === billId);
    if (!bill) return;
    const targetRoom = rooms.find(rm => rm.id === bill.roomId);
    if (!targetRoom || !targetRoom.tenantTeleChatId) {
        return alert("Phòng này chưa liên kết Telegram Chat ID!");
    }
    const ok = await sendTelegramBillToTenant(targetRoom, bill);
    if (ok) {
        alert(`✅ Đã gửi thông báo hóa đơn T${bill.month}/${bill.year} tới Telegram của P.${bill.roomNumber}!`);
    } else {
        alert("❌ Gửi thất bại. Vui lòng kiểm tra Bot Token hoặc Chat ID của khách!");
    }
};

window.exportBillImage = async (roomNumber, month, action = 'copy') => {
    const receiptEl = document.getElementById('billReceiptCard');
    if (!receiptEl) return;

    if (typeof htmlToImage === 'undefined') {
        alert("Đang tải thư viện xuất ảnh, vui lòng thử lại sau 2 giây hoặc nhấn Ctrl+F5!");
        return;
    }

    try {
        const dataUrl = await htmlToImage.toPng(receiptEl, {
            pixelRatio: 3,
            backgroundColor: '#ffffff',
            cacheBust: true
        });

        const safeRoomName = roomNumber.replace(/\s+/g, '');
        const fileName = `PhieuThu_P${safeRoomName}_Thang${month}.png`;

        const triggerDownload = (url) => {
            const link = document.createElement('a');
            link.download = fileName;
            link.href = url;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        };

        if (action === 'download') {
            triggerDownload(dataUrl);
            return;
        }

        const res = await fetch(dataUrl);
        const blob = await res.blob();

        if (navigator.clipboard && window.ClipboardItem) {
            try {
                const item = new ClipboardItem({ 'image/png': blob });
                await navigator.clipboard.write([item]);
                alert("✅ Đã sao chép hình ảnh Phiếu Thu (kèm mã VietQR)!\nBạn chỉ cần mở Zalo và bấm Dán (Paste / Ctrl+V) để gửi ngay cho khách.");
                return;
            } catch (clipErr) {
                console.log("Trình duyệt không hỗ trợ copy ảnh trực tiếp:", clipErr);
            }
        }

        const file = new File([blob], fileName, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            try {
                await navigator.share({
                    files: [file],
                    title: `Phiếu thu P.${roomNumber} Tháng ${month}`
                });
                return;
            } catch (shareErr) {
                console.log("Hủy chia sẻ:", shareErr);
            }
        }

        triggerDownload(dataUrl);
        alert("📥 Đã tải hình ảnh Phiếu Thu về máy! Bạn có thể chọn ảnh này trong Zalo để gửi cho khách.");

    } catch (e) {
        alert("Lỗi khi tạo hình ảnh phiếu thu: " + e.message);
    }
};

window.payQuick = async (year, month, billId) => {
    if (!confirm("Xác nhận khách đã thanh toán đầy đủ hóa đơn này?")) return;
    
    const bill = allBills.find(b => b.id === billId);
    if (!bill) return;

    try {
        await update(ref(db, `bills/${year}/${month}/${billId}`), { 
            status: 'paid',
            paidAt: Date.now()
        });

        if (bill.roomId) {
            await update(ref(db, `rooms/${bill.roomId}`), {
                debtAmount: 0,
                debtMonth: null
            });
        }

        alert(`Đã xác nhận thu tiền P.${bill.roomNumber} thành công!`);
    } catch (e) {
        alert("Lỗi cập nhật thanh toán: " + e.message);
    }
};

window.exportMonthBillsCSV = () => {
    if (allBills.length === 0) return alert("Chưa có hóa đơn nào để xuất!");

    let csvContent = "data:text/csv;charset=utf-8,\uFEFF";
    csvContent += "Phong,Khach_Thue,Thang,Nam,Tong_Tien,Giam_Gia,Trang_Thai,Ngay_Tao\n";

    allBills.forEach(b => {
        const d = new Date(b.timestamp).toLocaleDateString('vi-VN');
        csvContent += `"${b.roomNumber}","${b.tenantName}",${b.month},${b.year},${roundThousand(b.totalAmount)},${b.discount || 0},${b.status === 'paid' ? 'Da_Thu' : 'Con_No'},${d}\n`;
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Bao_Cao_Thu_Tien_Phong_${new Date().getMonth() + 1}_${new Date().getFullYear()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
};

// --- 7. QUẢN LÝ LƯU TRÚ, GỘP PHÒNG, CCCD, TẠM TRÚ & KẾT NỐI TELEGRAM 1 CHẠM ---
function compressAndConvertImage(file, maxWidth = 1000, quality = 0.7) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (e) => {
            const img = new Image();
            img.src = e.target.result;
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;

                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.onerror = (err) => reject(err);
        };
        reader.onerror = (err) => reject(err);
    });
}

window.handleCCCDUpload = async (input, previewId, hiddenInputId) => {
    const file = input.files[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
        alert("Vui lòng chỉ chọn tệp hình ảnh!");
        return;
    }

    try {
        const base64Img = await compressAndConvertImage(file);
        const hiddenEl = document.getElementById(hiddenInputId);
        const previewEl = document.getElementById(previewId);

        if (hiddenEl) hiddenEl.value = base64Img;
        if (previewEl) {
            previewEl.src = base64Img;
            previewEl.classList.remove('hidden');
        }
    } catch (e) {
        alert("Lỗi khi xử lý hình ảnh: " + e.message);
    }
};

window.viewFullImage = (src, title = "Xem ảnh") => {
    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    content.innerHTML = `
        <div class="space-y-3">
            <div class="flex justify-between items-center pb-2 border-b">
                <h4 class="text-xs font-bold uppercase text-slate-700">${title}</h4>
                <button onclick="closeModal()" class="w-7 h-7 rounded-full bg-slate-100 text-slate-400 hover:bg-slate-200 flex items-center justify-center">
                    <i class="fa-solid fa-times text-xs"></i>
                </button>
            </div>
            <div class="max-h-[75vh] overflow-auto flex justify-center bg-slate-900 rounded-2xl p-2">
                <img src="${src}" class="max-w-full h-auto object-contain rounded-xl shadow-lg">
            </div>
            <button onclick="closeModal()" class="w-full py-2.5 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Đóng</button>
        </div>
    `;
};

window.copyTenantPortalLink = (roomNumber) => {
    const baseUrl = window.location.href.substring(0, window.location.href.lastIndexOf('/') + 1);
    const link = `${baseUrl}khachthuephong.html?room=${encodeURIComponent(roomNumber)}`;
    navigator.clipboard.writeText(link);
    alert(`✅ Đã sao chép link Cổng Khách Thuê Phòng ${roomNumber}:\n${link}\n\nKhách có thể bấm nút Kết nối Telegram 1 chạm ngay trên trang này mà không cần nhập ID.`);
};

window.copyOneTapTelegramLink = (roomId, roomNumber) => {
    const link = getTelegramOneTapLink(roomId);
    navigator.clipboard.writeText(link);
    alert(`✅ Đã sao chép Link Kết Nối Telegram 1 Chạm cho Phòng ${roomNumber}:\n${link}\n\nGửi link này cho khách -> Khách bấm Start trên Telegram -> Hệ thống tự động nhận diện phòng!`);
};

window.openEditRoomTeleModal = (roomId) => {
    const r = rooms.find(room => room.id === roomId);
    if (!r) return;

    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    const oneTapLink = getTelegramOneTapLink(roomId);

    content.innerHTML = `
        <div class="space-y-4 text-slate-800">
            <div class="flex justify-between items-center pb-2 border-b border-slate-100">
                <div>
                    <h3 class="text-base font-black uppercase text-sky-600">Kết Nối Telegram 1 Chạm</h3>
                    <p class="text-[10px] font-bold text-slate-400">Phòng ${r.roomNumber} - ${r.tenantName || 'Khách thuê'}</p>
                </div>
                <button onclick="openModal('detail', '${roomId}')" class="w-7 h-7 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center">
                    <i class="fa-solid fa-times text-xs"></i>
                </button>
            </div>

            <div class="bg-sky-50 border border-sky-200 p-3.5 rounded-2xl text-[11px] text-sky-900 space-y-2">
                <p class="font-bold"><i class="fa-brands fa-telegram text-sky-500 mr-1"></i>Cách 1: Khách bấm link 1 chạm (Không cần ID)</p>
                <p class="text-[10px] text-sky-700">Gửi đường dẫn dưới đây cho khách, khách mở lên bấm <strong>Start</strong> sau đó bạn bấm <strong>Đồng bộ ngay</strong>:</p>
                <div class="flex gap-1.5">
                    <input type="text" readonly value="${oneTapLink}" class="flex-1 p-2 bg-white border border-sky-200 rounded-xl text-[10px] font-mono text-slate-700 outline-none">
                    <button type="button" onclick="copyOneTapTelegramLink('${roomId}', '${r.roomNumber}')" class="px-3 py-2 bg-sky-600 text-white rounded-xl font-bold text-[10px] uppercase shrink-0">Copy</button>
                </div>
                <button type="button" onclick="syncTelegramConnections(false).then(() => openModal('detail', '${roomId}'))" class="w-full py-2 bg-white hover:bg-sky-100 border border-sky-300 text-sky-700 rounded-xl font-bold text-[10px] uppercase">
                    <i class="fa-solid fa-rotate mr-1"></i> Đồng bộ ngay sau khi khách bấm Start
                </button>
            </div>

            <div class="space-y-1 pt-1 border-t border-slate-100">
                <label class="text-[10px] font-bold text-slate-500 uppercase ml-1">Cách 2: Hoặc nhập trực tiếp Chat ID (nếu có)</label>
                <input type="text" id="edit-room-tele-id" value="${r.tenantTeleChatId || ''}" placeholder="VD: 123456789"
                    class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-black text-sky-700 outline-none focus:border-sky-500">
            </div>

            <div class="grid grid-cols-2 gap-2 pt-1">
                <button type="button" onclick="openModal('detail', '${roomId}')" class="py-2.5 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Đóng</button>
                <button type="button" onclick="saveRoomTeleChatId('${roomId}')" class="py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl font-bold text-xs uppercase shadow-md">Lưu Chat ID</button>
            </div>
        </div>
    `;
};

window.saveRoomTeleChatId = async (roomId) => {
    const chatId = document.getElementById('edit-room-tele-id')?.value.trim() || '';
    if (chatId && !/^-?\d+$/.test(chatId)) {
        return alert("Telegram Chat ID chỉ bao gồm các chữ số!");
    }
    try {
        await update(ref(db, `rooms/${roomId}`), { tenantTeleChatId: chatId });
        alert(chatId ? "✅ Đã cập nhật Telegram Chat ID cho phòng!" : "Đã xóa liên kết Telegram của phòng.");
        openModal('detail', roomId);
    } catch (e) {
        alert("Lỗi cập nhật Chat ID: " + e.message);
    }
};

window.openMergeRoomsModal = (mainRoomId) => {
    const mainRoom = rooms.find(r => r.id === mainRoomId);
    if (!mainRoom) return;

    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    const candidateRooms = rooms.filter(r => {
        if (r.id === mainRoomId) return false;
        if (r.status !== 'occupied') return false;
        if (r.mergedInto && r.mergedInto !== mainRoomId) return false;
        if (getMergedSubRooms(r.id).length > 0) return false;
        return true;
    });

    content.innerHTML = `
        <div class="space-y-4 text-slate-800">
            <div class="flex justify-between items-center pb-2 border-b border-slate-100">
                <div>
                    <h3 class="text-base font-black uppercase text-purple-700">Gộp Phòng Thanh Toán</h3>
                    <p class="text-[10px] font-bold text-slate-400">Phòng chính: P.${mainRoom.roomNumber} (${mainRoom.tenantName})</p>
                </div>
                <button onclick="openModal('detail', '${mainRoomId}')" class="w-7 h-7 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center">
                    <i class="fa-solid fa-times text-xs"></i>
                </button>
            </div>

            <div class="bg-purple-50/70 border border-purple-100 p-3 rounded-2xl text-[11px] text-purple-900 space-y-1">
                <p class="font-bold"><i class="fa-solid fa-circle-info mr-1"></i>Cách hoạt động khi gộp:</p>
                <p class="text-[10px] text-purple-700">• Khi chốt sổ <strong>P.${mainRoom.roomNumber}</strong>, hệ thống tự động cộng tiền phòng của các phòng gộp cùng và hiển thị đủ các ô nhập chỉ số đồng hồ điện riêng từng phòng trên 1 hóa đơn duy nhất.</p>
            </div>

            <div class="space-y-2 max-h-[240px] overflow-y-auto pr-1">
                <span class="text-[10px] font-extrabold uppercase text-slate-400 ml-1">Chọn các phòng thuê cùng khách để gộp chung:</span>
                ${candidateRooms.length > 0 ? candidateRooms.map(cr => {
                    const isChecked = cr.mergedInto === mainRoomId;
                    return `
                        <label class="flex items-center justify-between p-3 bg-white border ${isChecked ? 'border-purple-400 bg-purple-50/30' : 'border-slate-200'} rounded-2xl cursor-pointer hover:bg-slate-50 transition-all">
                            <div class="flex items-center gap-2.5">
                                <input type="checkbox" value="${cr.id}" ${isChecked ? 'checked' : ''} class="merge-room-checkbox w-4 h-4 text-purple-600 rounded border-slate-300">
                                <div>
                                    <span class="text-xs font-black text-slate-800 block">Phòng ${cr.roomNumber} <span class="text-[10px] font-normal text-slate-400">(${cr.zone || 'Khu vực'})</span></span>
                                    <span class="text-[10px] font-semibold text-slate-500">${cr.tenantName || 'Khách thuê'} • Giá: ${Number(cr.basePrice || 0).toLocaleString()}đ</span>
                                </div>
                            </div>
                            <span class="text-[9px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">Điện cũ: ${cr.lastElectric || 0}</span>
                        </label>
                    `;
                }).join('') : `
                    <p class="text-xs text-slate-400 text-center py-4 bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                        Không có phòng đang thuê nào khác khả dụng để gộp.
                    </p>
                `}
            </div>

            <div class="grid grid-cols-2 gap-2 pt-2">
                <button type="button" onclick="openModal('detail', '${mainRoomId}')" class="py-3 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Quay lại</button>
                <button type="button" onclick="saveMergedRooms('${mainRoomId}')" class="py-3 bg-purple-600 hover:bg-purple-700 text-white rounded-xl font-bold text-xs uppercase shadow-md active:scale-95 transition-all">
                    <i class="fa-solid fa-link mr-1"></i> Lưu cấu hình gộp
                </button>
            </div>
        </div>
    `;
};

window.saveMergedRooms = async (mainRoomId) => {
    const checkboxes = document.querySelectorAll('.merge-room-checkbox');
    try {
        for (const cb of checkboxes) {
            const subRoomId = cb.value;
            if (cb.checked) {
                await update(ref(db, `rooms/${subRoomId}`), {
                    mergedInto: mainRoomId,
                    debtAmount: 0,
                    debtMonth: null
                });
            } else {
                await update(ref(db, `rooms/${subRoomId}`), {
                    mergedInto: null
                });
            }
        }
        alert("✅ Đã cập nhật danh sách phòng gộp thành công!");
        openModal('detail', mainRoomId);
    } catch (e) {
        alert("Lỗi khi lưu cấu hình gộp phòng: " + e.message);
    }
};

window.unmergeSelfRoom = async (subRoomId) => {
    if (!confirm("Tách phòng này ra khỏi nhóm gộp để tính tiền riêng?")) return;
    try {
        await update(ref(db, `rooms/${subRoomId}`), { mergedInto: null });
        openModal('detail', subRoomId);
    } catch (e) {
        alert("Lỗi tách phòng: " + e.message);
    }
};

window.toggleMemberTamTru = async (roomId, memberIndex) => {
    const r = rooms.find(room => room.id === roomId);
    if (!r) return;

    let members = Array.isArray(r.members) && r.members.length > 0 
        ? [...r.members] 
        : [{ name: r.tenantName, phone: r.tenantPhone || '', cccd: r.tenantCCCD || '', isTamTru: false }];

    if (members[memberIndex]) {
        members[memberIndex].isTamTru = !members[memberIndex].isTamTru;
        await update(ref(db, `rooms/${roomId}`), { members });
        openModal('detail', roomId);
    }
};

function calculateStayDuration(startDate) {
    if (!startDate) return "N/A";
    const start = new Date(startDate);
    const today = new Date();
    const diffTime = Math.abs(today - start);
    return `${Math.ceil(diffTime / (1000 * 60 * 60 * 24))} ngày`;
}

function renderRoomDetail(id, container) {
    const r = rooms.find(room => room.id === id);
    if (!r) return;
    let actionHTML = "";

    const defaultElec = Number(r.electricRate || config.electric || 3500);
    const defaultWater = Number(r.waterRate || config.water || 15000);
    const curCalcType = r.waterCalcType || 'm3';

    let waterRateUnitText = 'đ/m³';
    if (curCalcType === 'person') waterRateUnitText = 'đ/người';
    else if (curCalcType === 'room') waterRateUnitText = 'đ/phòng';

    if (r.status === 'empty') {
        actionHTML = `
            <div class="space-y-3">
                <div class="flex bg-slate-100 p-1 rounded-2xl gap-1 text-[11px] font-bold">
                    <button type="button" onclick="document.getElementById('form-direct-checkin').classList.remove('hidden'); document.getElementById('form-deposit').classList.add('hidden');" class="flex-1 py-2 rounded-xl bg-white text-indigo-600 shadow-sm transition-all">Nhận phòng ngay</button>
                    <button type="button" onclick="document.getElementById('form-direct-checkin').classList.add('hidden'); document.getElementById('form-deposit').classList.remove('hidden');" class="flex-1 py-2 rounded-xl text-slate-500 transition-all">Đặt cọc giữ chỗ</button>
                </div>

                <div id="form-direct-checkin" class="bg-indigo-50/50 p-4 rounded-3xl border border-indigo-100 space-y-3">
                    <div class="flex justify-between items-center">
                        <span class="text-xs font-black uppercase text-indigo-900 flex items-center gap-1.5">
                            <i class="fa-solid fa-users text-indigo-600"></i> Danh sách người ở
                        </span>
                        <button type="button" onclick="addMemberRow()" class="bg-indigo-600 hover:bg-indigo-700 text-white px-2.5 py-1 rounded-lg text-[10px] font-bold shadow-sm flex items-center gap-1">
                            <i class="fa-solid fa-user-plus text-[9px]"></i> Thêm người
                        </button>
                    </div>

                    <div id="memberListInputs" class="space-y-3 max-h-[220px] overflow-y-auto pr-1">
                        <div class="member-card bg-white p-3 rounded-2xl border border-slate-200/80 space-y-2">
                            <div class="flex justify-between items-center">
                                <span class="text-[9px] font-extrabold uppercase text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">Khách 1 (Trưởng phòng)</span>
                                <div class="flex items-center gap-1">
                                    <label class="text-[9px] font-semibold text-slate-500">Tạm trú:</label>
                                    <select class="m-tamtru p-1 bg-slate-50 border border-slate-200 rounded-lg text-[10px] font-bold text-slate-700 outline-none">
                                        <option value="false">Chưa ĐK</option>
                                        <option value="true">Đã ĐK</option>
                                    </select>
                                </div>
                            </div>
                            <input type="text" class="m-name w-full p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Họ và tên (*)">
                            <div class="grid grid-cols-2 gap-2">
                                <input type="tel" class="m-phone p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Số điện thoại (*)">
                                <input type="text" class="m-cccd p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Số CCCD / CMND">
                            </div>
                            <div class="grid grid-cols-2 gap-2">
                                <input type="text" class="m-license p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Biển số xe">
                                <input type="text" class="m-hometown p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Quê quán">
                            </div>
                        </div>
                    </div>

                    <div class="pt-2 border-t border-indigo-100 space-y-1.5">
                        <span class="text-[9px] font-extrabold uppercase text-slate-500 ml-1">Đính kèm ảnh CCCD Trưởng phòng</span>
                        <div class="grid grid-cols-2 gap-2">
                            <div class="bg-white p-2 rounded-xl border border-dashed border-slate-300 text-center relative hover:bg-slate-50">
                                <input type="file" accept="image/*" class="hidden" id="file-cccd-front" onchange="handleCCCDUpload(this, 'preview-cccd-front', 'ci-cccd-front')">
                                <input type="hidden" id="ci-cccd-front" value="">
                                <label for="file-cccd-front" class="cursor-pointer block">
                                    <i class="fa-solid fa-camera text-slate-400 text-xs mb-1 block"></i>
                                    <span class="text-[9px] font-bold text-slate-500">Mặt trước CCCD</span>
                                </label>
                                <img id="preview-cccd-front" src="" class="hidden w-full h-14 object-cover rounded-lg mt-1 cursor-pointer border border-slate-200" onclick="viewFullImage(this.src, 'Mặt trước CCCD')">
                            </div>
                            <div class="bg-white p-2 rounded-xl border border-dashed border-slate-300 text-center relative hover:bg-slate-50">
                                <input type="file" accept="image/*" class="hidden" id="file-cccd-back" onchange="handleCCCDUpload(this, 'preview-cccd-back', 'ci-cccd-back')">
                                <input type="hidden" id="ci-cccd-back" value="">
                                <label for="file-cccd-back" class="cursor-pointer block">
                                    <i class="fa-solid fa-camera text-slate-400 text-xs mb-1 block"></i>
                                    <span class="text-[9px] font-bold text-slate-500">Mặt sau CCCD</span>
                                </label>
                                <img id="preview-cccd-back" src="" class="hidden w-full h-14 object-cover rounded-lg mt-1 cursor-pointer border border-slate-200" onclick="viewFullImage(this.src, 'Mặt sau CCCD')">
                            </div>
                        </div>
                    </div>

                    <div class="pt-2 border-t border-indigo-100 space-y-2 text-xs">
                        <div class="grid grid-cols-2 gap-2">
                            <div>
                                <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Tiền cọc phòng (đ)</label>
                                <input type="number" id="ci-deposit" placeholder="0" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-black text-indigo-600 outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Ngày vào ở</label>
                                <input type="date" id="ci-date" value="${new Date().toISOString().split('T')[0]}" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                            </div>
                        </div>

                        <div class="grid grid-cols-2 gap-2">
                            <div>
                                <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Điện bàn giao (kWh)</label>
                                <input type="number" id="ci-electric" placeholder="0" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Nước bàn giao (m³)</label>
                                <input type="number" id="ci-water" placeholder="0" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                            </div>
                        </div>

                        <div class="bg-indigo-50/70 p-2.5 rounded-2xl border border-indigo-100 space-y-2">
                            <span class="text-[9px] font-extrabold uppercase text-indigo-700 ml-1">Đơn giá điện & nước riêng phòng này</span>
                            <div class="grid grid-cols-2 gap-2">
                                <div>
                                    <label class="text-[8px] font-bold text-slate-400 uppercase ml-1">Giá điện (đ/kWh)</label>
                                    <input type="number" id="ci-rate-electric" value="${defaultElec}" class="w-full p-2 bg-white rounded-xl border border-indigo-200 text-xs font-black text-indigo-600 outline-none">
                                </div>
                                <div>
                                    <label class="text-[8px] font-bold text-slate-400 uppercase ml-1">Cách tính nước</label>
                                    <select id="ci-water-calc-type" onchange="toggleWaterInputType(this.value)" class="w-full p-2 bg-white rounded-xl border border-indigo-200 text-xs font-bold text-slate-700 outline-none">
                                        <option value="m3" ${curCalcType === 'm3' ? 'selected' : ''}>Theo khối (m³)</option>
                                        <option value="person" ${curCalcType === 'person' ? 'selected' : ''}>Theo đầu người</option>
                                        <option value="room" ${curCalcType === 'room' ? 'selected' : ''}>Cố định theo phòng</option>
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label id="ci-water-label" class="text-[8px] font-bold text-slate-400 uppercase ml-1">${curCalcType === 'person' ? 'Giá nước (đ/người/tháng)' : (curCalcType === 'room' ? 'Giá nước trọn gói (đ/phòng/tháng)' : 'Giá nước (đ/m³)')}</label>
                                <input type="number" id="ci-rate-water" value="${defaultWater}" class="w-full p-2 bg-white rounded-xl border border-indigo-200 text-xs font-black text-blue-600 outline-none">
                            </div>
                        </div>
                    </div>

                    <button onclick="saveMultipleMembersCheckIn('${id}')" class="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-black text-xs uppercase shadow-md active:scale-98 transition-all">
                        <i class="fa-solid fa-check-circle mr-1"></i> Hoàn tất nhận phòng
                    </button>
                </div>

                <div id="form-deposit" class="hidden bg-amber-50/50 p-4 rounded-3xl border border-amber-200/80 space-y-3">
                    <span class="text-xs font-black uppercase text-amber-900 flex items-center gap-1.5">
                        <i class="fa-solid fa-hand-holding-dollar text-amber-600"></i> Phiếu đặt cọc giữ phòng
                    </span>
                    <div class="space-y-2">
                        <input type="text" id="b-name" placeholder="Tên khách cọc (*)" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                        <input type="tel" id="b-phone" placeholder="Số điện thoại (*)" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                        <div class="grid grid-cols-2 gap-2">
                            <input type="number" id="b-amount" placeholder="Tiền cọc (VNĐ)" class="p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-bold text-indigo-600 outline-none">
                            <select id="b-payMethod" class="p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                                <option value="Tiền mặt">Tiền mặt</option>
                                <option value="Chuyển khoản">Chuyển khoản</option>
                            </select>
                        </div>
                        <textarea id="b-note" placeholder="Ghi chú thêm..." class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs outline-none h-16"></textarea>
                    </div>
                    <button onclick="confirmBooking('${id}')" class="w-full py-3 bg-amber-500 hover:bg-amber-600 text-white rounded-2xl font-black text-xs uppercase shadow-md active:scale-98 transition-all">Xác nhận cọc</button>
                </div>
            </div>`;
    } else if (r.status === 'deposit') {
        const bk = r.booking || {};
        actionHTML = `
            <div class="space-y-3">
                <div class="bg-amber-50 p-3.5 rounded-2xl border border-amber-200 space-y-1.5 text-xs shadow-sm">
                    <div class="flex justify-between items-center">
                        <span class="text-[9px] font-black uppercase text-amber-800 bg-amber-200/80 px-2 py-0.5 rounded-md">Thông tin đặt cọc</span>
                        <span class="text-[10px] text-slate-400 font-semibold">${bk.date || ''}</span>
                    </div>
                    <p class="font-extrabold text-slate-800 text-sm">Khách: ${bk.name || '---'} - ${bk.phone || '---'}</p>
                    <p class="text-indigo-600 font-extrabold">Tiền đã cọc: ${Number(bk.amount || 0).toLocaleString()}đ <span class="text-slate-500 font-medium">(${bk.method || 'Tiền mặt'})</span></p>
                    ${bk.note ? `<p class="text-slate-500 text-[11px] bg-white p-2 rounded-xl border border-amber-100 italic font-medium">Ghi chú: ${bk.note}</p>` : ''}
                </div>

                <div class="bg-indigo-50/50 p-4 rounded-3xl border border-indigo-100 space-y-3">
                    <div class="flex justify-between items-center">
                        <span class="text-xs font-black uppercase text-indigo-900 flex items-center gap-1.5">
                            <i class="fa-solid fa-user-check text-indigo-600"></i> Bàn giao nhận phòng
                        </span>
                        <button type="button" onclick="addMemberRow()" class="bg-indigo-600 hover:bg-indigo-700 text-white px-2.5 py-1 rounded-lg text-[10px] font-bold shadow-sm flex items-center gap-1">
                            <i class="fa-solid fa-user-plus text-[9px]"></i> Thêm người ở cùng
                        </button>
                    </div>

                    <div id="memberListInputs" class="space-y-3 max-h-[200px] overflow-y-auto pr-1">
                        <div class="member-card bg-white p-3 rounded-2xl border border-slate-200/80 space-y-2">
                            <div class="flex justify-between items-center">
                                <span class="text-[9px] font-extrabold uppercase text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded">Khách 1 (Người đại diện cọc)</span>
                                <div class="flex items-center gap-1">
                                    <label class="text-[9px] font-semibold text-slate-500">Tạm trú:</label>
                                    <select class="m-tamtru p-1 bg-slate-50 border border-slate-200 rounded-lg text-[10px] font-bold text-slate-700 outline-none">
                                        <option value="false">Chưa ĐK</option>
                                        <option value="true">Đã ĐK</option>
                                    </select>
                                </div>
                            </div>
                            <input type="text" class="m-name w-full p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Họ và tên (*)" value="${bk.name || ''}">
                            <div class="grid grid-cols-2 gap-2">
                                <input type="tel" class="m-phone p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Số điện thoại (*)" value="${bk.phone || ''}">
                                <input type="text" class="m-cccd p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Số CCCD / CMND">
                            </div>
                            <div class="grid grid-cols-2 gap-2">
                                <input type="text" class="m-license p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Biển số xe">
                                <input type="text" class="m-hometown p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Quê quán">
                            </div>
                        </div>
                    </div>

                    <div class="pt-2 border-t border-indigo-100 space-y-1.5">
                        <span class="text-[9px] font-extrabold uppercase text-slate-500 ml-1">Đính kèm ảnh CCCD</span>
                        <div class="grid grid-cols-2 gap-2">
                            <div class="bg-white p-2 rounded-xl border border-dashed border-slate-300 text-center relative hover:bg-slate-50">
                                <input type="file" accept="image/*" class="hidden" id="file-cccd-front" onchange="handleCCCDUpload(this, 'preview-cccd-front', 'ci-cccd-front')">
                                <input type="hidden" id="ci-cccd-front" value="">
                                <label for="file-cccd-front" class="cursor-pointer block">
                                    <i class="fa-solid fa-camera text-slate-400 text-xs mb-1 block"></i>
                                    <span class="text-[9px] font-bold text-slate-500">Mặt trước CCCD</span>
                                </label>
                                <img id="preview-cccd-front" src="" class="hidden w-full h-14 object-cover rounded-lg mt-1 cursor-pointer border border-slate-200" onclick="viewFullImage(this.src, 'Mặt trước CCCD')">
                            </div>
                            <div class="bg-white p-2 rounded-xl border border-dashed border-slate-300 text-center relative hover:bg-slate-50">
                                <input type="file" accept="image/*" class="hidden" id="file-cccd-back" onchange="handleCCCDUpload(this, 'preview-cccd-back', 'ci-cccd-back')">
                                <input type="hidden" id="ci-cccd-back" value="">
                                <label for="file-cccd-back" class="cursor-pointer block">
                                    <i class="fa-solid fa-camera text-slate-400 text-xs mb-1 block"></i>
                                    <span class="text-[9px] font-bold text-slate-500">Mặt sau CCCD</span>
                                </label>
                                <img id="preview-cccd-back" src="" class="hidden w-full h-14 object-cover rounded-lg mt-1 cursor-pointer border border-slate-200" onclick="viewFullImage(this.src, 'Mặt sau CCCD')">
                            </div>
                        </div>
                    </div>

                    <div class="pt-2 border-t border-indigo-100 space-y-2 text-xs">
                        <input type="hidden" id="ci-deposit" value="${bk.amount || 0}">
                        <div class="space-y-1">
                            <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Ngày bắt đầu ở</label>
                            <input type="date" id="ci-date" value="${new Date().toISOString().split('T')[0]}" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                        </div>
                        <div class="grid grid-cols-2 gap-2">
                            <div>
                                <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Điện bàn giao (kWh)</label>
                                <input type="number" id="ci-electric" placeholder="0" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Nước bàn giao (m³)</label>
                                <input type="number" id="ci-water" placeholder="0" class="w-full p-2.5 bg-white rounded-xl border border-slate-200 text-xs font-semibold outline-none">
                            </div>
                        </div>

                        <div class="bg-indigo-50/70 p-2.5 rounded-2xl border border-indigo-100 space-y-2">
                            <span class="text-[9px] font-extrabold uppercase text-indigo-700 ml-1">Đơn giá điện nước áp dụng riêng phòng này</span>
                            <div class="grid grid-cols-2 gap-2">
                                <div>
                                    <label class="text-[8px] font-bold text-slate-400 uppercase ml-1">Giá điện (đ/kWh)</label>
                                    <input type="number" id="ci-rate-electric" value="${defaultElec}" class="w-full p-2 bg-white rounded-xl border border-indigo-200 text-xs font-black text-indigo-600 outline-none">
                                </div>
                                <div>
                                    <label class="text-[8px] font-bold text-slate-400 uppercase ml-1">Cách tính nước</label>
                                    <select id="ci-water-calc-type" onchange="toggleWaterInputType(this.value)" class="w-full p-2 bg-white rounded-xl border border-indigo-200 text-xs font-bold text-slate-700 outline-none">
                                        <option value="m3" ${curCalcType === 'm3' ? 'selected' : ''}>Theo khối (m³)</option>
                                        <option value="person" ${curCalcType === 'person' ? 'selected' : ''}>Theo đầu người</option>
                                        <option value="room" ${curCalcType === 'room' ? 'selected' : ''}>Cố định theo phòng</option>
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label id="ci-water-label" class="text-[8px] font-bold text-slate-400 uppercase ml-1">${curCalcType === 'person' ? 'Giá nước (đ/người/tháng)' : (curCalcType === 'room' ? 'Giá nước trọn gói (đ/phòng/tháng)' : 'Giá nước (đ/m³)')}</label>
                                <input type="number" id="ci-rate-water" value="${defaultWater}" class="w-full p-2 bg-white rounded-xl border border-indigo-200 text-xs font-black text-blue-600 outline-none">
                            </div>
                        </div>
                    </div>

                    <button onclick="saveMultipleMembersCheckIn('${id}')" class="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-black text-xs uppercase shadow-md active:scale-98 transition-all">
                        <i class="fa-solid fa-key mr-1"></i> Bàn giao chìa khóa & Nhận phòng
                    </button>
                    
                    <button onclick="updateStatus('${id}', 'empty')" class="w-full py-2 bg-slate-100 hover:bg-rose-50 text-slate-500 hover:text-rose-600 rounded-xl font-bold text-xs uppercase transition-all">
                        Hủy cọc (Trả lại phòng trống)
                    </button>
                </div>
            </div>`;
    } else if (r.status === 'occupied') {
        const memberList = Array.isArray(r.members) && r.members.length > 0 
            ? r.members 
            : [{ name: r.tenantName, phone: r.tenantPhone, cccd: r.tenantCCCD, license: r.tenantLicense, hometown: r.tenantHometown, isTamTru: false }];

        const cccdFront = r.cccdFront || "";
        const cccdBack = r.cccdBack || "";

        const subRooms = getMergedSubRooms(id);
        const parentRoom = r.mergedInto ? rooms.find(item => item.id === r.mergedInto) : null;

        let mergeBannerHTML = "";
        if (parentRoom) {
            mergeBannerHTML = `
                <div class="bg-purple-50 border border-purple-200 p-3 rounded-2xl flex items-center justify-between gap-2 text-xs">
                    <div>
                        <span class="text-[9px] font-black uppercase text-purple-600 block">Đang gộp hóa đơn vào</span>
                        <span class="font-extrabold text-purple-900">Phòng ${parentRoom.roomNumber} (${parentRoom.tenantName})</span>
                    </div>
                    <button onclick="unmergeSelfRoom('${id}')" class="bg-white border border-purple-200 text-purple-700 hover:bg-purple-100 px-2.5 py-1.5 rounded-xl font-bold text-[10px] uppercase">
                        Tách riêng
                    </button>
                </div>
            `;
        } else {
            mergeBannerHTML = `
                <div class="bg-purple-50/70 border border-purple-200/80 p-3 rounded-2xl flex items-center justify-between gap-2 text-xs">
                    <div>
                        <span class="text-[9px] font-black uppercase text-purple-700 block">Gộp hóa đơn nhiều phòng</span>
                        <span class="font-bold text-slate-700 text-[11px]">
                            ${subRooms.length > 0 ? `Đang gộp chung: P.${getClusterRoomLabel(r)}` : 'Chưa gộp thêm phòng nào'}
                        </span>
                    </div>
                    <button onclick="openMergeRoomsModal('${id}')" class="bg-purple-600 hover:bg-purple-700 text-white px-2.5 py-1.5 rounded-xl font-bold text-[10px] uppercase shadow-sm active:scale-95 transition-all">
                        <i class="fa-solid fa-layer-group mr-1"></i> ${subRooms.length > 0 ? 'Sửa gộp' : 'Gộp phòng'}
                    </button>
                </div>
            `;
        }

        const teleBannerHTML = !parentRoom ? `
            <div class="bg-sky-50/80 border border-sky-200/80 p-3 rounded-2xl flex items-center justify-between gap-2 text-xs">
                <div>
                    <span class="text-[9px] font-black uppercase text-sky-700 flex items-center gap-1">
                        <i class="fa-brands fa-telegram text-sky-500"></i> Telegram 1 Chạm (@NexaHouse_Bot)
                    </span>
                    <span class="font-bold text-slate-700 text-[11px] block mt-0.5">
                        ${r.tenantTeleChatId ? `✅ Đã kết nối (${r.tenantTeleName || r.tenantTeleChatId})` : '⏳ Chưa kết nối (Bấm lấy link gửi khách)'}
                    </span>
                </div>
                <div class="flex items-center gap-1">
                    <button onclick="copyOneTapTelegramLink('${id}', '${r.roomNumber}')" title="Copy link kết nối 1 chạm" class="bg-white border border-sky-200 text-sky-700 hover:bg-sky-100 px-2 py-1.5 rounded-xl font-bold text-[10px] uppercase">
                        <i class="fa-solid fa-link"></i> Link 1 chạm
                    </button>
                    <button onclick="openEditRoomTeleModal('${id}')" class="bg-sky-600 hover:bg-sky-700 text-white px-2 py-1.5 rounded-xl font-bold text-[10px] uppercase shadow-sm">
                        <i class="fa-solid fa-gear"></i>
                    </button>
                </div>
            </div>
        ` : '';

        actionHTML = `
            <div class="space-y-3">
                ${mergeBannerHTML}
                ${teleBannerHTML}

                <div class="flex justify-between items-center px-1">
                    <span class="text-xs font-black uppercase text-indigo-900 flex items-center gap-1.5">
                        <i class="fa-solid fa-users text-indigo-600"></i> Thành viên lưu trú (${memberList.length} người)
                    </span>
                    <button onclick="openAddSingleMemberModal('${id}')" class="bg-indigo-50 text-indigo-600 hover:bg-indigo-100 px-2.5 py-1 rounded-xl font-bold text-[10px] flex items-center gap-1">
                        <i class="fa-solid fa-plus text-[9px]"></i> Thêm người
                    </button>
                </div>

                <div class="space-y-2 max-h-[190px] overflow-y-auto pr-1">
                    ${memberList.map((m, idx) => {
                        const isTamTru = m.isTamTru === true || m.isTamTru === "true";
                        return `
                        <div class="bg-white p-3 rounded-2xl border border-slate-200/80 shadow-sm space-y-1.5 text-xs">
                            <div class="flex justify-between items-start">
                                <div class="flex items-center gap-2">
                                    <span class="w-6 h-6 rounded-full ${idx === 0 ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'} flex items-center justify-center font-bold text-[10px]">
                                        ${idx + 1}
                                    </span>
                                    <div>
                                        <h5 class="font-extrabold text-slate-800">${m.name || '---'}</h5>
                                        <div class="flex items-center gap-1 mt-0.5">
                                            <span class="text-[8px] font-black uppercase px-1.5 py-0.2 rounded ${idx === 0 ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-100 text-slate-500'}">
                                                ${idx === 0 ? 'Trưởng phòng' : 'Ở cùng'}
                                            </span>
                                            <button onclick="toggleMemberTamTru('${id}', ${idx})" title="Bấm để đổi trạng thái tạm trú" class="text-[8px] font-black uppercase px-1.5 py-0.2 rounded transition-all cursor-pointer ${isTamTru ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-amber-100 text-amber-700 hover:bg-amber-200'}">
                                                <i class="fa-solid ${isTamTru ? 'fa-circle-check' : 'fa-clock'} mr-0.5"></i> ${isTamTru ? 'Đã tạm trú' : 'Chưa tạm trú'}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                                ${idx > 0 ? `
                                    <button onclick="removeMemberFromRoom('${id}', ${idx})" title="Xóa người này" class="text-slate-300 hover:text-rose-500 p-1">
                                        <i class="fa-solid fa-user-minus text-xs"></i>
                                    </button>
                                ` : ''}
                            </div>

                            <div class="grid grid-cols-2 gap-1 text-[11px] pt-1 border-t border-slate-100 text-slate-600">
                                <div><span class="text-slate-400">SĐT:</span> <a href="tel:${m.phone}" class="font-bold text-indigo-600">${m.phone || '---'}</a></div>
                                <div><span class="text-slate-400">CCCD:</span> <span class="font-semibold">${m.cccd || '---'}</span></div>
                                <div><span class="text-slate-400">Xe:</span> <span class="font-semibold">${m.license || 'Không có'}</span></div>
                                <div><span class="text-slate-400">Quê:</span> <span class="font-semibold">${m.hometown || '---'}</span></div>
                            </div>
                        </div>
                    `}).join('')}
                </div>

                <div class="bg-white p-3 rounded-2xl border border-slate-200/80 space-y-1.5">
                    <span class="text-[10px] font-extrabold uppercase text-slate-500 block">Hình ảnh CCCD lưu trữ</span>
                    <div class="grid grid-cols-2 gap-2">
                        <div>
                            ${cccdFront ? `
                                <img src="${cccdFront}" class="w-full h-16 object-cover rounded-xl border cursor-pointer shadow-sm hover:opacity-90" onclick="viewFullImage('${cccdFront}', 'Mặt trước CCCD')">
                                <span class="text-[8px] text-slate-400 font-semibold block text-center mt-0.5">Mặt trước (Click xem)</span>
                            ` : `
                                <div class="w-full h-16 bg-slate-50 rounded-xl border border-dashed flex items-center justify-center text-[10px] text-slate-400">Chưa có ảnh trước</div>
                            `}
                        </div>
                        <div>
                            ${cccdBack ? `
                                <img src="${cccdBack}" class="w-full h-16 object-cover rounded-xl border cursor-pointer shadow-sm hover:opacity-90" onclick="viewFullImage('${cccdBack}', 'Mặt sau CCCD')">
                                <span class="text-[8px] text-slate-400 font-semibold block text-center mt-0.5">Mặt sau (Click xem)</span>
                            ` : `
                                <div class="w-full h-16 bg-slate-50 rounded-xl border border-dashed flex items-center justify-center text-[10px] text-slate-400">Chưa có ảnh sau</div>
                            `}
                        </div>
                    </div>
                </div>

                <div class="bg-indigo-50/60 p-3 rounded-2xl border border-indigo-100 flex justify-between items-center text-xs">
                    <div>
                        <span class="text-[9px] font-bold text-slate-400 uppercase block">Tiền cọc</span>
                        <span class="font-extrabold text-amber-600">${Number(r.depositAmount || 0).toLocaleString()}đ</span>
                    </div>
                    <div>
                        <span class="text-[9px] font-bold text-slate-400 uppercase block">Thời gian ở</span>
                        <span class="font-bold text-indigo-600">${calculateStayDuration(r.checkInDate)}</span>
                    </div>
                    <div>
                        <div class="flex items-center gap-1 justify-end">
                            <span class="text-[9px] font-bold text-slate-400 uppercase">Điện / Nước</span>
                            <button onclick="openEditRoomRatesModal('${id}')" title="Chỉnh sửa đơn giá điện nước riêng" class="text-indigo-600 hover:text-indigo-800 p-0.5">
                                <i class="fa-solid fa-pen-to-square text-[10px]"></i>
                            </button>
                        </div>
                        <span class="font-bold text-slate-700 block text-right">${Number(r.electricRate || defaultElec).toLocaleString()}đ / ${Number(r.waterRate || defaultWater).toLocaleString()}${waterRateUnitText}</span>
                    </div>
                </div>

                <div class="grid grid-cols-2 gap-2">
                    <button onclick="window.open('./hopdong.html?roomId=${id}', '_blank')" class="py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl text-[11px] font-black uppercase shadow-sm active:scale-95 transition-all flex items-center justify-center gap-1">
                        <i class="fa-solid fa-file-contract"></i> Hợp Đồng
                    </button>
                    <button onclick="copyTenantPortalLink('${r.roomNumber}')" class="py-2.5 bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-700 rounded-xl text-[11px] font-black uppercase active:scale-95 transition-all flex items-center justify-center gap-1">
                        <i class="fa-solid fa-globe"></i> Cổng Khách
                    </button>
                </div>

                <div class="grid grid-cols-2 gap-2">
                    <button onclick="sendTenantReminderSMS('${parentRoom ? parentRoom.id : id}')" class="py-2.5 bg-white border border-indigo-200 hover:bg-indigo-50 text-indigo-600 rounded-xl text-xs font-bold uppercase transition-all">
                        <i class="fa-solid fa-paper-plane mr-1"></i> Gửi hóa đơn
                    </button>
                    <button onclick="updateStatus('${id}', 'empty')" class="py-2.5 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-600 rounded-xl text-xs font-bold uppercase transition-all">
                        <i class="fa-solid fa-arrow-right-from-bracket mr-1"></i> Trả phòng
                    </button>
                </div>
            </div>`;
    }

    container.innerHTML = `
        <div class="flex justify-between items-center mb-3">
            <div>
                <h3 class="text-xl font-black text-slate-800">Phòng ${r.roomNumber}</h3>
                <span class="text-[10px] font-bold text-slate-400 uppercase">${r.zone || 'Khu vực'} • Giá: ${Number(r.basePrice || 0).toLocaleString()}đ/tháng</span>
            </div>
            <button onclick="closeModal()" class="w-8 h-8 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center hover:bg-slate-200">
                <i class="fa-solid fa-times text-xs"></i>
            </button>
        </div>
        ${actionHTML}
    `;
}

window.addMemberRow = () => {
    const list = document.getElementById('memberListInputs');
    if (!list) return;
    const count = list.querySelectorAll('.member-card').length + 1;

    const div = document.createElement('div');
    div.className = "member-card bg-white p-3 rounded-2xl border border-slate-200/80 space-y-2 relative";
    div.innerHTML = `
        <div class="flex justify-between items-center border-b border-slate-100 pb-1.5">
            <span class="text-[9px] font-extrabold uppercase text-slate-500 bg-slate-100 px-2 py-0.5 rounded">Khách ${count} (Ở cùng)</span>
            <div class="flex items-center gap-2">
                <div class="flex items-center gap-1">
                    <label class="text-[9px] font-semibold text-slate-500">Tạm trú:</label>
                    <select class="m-tamtru p-1 bg-slate-50 border border-slate-200 rounded-lg text-[10px] font-bold text-slate-700 outline-none">
                        <option value="false">Chưa ĐK</option>
                        <option value="true">Đã ĐK</option>
                    </select>
                </div>
                <button type="button" onclick="this.closest('.member-card').remove()" class="text-slate-300 hover:text-rose-500 text-xs">
                    <i class="fa-solid fa-trash-can"></i>
                </button>
            </div>
        </div>
        <input type="text" class="m-name w-full p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Họ và tên (*)">
        <div class="grid grid-cols-2 gap-2">
            <input type="tel" class="m-phone p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Số điện thoại">
            <input type="text" class="m-cccd p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Số CCCD / CMND">
        </div>
        <div class="grid grid-cols-2 gap-2">
            <input type="text" class="m-license p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Biển số xe">
            <input type="text" class="m-hometown p-2 bg-slate-50 rounded-xl border border-slate-200 text-xs font-semibold outline-none" placeholder="Quê quán">
        </div>
    `;
    list.appendChild(div);
};

window.saveMultipleMembersCheckIn = async (roomId) => {
    const memberCards = document.querySelectorAll('#memberListInputs .member-card');
    const members = [];

    memberCards.forEach(card => {
        const name = card.querySelector('.m-name').value.trim();
        const phone = card.querySelector('.m-phone').value.trim();
        const cccd = card.querySelector('.m-cccd').value.trim();
        const license = card.querySelector('.m-license').value.trim();
        const hometown = card.querySelector('.m-hometown').value.trim();
        const isTamTru = card.querySelector('.m-tamtru')?.value === "true";

        if (name) {
            members.push({ name, phone, cccd, license, hometown, isTamTru });
        }
    });

    if (members.length === 0) {
        return alert("Vui lòng nhập tối thiểu Họ tên của Trưởng phòng!");
    }

    const depositAmount = Number(document.getElementById('ci-deposit')?.value) || 0;
    const checkInDate = document.getElementById('ci-date')?.value || new Date().toISOString().split('T')[0];
    const startE = Number(document.getElementById('ci-electric')?.value) || 0;
    const startW = Number(document.getElementById('ci-water')?.value) || 0;

    const electricRate = Number(document.getElementById('ci-rate-electric')?.value) || Number(config.electric || 3500);
    const waterRate = Number(document.getElementById('ci-rate-water')?.value) || Number(config.water || 15000);
    const waterCalcType = document.getElementById('ci-water-calc-type')?.value || 'm3';

    const cccdFront = document.getElementById('ci-cccd-front')?.value || "";
    const cccdBack = document.getElementById('ci-cccd-back')?.value || "";

    await update(ref(db, `rooms/${roomId}`), {
        status: 'occupied',
        tenantName: members[0].name,
        tenantPhone: members[0].phone,
        tenantCCCD: members[0].cccd || '',
        members: members,
        depositAmount: depositAmount,
        checkInDate: checkInDate,
        lastElectric: startE,
        lastWater: startW,
        electricRate: electricRate,
        waterRate: waterRate,
        waterCalcType: waterCalcType,
        cccdFront: cccdFront,
        cccdBack: cccdBack,
        booking: null,
        nextPaymentDate: checkInDate
    });

    alert(`Đã hoàn tất nhận phòng cho ${members.length} người!`);
    closeModal();
};

window.openAddSingleMemberModal = (roomId) => {
    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    content.innerHTML = `
        <div class="space-y-3">
            <h4 class="text-base font-extrabold text-slate-800">Thêm người ở cùng vào phòng</h4>
            <input type="text" id="sm-name" placeholder="Họ và tên (*)" class="w-full p-2.5 bg-slate-50 rounded-xl border text-xs font-semibold outline-none">
            <div class="grid grid-cols-2 gap-2">
                <input type="tel" id="sm-phone" placeholder="Số điện thoại" class="p-2.5 bg-slate-50 rounded-xl border text-xs font-semibold outline-none">
                <input type="text" id="sm-cccd" placeholder="Số CCCD" class="p-2.5 bg-slate-50 rounded-xl border text-xs font-semibold outline-none">
            </div>
            <div class="grid grid-cols-2 gap-2">
                <input type="text" id="sm-license" placeholder="Biển số xe" class="p-2.5 bg-slate-50 rounded-xl border text-xs font-semibold outline-none">
                <input type="text" id="sm-hometown" placeholder="Quê quán" class="p-2.5 bg-slate-50 rounded-xl border text-xs font-semibold outline-none">
            </div>
            <div class="space-y-1">
                <label class="text-[9px] font-bold text-slate-500 uppercase ml-1">Tình trạng đăng ký tạm trú</label>
                <select id="sm-tamtru" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                    <option value="false">Chưa đăng ký tạm trú</option>
                    <option value="true">Đã đăng ký tạm trú</option>
                </select>
            </div>
            <button onclick="saveSingleMemberToRoom('${roomId}')" class="w-full py-3 bg-indigo-600 text-white rounded-xl font-bold text-xs uppercase shadow-md">Thêm thành viên</button>
            <button onclick="openModal('detail', '${roomId}')" class="w-full py-1 text-slate-400 font-semibold text-xs">Quay lại</button>
        </div>
    `;
};

window.saveSingleMemberToRoom = async (roomId) => {
    const name = document.getElementById('sm-name').value.trim();
    const phone = document.getElementById('sm-phone').value.trim();
    const cccd = document.getElementById('sm-cccd').value.trim();
    const license = document.getElementById('sm-license').value.trim();
    const hometown = document.getElementById('sm-hometown').value.trim();
    const isTamTru = document.getElementById('sm-tamtru').value === "true";

    if (!name) return alert("Vui lòng nhập họ tên thành viên mới!");

    const r = rooms.find(room => room.id === roomId);
    let members = Array.isArray(r.members) ? [...r.members] : [{ name: r.tenantName, phone: r.tenantPhone || '', isTamTru: false }];
    members.push({ name, phone, cccd, license, hometown, isTamTru });

    await update(ref(db, `rooms/${roomId}`), { members });
    alert(`Đã thêm ${name} vào phòng!`);
    openModal('detail', roomId);
};

window.removeMemberFromRoom = async (roomId, index) => {
    if (!confirm("Xác nhận xóa thành viên này khỏi phòng?")) return;
    const r = rooms.find(room => room.id === roomId);
    let members = [...r.members];
    members.splice(index, 1);

    await update(ref(db, `rooms/${roomId}`), { members });
    openModal('detail', roomId);
};

window.confirmBooking = async (id) => {
    const booking = { 
        name: document.getElementById('b-name').value, 
        phone: document.getElementById('b-phone').value, 
        amount: document.getElementById('b-amount').value, 
        method: document.getElementById('b-payMethod').value, 
        note: document.getElementById('b-note')?.value || '',
        date: new Date().toISOString().split('T')[0] 
    };
    if (!booking.name || !booking.amount) return alert("Nhập tên và tiền cọc!");
    await update(ref(db, `rooms/${id}`), { status: 'deposit', booking });
    closeModal();
};

window.updateStatus = async (id, status) => {
    if (status === 'empty' && !confirm("Xác nhận trả phòng và xóa toàn bộ dữ liệu người ở của phòng này?")) {
        return;
    }

    if (status === 'empty') {
        const subRooms = getMergedSubRooms(id);
        for (const sub of subRooms) {
            await update(ref(db, `rooms/${sub.id}`), { mergedInto: null });
        }
    }

    const updates = { status };
    if (status === 'empty') {
        updates.tenantName = null;
        updates.tenantPhone = null;
        updates.tenantCCCD = null;
        updates.tenantTeleChatId = null;
        updates.tenantTeleName = null;
        updates.members = null;
        updates.depositAmount = 0;
        updates.checkInDate = null;
        updates.booking = null;
        updates.debtAmount = 0;
        updates.debtMonth = null;
        updates.nextPaymentDate = null;
        updates.cccdFront = null;
        updates.cccdBack = null;
        updates.customContractHTML = null;
        updates.mergedInto = null;
    }
    await update(ref(db, `rooms/${id}`), updates);
    closeModal();
};

window.openEditRoomRatesModal = (roomId) => {
    const r = rooms.find(room => room.id === roomId);
    if (!r) return;

    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    const curElec = Number(r.electricRate || config.electric || 3500);
    const curWater = Number(r.waterRate || config.water || 15000);
    const curCalcType = r.waterCalcType || 'm3';

    content.innerHTML = `
        <div class="space-y-4 text-slate-800">
            <div class="flex justify-between items-center pb-2 border-b border-slate-100">
                <div>
                    <h3 class="text-base font-black uppercase text-indigo-600">Sửa Đơn Giá Điện / Nước</h3>
                    <p class="text-[10px] font-bold text-slate-400">Phòng ${r.roomNumber} - ${r.tenantName || 'Khách thuê'}</p>
                </div>
                <button onclick="openModal('detail', '${roomId}')" class="w-7 h-7 rounded-full bg-slate-100 text-slate-400 hover:bg-slate-200 flex items-center justify-center">
                    <i class="fa-solid fa-times text-xs"></i>
                </button>
            </div>

            <div class="space-y-3">
                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-500 uppercase ml-1">Đơn giá điện (VNĐ/kWh)</label>
                    <div class="relative">
                        <i class="fa-solid fa-bolt text-amber-500 absolute left-3 top-1/2 -translate-y-1/2 text-xs"></i>
                        <input type="number" id="edit-room-rate-elec" value="${curElec}" class="w-full pl-8 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-black text-indigo-600 outline-none">
                    </div>
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-500 uppercase ml-1">Cách tính tiền nước</label>
                    <select id="edit-room-water-type" onchange="document.getElementById('edit-water-unit').innerText = this.value === 'person' ? 'VNĐ/người/tháng' : (this.value === 'room' ? 'VNĐ/phòng/tháng' : 'VNĐ/m³')" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                        <option value="m3" ${curCalcType === 'm3' ? 'selected' : ''}>Theo khối (m³)</option>
                        <option value="person" ${curCalcType === 'person' ? 'selected' : ''}>Theo đầu người (người/tháng)</option>
                        <option value="room" ${curCalcType === 'room' ? 'selected' : ''}>Cố định theo phòng (phòng/tháng)</option>
                    </select>
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-500 uppercase ml-1">Mức giá nước (<span id="edit-water-unit">${curCalcType === 'person' ? 'VNĐ/người/tháng' : (curCalcType === 'room' ? 'VNĐ/phòng/tháng' : 'VNĐ/m³')}</span>)</label>
                    <div class="relative">
                        <i class="fa-solid fa-droplet text-blue-500 absolute left-3 top-1/2 -translate-y-1/2 text-xs"></i>
                        <input type="number" id="edit-room-rate-water" value="${curWater}" class="w-full pl-8 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-black text-blue-600 outline-none">
                    </div>
                </div>

                <div class="grid grid-cols-2 gap-2 pt-2">
                    <button type="button" onclick="openModal('detail', '${roomId}')" class="py-2.5 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Hủy</button>
                    <button type="button" onclick="saveUpdatedRoomRates('${roomId}')" class="py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs uppercase shadow-md active:scale-95 transition-all">Lưu đơn giá</button>
                </div>
            </div>
        </div>
    `;
};

window.saveUpdatedRoomRates = async (roomId) => {
    const newElec = Number(document.getElementById('edit-room-rate-elec')?.value);
    const newWater = Number(document.getElementById('edit-room-rate-water')?.value);
    const waterType = document.getElementById('edit-room-water-type')?.value || 'm3';

    if (isNaN(newElec) || newElec < 0 || isNaN(newWater) || newWater < 0) {
        alert("Vui lòng nhập đơn giá hợp lệ!");
        return;
    }

    try {
        await update(ref(db, `rooms/${roomId}`), {
            electricRate: newElec,
            waterRate: newWater,
            waterCalcType: waterType
        });

        alert("Đã cập nhật biểu giá điện & nước thành công!");
        openModal('detail', roomId);
    } catch (e) {
        alert("Lỗi khi cập nhật đơn giá: " + e.message);
    }
};

// --- 8. QUẢN LÝ YÊU CẦU BẢO TRÌ / SỬA CHỮA TỪ KHÁCH ---
window.renderAdminMaintenanceList = () => {
    const container = document.getElementById('adminMaintenanceList');
    if (!container) return;

    const filterStatus = document.getElementById('maintFilterStatus')?.value || 'all';
    const filtered = allMaintenances.filter(m => filterStatus === 'all' || m.status === filterStatus);

    if (filtered.length === 0) {
        container.innerHTML = `
            <div class="bg-white p-6 rounded-3xl border border-slate-200/80 text-center space-y-1.5">
                <i class="fa-solid fa-screwdriver-wrench text-slate-300 text-2xl"></i>
                <p class="text-xs font-bold text-slate-400 uppercase">Không có yêu cầu bảo trì nào</p>
            </div>
        `;
        return;
    }

    container.innerHTML = filtered.map(m => {
        let statusBadge = `<span class="bg-amber-100 text-amber-800 px-2 py-0.5 rounded-md text-[9px] font-black uppercase">Chờ tiếp nhận</span>`;
        if (m.status === 'processing') statusBadge = `<span class="bg-blue-100 text-blue-700 px-2 py-0.5 rounded-md text-[9px] font-black uppercase">Đang sửa chữa</span>`;
        if (m.status === 'done') statusBadge = `<span class="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-md text-[9px] font-black uppercase">Đã hoàn thành</span>`;

        return `
            <div class="bg-white p-3.5 rounded-3xl border border-slate-200/80 shadow-sm space-y-2.5 text-xs">
                <div class="flex justify-between items-start gap-2">
                    <div>
                        <div class="flex items-center gap-1.5">
                            <span class="bg-indigo-600 text-white text-[10px] font-black px-2 py-0.5 rounded-lg">P.${m.roomNumber}</span>
                            <h4 class="font-extrabold text-slate-800">${m.category}</h4>
                        </div>
                        <p class="text-[10px] text-slate-400 font-semibold mt-0.5">
                            ${m.tenantName || 'Khách'} • ${new Date(m.timestamp).toLocaleString('vi-VN')}
                            ${m.priority && m.priority.includes('Gấp') ? `<span class="ml-1 text-rose-600 font-extrabold">[GẤP]</span>` : ''}
                        </p>
                    </div>
                    ${statusBadge}
                </div>

                <p class="bg-slate-50 p-2.5 rounded-xl text-slate-700 text-[11px] font-medium border border-slate-100">${m.description}</p>

                ${m.photo ? `
                    <img src="${m.photo}" onclick="viewFullImage('${m.photo}', 'Ảnh sự cố P.${m.roomNumber}')" class="max-h-28 rounded-xl border border-slate-200 object-cover cursor-pointer hover:opacity-90">
                ` : ''}

                ${m.adminNote ? `
                    <p class="text-[10px] text-indigo-600 font-semibold bg-indigo-50/60 px-2.5 py-1.5 rounded-xl">
                        <i class="fa-solid fa-reply mr-1"></i>Phản hồi: ${m.adminNote}
                    </p>
                ` : ''}

                <div class="flex items-center gap-1.5 pt-1 border-t border-slate-100">
                    <button onclick="openProcessMaintenanceModal('${m.id}')" class="flex-1 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-[10px] uppercase shadow-sm active:scale-95 transition-all">
                        <i class="fa-solid fa-wrench mr-1"></i> Xử lý & Phản hồi
                    </button>
                    <button onclick="deleteAdminMaintenance('${m.id}')" title="Xóa yêu cầu" class="w-8 h-8 bg-rose-50 hover:bg-rose-100 text-rose-500 rounded-xl flex items-center justify-center">
                        <i class="fa-solid fa-trash text-xs"></i>
                    </button>
                </div>
            </div>
        `;
    }).join('');
};

window.openProcessMaintenanceModal = (reqId) => {
    const item = allMaintenances.find(m => m.id === reqId);
    if (!item) return;

    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    content.innerHTML = `
        <div class="space-y-4 text-slate-800">
            <div class="flex justify-between items-center pb-2 border-b border-slate-100">
                <div>
                    <h3 class="text-base font-black uppercase text-indigo-600">Xử Lý Yêu Cầu Bảo Trì</h3>
                    <p class="text-[10px] font-bold text-slate-400">Phòng ${item.roomNumber} - ${item.category}</p>
                </div>
                <button onclick="closeModal()" class="w-7 h-7 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center">
                    <i class="fa-solid fa-times text-xs"></i>
                </button>
            </div>

            <form onsubmit="event.preventDefault(); saveMaintenanceStatus('${reqId}');" class="space-y-3">
                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-500 uppercase ml-1">Trạng thái xử lý</label>
                    <select id="proc-maint-status" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                        <option value="pending" ${item.status === 'pending' ? 'selected' : ''}>Chờ tiếp nhận</option>
                        <option value="processing" ${item.status === 'processing' ? 'selected' : ''}>Đang sửa chữa</option>
                        <option value="done" ${item.status === 'done' ? 'selected' : ''}>Đã hoàn thành</option>
                    </select>
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-500 uppercase ml-1">Phản hồi gửi khách thuê</label>
                    <textarea id="proc-maint-note" rows="2" placeholder="Ví dụ: Thợ sẽ qua kiểm tra lúc 15h chiều nay..." class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none">${item.adminNote || ''}</textarea>
                </div>

                <div class="bg-rose-50/60 p-3 rounded-2xl border border-rose-100 space-y-1.5">
                    <label class="text-[10px] font-bold text-rose-700 uppercase block">Ghi nhận chi phí sửa chữa vào Sổ Chi (nếu có)</label>
                    <input type="number" id="proc-maint-cost" placeholder="Nhập số tiền chi (VNĐ) - Bỏ trống nếu 0đ" class="w-full p-2 bg-white border border-rose-200 rounded-xl text-xs font-black text-rose-600 outline-none">
                </div>

                <div class="grid grid-cols-2 gap-2 pt-2">
                    <button type="button" onclick="closeModal()" class="py-3 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Hủy</button>
                    <button type="submit" class="py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs uppercase shadow-md">Cập nhật</button>
                </div>
            </form>
        </div>
    `;
};

window.saveMaintenanceStatus = async (reqId) => {
    const item = allMaintenances.find(m => m.id === reqId);
    if (!item) return;

    const status = document.getElementById('proc-maint-status').value;
    const adminNote = document.getElementById('proc-maint-note').value.trim();
    const repairCost = Number(document.getElementById('proc-maint-cost')?.value) || 0;

    try {
        await update(ref(db, `maintenance_requests/${reqId}`), {
            status,
            adminNote,
            processedAt: Date.now()
        });

        if (repairCost > 0) {
            await push(ref(db, 'transactions'), {
                type: 'expense',
                amount: repairCost,
                category: 'Sửa chữa / Bảo trì',
                date: new Date().toISOString().split('T')[0],
                room: item.roomNumber || 'Toàn khu',
                note: `Sửa chữa: ${item.category} - ${item.description}`,
                timestamp: Date.now()
            });
        }

        alert("✅ Đã cập nhật trạng thái bảo trì" + (repairCost > 0 ? ` và tự động ghi phiếu chi ${repairCost.toLocaleString()}đ!` : "!"));
        closeModal();
    } catch (e) {
        alert("Lỗi cập nhật: " + e.message);
    }
};

window.deleteAdminMaintenance = async (reqId) => {
    if (!confirm("Xóa yêu cầu bảo trì này?")) return;
    try {
        await remove(ref(db, `maintenance_requests/${reqId}`));
    } catch (e) {
        alert("Lỗi xóa: " + e.message);
    }
};

// --- 9. QUẢN LÝ PHÒNG & MODALS TRONG TAB CÀI ĐẶT ---
function renderRoomsManagementList() {
    const container = document.getElementById('roomsManageContainer');
    if (!container) return;

    if (rooms.length === 0) {
        container.innerHTML = `<p class="text-[11px] text-slate-400 text-center py-4">Chưa có dữ liệu phòng</p>`;
        return;
    }

    container.innerHTML = rooms.map(r => `
        <div class="bg-white p-3 rounded-2xl border border-slate-200/70 shadow-sm flex justify-between items-center">
            <div>
                <h4 class="font-extrabold text-xs text-slate-800">P.${r.roomNumber} <span class="text-[10px] text-slate-400 font-normal">(${r.zone})</span></h4>
                <p class="text-[10px] text-indigo-600 font-bold">${Number(r.basePrice || 0).toLocaleString()}đ/tháng</p>
            </div>
            <div class="flex items-center gap-1.5">
                <button onclick="openModal('edit-room', '${r.id}')" class="w-8 h-8 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center hover:bg-slate-200 text-xs">
                    <i class="fa-edit fa-solid"></i>
                </button>
                <button onclick="deleteRoom('${r.id}')" class="w-8 h-8 rounded-xl bg-rose-50 text-rose-500 flex items-center justify-center hover:bg-rose-100 text-xs">
                    <i class="fa-trash fa-solid"></i>
                </button>
            </div>
        </div>
    `).join('');
}

window.openModal = (type, id = null) => {
    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    if (type === 'add-room' || type === 'edit-room') {
        const r = id ? rooms.find(room => room.id === id) : null;
        content.innerHTML = `
            <h3 class="text-base font-extrabold mb-4 text-slate-800">${r ? 'Chỉnh sửa phòng' : 'Thêm phòng mới'}</h3>
            <div class="space-y-3">
                <input type="text" id="f-roomNum" value="${r ? r.roomNumber : ''}" placeholder="Số phòng (Ví dụ: 101)" class="w-full p-3 bg-slate-100 rounded-xl outline-none text-xs font-semibold">
                <input type="text" id="f-zone" value="${r ? r.zone : ''}" placeholder="Khu vực / Tầng (Ví dụ: Tầng 1)" class="w-full p-3 bg-slate-100 rounded-xl outline-none text-xs font-semibold">
                <input type="number" id="f-price" value="${r ? r.basePrice : ''}" placeholder="Giá thuê cơ bản (VNĐ)" class="w-full p-3 bg-slate-100 rounded-xl outline-none text-xs font-semibold">
                <button onclick="${r ? `updateRoomInfo('${id}')` : 'saveRoom()'}" class="w-full py-3.5 bg-indigo-600 text-white rounded-xl font-bold text-xs uppercase shadow-md">Lưu</button>
                <button onclick="closeModal()" class="w-full py-2 text-slate-400 font-semibold text-xs">Hủy</button>
            </div>`;
    } else if (type === 'detail') {
        renderRoomDetail(id, content);
    }
};

window.updateRoomInfo = async (id) => {
    const roomNumber = document.getElementById('f-roomNum').value;
    const zone = document.getElementById('f-zone').value;
    const basePrice = Number(document.getElementById('f-price').value);
    await update(ref(db, `rooms/${id}`), { roomNumber, zone, basePrice });
    closeModal();
};

window.saveRoom = async () => {
    const roomNumber = document.getElementById('f-roomNum').value;
    const zone = document.getElementById('f-zone').value || "Mặc định";
    const basePrice = Number(document.getElementById('f-price').value);
    if (!roomNumber || !basePrice) return alert("Vui lòng nhập số phòng và giá!");
    const newRoomRef = push(ref(db, 'rooms'));
    await set(newRoomRef, {
        roomNumber, zone, basePrice, status: 'empty', 
        lastElectric: 0, lastWater: 0, tenantName: null, booking: null, checkInDate: null
    });
    closeModal();
};

window.deleteRoom = async (id) => {
    if (confirm("Bạn có chắc chắn muốn xoá phòng này không?")) {
        await remove(ref(db, `rooms/${id}`));
        closeModal();
    }
};

// --- 10. CÀI ĐẶT ĐƠN GIÁ DỊCH VỤ ---
function renderConfigSettings() {
    const container = document.getElementById('configContainer');
    if (!container) return;

    const icons = {
        electric: 'fa-bolt text-amber-500',
        water: 'fa-droplet text-blue-500',
        internet: 'fa-wifi text-indigo-500',
        garbage: 'fa-trash-can text-slate-400',
        parking: 'fa-motorcycle text-rose-500',
        default: 'fa-circle-dollar-to-slot text-indigo-400'
    };

    container.innerHTML = Object.keys(config).map(key => {
        const iconClass = icons[key] || icons.default;
        return `
            <div class="bg-white p-3 rounded-2xl shadow-sm border border-slate-200/80 flex flex-col items-center relative">
                <button onclick="deleteConfig('${key}')" class="absolute top-2 right-2 w-5 h-5 flex items-center justify-center text-slate-300 hover:text-rose-500">
                    <i class="fa fa-times text-[10px]"></i>
                </button>
                <div class="w-9 h-9 bg-slate-50 rounded-xl flex items-center justify-center mb-1.5">
                    <i class="fa-solid ${iconClass} text-xs"></i>
                </div>
                <div class="text-center w-full">
                    <label class="text-[9px] font-bold text-slate-400 uppercase block mb-1 truncate px-1">${key}</label>
                    <input type="number" data-key="${key}" value="${config[key]}" 
                        class="config-input w-full bg-slate-50 border border-slate-100 rounded-xl p-1 font-extrabold text-indigo-600 text-center text-xs outline-none">
                </div>
            </div>
        `;
    }).join('');
}

window.openConfigModal = () => {
    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');
    content.innerHTML = `
        <h3 class="text-base font-extrabold text-slate-800 mb-3">Thêm dịch vụ thu phí</h3>
        <div class="space-y-3">
            <input type="text" id="newConfigName" placeholder="Tên dịch vụ (VD: Phí máy giặt)" class="w-full p-3 bg-slate-100 rounded-xl text-xs font-semibold outline-none">
            <input type="number" id="newConfigValue" placeholder="Đơn giá (VNĐ)" class="w-full p-3 bg-slate-100 rounded-xl text-xs font-bold text-indigo-600 outline-none">
            <button onclick="processAddNewConfig()" class="w-full py-3 bg-indigo-600 text-white rounded-xl font-bold text-xs uppercase shadow-md">Thêm mới</button>
            <button onclick="closeModal()" class="w-full py-1 text-slate-400 font-semibold text-xs">Đóng</button>
        </div>
    `;
};

window.processAddNewConfig = async () => {
    const name = document.getElementById('newConfigName').value;
    const value = Number(document.getElementById('newConfigValue').value);
    if (!name) return alert("Vui lòng nhập tên dịch vụ!");
    const key = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, '_');
    config[key] = value;
    await set(ref(db, 'settings'), config);
    closeModal();
    renderConfigSettings();
};

window.deleteConfig = async (key) => {
    if (confirm(`Xóa bỏ hoàn toàn chi phí "${key}"?`)) {
        delete config[key];
        await set(ref(db, 'settings'), config);
        renderConfigSettings();
    }
};

window.saveSettings = async () => {
    const inputs = document.querySelectorAll('.config-input');
    const newConfig = {};
    inputs.forEach(input => {
        newConfig[input.getAttribute('data-key')] = Number(input.value);
    });
    await set(ref(db, 'settings'), newConfig);
    alert("Đã lưu đơn giá thành công!");
};

// --- 11. SỔ QUỸ THU - CHI ---
window.openTransactionModal = () => {
    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    content.innerHTML = `
        <div class="space-y-4 text-slate-800">
            <div class="text-center pb-2 border-b border-slate-100">
                <h3 class="text-base font-black uppercase text-indigo-600">Tạo Phiếu Thu / Chi</h3>
                <p class="text-[10px] text-slate-400 font-semibold">Ghi nhận các khoản thanh toán phát sinh</p>
            </div>

            <form onsubmit="event.preventDefault(); saveTransaction();" class="space-y-3">
                <div class="grid grid-cols-2 gap-2 p-1 bg-slate-100 rounded-2xl">
                    <label class="flex items-center justify-center p-2 rounded-xl cursor-pointer has-[:checked]:bg-rose-500 has-[:checked]:text-white transition-all text-xs font-bold text-slate-600">
                        <input type="radio" name="trans_type" value="expense" checked class="hidden" onchange="toggleTransCategory(this.value)">
                        <i class="fa-solid fa-arrow-trend-down mr-1.5"></i> Phiếu Chi
                    </label>
                    <label class="flex items-center justify-center p-2 rounded-xl cursor-pointer has-[:checked]:bg-emerald-600 has-[:checked]:text-white transition-all text-xs font-bold text-slate-600">
                        <input type="radio" name="trans_type" value="income" class="hidden" onchange="toggleTransCategory(this.value)">
                        <i class="fa-solid fa-arrow-trend-up mr-1.5"></i> Phiếu Thu
                    </label>
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Số tiền (VNĐ) (*)</label>
                    <input type="number" id="t-amount" placeholder="0" required class="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-black text-indigo-600 outline-none">
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Hạng mục chi phí</label>
                    <select id="t-category" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                        <option value="Sửa chữa / Bảo trì">Sửa chữa / Bảo trì</option>
                        <option value="Hóa đơn Điện/Nước tổng">Hóa đơn Điện/Nước tổng</option>
                        <option value="Mua sắm thiết bị / Đồ dùng">Mua sắm thiết bị / Đồ dùng</option>
                        <option value="Internet / Rác / Vệ sinh">Internet / Rác / Vệ sinh</option>
                        <option value="Khác">Khác</option>
                    </select>
                </div>

                <div class="grid grid-cols-2 gap-2">
                    <div class="space-y-1">
                        <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Ngày giao dịch</label>
                        <input type="date" id="t-date" value="${new Date().toISOString().split('T')[0]}" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold outline-none">
                    </div>
                    <div class="space-y-1">
                        <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Thuộc phòng (tùy chọn)</label>
                        <select id="t-room" class="w-full p-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold outline-none">
                            <option value="">-- Toàn bộ nhà trọ --</option>
                            ${rooms.map(r => `<option value="${r.roomNumber}">Phòng ${r.roomNumber}</option>`).join('')}
                        </select>
                    </div>
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Diễn giải / Ghi chú</label>
                    <textarea id="t-note" placeholder="Chi tiết nội dung chi phí..." class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs outline-none h-16"></textarea>
                </div>

                <div class="grid grid-cols-2 gap-2 pt-2">
                    <button type="button" onclick="closeModal()" class="py-3 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Hủy</button>
                    <button type="submit" class="py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs uppercase shadow-md active:scale-95 transition-all">Lưu Phiếu</button>
                </div>
            </form>
        </div>
    `;
};

window.toggleTransCategory = (type) => {
    const cat = document.getElementById('t-category');
    if (!cat) return;
    if (type === 'income') {
        cat.innerHTML = `
            <option value="Thu thanh lý đồ đạc">Thu thanh lý đồ đạc</option>
            <option value="Thu cọc giữ phòng">Thu cọc giữ phòng</option>
            <option value="Thu bồi thường hư hỏng">Thu bồi thường hư hỏng</option>
            <option value="Thu phát sinh khác">Thu phát sinh khác</option>
        `;
    } else {
        cat.innerHTML = `
            <option value="Sửa chữa / Bảo trì">Sửa chữa / Bảo trì</option>
            <option value="Hóa đơn Điện/Nước tổng">Hóa đơn Điện/Nước tổng</option>
            <option value="Mua sắm thiết bị / Đồ dùng">Mua sắm thiết bị / Đồ dùng</option>
            <option value="Internet / Rác / Vệ sinh">Internet / Rác / Vệ sinh</option>
            <option value="Khác">Khác</option>
        `;
    }
};

window.saveTransaction = async () => {
    const type = document.querySelector('input[name="trans_type"]:checked')?.value || 'expense';
    const amount = Number(document.getElementById('t-amount').value);
    const category = document.getElementById('t-category').value;
    const date = document.getElementById('t-date').value || new Date().toISOString().split('T')[0];
    const room = document.getElementById('t-room').value;
    const note = document.getElementById('t-note').value;

    if (!amount || amount <= 0) return alert("Vui lòng nhập số tiền hợp lệ!");

    const transData = {
        type,
        amount,
        category,
        date,
        room: room || 'Toàn khu',
        note,
        timestamp: Date.now()
    };

    try {
        await push(ref(db, 'transactions'), transData);
        alert(`Đã lưu phiếu ${type === 'expense' ? 'Chi' : 'Thu'} (${amount.toLocaleString()}đ) thành công!`);
        closeModal();
    } catch (e) {
        alert("Lỗi lưu phiếu: " + e.message);
    }
};

function renderTransactionsList() {
    const container = document.getElementById('transactionsList');
    if (!container) return;

    let totalIncome = 0;
    let totalExpense = 0;

    allTransactions.forEach(t => {
        if (t.type === 'income') totalIncome += Number(t.amount || 0);
        else totalExpense += Number(t.amount || 0);
    });

    if (document.getElementById('ledger-total-income')) document.getElementById('ledger-total-income').innerText = `${totalIncome.toLocaleString()}đ`;
    if (document.getElementById('ledger-total-expense')) document.getElementById('ledger-total-expense').innerText = `${totalExpense.toLocaleString()}đ`;

    if (allTransactions.length === 0) {
        container.innerHTML = `<p class="text-[11px] text-slate-400 text-center py-4">Chưa có phát sinh phiếu thu chi nào</p>`;
        return;
    }

    container.innerHTML = allTransactions.map(t => {
        const isExp = t.type === 'expense';
        return `
            <div class="bg-white p-3 rounded-2xl border border-slate-200/80 shadow-sm flex justify-between items-center text-xs">
                <div class="flex items-center gap-2.5">
                    <div class="w-8 h-8 rounded-xl ${isExp ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600'} flex items-center justify-center font-bold text-xs">
                        <i class="fa-solid ${isExp ? 'fa-arrow-down' : 'fa-arrow-up'}"></i>
                    </div>
                    <div>
                        <h5 class="font-extrabold text-slate-800">${t.category} ${t.room && t.room !== 'Toàn khu' ? `<span class="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.2 rounded font-semibold">P.${t.room}</span>` : ''}</h5>
                        <p class="text-[10px] text-slate-400 font-medium">${t.date} ${t.note ? `• ${t.note}` : ''}</p>
                    </div>
                </div>
                <div class="flex items-center gap-2">
                    <span class="font-black ${isExp ? 'text-rose-600' : 'text-emerald-600'}">
                        ${isExp ? '-' : '+'}${Number(t.amount).toLocaleString()}đ
                    </span>
                    <button onclick="deleteTransaction('${t.id}')" class="text-slate-300 hover:text-rose-500 p-1">
                        <i class="fa-solid fa-trash text-xs"></i>
                    </button>
                </div>
            </div>
        `;
    }).join('');
}

window.deleteTransaction = async (id) => {
    if (!confirm("Xác nhận xóa phiếu thu chi này?")) return;
    try {
        await remove(ref(db, `transactions/${id}`));
    } catch (e) {
        alert("Lỗi khi xóa: " + e.message);
    }
};

// --- 12. SỬA VÀ XÓA HÓA ĐƠN ---
window.openEditBillModal = (year, month, billId) => {
    const bill = allBills.find(b => b.id === billId);
    if (!bill) return;

    const modal = document.getElementById('mainModal');
    const content = document.getElementById('modalContent');
    modal.classList.remove('hidden');

    const e = bill.electric || { old: 0, new: 0, rate: config.electric || 3500 };
    const w = bill.water || { old: 0, new: 0, rate: config.water || 15000, type: 'm3', cost: 0 };
    const roomAmount = Number(bill.roomAmount || bill.basePrice || 0);
    const servicesAmount = Number(bill.servicesAmount || 0);

    const isMeteredWater = !w.type || w.type === 'm3';
    const meters = Array.isArray(e.meters) && e.meters.length > 0
        ? e.meters
        : [{ roomId: bill.roomId, roomNumber: bill.roomNumber, old: e.old, new: e.new, rate: e.rate || 3500 }];

    content.innerHTML = `
        <div class="space-y-4 text-slate-800">
            <div class="flex justify-between items-center pb-2 border-b border-slate-100">
                <div>
                    <h3 class="text-base font-black uppercase text-indigo-600">Sửa Hóa Đơn</h3>
                    <p class="text-[10px] font-bold text-slate-400">P.${bill.roomNumber} - ${bill.tenantName} (Tháng ${bill.month}/${bill.year})</p>
                </div>
                <button onclick="closeModal()" class="w-7 h-7 rounded-full bg-slate-100 text-slate-400 hover:bg-slate-200 flex items-center justify-center">
                    <i class="fa-solid fa-times text-xs"></i>
                </button>
            </div>

            <form onsubmit="event.preventDefault(); saveEditedBill('${year}', '${month}', '${billId}');" class="space-y-3">
                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Tiền phòng (VNĐ)</label>
                    <input type="number" id="edit-room-amount" value="${roomAmount}" oninput="recalcEditBillTotal()" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                </div>

                <div class="space-y-2">
                    ${meters.map((m) => `
                        <div class="edit-meter-row bg-slate-50 p-3 rounded-2xl border border-slate-200/80 space-y-2" data-room-id="${m.roomId || ''}" data-room-num="${m.roomNumber}" data-rate="${m.rate || 3500}">
                            <span class="text-[10px] font-extrabold uppercase text-slate-500">Điện P.${m.roomNumber} (${Number(m.rate || 3500).toLocaleString()}đ/kWh)</span>
                            <div class="grid grid-cols-2 gap-2">
                                <div>
                                    <label class="text-[9px] text-slate-400 font-semibold ml-1">Số cũ</label>
                                    <input type="number" value="${m.old}" oninput="recalcEditBillTotal()" class="edit-m-old w-full p-2 bg-white border border-slate-200 rounded-xl text-xs font-bold outline-none">
                                </div>
                                <div>
                                    <label class="text-[9px] text-slate-400 font-semibold ml-1">Số mới</label>
                                    <input type="number" value="${m.new}" oninput="recalcEditBillTotal()" class="edit-m-new w-full p-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-indigo-600 outline-none">
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>

                ${isMeteredWater ? `
                    <div class="bg-slate-50 p-3 rounded-2xl border border-slate-200/80 space-y-2">
                        <span class="text-[10px] font-extrabold uppercase text-slate-400">Chỉ số Nước (Đơn giá: ${Number(w.rate || 15000).toLocaleString()}đ/m³)</span>
                        <div class="grid grid-cols-2 gap-2">
                            <div>
                                <label class="text-[9px] text-slate-400 font-semibold ml-1">Số cũ</label>
                                <input type="number" id="edit-w-old" value="${w.old}" data-rate="${w.rate || 15000}" oninput="recalcEditBillTotal()" class="w-full p-2 bg-white border border-slate-200 rounded-xl text-xs font-bold outline-none">
                            </div>
                            <div>
                                <label class="text-[9px] text-slate-400 font-semibold ml-1">Số mới</label>
                                <input type="number" id="edit-w-new" value="${w.new}" oninput="recalcEditBillTotal()" class="w-full p-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-blue-600 outline-none">
                            </div>
                        </div>
                    </div>
                ` : `
                    <div class="space-y-1">
                        <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Tiền nước (${w.type === 'person' ? 'Theo người' : 'Khoán phòng'})</label>
                        <input type="number" id="edit-fixed-water" value="${Number(w.cost || 0)}" oninput="recalcEditBillTotal()" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-blue-600 outline-none">
                    </div>
                `}

                <div class="grid grid-cols-2 gap-2">
                    <div class="space-y-1">
                        <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Tổng dịch vụ (VNĐ)</label>
                        <input type="number" id="edit-services-amount" value="${servicesAmount}" oninput="recalcEditBillTotal()" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                    </div>
                    <div class="space-y-1">
                        <label class="text-[9px] font-bold text-slate-400 uppercase ml-1">Giảm trừ (VNĐ)</label>
                        <input type="number" id="edit-discount" value="${bill.discount || 0}" oninput="recalcEditBillTotal()" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-amber-600 outline-none">
                    </div>
                </div>

                <div class="space-y-1">
                    <label class="text-[10px] font-bold text-slate-400 uppercase ml-1">Trạng thái thanh toán</label>
                    <select id="edit-status" class="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 outline-none">
                        <option value="unpaid" ${bill.status === 'unpaid' ? 'selected' : ''}>Chưa thanh toán (Còn nợ)</option>
                        <option value="paid" ${bill.status === 'paid' ? 'selected' : ''}>Đã thanh toán (Hoàn tất)</option>
                    </select>
                </div>

                <div class="p-3 bg-indigo-50/70 border border-indigo-100 rounded-2xl flex justify-between items-center">
                    <span class="text-xs font-extrabold uppercase text-slate-500">Tổng hóa đơn mới:</span>
                    <span id="edit-total-preview" class="text-base font-black text-indigo-600">${roundThousand(bill.totalAmount).toLocaleString()}đ</span>
                </div>

                <div class="grid grid-cols-2 gap-2 pt-2">
                    <button type="button" onclick="closeModal()" class="py-3 bg-slate-100 text-slate-600 rounded-xl font-bold text-xs uppercase">Hủy</button>
                    <button type="submit" class="py-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs uppercase shadow-md active:scale-95 transition-all">Lưu thay đổi</button>
                </div>
            </form>
        </div>
    `;
};

window.recalcEditBillTotal = () => {
    const roomAmount = Number(document.getElementById('edit-room-amount')?.value) || 0;
    
    let totalECost = 0;
    document.querySelectorAll('.edit-meter-row').forEach(row => {
        const rate = Number(row.getAttribute('data-rate')) || 3500;
        const oldVal = Number(row.querySelector('.edit-m-old')?.value) || 0;
        const newVal = Number(row.querySelector('.edit-m-new')?.value) || 0;
        totalECost += Math.max(0, newVal - oldVal) * rate;
    });

    let wCost = 0;
    const elFixedW = document.getElementById('edit-fixed-water');
    if (elFixedW) {
        wCost = Number(elFixedW.value) || 0;
    } else {
        const wOld = Number(document.getElementById('edit-w-old')?.value) || 0;
        const wNew = Number(document.getElementById('edit-w-new')?.value) || 0;
        const wRate = Number(document.getElementById('edit-w-old')?.getAttribute('data-rate')) || 15000;
        wCost = Math.max(0, wNew - wOld) * wRate;
    }

    const servicesAmount = Number(document.getElementById('edit-services-amount')?.value) || 0;
    const discount = Number(document.getElementById('edit-discount')?.value) || 0;

    const rawTotal = (roomAmount + totalECost + wCost + servicesAmount) - discount;
    const total = roundThousand(rawTotal);
    const previewEl = document.getElementById('edit-total-preview');
    if (previewEl) previewEl.innerText = `${total.toLocaleString()}đ`;
};

window.saveEditedBill = async (year, month, billId) => {
    const bill = allBills.find(b => b.id === billId);
    if (!bill) return;

    const roomAmount = Number(document.getElementById('edit-room-amount').value) || 0;
    const meterRows = document.querySelectorAll('.edit-meter-row');

    const updatedMeters = [];
    let totalUsageE = 0;
    let totalCostE = 0;

    for (const row of meterRows) {
        const rId = row.getAttribute('data-room-id');
        const rNum = row.getAttribute('data-room-num');
        const rate = Number(row.getAttribute('data-rate')) || 3500;
        const oldVal = Number(row.querySelector('.edit-m-old').value) || 0;
        const newVal = Number(row.querySelector('.edit-m-new').value) || 0;

        if (newVal < oldVal) return alert(`Số điện mới của P.${rNum} không được nhỏ hơn số cũ!`);
        const usage = newVal - oldVal;
        const cost = usage * rate;
        totalUsageE += usage;
        totalCostE += cost;
        updatedMeters.push({ roomId: rId, roomNumber: rNum, old: oldVal, new: newVal, usage, rate, cost });
    }

    let updatedWater = { ...bill.water };
    const elFixedW = document.getElementById('edit-fixed-water');
    if (elFixedW) {
        updatedWater.cost = Number(elFixedW.value) || 0;
    } else {
        const wOld = Number(document.getElementById('edit-w-old').value) || 0;
        const wNew = Number(document.getElementById('edit-w-new').value) || 0;
        const wRate = Number(document.getElementById('edit-w-old').getAttribute('data-rate')) || 15000;

        if (wNew < wOld) return alert("Số nước mới không được nhỏ hơn số cũ!");
        const diffW = wNew - wOld;
        const wCost = diffW * wRate;

        updatedWater = { ...updatedWater, old: wOld, new: wNew, usage: diffW, rate: wRate, cost: wCost };
    }

    const servicesAmount = Number(document.getElementById('edit-services-amount').value) || 0;
    const discount = Number(document.getElementById('edit-discount').value) || 0;
    const status = document.getElementById('edit-status').value;
    const isPaid = status === 'paid';

    const rawTotal = (roomAmount + totalCostE + (updatedWater.cost || 0) + servicesAmount) - discount;
    const totalAmount = roundThousand(rawTotal);

    const firstM = updatedMeters[0] || { old: 0, new: 0, rate: 3500 };

    const updatedData = {
        ...bill,
        roomAmount,
        electric: { old: firstM.old, new: firstM.new, usage: totalUsageE, rate: firstM.rate, cost: totalCostE, meters: updatedMeters },
        water: updatedWater,
        servicesAmount,
        discount,
        totalAmount,
        status
    };

    try {
        await update(ref(db, `bills/${year}/${month}/${billId}`), updatedData);

        for (const m of updatedMeters) {
            if (m.roomId) {
                const isMain = (m.roomId === bill.roomId);
                const rUpdates = { lastElectric: m.new };
                if (isMain) {
                    rUpdates.debtAmount = isPaid ? 0 : totalAmount;
                    rUpdates.debtMonth = isPaid ? null : month;
                    if (updatedWater.type === 'm3' || !updatedWater.type) {
                        rUpdates.lastWater = updatedWater.new;
                    }
                }
                await update(ref(db, `rooms/${m.roomId}`), rUpdates);
            }
        }

        alert("Cập nhật hóa đơn thành công!");
        closeModal();
    } catch (e) {
        alert("Lỗi cập nhật: " + e.message);
    }
};

window.deleteBill = async (year, month, billId) => {
    const bill = allBills.find(b => b.id === billId);
    if (!bill) return;

    if (!confirm(`Bạn có chắc chắn muốn xóa hóa đơn P.${bill.roomNumber} - Tháng ${month}/${year} (${roundThousand(bill.totalAmount).toLocaleString()}đ)? Dữ liệu không thể khôi phục!`)) {
        return;
    }

    try {
        await remove(ref(db, `bills/${year}/${month}/${billId}`));

        if (bill.roomId && bill.status === 'unpaid') {
            await update(ref(db, `rooms/${bill.roomId}`), {
                debtAmount: 0,
                debtMonth: null
            });
        }

        alert("Đã xóa hóa đơn thành công!");
    } catch (e) {
        alert("Lỗi khi xóa hóa đơn: " + e.message);
    }
};

// --- 13. TELEGRAM & TIN NHẮN MẪU ---
window.saveTelegramSettings = async () => {
    const botToken = document.getElementById('cfg-tele-token').value.trim();
    const chatId = document.getElementById('cfg-tele-chatid').value.trim();
    let botUsername = (document.getElementById('cfg-tele-username')?.value.trim() || "NexaHouse_Bot").replace(/^@/, "");

    if (botToken) {
        try {
            const res = await fetch(`https://api.telegram.org/bot${botToken}/getMe`);
            const data = await res.json();
            if (data.ok && data.result?.username) {
                botUsername = data.result.username;
            }
        } catch (e) {}
    }

    await update(ref(db, 'system_settings/tele'), { botToken, chatId, botUsername });
    teleConfig = { botToken, chatId, botUsername };
    alert(`Đã lưu cấu hình Telegram (@${botUsername}) thành công!`);
};

window.testTelegramMessage = async () => {
    const botToken = document.getElementById('cfg-tele-token').value.trim() || teleConfig.botToken;
    const chatId = document.getElementById('cfg-tele-chatid').value.trim() || teleConfig.chatId;

    if (!botToken || !chatId) return alert("Vui lòng điền đủ Bot Token và Chat ID!");

    const text = "🔔 [NEXA HOUSE 2026] Thông báo thử nghiệm kết nối @NexaHouse_Bot thành công!";
    try {
        const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, text: text })
        });
        const data = await res.json();
        if (data.ok) alert("Gửi tin nhắn Telegram thành công!");
        else alert("Lỗi gửi Telegram: " + data.description);
    } catch (e) {
        alert("Lỗi kết nối Telegram: " + e.message);
    }
};

window.sendTelegramBroadcast = async () => {
    if (!teleConfig.botToken || !teleConfig.chatId) {
        return alert("Vui lòng cấu hình Bot Token và Chat ID tại Tab Quản trị → Telegram trước!");
    }
    const occupiedCount = rooms.filter(r => r.status === 'occupied').length;
    const debtRooms = rooms.filter(r => Number(r.debtAmount || 0) > 0 && !r.mergedInto);
    const pendingMaint = allMaintenances.filter(m => m.status !== 'done').length;

    const debtLines = debtRooms.length > 0
        ? debtRooms.map(r => `  • P.${getClusterRoomLabel(r)} (${r.tenantName}): ${roundThousand(r.debtAmount).toLocaleString()}đ`).join('\n')
        : '  • Không có phòng nợ cước';

    const text = `📢 BÁO CÁO NHANH NEXA HOUSE:\n- Phòng đang thuê: ${occupiedCount}/${rooms.length}\n- Sự cố bảo trì chưa xong: ${pendingMaint}\n- Danh sách nợ cước:\n${debtLines}`;
    
    try {
        await fetch(`https://api.telegram.org/bot${teleConfig.botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: teleConfig.chatId, text })
        });
        alert("Đã gửi báo cáo tình trạng đến Telegram!");
    } catch (e) {
        alert("Lỗi gửi Telegram: " + e.message);
    }
};

window.saveBillTemplate = async () => {
    const template = document.getElementById('cfg-bill-template').value;
    await update(ref(db, 'system_settings'), { template });
    defaultBillTemplate = template;
    alert("Đã lưu mẫu tin nhắn thành công!");
};

window.sendTenantReminderSMS = async (roomId) => {
    const r = rooms.find(room => room.id === roomId);
    if (!r) return;

    const targetId = r.mergedInto || roomId;
    const targetRoom = rooms.find(room => room.id === targetId) || r;

    const latestBill = allBills.find(b => b.roomId === targetId);
    if (latestBill) {
        viewBillDetailModal(latestBill.year, latestBill.month, latestBill.id, false);
        return;
    }

    const currentMonth = new Date().getMonth() + 1;
    let msg = defaultBillTemplate
        .replace('{ten}', targetRoom.tenantName || 'Bạn')
        .replace('{phong}', getClusterRoomLabel(targetRoom))
        .replace('{thang}', currentMonth)
        .replace('{tien}', roundThousand(targetRoom.debtAmount || targetRoom.basePrice || 0).toLocaleString());

    navigator.clipboard.writeText(msg);

    if (teleConfig?.botToken && targetRoom.tenantTeleChatId) {
        try {
            const res = await fetch(`https://api.telegram.org/bot${teleConfig.botToken}/sendMessage`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: targetRoom.tenantTeleChatId, text: msg })
            });
            const data = await res.json();
            if (data.ok) {
                alert(`✅ Đã gửi thông báo nhắc cước qua @NexaHouse_Bot tới Telegram của P.${getClusterRoomLabel(targetRoom)} (và sao chép nội dung)!`);
                return;
            }
        } catch (e) {}
    }

    alert(`Đã sao chép tin nhắn nhắc cước:\n\n${msg}`);
};

window.closeModal = () => document.getElementById('mainModal').classList.add('hidden');
