// ============================================================
// src/thermal-printer.js — Koneksi Printer Thermal 80mm (ESC/POS)
// Mendukung: Web Bluetooth, Web Serial (USB/COM), RawBT (Android), & Browser Print 80mm
// ============================================================
import { getData, showToast, formatDate } from './core.js';

const STORAGE_KEY_MODE = 'thermal_printer_mode';

let btDevice = null;
let btCharacteristic = null;
let serialPort = null;

// Service & Characteristic UUIDs umum printer thermal BLE
const KNOWN_BLE_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    '0000ff00-0000-1000-8000-00805f9b34fb'
];

export function getSavedPrinterMode() {
    return localStorage.getItem(STORAGE_KEY_MODE) || 'auto';
}

export function setSavedPrinterMode(mode) {
    localStorage.setItem(STORAGE_KEY_MODE, mode);
}

export function getPrinterStatus() {
    const btConnected = !!(btDevice && btDevice.gatt && btDevice.gatt.connected && btCharacteristic);
    const serialConnected = !!(serialPort && serialPort.writable);
    return {
        btConnected,
        btName: btDevice?.name || null,
        serialConnected,
        mode: getSavedPrinterMode()
    };
}

function updateHeaderPrinterBadge() {
    const btn = document.getElementById('btn-thermal-printer');
    if (!btn) return;
    const st = getPrinterStatus();
    const connected = st.btConnected || st.serialConnected;
    btn.style.background = connected ? '#ecfdf5' : '#f8fafc';
    btn.style.borderColor = connected ? '#10b981' : '#cbd5e1';
    btn.style.color = connected ? '#047857' : '#334155';
    const label = btn.querySelector('.printer-status-text');
    if (label) {
        label.textContent = st.btConnected
            ? (st.btName || 'BT Terhubung')
            : (st.serialConnected ? 'USB Terhubung' : 'Printer');
    }
}

// ---- ESC/POS Byte Builder (Kertas 80mm = 48 karakter/baris Font A) ----
const ESC = 0x1B;
const GS = 0x1D;
const LF = 0x0A;

class EscPosBuilder {
    constructor() {
        this.bytes = [];
        this.enc = new TextEncoder();
    }
    raw(...arr) {
        this.bytes.push(...arr);
        return this;
    }
    init() { return this.raw(ESC, 0x40); }
    align(mode) {
        const map = { left: 0, center: 1, right: 2 };
        return this.raw(ESC, 0x61, map[mode] ?? 0);
    }
    bold(on = true) { return this.raw(ESC, 0x45, on ? 1 : 0); }
    size(w = 1, h = 1) {
        const n = (((w - 1) & 0x07) << 4) | ((h - 1) & 0x07);
        return this.raw(GS, 0x21, n);
    }
    text(str = '') {
        // Konversi karakter non-ASCII sederhana agar aman di printer thermal
        const clean = String(str).replace(/[^\x20-\x7E\n]/g, ' ');
        for (const b of this.enc.encode(clean)) this.bytes.push(b);
        return this;
    }
    line(str = '') {
        return this.text(str).raw(LF);
    }
    hr(ch = '-', width = 48) {
        return this.line(ch.repeat(width));
    }
    kv(label, value, width = 48) {
        const l = String(label);
        const v = String(value);
        const space = Math.max(1, width - l.length - v.length);
        return this.line(l + ' '.repeat(space) + v);
    }
    feed(lines = 3) {
        return this.raw(ESC, 0x64, lines);
    }
    cut() {
        return this.raw(GS, 0x56, 0x00);
    }
    build() {
        return new Uint8Array(this.bytes);
    }
}

export function buildTestPrintEscPos() {
    const now = new Date();
    const waktu = `${now.toLocaleDateString('id-ID')} ${now.toLocaleTimeString('id-ID')}`;
    return new EscPosBuilder()
        .init()
        .align('center')
        .bold(true).size(2, 2).line('CV. RESEP').size(1, 1).bold(false)
        .line('TES KONEKSI PRINTER THERMAL 80MM')
        .hr('=')
        .align('left')
        .kv('Status', 'TERHUBUNG')
        .kv('Lebar Kertas', '80mm (48 Kolom)')
        .kv('Waktu', waktu)
        .hr('-')
        .align('center')
        .line('Printer siap mencetak Surat Jalan.')
        .feed(4)
        .cut()
        .build();
}

export function buildSuratJalanEscPos(sj) {
    const b = new EscPosBuilder()
        .init()
        .align('center')
        .bold(true).size(2, 2).line('CV. RESEP').size(1, 1)
        .line('SURAT JALAN / TIKET MUATAN')
        .bold(false)
        .hr('=')
        .align('left')
        .kv('No. Tiket', sj.ticketNo)
        .kv('Tanggal', sj.dateDisplay)
        .kv('Jam Keluar', sj.timeDisplay)
        .hr('-')
        .kv('Pembeli', sj.buyerName)
        .kv('Sopir', sj.driverName || '-')
        .kv('No. Polisi', sj.vehicleNumber || '-')
        .hr('-')
        .bold(true)
        .kv('Muatan', `${sj.qty} ${sj.unit || 'Rit'}`)
        .bold(false);

    if (sj.note) {
        b.line(`Catatan: ${sj.note}`);
    }

    b.hr('-')
        .align('center')
        .line('Sopir                Petugas Pos')
        .feed(3)
        .line('(...............)    (...............)')
        .hr('=')
        .line('Terima kasih - Hati-hati di jalan')
        .feed(4)
        .cut();

    return b.build();
}

// ---- Koneksi Web Bluetooth ----
export async function connectBluetoothPrinter() {
    if (!navigator.bluetooth) {
        throw new Error('Browser ini tidak mendukung Web Bluetooth. Gunakan Chrome di Android/PC atau mode RawBT.');
    }

    btDevice = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: KNOWN_BLE_SERVICES
    });

    btDevice.addEventListener('gattserverdisconnected', () => {
        btCharacteristic = null;
        updateHeaderPrinterBadge();
    });

    const server = await btDevice.gatt.connect();
    const services = await server.getPrimaryServices();

    let foundChar = null;
    for (const svc of services) {
        const chars = await svc.getCharacteristics();
        for (const c of chars) {
            if (c.properties.writeWithoutResponse || c.properties.write) {
                foundChar = c;
                break;
            }
        }
        if (foundChar) break;
    }

    if (!foundChar) {
        throw new Error('Karakteristik tulis printer tidak ditemukan. Jika printer memakai Bluetooth Classic (SPP), gunakan aplikasi RawBT di Android.');
    }

    btCharacteristic = foundChar;
    setSavedPrinterMode('bluetooth');
    updateHeaderPrinterBadge();
    return btDevice.name || 'Printer Bluetooth';
}

async function sendEscPosBluetooth(bytes) {
    if (!btDevice || !btDevice.gatt.connected || !btCharacteristic) {
        throw new Error('Printer Bluetooth belum terhubung.');
    }
    const chunkSize = 100;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.slice(i, i + chunkSize);
        if (btCharacteristic.properties.writeWithoutResponse) {
            await btCharacteristic.writeValueWithoutResponse(chunk);
        } else {
            await btCharacteristic.writeValue(chunk);
        }
        await new Promise(r => setTimeout(r, 20));
    }
}

// ---- Koneksi Web Serial (USB / Bluetooth COM) ----
export async function connectSerialPrinter() {
    if (!navigator.serial) {
        throw new Error('Browser ini tidak mendukung Web Serial. Gunakan Chrome/Edge versi Desktop.');
    }
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 9600 });
    setSavedPrinterMode('serial');
    updateHeaderPrinterBadge();
    return 'Printer USB/Serial';
}

async function sendEscPosSerial(bytes) {
    if (!serialPort || !serialPort.writable) {
        throw new Error('Printer USB/Serial belum terhubung.');
    }
    const writer = serialPort.writable.getWriter();
    try {
        await writer.write(bytes);
    } finally {
        writer.releaseLock();
    }
}

// ---- RawBT Android Deep Link ----
function printViaRawBT(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64 = btoa(bin);
    window.location.href = `rawbt:base64,${b64}`;
}

// ---- Fallback Browser Print 80mm ----
export function printThermalHtmlFallback(innerHtml, title = 'Cetak 80mm') {
    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${title}</title>
<style>
    @page { size: 80mm auto; margin: 2mm; }
    * { box-sizing: border-box; }
    body {
        width: 74mm;
        margin: 0 auto;
        font-family: 'Courier New', Courier, monospace;
        font-size: 12px;
        line-height: 1.35;
        color: #000;
    }
    .center { text-align: center; }
    .bold { font-weight: bold; }
    .title { font-size: 16px; font-weight: bold; }
    .hr { border-top: 1px dashed #000; margin: 6px 0; }
    .hr-double { border-top: 2px solid #000; margin: 6px 0; }
    .row { display: flex; justify-content: space-between; gap: 6px; }
    .sig { display: flex; justify-content: space-between; margin-top: 10px; text-align: center; }
    .sig div { width: 48%; }
    .sig-space { height: 36px; }
</style>
</head>
<body>
${innerHtml}
<script>window.onload = () => { window.focus(); window.print(); };<\/script>
</body>
</html>`;

    const win = window.open('', '_blank', 'width=360,height=600');
    if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
    } else {
        showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak.', 'warning');
    }
}

function buildSuratJalanHtml(sj) {
    return `
        <div class="center">
            <div class="title">CV. RESEP</div>
            <div class="bold">SURAT JALAN / TIKET MUATAN</div>
        </div>
        <div class="hr-double"></div>
        <div class="row"><span>No. Tiket</span><span>${sj.ticketNo}</span></div>
        <div class="row"><span>Tanggal</span><span>${sj.dateDisplay}</span></div>
        <div class="row"><span>Jam Keluar</span><span>${sj.timeDisplay}</span></div>
        <div class="hr"></div>
        <div class="row"><span>Pembeli</span><span class="bold">${sj.buyerName}</span></div>
        <div class="row"><span>Sopir</span><span>${sj.driverName || '-'}</span></div>
        <div class="row"><span>No. Polisi</span><span class="bold">${sj.vehicleNumber || '-'}</span></div>
        <div class="hr"></div>
        <div class="row bold" style="font-size:14px;"><span>Muatan</span><span>${sj.qty} ${sj.unit || 'Rit'}</span></div>
        ${sj.note ? `<div style="margin-top:4px;">Catatan: ${sj.note}</div>` : ''}
        <div class="hr"></div>
        <div class="sig">
            <div>Sopir<div class="sig-space"></div>(...............)</div>
            <div>Petugas Pos<div class="sig-space"></div>(...............)</div>
        </div>
        <div class="hr-double"></div>
        <div class="center">Terima kasih - Hati-hati di jalan</div>
    `;
}

// ---- Kirim cetak otomatis sesuai koneksi aktif ----
export async function printEscPosOrFallback(escPosBytes, fallbackHtml, fallbackTitle) {
    const st = getPrinterStatus();
    const mode = st.mode;

    if (st.btConnected) {
        await sendEscPosBluetooth(escPosBytes);
        showToast('Berhasil dicetak ke Printer Bluetooth!');
        return;
    }
    if (st.serialConnected) {
        await sendEscPosSerial(escPosBytes);
        showToast('Berhasil dicetak ke Printer USB/Serial!');
        return;
    }
    if (mode === 'rawbt') {
        printViaRawBT(escPosBytes);
        showToast('Mengirim data ke aplikasi RawBT...');
        return;
    }
    printThermalHtmlFallback(fallbackHtml, fallbackTitle);
}

// ---- Modal Pengaturan Printer Thermal ----
window.openThermalPrinterModal = () => {
    const st = getPrinterStatus();
    const statusBadge = (st.btConnected || st.serialConnected)
        ? `<span class="badge success">Terhubung (${st.btConnected ? (st.btName || 'Bluetooth') : 'USB/Serial'})</span>`
        : `<span class="badge warning">Belum Terhubung Langsung</span>`;

    const html = `
        <div style="display:flex; flex-direction:column; gap:1rem;">
            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:0.5rem; padding:0.85rem; display:flex; justify-content:space-between; align-items:center;">
                <div>
                    <div style="font-size:0.75rem; color:#64748b; font-weight:600;">STATUS PRINTER</div>
                    <div style="margin-top:0.25rem;">${statusBadge}</div>
                </div>
                <button type="button" class="btn btn-sm" style="background:#0ea5e9; color:white;" onclick="testThermalPrint()">
                    <span class="material-symbols-outlined" style="font-size:16px;">receipt_long</span> Tes Cetak 80mm
                </button>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
                <button type="button" class="btn" style="background:#4f46e5; color:white; justify-content:center;" onclick="handleConnectBluetooth()">
                    <span class="material-symbols-outlined">bluetooth</span> Hubungkan Bluetooth
                </button>
                <button type="button" class="btn" style="background:#0284c7; color:white; justify-content:center;" onclick="handleConnectSerial()">
                    <span class="material-symbols-outlined">usb</span> Hubungkan USB / COM
                </button>
            </div>

            <div class="form-group" style="margin:0;">
                <label style="font-size:0.8rem; font-weight:600;">Mode Cetak Default (Jika Tidak Terhubung Langsung)</label>
                <select id="thermal-mode-select" class="form-control" onchange="changeThermalMode(this.value)">
                    <option value="auto" ${st.mode === 'auto' ? 'selected' : ''}>Browser Print Dialog (80mm CSS — Windows/Android)</option>
                    <option value="rawbt" ${st.mode === 'rawbt' ? 'selected' : ''}>RawBT App (Android Bluetooth Classic SPP)</option>
                </select>
                <small style="color:#64748b; display:block; margin-top:0.35rem;">
                    Tips: Untuk Android dengan printer Bluetooth Classic yang tidak muncul di Web Bluetooth, install aplikasi <strong>RawBT</strong> dari Play Store lalu pilih mode RawBT.
                </small>
            </div>
        </div>
    `;
    window.openModal('Pengaturan Printer Thermal 80mm', html, '520px');
};

window.handleConnectBluetooth = async () => {
    try {
        const name = await connectBluetoothPrinter();
        showToast(`Terhubung ke ${name}`);
        window.openThermalPrinterModal();
    } catch (e) {
        alert('Gagal menghubungkan Bluetooth: ' + e.message);
    }
};

window.handleConnectSerial = async () => {
    try {
        const name = await connectSerialPrinter();
        showToast(`Terhubung ke ${name}`);
        window.openThermalPrinterModal();
    } catch (e) {
        alert('Gagal menghubungkan USB/Serial: ' + e.message);
    }
};

window.changeThermalMode = (mode) => {
    setSavedPrinterMode(mode);
    showToast('Mode printer disimpan.');
};

window.testThermalPrint = async () => {
    try {
        const bytes = buildTestPrintEscPos();
        const fallbackHtml = `
            <div class="center"><div class="title">CV. RESEP</div><div class="bold">TES PRINTER THERMAL 80MM</div></div>
            <div class="hr-double"></div>
            <div class="row"><span>Status</span><span class="bold">SIAP CETAK</span></div>
            <div class="row"><span>Ukuran</span><span>80mm</span></div>
            <div class="hr"></div>
            <div class="center">Printer siap mencetak Surat Jalan.</div>
        `;
        await printEscPosOrFallback(bytes, fallbackHtml, 'Tes Printer Thermal 80mm');
    } catch (e) {
        alert('Gagal mencetak: ' + e.message);
    }
};

// ---- Modal & Cetak Surat Jalan dari Transaksi ----
window.openSuratJalanModal = (txId) => {
    const data = getData();
    const tx = data.transactions.find(t => t.id === txId);
    if (!tx) return;

    const sales = Array.isArray(tx.sales) && tx.sales.length > 0
        ? tx.sales
        : [{ buyerId: tx.buyerId, qty: 1, driverCount: 1 }];

    const buyerOptions = sales.map((s, idx) => {
        const b = data.buyers.find(x => x.id === s.buyerId);
        const name = b ? b.name : 'Umum';
        const unit = b?.unit || 'Rit';
        return `<option value="${idx}">${name} (${s.qty} ${unit})</option>`;
    }).join('');

    const driverOptions = '<option value="">-- Pilih Sopir (Opsional) --</option>' +
        data.drivers.map(d => `<option value="${d.id}">${d.name} (${d.vehicleNumber || '-'})</option>`).join('');

    const html = `
        <form id="form-surat-jalan" autocomplete="off">
            <div class="form-group">
                <label>Baris Penjualan / Pembeli</label>
                <select id="sj-sale-idx" class="form-control">${buyerOptions}</select>
            </div>
            <div class="form-group">
                <label>Sopir</label>
                <select id="sj-driver-id" class="form-control" onchange="onSjDriverChange(this.value)">${driverOptions}</select>
            </div>
            <div class="form-group">
                <label>No. Polisi Kendaraan</label>
                <input type="text" id="sj-nopol" class="form-control" placeholder="Contoh: BE 1234 ABC">
            </div>
            <div class="form-group">
                <label>Catatan Muatan (Opsional)</label>
                <input type="text" id="sj-note" class="form-control" placeholder="Contoh: Batu Split / Base Course">
            </div>
            <div class="form-actions" style="justify-content:space-between;">
                <button type="button" class="btn" style="background:#f1f5f9; color:#334155;" onclick="openThermalPrinterModal()">
                    <span class="material-symbols-outlined" style="font-size:16px;">settings</span> Atur Printer
                </button>
                <div class="d-flex" style="gap:0.5rem;">
                    <button type="button" class="btn" onclick="closeModal()">Batal</button>
                    <button type="submit" class="btn btn-primary">
                        <span class="material-symbols-outlined" style="font-size:16px;">print</span> Cetak Surat Jalan
                    </button>
                </div>
            </div>
        </form>
    `;

    window.openModal('Cetak Surat Jalan (80mm)', html, '480px');

    window.onSjDriverChange = (driverId) => {
        const drv = data.drivers.find(d => d.id === driverId);
        const nopolInput = document.getElementById('sj-nopol');
        if (drv && nopolInput) nopolInput.value = drv.vehicleNumber || '';
    };

    document.getElementById('form-surat-jalan').onsubmit = async (e) => {
        e.preventDefault();
        const idx = parseInt(document.getElementById('sj-sale-idx').value, 10) || 0;
        const sale = sales[idx] || sales[0];
        const buyer = data.buyers.find(b => b.id === sale.buyerId);
        const driverId = document.getElementById('sj-driver-id').value;
        const driver = data.drivers.find(d => d.id === driverId);
        const nopol = document.getElementById('sj-nopol').value.trim() || driver?.vehicleNumber || '-';
        const note = document.getElementById('sj-note').value.trim();

        const now = new Date();
        const ticketNo = `SJ-${(tx.date || '').replace(/-/g, '')}-${String(tx.id || '').slice(-4).toUpperCase()}`;
        const sj = {
            ticketNo,
            dateDisplay: tx.date ? formatDate(tx.date) : formatDate(),
            timeDisplay: now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
            buyerName: buyer ? buyer.name : 'Umum',
            driverName: driver ? driver.name : '-',
            vehicleNumber: nopol,
            qty: sale.qty || 1,
            unit: buyer?.unit || 'Rit',
            note
        };

        try {
            const bytes = buildSuratJalanEscPos(sj);
            const fallbackHtml = buildSuratJalanHtml(sj);
            await printEscPosOrFallback(bytes, fallbackHtml, `Surat Jalan ${ticketNo}`);
            window.closeModal();
        } catch (err) {
            alert('Gagal mencetak Surat Jalan: ' + err.message);
        }
    };
};

// Expose badge updater saat app siap
window.updateHeaderPrinterBadge = updateHeaderPrinterBadge;

