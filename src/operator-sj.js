// ============================================================
// src/operator-sj.js — Pencatatan Surat Jalan Operator (Blind Input)
// ============================================================
import { getData, currentUser, createSuratJalan, updateSuratJalan, deleteSuratJalan, requestDeleteSuratJalan, rejectDeleteSuratJalan, formatDate, showToast } from './core.js';
import { printSuratJalanData } from './thermal-printer.js';

let sjFilterMode = 'today'; // 'today' | 'all'

function getTodayStr() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

window.render_operator_sj = () => {
    const container = document.getElementById('operator-sj');
    if (!container) return;
    const data = getData();
    const today = getTodayStr();

    const buyerOptions = '<option value="">-- Pilih Pembeli --</option>' +
        (data.buyers || []).map(b => `<option value="${b.id}">${b.name}</option>`).join('');

    const driverOptions = '<option value="">-- Pilih Sopir atau Ketik Manual --</option>' +
        (data.drivers || []).map(d => `<option value="${d.id}">${d.name} (${d.vehicleNumber || '-'})</option>`).join('');

    const displayList = sjFilterMode === 'all'
        ? (data.suratJalan || [])
        : (data.suratJalan || []).filter(sj => sj.date === today);

    container.innerHTML = `
        <div class="card" style="max-width: 820px; margin: 0 auto 1.5rem auto; border: 1px solid #bae6fd;">
            <div class="card-header" style="background: #f0f9ff; border-bottom: 1px solid #e0f2fe; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.75rem;">
                <div>
                    <div style="font-weight:800; font-size:1.1rem; color:#0c4a6e;">CV. RESEP — SURAT JALAN</div>
                    <div style="font-size:0.75rem; color:#475569;">Jl. Protokol - Sempol Maospati Magetan | Telp. 0351 865199</div>
                </div>
                <button type="button" class="btn btn-sm" style="background:white; border:1px solid #cbd5e1; color:#334155;" onclick="openThermalPrinterModal()">
                    <span class="material-symbols-outlined" style="font-size:16px;">print</span> Pengaturan Printer
                </button>
            </div>
            <div class="card-body">
                <form id="form-operator-sj" autocomplete="off">
                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem;">
                        <div class="form-group">
                            <label>Tanggal</label>
                            <input type="date" id="op-sj-date" class="form-control" value="${today}" required>
                        </div>
                        <div class="form-group">
                            <label>No. Surat Jalan (Otomatis jika kosong)</label>
                            <input type="text" id="op-sj-noseri" class="form-control" placeholder="Otomatis: 00001 / RESEP / ...">
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem;">
                        <div class="form-group">
                            <label>Kepada (Pembeli) *</label>
                            <select id="op-sj-buyer" class="form-control" required>${buyerOptions}</select>
                        </div>
                        <div class="form-group">
                            <label>Alamat Tujuan</label>
                            <input type="text" id="op-sj-address" class="form-control" placeholder="Otomatis dari data pembeli" readonly style="background:#f8fafc;">
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 1rem;">
                        <div class="form-group">
                            <label>Nama Barang *</label>
                            <input type="text" id="op-sj-item" class="form-control" value="Batu" required>
                        </div>
                        <div class="form-group">
                            <label>Sopir</label>
                            <select id="op-sj-driver-select" class="form-control">${driverOptions}</select>
                        </div>
                        <div class="form-group">
                            <label>Nama Sopir (Manual)</label>
                            <input type="text" id="op-sj-driver-name" class="form-control" placeholder="Contoh: P. Wasis">
                        </div>
                        <div class="form-group">
                            <label>NOPOL *</label>
                            <input type="text" id="op-sj-nopol" class="form-control" placeholder="AE 8727 UK" oninput="this.value=this.value.toUpperCase()" required>
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 2fr; gap: 1rem;">
                        <div class="form-group">
                            <label id="op-sj-qty-label">Qty (meter³) *</label>
                            <input type="number" id="op-sj-qty" class="form-control" step="0.01" min="0.01" placeholder="0" required>
                        </div>
                        <div class="form-group">
                            <label>Keterangan (Opsional)</label>
                            <input type="text" id="op-sj-note" class="form-control" placeholder="Catatan pengiriman...">
                        </div>
                    </div>

                    <div class="form-actions" style="justify-content:flex-end; gap:0.75rem; margin-top:1rem;">
                        <button type="button" id="btn-op-sj-save-only" class="btn" style="background:#e2e8f0; color:#1e293b;">
                            Simpan Saja
                        </button>
                        <button type="submit" id="btn-op-sj-submit" class="btn btn-primary" style="padding:0.65rem 1.5rem;">
                            <span class="material-symbols-outlined" style="font-size:18px;">print</span> Simpan & Cetak Surat Jalan
                        </button>
                    </div>
                </form>
            </div>
        </div>

        <div class="card" style="max-width: 820px; margin: 0 auto;">
            <div class="card-header d-flex justify-between align-center" style="flex-wrap:wrap; gap:0.5rem;">
                <h2>Daftar Surat Jalan (${sjFilterMode === 'all' ? 'Semua Tanggal' : formatDate(today)})</h2>
                <div class="d-flex align-center" style="gap:0.5rem;">
                    <select id="op-sj-filter-mode" class="form-control" style="padding:0.25rem 0.5rem; width:auto; font-size:0.8rem;" onchange="changeSjFilterMode(this.value)">
                        <option value="today" ${sjFilterMode === 'today' ? 'selected' : ''}>Hari Ini</option>
                        <option value="all" ${sjFilterMode === 'all' ? 'selected' : ''}>Semua Tanggal</option>
                    </select>
                    <span class="badge" style="background:#e0f2fe; color:#0369a1;">${displayList.length} Truk</span>
                </div>
            </div>
            <div class="card-body">
                <div class="table-responsive">
                    <table class="table">
                        <thead>
                            <tr>
                                <th>No. Surat Jalan</th>
                                <th>Tanggal</th>
                                <th>Kepada</th>
                                <th>Barang</th>
                                <th>Sopir</th>
                                <th>Nopol</th>
                                <th>Qty</th>
                                <th>Aksi</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${displayList.length === 0
                                ? '<tr><td colspan="8" class="text-center text-muted">Belum ada surat jalan</td></tr>'
                                : displayList.map(sj => {
                                    const isAdmin = currentUser?.profile?.role === 'Admin';
                                    const isPendingDel = sj.delete_status === 'pending';
                                    let actionHtml = `
                                        <button type="button" class="btn btn-sm" style="background:#0ea5e9; color:white; padding:2px 8px;" onclick="reprintOperatorSj('${sj.id}')">Cetak</button>
                                        <button type="button" class="btn btn-sm" style="background:var(--primary-color); color:white; padding:2px 8px;" onclick="openEditOperatorSjModal('${sj.id}')">Edit</button>
                                    `;
                                    if (isPendingDel) {
                                        if (isAdmin) {
                                            actionHtml += `
                                                <button type="button" class="btn btn-sm" style="background:#dc2626; color:white; padding:2px 8px;" onclick="handleApproveDeleteSj('${sj.id}')" title="Alasan: ${sj.delete_reason || '-'}">Setujui Hapus</button>
                                                <button type="button" class="btn btn-sm" style="background:#64748b; color:white; padding:2px 8px;" onclick="handleRejectDeleteSj('${sj.id}')">Tolak</button>
                                            `;
                                        } else {
                                            actionHtml += `<span class="badge warning" title="Menunggu persetujuan Admin: ${sj.delete_reason || '-'}">Menunggu Admin</span>`;
                                        }
                                    } else {
                                        actionHtml += `<button type="button" class="btn btn-sm" style="background:var(--danger); color:white; padding:2px 8px;" onclick="handleDeleteOperatorSj('${sj.id}')">Hapus</button>`;
                                    }
                                    return `
                                    <tr>
                                        <td style="font-weight:600; font-size:0.8rem;">
                                            ${sj.no_seri || '-'}
                                            ${isPendingDel ? `<div style="font-size:0.7rem; color:#b45309;">Ajuan hapus: ${sj.delete_reason || '-'}</div>` : ''}
                                        </td>
                                        <td style="font-size:0.8rem;">${sj.date ? formatDate(sj.date) : '-'}</td>
                                        <td><strong>${sj.buyer_name || '-'}</strong></td>
                                        <td>${sj.item_name || 'Batu'}</td>
                                        <td>${sj.driver_name || '-'}</td>
                                        <td><span class="badge" style="background:#f1f5f9; color:#0f172a;">${sj.nopol || '-'}</span></td>
                                        <td><strong>${sj.qty} ${sj.unit || 'M3'}</strong></td>
                                        <td>
                                            <div class="d-flex" style="gap:0.25rem; flex-wrap:wrap;">${actionHtml}</div>
                                        </td>
                                    </tr>`;
                                }).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    // Alias hyphenated render name for router
    const buyerSelect = document.getElementById('op-sj-buyer');
    const addrInput = document.getElementById('op-sj-address');
    const qtyLabel = document.getElementById('op-sj-qty-label');
    buyerSelect.addEventListener('change', () => {
        const b = (data.buyers || []).find(x => x.id === buyerSelect.value);
        addrInput.value = b ? (b.address || '-') : '';
        qtyLabel.textContent = `Qty (${b?.unit || 'meter³'}) *`;
    });

    const driverSelect = document.getElementById('op-sj-driver-select');
    const driverNameInput = document.getElementById('op-sj-driver-name');
    const nopolInput = document.getElementById('op-sj-nopol');
    driverSelect.addEventListener('change', () => {
        const d = (data.drivers || []).find(x => x.id === driverSelect.value);
        if (d) {
            driverNameInput.value = d.name || '';
            nopolInput.value = (d.vehicleNumber || '').toUpperCase();
        }
    });

    const submitSj = async (shouldPrint) => {
        const buyerId = buyerSelect.value;
        const qty = parseFloat(document.getElementById('op-sj-qty').value) || 0;
        const nopol = nopolInput.value.trim();
        if (!buyerId || qty <= 0 || !nopol) {
            alert('Mohon lengkapi Pembeli, Nopol, dan Qty (> 0).');
            return;
        }

        const btnSubmit = document.getElementById('btn-op-sj-submit');
        const btnSaveOnly = document.getElementById('btn-op-sj-save-only');
        btnSubmit.disabled = true;
        btnSaveOnly.disabled = true;

        try {
            const payload = {
                date: document.getElementById('op-sj-date').value || today,
                noSeri: document.getElementById('op-sj-noseri').value.trim(),
                buyerId,
                itemName: document.getElementById('op-sj-item').value.trim() || 'Batu',
                driverId: driverSelect.value || null,
                driverName: driverNameInput.value.trim() || '-',
                nopol,
                qty,
                note: document.getElementById('op-sj-note').value.trim()
            };

            const savedSj = await createSuratJalan(payload);
            if (!savedSj) return;

            showToast(`Surat Jalan ${savedSj.no_seri} tersimpan!`);
            if (shouldPrint) {
                await printSuratJalanData(savedSj);
            }
            window.render_operator_sj();
        } catch (err) {
            alert('Gagal menyimpan Surat Jalan: ' + err.message);
        } finally {
            btnSubmit.disabled = false;
            btnSaveOnly.disabled = false;
        }
    };

    document.getElementById('form-operator-sj').onsubmit = (e) => {
        e.preventDefault();
        submitSj(true);
    };
    document.getElementById('btn-op-sj-save-only').onclick = () => submitSj(false);
};

window['render_operator-sj'] = window.render_operator_sj;

window.reprintOperatorSj = async (sjId) => {
    const sj = (getData().suratJalan || []).find(x => x.id === sjId);
    if (!sj) return;
    try {
        await printSuratJalanData(sj);
    } catch (err) {
        alert('Gagal mencetak: ' + err.message);
    }
};

window.changeSjFilterMode = (mode) => {
    sjFilterMode = mode || 'today';
    window.render_operator_sj();
};

window.handleDeleteOperatorSj = async (sjId) => {
    const isAdmin = currentUser?.profile?.role === 'Admin';
    if (isAdmin) {
        if (!confirm('Hapus Surat Jalan ini? Data penjualan terkait pada tanggal tersebut juga akan disesuaikan.')) return;
        try {
            const ok = await deleteSuratJalan(sjId);
            if (ok) {
                showToast('Surat Jalan berhasil dihapus!');
                window.render_operator_sj();
            }
        } catch (err) {
            alert('Gagal menghapus Surat Jalan: ' + err.message);
        }
        return;
    }

    // Operator wajib mendapat otorisasi Admin (langsung atau ajukan persetujuan)
    const sj = (getData().suratJalan || []).find(x => x.id === sjId);
    const html = `
        <div style="display:flex; flex-direction:column; gap:1rem;">
            <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:0.5rem; padding:0.75rem; font-size:0.85rem; color:#991b1b;">
                <strong>Otorisasi Admin Diperlukan</strong><br>
                Penghapusan Surat Jalan <strong>${sj?.no_seri || ''}</strong> (${sj?.buyer_name || ''}) harus disetujui oleh Admin.
            </div>

            <form id="form-auth-delete-sj" autocomplete="off" style="border:1px solid #e2e8f0; border-radius:0.5rem; padding:0.85rem;">
                <div style="font-weight:600; font-size:0.85rem; margin-bottom:0.5rem; color:#0f172a;">1. Otorisasi Langsung (Admin di Lokasi)</div>
                <div class="form-group">
                    <label style="font-size:0.8rem;">Username Admin</label>
                    <input type="text" id="auth-admin-user" class="form-control" placeholder="Username Admin" required>
                </div>
                <div class="form-group">
                    <label style="font-size:0.8rem;">Password Admin</label>
                    <input type="password" id="auth-admin-pass" class="form-control" placeholder="Password Admin" required>
                </div>
                <button type="submit" class="btn btn-danger" style="width:100%; justify-content:center;">
                    Verifikasi Admin &amp; Hapus Sekarang
                </button>
            </form>

            <div style="border:1px solid #fde68a; background:#fffbeb; border-radius:0.5rem; padding:0.85rem;">
                <div style="font-weight:600; font-size:0.85rem; margin-bottom:0.5rem; color:#92400e;">2. Atau Ajukan Persetujuan ke Admin</div>
                <div class="form-group">
                    <label style="font-size:0.8rem;">Alasan Penghapusan</label>
                    <input type="text" id="req-delete-reason" class="form-control" placeholder="Contoh: Salah input pembeli / batal berangkat">
                </div>
                <button type="button" id="btn-req-delete-sj" class="btn" style="width:100%; justify-content:center; background:#f59e0b; color:white;">
                    Ajukan Hapus ke Admin
                </button>
            </div>
        </div>
    `;
    window.openModal('Otorisasi Penghapusan Surat Jalan', html, '480px');

    document.getElementById('form-auth-delete-sj').onsubmit = async (e) => {
        e.preventDefault();
        const username = document.getElementById('auth-admin-user').value.trim();
        const password = document.getElementById('auth-admin-pass').value;
        try {
            const ok = await deleteSuratJalan(sjId, { username, password });
            if (ok) {
                window.closeModal();
                showToast('Otorisasi berhasil, Surat Jalan dihapus!');
                window.render_operator_sj();
            }
        } catch (err) {
            alert(err.message);
        }
    };

    document.getElementById('btn-req-delete-sj').onclick = async () => {
        const reason = document.getElementById('req-delete-reason').value.trim() || 'Permintaan hapus oleh Operator';
        try {
            const ok = await requestDeleteSuratJalan(sjId, reason);
            if (ok) {
                window.closeModal();
                showToast('Pengajuan hapus dikirim ke Admin.');
                window.render_operator_sj();
            }
        } catch (err) {
            alert(err.message);
        }
    };
};

window.handleApproveDeleteSj = async (sjId) => {
    if (!confirm('Setujui penghapusan Surat Jalan ini? Data penjualan terkait juga akan dikurangi.')) return;
    try {
        const ok = await deleteSuratJalan(sjId);
        if (ok) {
            showToast('Penghapusan Surat Jalan disetujui!');
            window.render_operator_sj();
        }
    } catch (err) {
        alert('Gagal menyetujui: ' + err.message);
    }
};

window.handleRejectDeleteSj = async (sjId) => {
    try {
        const ok = await rejectDeleteSuratJalan(sjId);
        if (ok) {
            showToast('Pengajuan hapus ditolak.');
            window.render_operator_sj();
        }
    } catch (err) {
        alert('Gagal menolak: ' + err.message);
    }
};

window.openEditOperatorSjModal = (sjId) => {
    const data = getData();
    const sj = (data.suratJalan || []).find(x => x.id === sjId);
    if (!sj) return;

    const buyerOptions = (data.buyers || []).map(b => `<option value="${b.id}" ${b.id === sj.buyer_id ? 'selected' : ''}>${b.name}</option>`).join('');
    const driverOptions = '<option value="">-- Manual --</option>' +
        (data.drivers || []).map(d => `<option value="${d.id}" ${d.id === sj.driver_id ? 'selected' : ''}>${d.name} (${d.vehicleNumber || '-'})</option>`).join('');

    const html = `
        <form id="form-edit-sj" autocomplete="off">
            <div class="form-group">
                <label>No. Surat Jalan</label>
                <input type="text" id="edit-sj-noseri" class="form-control" value="${sj.no_seri || ''}" required>
            </div>
            <div class="form-group">
                <label>Tanggal</label>
                <input type="date" id="edit-sj-date" class="form-control" value="${sj.date || ''}" required>
            </div>
            <div class="form-group">
                <label>Kepada (Pembeli)</label>
                <select id="edit-sj-buyer" class="form-control" required>${buyerOptions}</select>
            </div>
            <div class="form-group">
                <label>Nama Barang</label>
                <input type="text" id="edit-sj-item" class="form-control" value="${sj.item_name || 'Batu'}" required>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
                <div class="form-group">
                    <label>Pilih Sopir</label>
                    <select id="edit-sj-driver-select" class="form-control">${driverOptions}</select>
                </div>
                <div class="form-group">
                    <label>Nama Sopir</label>
                    <input type="text" id="edit-sj-driver-name" class="form-control" value="${sj.driver_name || ''}">
                </div>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.75rem;">
                <div class="form-group">
                    <label>NOPOL</label>
                    <input type="text" id="edit-sj-nopol" class="form-control" value="${sj.nopol || ''}" oninput="this.value=this.value.toUpperCase()" required>
                </div>
                <div class="form-group">
                    <label>Qty (${sj.unit || 'M3'})</label>
                    <input type="number" id="edit-sj-qty" class="form-control" step="0.01" min="0.01" value="${sj.qty || 0}" required>
                </div>
            </div>
            <div class="form-group">
                <label>Keterangan</label>
                <input type="text" id="edit-sj-note" class="form-control" value="${sj.note || ''}">
            </div>
            <div class="form-actions">
                <button type="button" class="btn" onclick="closeModal()">Batal</button>
                <button type="submit" class="btn btn-primary">Simpan Perubahan</button>
            </div>
        </form>
    `;
    window.openModal('Edit Surat Jalan', html, '520px');

    document.getElementById('edit-sj-driver-select').addEventListener('change', (e) => {
        const drv = (data.drivers || []).find(d => d.id === e.target.value);
        if (drv) {
            document.getElementById('edit-sj-driver-name').value = drv.name || '';
            document.getElementById('edit-sj-nopol').value = (drv.vehicleNumber || '').toUpperCase();
        }
    });

    document.getElementById('form-edit-sj').onsubmit = async (e) => {
        e.preventDefault();
        try {
            const updated = await updateSuratJalan({
                id: sj.id,
                noSeri: document.getElementById('edit-sj-noseri').value.trim(),
                date: document.getElementById('edit-sj-date').value,
                buyerId: document.getElementById('edit-sj-buyer').value,
                itemName: document.getElementById('edit-sj-item').value.trim() || 'Batu',
                driverId: document.getElementById('edit-sj-driver-select').value || null,
                driverName: document.getElementById('edit-sj-driver-name').value.trim() || '-',
                nopol: document.getElementById('edit-sj-nopol').value.trim(),
                qty: parseFloat(document.getElementById('edit-sj-qty').value) || 0,
                note: document.getElementById('edit-sj-note').value.trim()
            });
            if (updated) {
                window.closeModal();
                showToast('Surat Jalan berhasil diperbarui!');
                window.render_operator_sj();
            }
        } catch (err) {
            alert('Gagal memperbarui Surat Jalan: ' + err.message);
        }
    };
};

