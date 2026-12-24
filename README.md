# Alertas stream

App para la compu de OBS que avisa al operador cuando hay un problema en la transmisión. El aviso aparece arriba al centro de la pantalla, siempre encima de todo (incluso de OBS) y con sonido. **No sale en la transmisión.**

Alertas actuales:

| Alerta | Cuándo |
| --- | --- |
| SIN AUDIO EN OBS | No llega sonido a OBS durante 15 s (mientras se transmite) |
| FUENTE DE AUDIO MUTEADA | Una fuente listada en `silence.sources` está muteada |
| STREAM RECONECTANDO | OBS perdió la conexión con el servidor e intenta reconectar |
| STREAM CAÍDO / NO SE PUDO INICIAR | La transmisión se cortó sin que nadie la detuviera |
| STREAM TRABADO | OBS dice que transmite pero no salen datos hace 10 s |
| Conexión inestable (amarillo) | Se pierde más del 5% de los cuadros por ancho de banda |
| SE PERDIÓ LA CONEXIÓN CON OBS / OBS NO RESPONDE | OBS se cerró o está colgado |

## Instalación (una sola vez)

1. Instalar [Node.js](https://nodejs.org) (LTS).
2. En esta carpeta: `npm install`. Si npm avisa que no corrió el script de Electron, ejecutar `node node_modules/electron/install.js`.
3. En OBS: **Herramientas > Ajustes del servidor WebSocket**
   - Marcar **Habilitar servidor WebSocket** (puerto 4455).
   - Si dejás **Habilitar autenticación**, copiá la contraseña (botón "Mostrar información de conexión") en `config.json` > `obs.password`.

## Uso

- `npm start` o doble clic en `iniciar.bat`.
- Aparece un círculo en la bandeja del sistema (al lado del reloj): verde = todo bien, amarillo = aviso, rojo = alerta o sin conexión con OBS. Clic para ver el menú (**Probar alerta**, **Salir**).
- La ventana de aviso se puede arrastrar desde la barra "Alertas stream". **Silenciar sonido** corta el beep de las alertas actuales (vuelve a sonar si aparece una nueva). **Descartar** cierra el aviso de stream caído si el corte fue a propósito.
- Para que arranque con Windows: `Win + R` > `shell:startup` > crear ahí un acceso directo a `iniciar.bat`.

## Configuración (`config.json`)

Reiniciar la app después de cambiarlo.

- `silence.sources`: lista de nombres exactos de fuentes de audio de OBS a vigilar, por ejemplo `["Consola"]`. Vacía = todas. Con fuentes listadas también avisa si se mutean.
- `silence.thresholdDb`: nivel por debajo del cual se considera silencio (por defecto `-50`). Si el ruido de fondo de la consola está por encima, bajalo o subilo según lo que marque el mezclador de OBS.
- `silence.durationSec`: segundos de silencio antes de avisar (por defecto `15`).
- `silence.onlyWhileStreaming`: `true` para vigilar el audio solo durante la transmisión.
- `streamDown.stalledAfterSec`, `streamDown.skippedFramesWarnPercent`: umbrales de stream trabado / inestable.
- `overlay.sound`, `overlay.soundRepeatSec`: sonido y cada cuántos segundos se repite en alertas rojas.

## Prueba manual

1. **Aviso visual:** menú de la bandeja > **Probar alerta**.
2. **Silencio:** iniciar una transmisión (sirve una clave de prueba o `onlyWhileStreaming: false`), mutear o bajar las fuentes de audio y esperar 15 s. Al volver el sonido aparece "Resuelto" en verde.
3. **Caída:** con la transmisión en vivo, desconectar internet: aparece "STREAM RECONECTANDO" y, si OBS no logra reconectar, "STREAM CAÍDO". Detener la transmisión con el botón de OBS **no** genera alerta.
4. **OBS cerrado:** cerrar OBS con la app abierta.

## Agregar nuevas alertas

Cada archivo en `src/rules/` es una regla y se carga sola. Una regla exporta una función que recibe `{ obs, alerts, config }` y devuelve `{ name, start(), stop() }`. Para avisar se usa `alerts.raise(id, { level, title, detail })` y para cerrar el aviso `alerts.resolve(id)`. Ver `src/rules/silence.js` como ejemplo.
