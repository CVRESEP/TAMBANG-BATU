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
        const [buyers, drivers, expenseTypes, settlements, deductions, transactions, profiles, solar, solarSuppliers, solarOverrides] = await Promise.all([
            client.execute("SELECT * FROM buyers"),
            client.execute("SELECT * FROM drivers"),
            client.execute("SELECT * FROM expense_types"),
            client.execute("SELECT * FROM settlements"),
            client.execute("SELECT * FROM deductions"),
            client.execute("SELECT * FROM transactions"),
            client.execute("SELECT id, full_name, email, role, created_at FROM profiles"),
            client.execute("SELECT * FROM solar"),
            client.execute("SELECT * FROM solar_suppliers"),
            client.execute("SELECT * FROM solar_overrides")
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
            solarOverrides: solarOverrides ? solarOverrides.rows : []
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
    'transactions', 'profiles', 'solar', 'solar_suppliers', 'solar_overrides'
]);
const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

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

export async function onRequestPost(context) {
    const { env, request } = context;
    const auth = await verifyRequestAuth(request, env);
    if (!auth) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
            headers: { 'Content-Type': 'application/json' },
            status: 401
        });
    }
    if (auth.role !== 'Admin') {
        return new Response(JSON.stringify({ error: "Forbidden: hanya Admin yang dapat mengubah data" }), {
            headers: { 'Content-Type': 'application/json' },
            status: 403
        });
    }

    const client = createClient({
        url: env.TURSO_URL,
        authToken: env.TURSO_AUTH_TOKEN,
    });

    try {
        const body = await request.json();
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
        await client.execute({ sql: `DELETE FROM ${table} WHERE id = ?`, args: [id] });
        return new Response(JSON.stringify({ success: true }), {
            headers: { 'Content-Type': 'application/json' },
            status: 200
        });
    } catch (e) {
        return new Response(JSON.stringify({ error: e.message }), { status: 500 });
    }
}
