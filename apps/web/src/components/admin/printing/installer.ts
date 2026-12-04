/**
 * Installation of the print service on a restaurant computer, prepared in the browser right after
 * the key is created (the key is shown once and never stored in clear on the server).
 */

const CRLF = "\r\n";

/**
 * Windows installer, the only file to download: asks for admin rights, then runs the complete
 * installation published by the site (public/stampa/installa.ps1): portable Node.js from nodejs.org
 * (checked against its official fingerprint), the print service, automatic start. Nothing has to be
 * installed beforehand. It deletes itself once done, since it contains the computer's key.
 */
export function windowsInstaller(origin: string, scriptPath: string, token: string): string {
  const installer = scriptPath.replace(/[^/]+$/, "installa.ps1");
  // ASCII only: cmd.exe reads batch files in the console code page.
  const ps = [
    "$ProgressPreference='SilentlyContinue'",
    "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12",
    "$w=New-Object Net.WebClient",
    "$w.Encoding=[Text.Encoding]::UTF8",
    `$s=$w.DownloadString('${origin}${installer}').TrimStart([char]0xFEFF)`,
    `& ([scriptblock]::Create($s)) -Server '${origin}' -Chiave '${token}'`,
  ].join("; ");
  const lines = [
    "@echo off",
    "setlocal",
    "title Le Palme Stampa - installazione",
    "net session >nul 2>&1",
    "if %errorlevel% neq 0 (",
    "  echo Servono i permessi di amministratore: conferma la richiesta di Windows.",
    `  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"`,
    "  exit /b",
    ")",
    "echo Installazione di Le Palme Stampa in corso: non chiudere questa finestra.",
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "${ps}"`,
    "if %errorlevel% neq 0 (",
    "  echo.",
    "  echo Installazione non riuscita: leggi il messaggio qui sopra, poi apri di nuovo questo file.",
    "  pause",
    "  exit /b 1",
    ")",
    "echo.",
    "echo Questo file conteneva la chiave del computer: ora si cancella da solo.",
    "pause",
    '(goto) 2>nul & del "%~f0"',
  ];
  return lines.join(CRLF) + CRLF;
}

export function windowsCommands(origin: string, scriptPath: string, token: string): string {
  const installer = scriptPath.replace(/[^/]+$/, "installa.ps1");
  return [
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object Net.WebClient; $w.Encoding=[Text.Encoding]::UTF8; & ([scriptblock]::Create($w.DownloadString('${origin}${installer}'))) -Server '${origin}' -Chiave '${token}'"`,
  ].join("\n");
}

export function linuxCommands(origin: string, scriptPath: string, token: string): string {
  return [
    `curl -fsSL -o lepalme-stampa.mjs ${origin}${scriptPath}`,
    `sudo node lepalme-stampa.mjs installa --server ${origin} --chiave ${token}`,
  ].join("\n");
}

/** Browser download of a generated file. */
export function downloadText(filename: string, text: string, type = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

/** The browser runs on Windows (the one-click installer is for Windows). */
export function isWindowsBrowser(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}
