import { createClient } from "@libsql/client/web";

const fromBase64Url = (str) => {
    const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
    const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
};

async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text));
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function verifyRequestAuth(request, env) {
    const authHeader = request.headers.get('Authorization') || '';
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    const parts = token.split('.');
    if (parts.length !== 2) return null;

    const secret = env.AUTH_SECRET || env.TURSO_AUTH_TOKEN;
    if (!secret) return null;

    try {
        const enc = new TextEncoder();
        const key = await crypto.subtle.importKey(
            'raw',
            enc.encode(secret),
            { name: 'HMAC', hash: 'SHA-256' },
            false,
            ['verify']
        );
        const sigBytes = fromBase64Url(parts[1]);
        const valid = await crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(parts[0]));
        if (!valid) return null;

        const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0])));
        if (!payload.exp || payload.exp < Date.now()) return null;
        return payload;
    } catch (e) {
        return null;
    }
}

export async function onRequestGet(context) {
    const { env, request } = context;
    const auth = await verifyRequestAuth(request, env);
    if (!auth) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
            headers: { 'Content-Type': 'application/json' },
            status: 401
        });
    }
    
    const client = createClient({
        url: env.TURSO_URL,
        authToken: env.TURSO_AUTH_TOKEN,
    });

    try {
        await ensureSuratJalanTable(client);

        if (auth.role === 'Operator') {
            const [buyers, drivers, suratJalan] = await Promise.all([
                client.execute("SELECT id, name, category, address, unit FROM buyers"),
                client.execute("SELECT id, name, vehiclenumber, phone FROM drivers"),
                client.execute("SELECT * FROM surat_jalan ORDER BY created_at DESC LIMIT 100")
            ]);
            return new Response(JSON.stringify({
                buyers: buyers.rows,
                drivers: drivers.rows,
                expenseTypes: [],
                settlements: [],
                deductions: [],
                transactions: [],
                profiles: [],
                solar: [],
                solarSuppliers: [],
                solarOverrides: [],
                suratJalan: suratJalan.rows
            }), {
                headers: { 'Content-Type': 'application/json' },
                status: 200
            });
        }

        const [buyers, drivers, expenseTypes, settlements, deductions, transactions, profiles, solar, solarSuppliers, solarOverrides, suratJalan] = await Promise.all([
            client.execute("SELECT * FROM buyers"),
            client.execute("SELECT * FROM drivers"),
            client.execute("SELECT * FROM expense_types"),
            client.execute("SELECT * FROM settlements"),
            client.execute("SELECT * FROM deductions"),
            client.execute("SELECT * FROM transactions"),
            client.execute("SELECT id, full_name, email, role, created_at FROM profiles"),
            client.execute("SELECT * FROM solar"),
            client.execute("SELECT * FROM solar_suppliers"),
            client.execute("SELECT * FROM solar_overrides"),
            client.execute("SELECT * FROM surat_jalan ORDER BY created_at DESC LIMIT 200")
        ]);

        return new Response(JSON.stringify({
            buyers: buyers.rows,
            drivers: drivers.rows,
            expenseTypes: expenseTypes.rows,
            settlements: settlements.rows,
            deductions: deductions.rows,
            transactions: transactions.rows,
            profiles: profiles.rows,
            solar: solar.rows,
            solarSuppliers: solarSuppliers ? solarSuppliers.rows : [],
            solarOverrides: solarOverrides ? solarOverrides.rows : [],
            suratJalan: suratJalan ? suratJalan.rows : []
        }), {
            headers: { 'Content-Type': 'application/json' },
            status: 200
        });
    } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500 });
    }
}

const ALLOWED_TABLES = new Set([
    'buyers', 'drivers', 'expense_types', 'settlements', 'deductions',
    'transactions', 'profiles', 'solar', 'solar_suppliers', 'solar_overrides', 'surat_jalan'
]);
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

let _sjTableChecked = false;
async function ensureSuratJalanTable(client) {
    if (_sjTableChecked) return;
    await client.execute(`
        CREATE TABLE IF NOT EXISTS surat_jalan (
            id TEXT PRIMARY KEY,
            no_seri TEXT,
            date TEXT,
            buyer_id TEXT,
            buyer_name TEXT,
            address TEXT,
            item_name TEXT,
            driver_id TEXT,
            driver_name TEXT,
            nopol TEXT,
            qty REAL,
            unit TEXT,
            note TEXT,
            operator_id TEXT,
            operator_name TEXT,
            delete_status TEXT DEFAULT '',
            delete_reason TEXT DEFAULT '',
            created_at TEXT
        )
    `);
    const info = await client.execute("PRAGMA table_info(surat_jalan)");
    const existing = new Set(info.rows.map(r => String(r.name).toLowerCase()));
    if (!existing.has('delete_status')) {
        await client.execute("ALTER TABLE surat_jalan ADD COLUMN delete_status TEXT DEFAULT ''");
    }
    if (!existing.has('delete_reason')) {
        await client.execute("ALTER TABLE surat_jalan ADD COLUMN delete_reason TEXT DEFAULT ''");
    }
    _sjTableChecked = true;
}

async function verifyAdminCredentials(client, username, password) {
    if (!username || !password) return false;
    const res = await client.execute({
        sql: "SELECT password, role FROM profiles WHERE email = ?",
        args: [String(username).trim()]
    });
    if (res.rows.length > 0) {
        const row = res.rows[0];
        if (row.role !== 'Admin') return false;
        const stored = String(row.password || '');
        if (stored.startsWith('sha256:')) {
            return (`sha256:${await sha256Hex(password)}` === stored);
        }
        return (stored === String(password));
    }
    return (username === 'ADMIN' && password === 'ADMIN');
}

// Kolom tambahan yang dibutuhkan fitur penagihan
const TX_PAYMENT_COLUMNS = {
    payments: "TEXT DEFAULT '[]'",
    paid_amount: 'REAL DEFAULT 0',
    paid_at: 'TEXT',
    payment_method: 'TEXT',
    payment_note: 'TEXT',
    status: "TEXT DEFAULT 'Belum Lunas'"
};

let _txColumnsChecked = false;
async function ensureTransactionColumns(client) {
    if (_txColumnsChecked) return;
    const info = await client.execute("PRAGMA table_info(transactions)");
    const existing = new Set(info.rows.map(r => String(r.name).toLowerCase()));
    for (const [col, def] of Object.entries(TX_PAYMENT_COLUMNS)) {
        if (!existing.has(col)) {
            await client.execute(`ALTER TABLE transactions ADD COLUMN ${col} ${def}`);
        }
    }
    _txColumnsChecked = true;
}

async function adjustTransactionSale(client, date, buyerId, deltaQty, deltaDriverCount) {
    if (!date || !buyerId) return;
    const buyerRes = await client.execute({ sql: "SELECT id, unitprice FROM buyers WHERE id = ?", args: [buyerId] });
    const unitPrice = buyerRes.rows.length > 0 ? (parseFloat(buyerRes.rows[0].unitprice) || 0) : 0;

    const txRes = await client.execute({
        sql: "SELECT * FROM transactions WHERE date = ? LIMIT 1",
        args: [date]
    });

    if (txRes.rows.length > 0) {
        const tx = txRes.rows[0];
        let salesArr = [];
        try {
            const parsed = typeof tx.sales === 'string' ? JSON.parse(tx.sales) : tx.sales;
            if (Array.isArray(parsed)) salesArr = parsed;
        } catch (e) {}

        const idx = salesArr.findIndex(s => s.buyerId === buyerId);
        if (idx > -1) {
            const existingSale = salesArr[idx];
            const nextQty = Math.max(0, (parseFloat(existingSale.qty) || 0) + deltaQty);
            const nextDriver = Math.max(0, (parseInt(existingSale.driverCount, 10) || 1) + deltaDriverCount);
            const saleUnitPrice = parseFloat(existingSale.hargaBatu ?? unitPrice) || unitPrice;
            if (nextQty <= 0) {
                salesArr.splice(idx, 1);
            } else {
                existingSale.qty = nextQty;
                existingSale.driverCount = Math.max(1, nextDriver);
                existingSale.total = nextQty * saleUnitPrice;
            }
        } else if (deltaQty > 0) {
            salesArr.push({
                buyerId,
                qty: deltaQty,
                total: deltaQty * unitPrice,
                driverCount: Math.max(1, deltaDriverCount),
                hargaBatu: unitPrice,
                sewaBreaker: 0,
                sewaBucket: 0,
                solarBreaker: 0,
                solarBucket: 0
            });
        }

        let hasExpenses = false;
        try {
            const expParsed = typeof tx.expenses === 'string' ? JSON.parse(tx.expenses) : tx.expenses;
            if (Array.isArray(expParsed) && expParsed.length > 0) hasExpenses = true;
        } catch (e) {}

        if (salesArr.length === 0 && !hasExpenses) {
            await client.execute({ sql: "DELETE FROM transactions WHERE id = ?", args: [tx.id] });
        } else {
            const newTotalAmount = salesArr.reduce((acc, s) => acc + (parseFloat(s.total) || 0), 0);
            await client.execute({
                sql: "UPDATE transactions SET sales = ?, totalamount = ? WHERE id = ?",
                args: [JSON.stringify(salesArr), newTotalAmount, tx.id]
            });
        }
    } else if (deltaQty > 0) {
        const txId = 'tx_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const lineTotal = deltaQty * unitPrice;
        const salesArr = [{
            buyerId,
            qty: deltaQty,
            total: lineTotal,
            driverCount: Math.max(1, deltaDriverCount),
            hargaBatu: unitPrice,
            sewaBreaker: 0,
            sewaBucket: 0,
            solarBreaker: 0,
            solarBucket: 0
        }];
        await client.execute({
            sql: `INSERT INTO transactions (id, date, buyerid, driverid, totalamount, operationalexpense, retributionexpense, status, sales, expenses)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [txId, date, buyerId, null, lineTotal, 0, 0, 'Belum Lunas', JSON.stringify(salesArr), '[]']
        });
    }
}

export async function onRequestPost(context) {
    const { env, request } = context;
    const auth = await verifyRequestAuth(request, env);
    if (!auth) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
            headers: { 'Content-Type': 'application/json' },
            status: 401
        });
    }

    const client = createClient({
        url: env.TURSO_URL,
        authToken: env.TURSO_AUTH_TOKEN,
    });

    try {
        const body = await request.json();

        // Handler khusus Operator & Admin: buat Surat Jalan + otomatis masuk ke Penjualan hari itu
        if (body.action === 'create_surat_jalan') {
            if (auth.role !== 'Admin' && auth.role !== 'Operator') {
                return new Response(JSON.stringify({ error: "Forbidden" }), {
                    headers: { 'Content-Type': 'application/json' },
                    status: 403
                });
            }
            await ensureSuratJalanTable(client);
            await ensureTransactionColumns(client);

            const p = body.payload || {};
            const date = String(p.date || '').trim() || new Date().toISOString().split('T')[0];
            const buyerId = String(p.buyerId || '').trim();
            const qty = parseFloat(p.qty) || 0;
            const itemName = String(p.itemName || 'Batu').trim();
            const driverId = p.driverId ? String(p.driverId).trim() : null;
            const driverName = String(p.driverName || '-').trim();
            const nopol = String(p.nopol || '-').trim().toUpperCase();
            const note = String(p.note || '').trim();

            if (!buyerId || qty <= 0) {
                return new Response(JSON.stringify({ error: "Pembeli dan Qty wajib diisi (> 0)." }), {
                    headers: { 'Content-Type': 'application/json' },
                    status: 400
                });
            }

            const buyerRes = await client.execute({
                sql: "SELECT id, name, address, unit, unitprice FROM buyers WHERE id = ?",
                args: [buyerId]
            });
            if (buyerRes.rows.length === 0) {
                return new Response(JSON.stringify({ error: "Data pembeli tidak ditemukan." }), {
                    headers: { 'Content-Type': 'application/json' },
                    status: 404
                });
            }
            const buyer = buyerRes.rows[0];
            const unitPrice = parseFloat(buyer.unitprice) || 0;

            // Nomor seri otomatis jika tidak diisi
            let noSeri = String(p.noSeri || '').trim();
            if (!noSeri) {
                const countRes = await client.execute("SELECT COUNT(*) AS cnt FROM surat_jalan");
                const seq = (Number(countRes.rows[0]?.cnt) || 0) + 1;
                const dParts = date.split('-');
                const mm = dParts[1] || String(new Date().getMonth() + 1).padStart(2, '0');
                const yyyy = dParts[0] || String(new Date().getFullYear());
                noSeri = `${String(seq).padStart(5, '0')} / RESEP / ${mm} / ${yyyy}`;
            }

            const sjId = 'sj_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            const createdAt = new Date().toISOString();

            await client.execute({
                sql: `INSERT INTO surat_jalan (id, no_seri, date, buyer_id, buyer_name, address, item_name, driver_id, driver_name, nopol, qty, unit, note, operator_id, operator_name, created_at)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                args: [
                    sjId, noSeri, date, buyer.id, buyer.name, buyer.address || '-',
                    itemName, driverId, driverName, nopol, qty, buyer.unit || 'M3',
                    note, auth.id || null, auth.username || 'Operator', createdAt
                ]
            });

            // Gabungkan otomatis ke transaksi penjualan tanggal tersebut
            await adjustTransactionSale(client, date, buyer.id, qty, 1);

            return new Response(JSON.stringify({
                success: true,
                suratJalan: {
                    id: sjId,
                    no_seri: noSeri,
                    date,
                    buyer_id: buyer.id,
                    buyer_name: buyer.name,
                    address: buyer.address || '-',
                    item_name: itemName,
                    driver_id: driverId,
                    driver_name: driverName,
                    nopol,
                    qty,
                    unit: buyer.unit || 'M3',
                    note,
                    operator_id: auth.id || null,
                    operator_name: auth.username || 'Operator',
                    created_at: createdAt
                }
            }), {
                headers: { 'Content-Type': 'application/json' },
                status: 200
            });
        }

        if (body.action === 'update_surat_jalan') {
            if (auth.role !== 'Admin' && auth.role !== 'Operator') {
                return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
            }
            await ensureSuratJalanTable(client);
            await ensureTransactionColumns(client);

            const p = body.payload || {};
            const id = String(p.id || '').trim();
            if (!id) return new Response(JSON.stringify({ error: "Missing Surat Jalan id" }), { status: 400 });

            const oldRes = await client.execute({ sql: "SELECT * FROM surat_jalan WHERE id = ?", args: [id] });
            if (oldRes.rows.length === 0) {
                return new Response(JSON.stringify({ error: "Surat Jalan tidak ditemukan" }), { status: 404 });
            }
            const oldSj = oldRes.rows[0];

            const date = String(p.date || oldSj.date).trim();
            const buyerId = String(p.buyerId || oldSj.buyer_id).trim();
            const qty = parseFloat(p.qty) || 0;
            const itemName = String(p.itemName || oldSj.item_name || 'Batu').trim();
            const driverId = p.driverId !== undefined ? (p.driverId || null) : oldSj.driver_id;
            const driverName = String(p.driverName ?? oldSj.driver_name ?? '-').trim();
            const nopol = String(p.nopol ?? oldSj.nopol ?? '-').trim().toUpperCase();
            const note = String(p.note ?? oldSj.note ?? '').trim();
            const noSeri = String(p.noSeri || oldSj.no_seri || '').trim();

            if (!buyerId || qty <= 0) {
                return new Response(JSON.stringify({ error: "Pembeli dan Qty wajib diisi (> 0)." }), { status: 400 });
            }

            const buyerRes = await client.execute({
                sql: "SELECT id, name, address, unit, unitprice FROM buyers WHERE id = ?",
                args: [buyerId]
            });
            if (buyerRes.rows.length === 0) {
                return new Response(JSON.stringify({ error: "Data pembeli tidak ditemukan." }), { status: 404 });
            }
            const buyer = buyerRes.rows[0];

            // Kurangi qty lama dari transaksi lama, lalu tambahkan qty baru ke transaksi baru
            await adjustTransactionSale(client, oldSj.date, oldSj.buyer_id, -(parseFloat(oldSj.qty) || 0), -1);
            await adjustTransactionSale(client, date, buyer.id, qty, 1);

            await client.execute({
                sql: `UPDATE surat_jalan
                      SET no_seri = ?, date = ?, buyer_id = ?, buyer_name = ?, address = ?, item_name = ?, driver_id = ?, driver_name = ?, nopol = ?, qty = ?, unit = ?, note = ?
                      WHERE id = ?`,
                args: [noSeri, date, buyer.id, buyer.name, buyer.address || '-', itemName, driverId, driverName, nopol, qty, buyer.unit || 'M3', note, id]
            });

            return new Response(JSON.stringify({
                success: true,
                suratJalan: {
                    ...oldSj,
                    no_seri: noSeri,
                    date,
                    buyer_id: buyer.id,
                    buyer_name: buyer.name,
                    address: buyer.address || '-',
                    item_name: itemName,
                    driver_id: driverId,
                    driver_name: driverName,
                    nopol,
                    qty,
                    unit: buyer.unit || 'M3',
                    note
                }
            }), { headers: { 'Content-Type': 'application/json' }, status: 200 });
        }

        if (body.action === 'delete_surat_jalan') {
            if (auth.role !== 'Admin' && auth.role !== 'Operator') {
                return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
            }
            await ensureSuratJalanTable(client);
            await ensureTransactionColumns(client);

            // Operator wajib menyertakan otorisasi akun Admin untuk menghapus langsung
            if (auth.role !== 'Admin') {
                const ok = await verifyAdminCredentials(client, body.adminUsername, body.adminPassword);
                if (!ok) {
                    return new Response(JSON.stringify({ error: "Otorisasi Admin gagal: username atau password Admin salah." }), {
                        headers: { 'Content-Type': 'application/json' },
                        status: 403
                    });
                }
            }

            const id = String(body.id || '').trim();
            if (!id) return new Response(JSON.stringify({ error: "Missing Surat Jalan id" }), { status: 400 });

            const oldRes = await client.execute({ sql: "SELECT * FROM surat_jalan WHERE id = ?", args: [id] });
            if (oldRes.rows.length > 0) {
                const oldSj = oldRes.rows[0];
                await adjustTransactionSale(client, oldSj.date, oldSj.buyer_id, -(parseFloat(oldSj.qty) || 0), -1);
                await client.execute({ sql: "DELETE FROM surat_jalan WHERE id = ?", args: [id] });
            }

            return new Response(JSON.stringify({ success: true }), {
                headers: { 'Content-Type': 'application/json' },
                status: 200
            });
        }

        if (body.action === 'request_delete_surat_jalan') {
            if (auth.role !== 'Admin' && auth.role !== 'Operator') {
                return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
            }
            await ensureSuratJalanTable(client);
            const id = String(body.id || '').trim();
            const reason = String(body.reason || 'Permintaan hapus oleh Operator').trim();
            if (!id) return new Response(JSON.stringify({ error: "Missing Surat Jalan id" }), { status: 400 });

            await client.execute({
                sql: "UPDATE surat_jalan SET delete_status = 'pending', delete_reason = ? WHERE id = ?",
                args: [reason, id]
            });
            return new Response(JSON.stringify({ success: true, delete_status: 'pending', delete_reason: reason }), {
                headers: { 'Content-Type': 'application/json' },
                status: 200
            });
        }

        if (body.action === 'reject_delete_surat_jalan') {
            if (auth.role !== 'Admin') {
                return new Response(JSON.stringify({ error: "Forbidden: hanya Admin yang dapat menolak pengajuan hapus." }), { status: 403 });
            }
            await ensureSuratJalanTable(client);
            const id = String(body.id || '').trim();
            if (!id) return new Response(JSON.stringify({ error: "Missing Surat Jalan id" }), { status: 400 });

            await client.execute({
                sql: "UPDATE surat_jalan SET delete_status = '', delete_reason = '' WHERE id = ?",
                args: [id]
            });
            return new Response(JSON.stringify({ success: true }), {
                headers: { 'Content-Type': 'application/json' },
                status: 200
            });
        }

        if (auth.role !== 'Admin') {
            return new Response(JSON.stringify({ error: "Forbidden: hanya Admin yang dapat mengubah data" }), {
                headers: { 'Content-Type': 'application/json' },
                status: 403
            });
        }

        const { table, item } = body;

        if (!table || !item || item.id === undefined || item.id === null) {
            return new Response(JSON.stringify({ error: "Missing table, item, or item.id" }), { status: 400 });
        }
        if (!ALLOWED_TABLES.has(table)) {
            return new Response(JSON.stringify({ error: `Invalid table: ${table}` }), { status: 400 });
        }

        const safeItem = { ...item };
        if (table === 'profiles' && safeItem.password) {
            if (!String(safeItem.password).startsWith('sha256:')) {
                safeItem.password = `sha256:${await sha256Hex(safeItem.password)}`;
            }
        }

        const columns = Object.keys(safeItem).filter(c => safeItem[c] !== undefined);
        if (columns.some(c => !IDENT_RE.test(c))) {
            return new Response(JSON.stringify({ error: "Invalid column name" }), { status: 400 });
        }

        if (table === 'transactions') {
            await ensureTransactionColumns(client);
        }

        const toVal = v => (typeof v === 'object' && v !== null) ? JSON.stringify(v) : v;
        const updateCols = columns.filter(c => c !== 'id');

        // 1) Coba UPDATE dulu — mendukung update parsial (mis. hanya kolom pembayaran)
        let affected = 0;
        if (updateCols.length > 0) {
            const res = await client.execute({
                sql: `UPDATE ${table} SET ${updateCols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`,
                args: [...updateCols.map(c => toVal(safeItem[c])), safeItem.id]
            });
            affected = res.rowsAffected || 0;
        }

        // 2) Jika belum ada, INSERT baris baru
        if (affected === 0) {
            await client.execute({
                sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) ON CONFLICT (id) DO NOTHING`,
                args: columns.map(c => toVal(safeItem[c]))
            });
        }

        return new Response(JSON.stringify({ success: true }), {
            headers: { 'Content-Type': 'application/json' },
            status: 200
        });
    } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500 });
    }
}

export async function onRequestDelete(context) {
    const { env, request } = context;
    const auth = await verifyRequestAuth(request, env);
    if (!auth) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
            headers: { 'Content-Type': 'application/json' },
            status: 401
        });
    }
    if (auth.role !== 'Admin') {
        return new Response(JSON.stringify({ error: "Forbidden: hanya Admin yang dapat menghapus data" }), {
            headers: { 'Content-Type': 'application/json' },
            status: 403
        });
    }

    const url = new URL(request.url);
    const table = url.searchParams.get('table');
    const id = url.searchParams.get('id');

    if (!table || !id) {
        return new Response(JSON.stringify({ error: "Missing table or id" }), { status: 400 });
    }
    if (!ALLOWED_TABLES.has(table)) {
        return new Response(JSON.stringify({ error: `Invalid table: ${table}` }), { status: 400 });
    }

    const client = createClient({
        url: env.TURSO_URL,
        authToken: env.TURSO_AUTH_TOKEN,
    });

    try {
        let deletedTxDate = null;
        if (table === 'transactions') {
            const txRes = await client.execute({ sql: "SELECT date FROM transactions WHERE id = ?", args: [id] });
            if (txRes.rows.length > 0) deletedTxDate = txRes.rows[0].date;
        }

        await client.execute({ sql: `DELETE FROM ${table} WHERE id = ?`, args: [id] });

        if (table === 'transactions' && deletedTxDate) {
            await ensureSuratJalanTable(client);
            const remRes = await client.execute({ sql: "SELECT COUNT(*) AS cnt FROM transactions WHERE date = ?", args: [deletedTxDate] });
            if ((Number(remRes.rows[0]?.cnt) || 0) === 0) {
                await client.execute({ sql: "DELETE FROM surat_jalan WHERE date = ?", args: [deletedTxDate] });
            }
        }

        return new Response(JSON.stringify({ success: true }), {
            headers: { 'Content-Type': 'application/json' },
            status: 200
        });
    } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500 });
    }
}
