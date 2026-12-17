/**
 * Actualiza los enlaces de descarga (exe de escritorio y APK) del index.html
 * con los archivos actuales de la carpeta de Drive compartida.
 *
 * - Busca los archivos por nombre en la carpeta (IDs estables si se actualiza
 *   el contenido; si se reemplaza el archivo, toma el ID nuevo).
 * - Garantiza el permiso "cualquiera con el enlace" (lector) en cada archivo.
 * - Reemplaza href y texto de cada anchor bajo su etiqueta.
 * - Sale con código 0 siempre; escribe changed=true/false a $GITHUB_OUTPUT.
 *
 * Env: GOOGLE_DRIVE_FOLDER_ID (defecto: carpeta Apps) y credenciales vía
 * GOOGLE_SERVICE_ACCOUNT_KEY_BASE64 (GitHub Actions) o
 * GOOGLE_APPLICATION_CREDENTIALS (local).
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GoogleAuth } from "google-auth-library";

const FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID || "1PPFQ1L7dvS7ex6Zxu1xlODtqhb5KWog0";
const FILES = [
  { label: "Link de aplicación del .exe de escritorio:", name: "Cantico Digital Setup Microsoft Store.exe" },
  { label: "Link de aplicación del APK de android:", name: "Cantico-digital.apk" },
];
const INDEX = path.join(process.cwd(), "index.html");

let keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
let tmpDir = null;
if (!keyFile && process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64) {
  tmpDir = mkdtempSync(path.join(tmpdir(), "gcp-"));
  keyFile = path.join(tmpDir, "service-account.json");
  writeFileSync(keyFile, Buffer.from(process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64, "base64"));
}
if (!keyFile) throw new Error("Falta GOOGLE_APPLICATION_CREDENTIALS o GOOGLE_SERVICE_ACCOUNT_KEY_BASE64");

const auth = new GoogleAuth({ keyFile, scopes: ["https://www.googleapis.com/auth/drive"] });
const token = await auth.getAccessToken();
const api = async (method, urlPath, body) => {
  const res = await fetch(`https://www.googleapis.com/drive/v3${urlPath}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${urlPath} -> ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  return data;
};

const list = await api(
  "GET",
  `/files?q=${encodeURIComponent(`'${FOLDER_ID}' in parents and trashed = false`)}&fields=files(id,name)&supportsAllDrives=true&pageSize=100`,
);
const byName = new Map((list.files || []).map((f) => [f.name, f]));

let html = readFileSync(INDEX, "utf8");
let changed = false;

for (const { label, name } of FILES) {
  const file = byName.get(name);
  if (!file) {
    console.warn(`AVISO: no se encontró "${name}" en la carpeta de Drive`);
    continue;
  }
  // Permiso público de lectura (enlace para compartir)
  const perms = await api("GET", `/files/${file.id}/permissions?fields=permissions(type,role)`);
  const anyone = (perms.permissions || []).find((p) => p.type === "anyone");
  if (!anyone) {
    await api("POST", `/files/${file.id}/permissions?supportsAllDrives=true`, { type: "anyone", role: "reader" });
    console.log(`Permiso de enlace creado para ${name}`);
  }
  const url = `https://drive.google.com/file/d/${file.id}/view?usp=sharing`;
  const labelIdx = html.indexOf(label);
  if (labelIdx === -1) {
    console.warn(`AVISO: etiqueta no encontrada: ${label}`);
    continue;
  }
  // Bloque siguiente a la etiqueta (hasta el siguiente <p> de etiqueta o 600 chars)
  const slice = html.slice(labelIdx, labelIdx + 600);
  const m = /https:\/\/drive\.google\.com\/file\/d\/[^"\s<]+/.exec(slice);
  if (!m) {
    console.warn(`AVISO: sin enlace tras la etiqueta ${label}`);
    continue;
  }
  if (m[0] !== url) {
    html = html.slice(0, labelIdx) + slice.replaceAll(m[0], url) + html.slice(labelIdx + 600);
    // replaceAll sobre el slice también acota sustituciones fuera del bloque
    // si el URL viejo coincidiera en otro sitio legítimo (mismo archivo = correcto).
    changed = true;
    console.log(`Enlace actualizado (${name}): ${m[0]} -> ${url}`);
  } else {
    console.log(`Enlace al día (${name}): ${url}`);
  }
}

if (changed) {
  writeFileSync(INDEX, html);
  console.log("index.html actualizado");
} else {
  console.log("Sin cambios en los enlaces");
}
if (process.env.GITHUB_OUTPUT) {
  writeFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`, { flag: "a" });
}
if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
