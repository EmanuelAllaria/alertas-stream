const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { log } = require('./log');

/**
 * Mantiene las alertas activas. Las reglas llaman a raise()/resolve() y la
 * ventana de aviso escucha el evento 'change'.
 *
 * Alerta: { id, level: 'critical' | 'warning', title, detail, since, dismissable }
 */
class AlertManager extends EventEmitter {
  constructor() {
    super();
    this.active = new Map();
    this.rules = [];
  }

  raise(id, { level = 'critical', title, detail = '', dismissable = false, silent = false }) {
    const existing = this.active.get(id);
    if (
      existing &&
      existing.level === level &&
      existing.title === title &&
      existing.detail === detail &&
      existing.silent === silent
    ) {
      return;
    }
    const alert = {
      id,
      level,
      title,
      detail,
      dismissable,
      silent,
      since: existing ? existing.since : Date.now(),
    };
    this.active.set(id, alert);
    if (!existing) log(`ALERTA [${level}] ${title} - ${detail}`);
    this.emitChange([]);
  }

  resolve(id) {
    const alert = this.active.get(id);
    if (!alert) return;
    this.active.delete(id);
    log(`Resuelto: ${alert.title}`);
    this.emitChange([alert]);
  }

  dismiss(id) {
    const alert = this.active.get(id);
    if (!alert || !alert.dismissable) return;
    this.active.delete(id);
    log(`Descartado por el operador: ${alert.title}`);
    this.emitChange([]);
  }

  isActive(id) {
    return this.active.has(id);
  }

  list() {
    return [...this.active.values()].sort((a, b) => {
      if (a.level !== b.level) return a.level === 'critical' ? -1 : 1;
      return a.since - b.since;
    });
  }

  emitChange(resolved) {
    this.emit('change', { alerts: this.list(), resolved });
  }

  /** Carga cada archivo de src/rules como una regla y la arranca. */
  loadRules(context) {
    const rulesDir = path.join(__dirname, 'rules');
    const files = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.js')).sort();
    for (const file of files) {
      const createRule = require(path.join(rulesDir, file));
      const rule = createRule({ ...context, alerts: this });
      if (!rule) continue;
      rule.start();
      this.rules.push(rule);
      log(`Regla cargada: ${rule.name || file}`);
    }
  }

  stopRules() {
    for (const rule of this.rules) rule.stop?.();
    this.rules = [];
  }
}

module.exports = { AlertManager };
