const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');
const { log } = require('../log');
const { getTokenPath } = require('../paths');

const TOKEN_PATH = getTokenPath();
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/youtube';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

function base64Url(buffer) {
  return Buffer.from(buffer)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function readTokenFile(tokenPath) {
  try {
    if (!fs.existsSync(tokenPath)) return null;
    return JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  } catch (error) {
    log(`YouTube: no se pudo leer el token (${error.message})`);
    return null;
  }
}

function writeTokenFile(tokenPath, token) {
  fs.writeFileSync(tokenPath, JSON.stringify(token, null, 2), 'utf8');
}

async function openExternal(url) {
  try {
    const { shell } = require('electron');
    await shell.openExternal(url);
    return;
  } catch {
    // fuera de Electron: se usa el navegador del sistema
  }
  const { exec } = require('child_process');
  const command =
    process.platform === 'win32'
      ? `cmd /c start "" "${url}"`
      : process.platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  exec(command);
}

/**
 * OAuth de escritorio para YouTube. Guarda el refresh token en youtube-token.json.
 */
class YouTubeAuth extends EventEmitter {
  constructor({ getConfig, tokenPath = TOKEN_PATH, openUrl = openExternal } = {}) {
    super();
    this.getConfig = getConfig || (() => ({}));
    this.tokenPath = tokenPath;
    this.openUrl = openUrl;
    this.token = readTokenFile(this.tokenPath);
    this.connecting = false;
    this.loginServer = null;
  }

  youtubeConfig() {
    return this.getConfig()?.youtube || {};
  }

  isConfigured() {
    const cfg = this.youtubeConfig();
    return Boolean(cfg.clientId && cfg.clientSecret);
  }

  isConnected() {
    return Boolean(this.token?.refresh_token);
  }

  reloadToken() {
    this.token = readTokenFile(this.tokenPath);
    this.emit('changed');
  }

  clearToken() {
    this.token = null;
    try {
      if (fs.existsSync(this.tokenPath)) fs.unlinkSync(this.tokenPath);
    } catch (error) {
      log(`YouTube: no se pudo borrar el token (${error.message})`);
    }
    this.emit('changed');
  }

  saveToken(next) {
    this.token = {
      refresh_token: next.refresh_token || this.token?.refresh_token,
      access_token: next.access_token,
      expiry: Date.now() + Math.max(0, (next.expires_in ?? 3600) - 60) * 1000,
      token_type: next.token_type || 'Bearer',
      scope: next.scope || this.token?.scope,
    };
    writeTokenFile(this.tokenPath, this.token);
    this.emit('changed');
  }

  async getAccessToken() {
    if (!this.isConfigured()) {
      const error = new Error('Faltan clientId y clientSecret de YouTube en config.json');
      error.code = 'NOT_CONFIGURED';
      throw error;
    }
    if (!this.isConnected()) {
      const error = new Error('YouTube no está conectado');
      error.code = 'NOT_CONNECTED';
      throw error;
    }
    if (this.token.access_token && this.token.expiry && Date.now() < this.token.expiry) {
      return this.token.access_token;
    }
    await this.refreshAccessToken();
    return this.token.access_token;
  }

  async refreshAccessToken() {
    const cfg = this.youtubeConfig();
    const body = new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: this.token.refresh_token,
      grant_type: 'refresh_token',
    });
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const invalid = data.error === 'invalid_grant';
      if (invalid) this.clearToken();
      const error = new Error(data.error_description || data.error || `No se pudo renovar el token (${response.status})`);
      error.code = invalid ? 'NOT_CONNECTED' : 'TOKEN_REFRESH';
      throw error;
    }
    this.saveToken(data);
    log('YouTube: token renovado.');
  }

  async connect() {
    if (this.connecting) {
      const error = new Error('Ya hay un login de YouTube en curso');
      error.code = 'CONNECTING';
      throw error;
    }
    if (!this.isConfigured()) {
      const error = new Error('Primero pegá clientId y clientSecret de YouTube en config.json');
      error.code = 'NOT_CONFIGURED';
      throw error;
    }

    this.connecting = true;
    const cfg = this.youtubeConfig();
    const verifier = base64Url(crypto.randomBytes(32));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64Url(crypto.randomBytes(16));

    try {
      const { code, redirectUri } = await this.waitForAuthCode({
        clientId: cfg.clientId,
        challenge,
        state,
      });
      const body = new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      });
      const response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.refresh_token) {
        throw new Error(data.error_description || data.error || 'Google no devolvió el permiso de YouTube');
      }
      this.saveToken(data);
      log('YouTube: cuenta conectada.');
      return true;
    } finally {
      this.connecting = false;
      this.closeLoginServer();
    }
  }

  waitForAuthCode({ clientId, challenge, state }) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        try {
          const url = new URL(req.url, 'http://127.0.0.1');
          if (url.pathname !== '/') {
            res.writeHead(404);
            res.end();
            return;
          }
          const errorParam = url.searchParams.get('error');
          const code = url.searchParams.get('code');
          const returnedState = url.searchParams.get('state');
          if (errorParam) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<p>No se autorizó YouTube. Podés cerrar esta ventana.</p>');
            finish(new Error(`Google rechazó el login: ${errorParam}`));
            return;
          }
          if (!code || returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<p>Login inválido. Volvé a intentar desde la bandeja.</p>');
            finish(new Error('La respuesta de Google no coincide con el login iniciado'));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<p>YouTube quedó conectado. Ya podés cerrar esta ventana y volver a Alertas stream.</p>');
          finish(null, { code, redirectUri });
        } catch (error) {
          finish(error);
        }
      });

      let redirectUri = '';
      let settled = false;
      const timer = setTimeout(() => {
        finish(new Error('Se agotó el tiempo para conectar YouTube. Volvé a intentar.'));
      }, LOGIN_TIMEOUT_MS);

      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.closeLoginServer();
        if (error) reject(error);
        else resolve(value);
      };

      this.loginServer = server;
      server.listen(0, '127.0.0.1', async () => {
        const { port } = server.address();
        redirectUri = `http://127.0.0.1:${port}`;
        const authUrl = new URL(AUTH_URL);
        authUrl.searchParams.set('client_id', clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set('scope', SCOPE);
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('prompt', 'consent');
        authUrl.searchParams.set('code_challenge', challenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('state', state);
        log('YouTube: abriendo el navegador para conectar la cuenta del canal...');
        try {
          await this.openUrl(authUrl.toString());
        } catch (error) {
          finish(error);
        }
      });
      server.on('error', (error) => finish(error));
    });
  }

  closeLoginServer() {
    if (!this.loginServer) return;
    try {
      this.loginServer.close();
    } catch {
      // ya estaba cerrado
    }
    this.loginServer = null;
  }

  stop() {
    this.closeLoginServer();
  }
}

module.exports = { YouTubeAuth, TOKEN_PATH };
