// ============================================================
// print-bridge.js — Local Thermal Print Bridge untuk PC Windows
// Jalankan: node print-bridge.js
// ============================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');

const PORT = 9100;
let selectedPrinter = process.env.PRINTER_NAME || '';
let selectedComPort = process.env.COM_PORT || '';

function listWindowsPrinters() {
    return new Promise((resolve) => {
        exec('powershell -NoProfile -Command "Get-Printer | Select-Object -ExpandProperty Name"', (err, stdout) => {
            if (err || !stdout) return resolve([]);
            const list = stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            resolve(list);
        });
    });
}

function sendRawToComPort(comPort, buffer) {
    return new Promise((resolve, reject) => {
        const tmpFile = path.join(os.tmpdir(), `escpos_${Date.now()}.bin`);
        fs.writeFileSync(tmpFile, buffer);
        const portName = comPort.toUpperCase().startsWith('COM') ? `\\\\.\\${comPort.toUpperCase()}` : comPort;
        exec(`cmd /c copy /b "${tmpFile}" "${portName}"`, (err, stdout, stderr) => {
            try { fs.unlinkSync(tmpFile); } catch (e) {}
            if (err) return reject(new Error(stderr || err.message));
            resolve(true);
        });
    });
}

function sendRawToWindowsPrinter(printerName, buffer) {
    return new Promise((resolve, reject) => {
        const tmpFile = path.join(os.tmpdir(), `escpos_${Date.now()}.bin`);
        fs.writeFileSync(tmpFile, buffer);
        // Gunakan Win32 RawPrinterHelper via PowerShell agar bisa kirim ESC/POS ke printer USB/Bluetooth Windows
        const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public class RawPrinterHelper {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }
    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);
    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

    public static bool SendFile(string printerName, string filePath) {
        byte[] bytes = File.ReadAllBytes(filePath);
        IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
        Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
        IntPtr hPrinter = IntPtr.Zero;
        DOCINFOA di = new DOCINFOA { pDocName = "CV RESEP Surat Jalan", pDataType = "RAW" };
        bool ok = false;
        if (OpenPrinter(printerName.Normalize(), out hPrinter, IntPtr.Zero)) {
            if (StartDocPrinter(hPrinter, 1, di)) {
                if (StartPagePrinter(hPrinter)) {
                    int written = 0;
                    ok = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out written);
                    EndPagePrinter(hPrinter);
                }
                EndDocPrinter(hPrinter);
            }
            ClosePrinter(hPrinter);
        }
        Marshal.FreeCoTaskMem(pUnmanagedBytes);
        return ok;
    }
}
"@
$res = [RawPrinterHelper]::SendFile('${printerName.replace(/'/g, "''")}', '${tmpFile.replace(/'/g, "''")}')
if (-not $res) { exit 1 }
`;
        const psFile = path.join(os.tmpdir(), `ps_print_${Date.now()}.ps1`);
        fs.writeFileSync(psFile, psScript, 'utf8');
        exec(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psFile}"`, (err, stdout, stderr) => {
            try { fs.unlinkSync(tmpFile); } catch (e) {}
            try { fs.unlinkSync(psFile); } catch (e) {}
            if (err) return reject(new Error(stderr || 'Gagal mengirim ke printer Windows: ' + printerName));
            resolve(true);
        });
    });
}

const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }

    if (req.method === 'GET' && req.url === '/status') {
        const printers = await listWindowsPrinters();
        if (!selectedPrinter && printers.length > 0) {
            const thermal = printers.find(p => /pos|thermal|80|58|rpp|xprinter|epson|bluetooth/i.test(p));
            selectedPrinter = thermal || printers[0];
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            ok: true,
            selectedPrinter,
            selectedComPort,
            printers
        }));
    }

    if (req.method === 'POST' && req.url === '/config') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
            try {
                const cfg = JSON.parse(body || '{}');
                if (cfg.printer !== undefined) selectedPrinter = cfg.printer;
                if (cfg.comPort !== undefined) selectedComPort = cfg.comPort;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, selectedPrinter, selectedComPort }));
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    if (req.method === 'POST' && req.url === '/print') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
            try {
                const payload = JSON.parse(body || '{}');
                const buf = Buffer.from(payload.base64 || '', 'base64');
                const com = payload.comPort || selectedComPort;
                const printer = payload.printer || selectedPrinter;

                if (com) {
                    await sendRawToComPort(com, buf);
                } else if (printer) {
                    await sendRawToWindowsPrinter(printer, buf);
                } else {
                    throw new Error('Belum ada printer Windows atau COM port yang dipilih.');
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e.message }));
            }
        });
        return;
    }

    res.writeHead(404);
    res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`Print Bridge aktif di http://127.0.0.1:${PORT}`);
});

