function log(...args) {
  const time = new Date().toLocaleTimeString('es-AR', { hour12: false });
  console.log(`[${time}]`, ...args);
}

module.exports = { log };
