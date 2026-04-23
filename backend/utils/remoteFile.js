import { NodeSSH } from "node-ssh";
import fs from "fs";
import path from "path";
import { decryptPassword } from "./passwordEncryption.js";

const runtimeBackendDir = process.env.VEHERE_BACKEND_DIR ? path.resolve(process.env.VEHERE_BACKEND_DIR) : process.cwd();
const DATA_DIR = path.join(runtimeBackendDir, "data");
const DEVICES_JSON_PATH = path.join(DATA_DIR, "devices.json");

function getDeviceCredentials(ip) {
  try {
    if (!fs.existsSync(DEVICES_JSON_PATH)) return null;
    const raw = fs.readFileSync(DEVICES_JSON_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const device = parsed.devices.find(d => d.os?.host === ip || d.ilo?.host === ip);
    if (!device) return null;
    
    return {
      host: device.os?.host,
      username: device.os?.username,
      password: decryptPassword(device.os?.passwordEnc || ""),
    };
  } catch (err) {
    return null;
  }
}

export async function readRemoteFile(ip, filePath) {
  const creds = getDeviceCredentials(ip);
  if (!creds || !creds.host || !creds.username) throw new Error("Device credentials not found");

  const ssh = new NodeSSH();
  await ssh.connect({
    host: creds.host,
    username: creds.username,
    password: creds.password,
    tryKeyboard: true,
    readyTimeout: 10000,
  });

  try {
    const res = await ssh.execCommand(`cat "${filePath}"`);
    if (res.stderr && !res.stdout) throw new Error(res.stderr);
    return res.stdout;
  } finally {
    ssh.dispose();
  }
}

export async function writeRemoteFile(ip, filePath, content) {
  const creds = getDeviceCredentials(ip);
  if (!creds || !creds.host || !creds.username) throw new Error("Device credentials not found");

  const ssh = new NodeSSH();
  await ssh.connect({
    host: creds.host,
    username: creds.username,
    password: creds.password,
    tryKeyboard: true,
    readyTimeout: 10000,
  });

  try {
    await ssh.execCommand(`cat << 'EOF' > "${filePath}"\n${content}\nEOF`);
    return { ok: true };
  } finally {
    ssh.dispose();
  }
}

export async function discoverConfigPath(ip, sensorName) {
  const creds = getDeviceCredentials(ip);
  if (!creds) throw new Error("Device credentials not found");

  const ssh = new NodeSSH();
  await ssh.connect({ host: creds.host, username: creds.username, password: creds.password });

  try {
    // Search for the process and look for config-like arguments
    const res = await ssh.execCommand(`ps aux | grep "${sensorName}" | grep -v grep`);
    const output = res.stdout;
    if (!output) return null;

    // Look for patterns like /path/to/file.conf or --config /path/to/file.yml
    const match = output.match(/(\/[^\s]+\.(conf|yml|yaml|json|ini|cfg))/i);
    if (match) return match[1];

    // Fallback: check /etc/ for files matching the sensor name
    const findRes = await ssh.execCommand(`find /etc -name "*${sensorName}*" -type f | head -n 1`);
    if (findRes.stdout.trim()) return findRes.stdout.trim();

    return null;
  } finally {
    ssh.dispose();
  }
}
