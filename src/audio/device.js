const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const INPUT_KINDS = new Set(['wasapi_input_capture']);

function obsRoot() {
  return path.join(process.env.APPDATA || '', 'obs-studio');
}

function readIniValue(filePath, key) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const match = text.match(new RegExp(`^${key}=(.*)$`, 'm'));
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

function guidFromObsDeviceId(deviceId) {
  const text = String(deviceId || '');
  const endpoint = text.match(/\{0\.0\.[01]\.00000000\}\.\{([0-9a-fA-F-]{36})\}/);
  if (endpoint) return `{${endpoint[1]}}`;
  const match = text.match(/\{([0-9a-fA-F-]{36})\}$/);
  return match ? `{${match[1]}}` : null;
}

function readRegSz(guid, valueName) {
  if (!/^\{[0-9a-fA-F-]{36}\}$/.test(guid)) return '';
  const script = [
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new();',
    `$p = Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Capture\\${guid}\\Properties';`,
    `$p.'${valueName}'`,
  ].join(' ');
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
  } catch {
    return '';
  }
}

function windowsDefaultCaptureId() {
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '[Windows.Media.Devices.MediaDevice,Windows.Media.Devices,ContentType=WindowsRuntime] | Out-Null; [Windows.Media.Devices.MediaDevice]::GetDefaultAudioCaptureId(0)',
      ],
      { encoding: 'utf8', windowsHide: true }
    ).trim();
    const guid = guidFromObsDeviceId(out);
    return guid ? `{0.0.1.00000000}.${guid}` : '';
  } catch {
    return '';
  }
}

/** Nombre con el que Windows muestra el dispositivo, por ejemplo "Micrófono (WO Mic Device)". */
function windowsNameForObsDeviceId(deviceId) {
  let resolvedId = deviceId;
  if (!resolvedId || resolvedId === 'default' || resolvedId === 'communications') {
    resolvedId = windowsDefaultCaptureId();
    if (!resolvedId) {
      return { deviceId: deviceId || 'default', label: '', endpoint: '', iface: '' };
    }
  }
  deviceId = resolvedId;
  const guid = guidFromObsDeviceId(deviceId);
  if (!guid) return { deviceId, label: '', endpoint: '', iface: '' };

  const endpoint = readRegSz(guid, '{a45c254e-df1c-4efd-8020-67d146a850e0},2');
  const iface = readRegSz(guid, '{b3f8fa53-0004-438e-9003-51a46e139bfc},6');
  const label = endpoint && iface ? `${endpoint} (${iface})` : endpoint || iface;
  return { deviceId, label, endpoint, iface };
}

function findInputInSceneFile() {
  const root = obsRoot();
  const collection = readIniValue(path.join(root, 'user.ini'), 'SceneCollectionFile');
  const scenesDir = path.join(root, 'basic', 'scenes');
  const files = [];
  if (collection) files.push(path.join(scenesDir, collection));
  try {
    for (const name of fs.readdirSync(scenesDir)) {
      if (name.endsWith('.json')) files.push(path.join(scenesDir, name));
    }
  } catch {
    return null;
  }

  const seen = new Set();
  for (const file of files) {
    if (seen.has(file)) continue;
    seen.add(file);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    for (const value of Object.values(data)) {
      if (!value || typeof value !== 'object') continue;
      if (!INPUT_KINDS.has(value.id) && !INPUT_KINDS.has(value.versioned_id)) continue;
      const deviceId = value.settings?.device_id;
      if (!deviceId) continue;
      return { inputName: value.name || 'Mic/Aux', deviceId };
    }
  }
  return null;
}

async function findInputFromObs(obs) {
  if (!obs?.connected) return null;
  const { inputs } = await obs.call('GetInputList');
  for (const input of inputs || []) {
    if (!INPUT_KINDS.has(input.inputKind)) continue;
    const { inputSettings } = await obs.call('GetInputSettings', { inputName: input.inputName });
    const deviceId = inputSettings?.device_id;
    if (!deviceId) continue;
    return { inputName: input.inputName, deviceId };
  }
  return null;
}

/**
 * Elige qué micrófono escuchar.
 * Si config.deviceName tiene texto, se usa ese nombre.
 * Si no, se toma la entrada de audio que OBS tiene configurada.
 */
async function resolveCaptureTarget({ obs, deviceName }) {
  const forced = (deviceName || '').trim();
  if (forced) {
    return {
      source: 'config',
      inputName: forced,
      deviceId: '',
      label: forced,
      endpoint: forced,
      iface: forced,
    };
  }

  let found = null;
  try {
    found = await findInputFromObs(obs);
  } catch {
    found = null;
  }
  if (!found) found = findInputInSceneFile();
  if (!found) {
    return {
      source: 'default',
      inputName: 'Micrófono predeterminado',
      deviceId: 'default',
      label: '',
      endpoint: '',
      iface: '',
    };
  }

  const windows = windowsNameForObsDeviceId(found.deviceId);
  return {
    source: 'obs',
    inputName: found.inputName,
    ...windows,
  };
}

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
}

/** Elige el deviceId de Chromium que corresponde al nombre de Windows. */
function matchBrowserDevice(devices, target) {
  const inputs = devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
  if (!target || target.deviceId === 'default' || (!target.label && !target.iface && !target.endpoint)) {
    return inputs.find((d) => d.deviceId === 'default') || inputs[0] || null;
  }

  const iface = normalize(target.iface);
  const label = normalize(target.label);
  const endpoint = normalize(target.endpoint);

  const scored = inputs
    .map((device) => {
      const name = normalize(device.label);
      let score = 0;
      if (label && name === label) score = 100;
      else if (iface && name.includes(iface)) score = 80;
      else if (label && name.includes(label)) score = 70;
      else if (endpoint && name.includes(endpoint) && iface && name.includes(iface)) score = 60;
      return { device, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored[0]?.device || null;
}

module.exports = {
  resolveCaptureTarget,
  matchBrowserDevice,
  windowsNameForObsDeviceId,
};
