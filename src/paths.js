const fs = require('fs');
const path = require('path');

function isPackaged() {
  try {
    return Boolean(require('electron').app?.isPackaged);
  } catch {
    return false;
  }
}

/** Carpeta editable: junto al .exe empaquetado, o la raíz del proyecto en desarrollo. */
function getAppRoot() {
  if (isPackaged()) return path.dirname(process.execPath);
  return path.join(__dirname, '..');
}

function bundledConfigPath() {
  if (isPackaged()) {
    const extra = path.join(process.resourcesPath, 'config.json');
    if (fs.existsSync(extra)) return extra;
  }
  return path.join(__dirname, '..', 'config.json');
}

function getConfigPath() {
  return path.join(getAppRoot(), 'config.json');
}

function getTokenPath() {
  return path.join(getAppRoot(), 'youtube-token.json');
}

/** Si falta config.json junto al ejecutable, copia el de fábrica. */
function ensureConfigFile() {
  const dest = getConfigPath();
  if (fs.existsSync(dest)) return dest;
  const source = bundledConfigPath();
  if (fs.existsSync(source) && source !== dest) {
    fs.copyFileSync(source, dest);
  }
  return dest;
}

module.exports = {
  isPackaged,
  getAppRoot,
  getConfigPath,
  getTokenPath,
  ensureConfigFile,
};
