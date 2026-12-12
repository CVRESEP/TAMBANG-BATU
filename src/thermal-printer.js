// ============================================================
// src/thermal-printer.js — Koneksi Printer Thermal 80mm (ESC/POS)
// Mendukung: Web Bluetooth, Web Serial (USB/COM), RawBT (Android), & Browser Print 80mm
// ============================================================
import { getData, showToast, formatDate } from './core.js';

const STORAGE_KEY_MODE = 'thermal_printer_mode';
const STORAGE_KEY_PRINTER = 'thermal_last_printer';
const STORAGE_KEY_LAYOUT = 'thermal_sj_layout';
const BRIDGE_URL = 'http://127.0.0.1:9100';

let btDevice = null;
let btCharacteristic = null;
let serialPort = null;
let bridgeConnected = false;
let bridgePrinter = '';
let bridgePrinters = [];
let isReconnecting = false;
let lastReconnectError = '';

function saveLastPrinter(info) {
    try { localStorage.setItem(STORAGE_KEY_PRINTER, JSON.stringify(info)); } catch (e) {}
}

function getLastPrinter() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_PRINTER);
        return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
}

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

export function getSavedSjLayout() {
    return localStorage.getItem(STORAGE_KEY_LAYOUT) || 'vertical';
}

export function setSavedSjLayout(layout) {
    localStorage.setItem(STORAGE_KEY_LAYOUT, layout);
}

export function getPrinterStatus() {
    const btConnected = !!(btDevice && btDevice.gatt && btDevice.gatt.connected && btCharacteristic);
    const serialConnected = !!(serialPort && serialPort.writable);
    return {
        btConnected,
        btName: btDevice?.name || null,
        serialConnected,
        bridgeConnected,
        bridgePrinter,
        bridgePrinters,
        mode: getSavedPrinterMode()
    };
}

function updateHeaderPrinterBadge() {
    const btn = document.getElementById('btn-thermal-printer');
    if (!btn) return;
    const st = getPrinterStatus();
    const last = getLastPrinter();
    const connected = st.btConnected || st.serialConnected || st.bridgeConnected;
    btn.style.background = connected ? '#ecfdf5' : '#f8fafc';
    btn.style.borderColor = connected ? '#10b981' : '#cbd5e1';
    btn.style.color = connected ? '#047857' : '#334155';
    const label = btn.querySelector('.printer-status-text');
    if (label) {
        if (st.btConnected) {
            label.textContent = st.btName || 'BT Terhubung';
        } else if (st.serialConnected) {
            label.textContent = 'USB Terhubung';
        } else if (st.bridgeConnected) {
            label.textContent = st.bridgePrinter ? `PC: ${st.bridgePrinter}` : 'Bridge PC Aktif';
        } else if (last && last.name) {
            label.textContent = `${last.name} (Putus)`;
        } else {
            label.textContent = 'Printer';
        }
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
    font(b = false) { return this.raw(ESC, 0x4D, b ? 1 : 0); }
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
    const layout = getSavedSjLayout();
    const b = new EscPosBuilder()
        .init()
        .align('center')
        .bold(true).size(2, 2).line('CV. RESEP').size(1, 1).bold(false)
        .line('Jl. Protokol - Sempol Maospati Magetan')
        .line('Telp. 0351 865199 Fax. 0351 865773')
        .line('Email : cv.resep@gmail.com')
        .hr('=')
        .bold(true).size(1, 2).line('SURAT JALAN').size(1, 1).bold(false)
        .align('left')
        .kv('No.', sj.no_seri || sj.ticketNo || '-')
        .kv('Tanggal', sj.dateDisplay || '-')
        .hr('-')
        .kv('Kepada', sj.buyer_name || sj.buyerName || '-')
        .line(`Alamat Tujuan: ${sj.address || '-'}`)
        .hr('-');

    if (layout === 'table') {
        const col = (s, w) => {
            const str = String(s || '-');
            return str.length >= w ? str.slice(0, w) : str + ' '.repeat(w - str.length);
        };
        b.font(true)
            .bold(true)
            .line(col('BARANG', 10) + ' ' + col('SOPIR', 13) + ' ' + col('NOPOL', 12) + ' ' + col('QTY', 9) + ' ' + col('KET', 16))
            .bold(false)
            .hr('-', 64)
            .line(
                col(sj.item_name || 'Batu', 10) + ' ' +
                col(sj.driver_name || sj.driverName || '-', 13) + ' ' +
                col(sj.nopol || sj.vehicleNumber || '-', 12) + ' ' +
                col(`${sj.qty} ${sj.unit || 'M3'}`, 9) + ' ' +
                col(sj.note || '-', 16)
            )
            .font(false);
    } else {
        b.kv('Nama Barang', sj.item_name || 'Batu')
            .kv('Sopir', sj.driver_name || sj.driverName || '-')
            .kv('Nopol', sj.nopol || sj.vehicleNumber || '-')
            .bold(true)
            .kv('Qty', `${sj.qty} ${sj.unit || 'M3'}`)
            .bold(false)
            .line(`Keterangan : ${sj.note || '-'}`);
    }

    b.hr('-')
        .align('center')
        .line('Pengirim              Penerima')
        .feed(3)
        .line('(...............)    (...............)')
        .hr('=')
        .line('Catatan Penting:')
        .line('Surat jalan ini berlaku apabila mencantumkan')
        .line('nomor seri yang tercatat dalam register')
        .line('pengiriman serta ditandatangani oleh')
        .line('penanggungjawab operasional CV RESEP.')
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
    saveLastPrinter({ type: 'bluetooth', id: btDevice.id, name: btDevice.name || 'Printer Bluetooth' });
    updateHeaderPrinterBadge();
    return btDevice.name || 'Printer Bluetooth';
}

async function connectBtDeviceGatt(device) {
    btDevice = device;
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
    if (!foundChar) throw new Error('Karakteristik tulis tidak ditemukan');
    btCharacteristic = foundChar;
    updateHeaderPrinterBadge();
    return true;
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
    const portInfo = serialPort.getInfo ? serialPort.getInfo() : {};
    saveLastPrinter({ type: 'serial', name: 'Printer USB/COM', usbVendorId: portInfo.usbVendorId || null, usbProductId: portInfo.usbProductId || null });
    updateHeaderPrinterBadge();
    return 'Printer USB/Serial';
}

export async function connectBridgePrinter() {
    const res = await fetch(`${BRIDGE_URL}/status`);
    if (!res.ok) throw new Error('Print Bridge tidak merespons');
    const info = await res.json();
    bridgeConnected = true;
    bridgePrinter = info.selectedPrinter || '';
    bridgePrinters = info.printers || [];
    setSavedPrinterMode('bridge');
    saveLastPrinter({ type: 'bridge', name: bridgePrinter || 'Print Bridge PC' });
    updateHeaderPrinterBadge();
    return bridgePrinter || 'Print Bridge PC';
}

async function sendEscPosBridge(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const base64 = btoa(bin);
    const res = await fetch(`${BRIDGE_URL}/print`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64, printer: bridgePrinter })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || 'Gagal mencetak via Print Bridge');
}

export async function autoReconnectPrinter(retries = 2) {
    if (isReconnecting) return false;
    const st = getPrinterStatus();
    if (st.btConnected || st.serialConnected || st.bridgeConnected) return true;

    const last = getLastPrinter();
    isReconnecting = true;
    lastReconnectError = '';

    try {
        // 0) Cek Print Bridge PC jika mode bridge atau printer terakhir bridge
        if (getSavedPrinterMode() === 'bridge' || last?.type === 'bridge') {
            try {
                await connectBridgePrinter();
                return true;
            } catch (e) {
                lastReconnectError = 'Print Bridge PC (127.0.0.1:9100) belum dijalankan.';
            }
        }

        for (let attempt = 0; attempt <= retries; attempt++) {
            try {
                // 1) Cek USB / Serial ports yang sudah pernah diberi izin
                if ((!last || last.type === 'serial') && navigator.serial?.getPorts) {
                    const ports = await navigator.serial.getPorts();
                    if (ports.length > 0) {
                        const matched = (last && last.usbVendorId)
                            ? (ports.find(p => p.getInfo && p.getInfo().usbVendorId === last.usbVendorId) || ports[0])
                            : ports[0];
                        if (!matched.writable) {
                            await matched.open({ baudRate: 9600 });
                        }
                        serialPort = matched;
                        updateHeaderPrinterBadge();
                        return true;
                    }
                }

                // 2) Cek Bluetooth devices yang sudah pernah dipair
                if ((!last || last.type === 'bluetooth') && navigator.bluetooth) {
                    if (typeof navigator.bluetooth.getDevices === 'function') {
                        const devices = await navigator.bluetooth.getDevices();
                        if (devices.length > 0) {
                            const matched = (last && (last.id || last.name))
                                ? (devices.find(d => d.id === last.id || d.name === last.name) || devices[0])
                                : devices[0];
                            await connectBtDeviceGatt(matched);
                            return true;
                        } else if (last?.type === 'bluetooth') {
                            lastReconnectError = 'Perangkat Bluetooth belum tersimpan di izin browser.';
                        }
                    } else if (last?.type === 'bluetooth') {
                        lastReconnectError = 'Browser ini belum mengaktifkan navigator.bluetooth.getDevices() untuk auto-reconnect saat reload.';
                    }
                }
                break; // Tidak ada device yang bisa dicoba ulang
            } catch (err) {
                lastReconnectError = err?.message || String(err);
                if (attempt < retries) {
                    await new Promise(r => setTimeout(r, 600));
                }
            }
        }
    } finally {
        isReconnecting = false;
        updateHeaderPrinterBadge();
    }
    return false;
}

// Lepas port dengan bersih saat halaman di-reload agar tidak terkunci oleh OS
window.addEventListener('pagehide', () => {
    try {
        if (serialPort && serialPort.writable) {
            serialPort.close().catch(() => {});
        }
    } catch (e) {}
    try {
        if (btDevice && btDevice.gatt && btDevice.gatt.connected) {
            btDevice.gatt.disconnect();
        }
    } catch (e) {}
});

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
            <div style="font-size:10px;">Jl. Protokol - Sempol Maospati Magetan</div>
            <div style="font-size:10px;">Telp. 0351 865199 Fax. 0351 865773</div>
            <div style="font-size:10px;">Email : cv.resep@gmail.com</div>
        </div>
        <div class="hr-double"></div>
        <div class="center bold" style="font-size:14px; margin-bottom:4px;">SURAT JALAN</div>
        <div class="row"><span>No.</span><span class="bold">${sj.no_seri || sj.ticketNo || '-'}</span></div>
        <div class="row"><span>Tanggal</span><span>${sj.dateDisplay || '-'}</span></div>
        <div class="hr"></div>
        <div class="row"><span>Kepada</span><span class="bold">${sj.buyer_name || sj.buyerName || '-'}</span></div>
        <div style="font-size:11px; margin-top:2px;">Alamat Tujuan: ${sj.address || '-'}</div>
        <div class="hr"></div>
        <div class="row"><span>Nama Barang</span><span class="bold">${sj.item_name || 'Batu'}</span></div>
        <div class="row"><span>Sopir</span><span>${sj.driver_name || sj.driverName || '-'}</span></div>
        <div class="row"><span>Nopol</span><span class="bold">${sj.nopol || sj.vehicleNumber || '-'}</span></div>
        <div class="row bold" style="font-size:13px; margin-top:2px;"><span>Qty</span><span>${sj.qty} ${sj.unit || 'M3'}</span></div>
        <div style="margin-top:3px;">Keterangan: ${sj.note || '-'}</div>
        <div class="hr"></div>
        <div class="sig">
            <div>Pengirim<div class="sig-space"></div>(...............)</div>
            <div>Penerima<div class="sig-space"></div>(...............)</div>
        </div>
        <div class="hr-double"></div>
        <div style="font-size:9px; text-align:justify; line-height:1.25;">
            <strong>Catatan Penting :</strong> Surat jalan ini berlaku apabila mencantumkan nomor seri yang tercatat dalam register pengiriman serta ditandatangani oleh penanggungjawab operasional yang ditunjuk oleh CV RESEP.
        </div>
    `;
}

function printSuratJalanLandscape(sj) {
    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>Surat Jalan ${sj.no_seri || ''}</title>
<style>
    @page { size: 80mm 145mm; margin: 2mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 76mm; height: 140mm; overflow: hidden; font-family: Arial, sans-serif; color: #000; }
    .rotated-sheet {
        width: 136mm;
        height: 74mm;
        transform: rotate(90deg) translateY(-74mm);
        transform-origin: top left;
        padding: 3mm 4mm;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        font-size: 10px;
    }
    .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .company-box { border: 1px solid #000; border-radius: 6px; padding: 4px 8px; font-size: 9px; line-height: 1.3; }
    .company-box .name { font-weight: bold; font-size: 12px; }
    .doc-info { text-align: right; }
    .doc-info .doc-title { font-size: 16px; font-weight: bold; letter-spacing: 1px; }
    .recipient { margin: 4px 0; font-size: 10px; line-height: 1.4; }
    table { width: 100%; border-collapse: collapse; margin: 4px 0; font-size: 10px; }
    th, td { border: 1px solid #000; padding: 4px 6px; text-align: center; }
    th { font-weight: bold; background: #f3f4f6; }
    td.item-cell { height: 34px; vertical-align: middle; font-weight: bold; }
    .sigs { display: flex; justify-content: space-around; text-align: center; margin-top: 4px; font-size: 10px; }
    .sig-line { margin-top: 22px; }
    .note { font-size: 7.5px; line-height: 1.25; margin-top: 4px; }
</style>
</head>
<body>
<div class="rotated-sheet">
    <div class="top">
        <div class="company-box">
            <div class="name">CV. RESEP</div>
            <div>Jl. Protokol - Sempol Maospati Magetan</div>
            <div>Telp. 0351 865199 Fax. 0351 865773</div>
            <div>Email : cv.resep@gmail.com</div>
        </div>
        <div class="doc-info">
            <div class="doc-title">SURAT JALAN</div>
            <div>No. <strong>${sj.no_seri || '-'}</strong></div>
            <div>Tanggal : <strong>${sj.dateDisplay || '-'}</strong></div>
        </div>
    </div>
    <div class="recipient">
        <div>Kepada &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;: <strong>${sj.buyer_name || sj.buyerName || '-'}</strong></div>
        <div>Alamat Tujuan : ${sj.address || '-'}</div>
    </div>
    <table>
        <thead>
            <tr>
                <th>NAMA BARANG</th>
                <th>SOPIR</th>
                <th>NOPOL</th>
                <th>Qty (${sj.unit || 'M3'})</th>
                <th>KETERANGAN</th>
            </tr>
        </thead>
        <tbody>
            <tr>
                <td class="item-cell">${sj.item_name || 'Batu'}</td>
                <td class="item-cell">${sj.driver_name || sj.driverName || '-'}</td>
                <td class="item-cell">${sj.nopol || sj.vehicleNumber || '-'}</td>
                <td class="item-cell">${sj.qty}</td>
                <td class="item-cell">${sj.note || ''}</td>
            </tr>
        </tbody>
    </table>
    <div class="sigs">
        <div>Pengirim<div class="sig-line">(.......................)</div></div>
        <div>Penerima<div class="sig-line">(.......................)</div></div>
    </div>
    <div class="note">
        <strong>Catatan Penting :</strong> Surat jalan ini berlaku apabila mencantumkan nomor seri yang tercatat dalam register pengiriman serta ditandatangani oleh penanggungjawab operasional yang ditunjuk oleh CV RESEP.
    </div>
</div>
<script>window.onload = () => { window.focus(); window.print(); };<\/script>
</body>
</html>`;
    const win = window.open('', '_blank', 'width=560,height=420');
    if (win) {
        win.document.open();
        win.document.write(html);
        win.document.close();
    } else {
        showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak.', 'warning');
    }
}

export async function printSuratJalanData(sj) {
    const dParts = String(sj.date || '').split('-');
    const dateDisplay = dParts.length === 3 ? `${dParts[2]}-${dParts[1]}-${dParts[0]}` : (sj.dateDisplay || formatDate());
    const normalized = { ...sj, dateDisplay };
    if (getSavedSjLayout() === 'landscape') {
        printSuratJalanLandscape(normalized);
        return;
    }
    const bytes = buildSuratJalanEscPos(normalized);
    const fallbackHtml = buildSuratJalanHtml(normalized);
    await printEscPosOrFallback(bytes, fallbackHtml, `Surat Jalan ${sj.no_seri || sj.ticketNo || ''}`);
}
window.printSuratJalanData = printSuratJalanData;

// ---- Kirim cetak otomatis sesuai koneksi aktif ----
export async function printEscPosOrFallback(escPosBytes, fallbackHtml, fallbackTitle) {
    let st = getPrinterStatus();
    if (!st.btConnected && !st.serialConnected && st.mode !== 'rawbt') {
        await autoReconnectPrinter();
        st = getPrinterStatus();
    }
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
    if (st.bridgeConnected || mode === 'bridge') {
        await sendEscPosBridge(escPosBytes);
        showToast(`Berhasil dicetak ke ${bridgePrinter || 'Printer PC'}!`);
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
    const last = getLastPrinter();
    const isConnected = st.btConnected || st.serialConnected || st.bridgeConnected;
    const connLabel = st.btConnected
        ? (st.btName || 'Bluetooth')
        : (st.serialConnected ? 'USB/Serial' : (st.bridgePrinter ? `Bridge PC: ${st.bridgePrinter}` : 'Bridge PC'));
    const statusBadge = isConnected
        ? `<span class="badge success">Terhubung (${connLabel})</span>`
        : `<span class="badge warning">Belum Terhubung Langsung</span>`;

    const reconnectBanner = (!isConnected && last) ? `
        <div style="background:#fffbeb; border:1px solid #fde68a; border-radius:0.5rem; padding:0.75rem; font-size:0.8rem; color:#92400e;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem;">
                <span>Printer terakhir: <strong>${last.name || last.type}</strong></span>
                <button type="button" class="btn btn-sm" style="background:#f59e0b; color:white;" onclick="handleQuickReconnect()">
                    Sambung Ulang
                </button>
            </div>
            ${lastReconnectError ? `<div style="margin-top:0.35rem; font-size:0.75rem; color:#b45309;">Info: ${lastReconnectError}</div>` : ''}
        </div>
    ` : '';

    const bridgePrinterSelector = (st.bridgeConnected && st.bridgePrinters.length > 0) ? `
        <div class="form-group" style="margin:0;">
            <label style="font-size:0.8rem; font-weight:600;">Pilih Printer Windows (Print Bridge)</label>
            <select class="form-control" onchange="selectBridgePrinter(this.value)">
                ${st.bridgePrinters.map(p => `<option value="${p}" ${p === st.bridgePrinter ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
        </div>
    ` : '';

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
            ${reconnectBanner}
            ${bridgePrinterSelector}

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
                <button type="button" class="btn" style="background:#4f46e5; color:white; justify-content:center;" onclick="handleConnectBluetooth()">
                    <span class="material-symbols-outlined">bluetooth</span> Hubungkan Bluetooth
                </button>
                <button type="button" class="btn" style="background:#0284c7; color:white; justify-content:center;" onclick="handleConnectSerial()">
                    <span class="material-symbols-outlined">usb</span> Hubungkan USB / COM
                </button>
            </div>
            <button type="button" class="btn" style="background:#10b981; color:white; justify-content:center;" onclick="handleConnectBridge()">
                <span class="material-symbols-outlined">computer</span> Hubungkan Print Bridge PC (Auto-Connect)
            </button>

            <div class="form-group" style="margin:0;">
                <label style="font-size:0.8rem; font-weight:600;">Format Cetak Surat Jalan</label>
                <select id="thermal-layout-select" class="form-control" onchange="changeSjLayout(this.value)">
                    <option value="vertical" ${getSavedSjLayout() === 'vertical' ? 'selected' : ''}>Vertikal 80mm (Standar Struk — Paling Jelas)</option>
                    <option value="table" ${getSavedSjLayout() === 'table' ? 'selected' : ''}>Tabel Horizontal 64-Kolom (ESC/POS Font B)</option>
                    <option value="landscape" ${getSavedSjLayout() === 'landscape' ? 'selected' : ''}>Horizontal / Landscape 90° (Via Browser Print)</option>
                </select>
            </div>

            <div class="form-group" style="margin:0;">
                <label style="font-size:0.8rem; font-weight:600;">Mode Cetak Default (Jika Tidak Terhubung Langsung)</label>
                <select id="thermal-mode-select" class="form-control" onchange="changeThermalMode(this.value)">
                    <option value="auto" ${st.mode === 'auto' ? 'selected' : ''}>Browser Print Dialog (80mm CSS — Windows/Android)</option>
                    <option value="bridge" ${st.mode === 'bridge' ? 'selected' : ''}>Local Print Bridge PC (Windows 127.0.0.1:9100)</option>
                    <option value="rawbt" ${st.mode === 'rawbt' ? 'selected' : ''}>RawBT App (Android Bluetooth Classic SPP)</option>
                </select>
                <small style="color:#64748b; display:block; margin-top:0.35rem;">
                    Tips PC: Jalankan <code>npm run print-bridge</code> agar printer Windows selalu tersambung otomatis meski browser di-reload.
                </small>
            </div>
        </div>
    `;
    window.openModal('Pengaturan Printer Thermal 80mm', html, '520px');
};

window.handleConnectBridge = async () => {
    try {
        const name = await connectBridgePrinter();
        showToast(`Print Bridge terhubung (${name})`);
        window.openThermalPrinterModal();
    } catch (e) {
        alert('Print Bridge PC belum berjalan. Jalankan "npm run print-bridge" di terminal PC terlebih dahulu.');
    }
};

window.selectBridgePrinter = async (printerName) => {
    bridgePrinter = printerName;
    saveLastPrinter({ type: 'bridge', name: printerName });
    updateHeaderPrinterBadge();
    try {
        await fetch(`${BRIDGE_URL}/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ printer: printerName })
        });
        showToast(`Printer dipilih: ${printerName}`);
    } catch (e) {}
};

window.handleQuickReconnect = async () => {
    const ok = await autoReconnectPrinter(1);
    if (ok) {
        showToast('Berhasil menyambung ulang ke printer!');
        window.openThermalPrinterModal();
    } else {
        const last = getLastPrinter();
        if (last?.type === 'bluetooth') {
            await window.handleConnectBluetooth();
        } else {
            await window.handleConnectSerial();
        }
    }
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

window.changeSjLayout = (layout) => {
    setSavedSjLayout(layout);
    showToast('Format Surat Jalan disimpan.');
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

// Expose badge updater & auto-reconnect saat halaman dimuat
window.updateHeaderPrinterBadge = updateHeaderPrinterBadge;
window.autoReconnectPrinter = autoReconnectPrinter;

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { autoReconnectPrinter(); });
} else {
    autoReconnectPrinter();
}

