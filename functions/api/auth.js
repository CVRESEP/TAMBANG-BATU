import { createClient } from "@libsql/client/web";

const toBase64Url = (buf) => {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function sha256Hex(text) {
    const data = new TextEncoder().encode(String(text));
    const hash = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function signToken(payload, secret) {
    const enc = new TextEncoder();
    const body = toBase64Url(enc.encode(JSON.stringify(payload)));
    const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
    return `${body}.${toBase64Url(sig)}`;
}

export async function onRequestPost(context) {
    const { env, request } = context;

    try {
        const body = await request.json();
        const { username, password } = body;
        if (!username || !password) {
            return new Response(JSON.stringify({ error: "Username dan Password wajib diisi." }), {
                headers: { 'Content-Type': 'application/json' },
                status: 400
            });
        }

        const secret = env.AUTH_SECRET || env.TURSO_AUTH_TOKEN;
        if (!secret) {
            return new Response(JSON.stringify({ error: "Konfigurasi server belum lengkap." }), {
                headers: { 'Content-Type': 'application/json' },
                status: 500
            });
        }

        const client = createClient({
            url: env.TURSO_URL,
            authToken: env.TURSO_AUTH_TOKEN,
        });

        const result = await client.execute({
            sql: "SELECT id, full_name, email, password, role FROM profiles WHERE email = ?",
            args: [username]
        });

        if (result.rows.length > 0) {
            const user = result.rows[0];
            const stored = String(user.password || '');
            let valid = false;
            if (stored.startsWith('sha256:')) {
                const hashedInput = `sha256:${await sha256Hex(password)}`;
                valid = (hashedInput === stored);
            } else {
                valid = (stored === String(password));
            }

            if (valid) {
                const role = user.role || 'User';
                const token = await signToken({
                    id: user.id,
                    username: user.email,
                    role,
                    exp: Date.now() + 7 * 24 * 60 * 60 * 1000
                }, secret);

                return new Response(JSON.stringify({
                    success: true,
                    token,
                    user: {
                        username: user.email,
                        id: user.id,
                        profile: {
                            full_name: user.full_name,
                            role
                        }
                    }
                }), {
                    headers: { 'Content-Type': 'application/json' },
                    status: 200
                });
            }
        } else if (username === 'ADMIN' && password === 'ADMIN') {
            // Fallback jika akun ADMIN belum ada di tabel profiles
            const token = await signToken({
                id: 'admin-id',
                username: 'ADMIN',
                role: 'Admin',
                exp: Date.now() + 7 * 24 * 60 * 60 * 1000
            }, secret);

            return new Response(JSON.stringify({
                success: true,
                token,
                user: { username: 'ADMIN', id: 'admin-id', profile: { full_name: 'Administrator', role: 'Admin' } }
            }), { headers: { 'Content-Type': 'application/json' }, status: 200 });
        }

        return new Response(JSON.stringify({ error: "Username atau Password salah." }), {
            headers: { 'Content-Type': 'application/json' },
            status: 401
        });
    } catch (e) {
        return new Response(JSON.stringify({ error: "Terjadi kesalahan server: " + e.message }), { status: 500 });
    }
}
