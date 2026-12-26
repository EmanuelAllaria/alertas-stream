# Alertas stream

App para la compu de OBS que avisa al operador cuando hay un problema en la transmisión o en el audio en vivo. El aviso aparece arriba al centro de la pantalla, siempre encima de todo (incluso de OBS). **No sale en la transmisión.**

Alertas actuales:

| Alerta | Cuándo |
| --- | --- |
| SIN AUDIO EN OBS | No llega sonido a OBS durante 15 s (mientras se transmite) |
| FUENTE DE AUDIO MUTEADA | Una fuente listada en `silence.sources` está muteada |
| ACOMPLE | Hay un tono de acople. El aviso muestra la frecuencia, por ejemplo `2.450 Hz`. No suena el beep, para no empeorar el acople en la sala |
| SATURACIÓN DE AUDIO | El audio llega al tope y se oye distorsionado |
| VOLUMEN BAJO | Hay señal, pero queda floja durante varios segundos |
| ZUMBIDO 50 Hz / 60 Hz | Zumbido eléctrico constante |
| STREAM RECONECTANDO | OBS perdió la conexión con el servidor e intenta reconectar |
| STREAM CAÍDO / NO SE PUDO INICIAR | La transmisión se cortó sin que nadie la detuviera |
| STREAM TRABADO | OBS dice que transmite pero no salen datos hace 10 s |
| Conexión inestable (amarillo) | Se pierde más del 5% de los cuadros por ancho de banda |
| SE PERDIÓ LA CONEXIÓN CON OBS / OBS NO RESPONDE | OBS se cerró o está colgado |

El audio en vivo se vigila siempre que la app esté abierta, también en el ensayo. Escucha la misma entrada que OBS usa como micrófono (`Mic/Aux`). No analiza el audio del escritorio.

## Instalación (una sola vez)

1. Instalar [Node.js](https://nodejs.org) (LTS).
2. En esta carpeta: `npm install`. Si npm avisa que no corrió el script de Electron, ejecutar `node node_modules/electron/install.js`.
3. En OBS: **Herramientas > Ajustes del servidor WebSocket**
   - Marcar **Habilitar servidor WebSocket** (puerto 4455).
   - Si dejás **Habilitar autenticación**, copiá la contraseña (botón "Mostrar información de conexión") en `config.json` > `obs.password`.
4. En Windows: **Configuración > Privacidad > Micrófono**, y permitir que las apps de escritorio usen el micrófono. La app lo necesita para medir frecuencia; no lo reproduce ni lo manda al stream.
5. Si Windows no deja listar los micrófonos, la app usa **ffmpeg** si está instalado (`ffmpeg` en el PATH) para escuchar la misma entrada.

## Uso

- `npm start` o doble clic en `iniciar.bat`.
- Aparece un círculo en la bandeja del sistema (al lado del reloj): verde = todo bien, amarillo = aviso, rojo = alerta o sin conexión con OBS. Clic para ver el menú (**Probar alerta**, **Salir**).
- La ventana de aviso se puede arrastrar desde la barra "Alertas stream". **Silenciar sonido** corta el beep de las alertas actuales (vuelve a sonar si aparece una nueva). **Descartar** cierra el aviso de stream caído si el corte fue a propósito.
- Para que arranque con Windows: `Win + R` > `shell:startup` > crear ahí un acceso directo a `iniciar.bat`.

## Configuración (`config.json`)

Si la app ya está abierta, al guardar `config.json` vuelve a leer la conexión con OBS y el micrófono.

- `silence.sources`: lista de nombres exactos de fuentes de audio de OBS a vigilar, por ejemplo `["Consola"]`. Vacía = todas. Con fuentes listadas también avisa si se mutean.
- `silence.thresholdDb`: nivel por debajo del cual se considera silencio (por defecto `-50`). Si el ruido de fondo de la consola está por encima, bajalo o subilo según lo que marque el mezclador de OBS.
- `silence.durationSec`: segundos de silencio antes de avisar (por defecto `15`).
- `silence.onlyWhileStreaming`: `true` para vigilar el audio solo durante la transmisión.
- `audioLive.deviceName`: vacío = usa la entrada de micrófono configurada en OBS. Si hace falta forzar otra, poné un texto que aparezca en el nombre de Windows, por ejemplo `"WO Mic Device"`.
- `audioLive.feedback.prominenceDb`, `holdMs` y `minDb`: más exigentes = menos falsos acomples. `minDb` (por defecto `-42`) es el nivel del tono en el analizador; un acople real en esta PC suele marcar entre `-40` y `-25`. `holdMs` (por defecto `450`) es cuánto tiene que sostenerse. Una nota muy sostenida de un instrumento a veces se parece a un acople.
- `audioLive.low.thresholdDb` y `durationSec`: a partir de qué nivel, y durante cuánto tiempo, se considera volumen bajo.
- `audioLive.hum.durationSec`: segundos de zumbido antes de avisar.
- `streamDown.stalledAfterSec`, `streamDown.skippedFramesWarnPercent`: umbrales de stream trabado / inestable.
- `overlay.sound`, `overlay.soundRepeatSec`: sonido y cada cuántos segundos se repite en alertas rojas. El aviso de acomple no usa ese beep.

## Prueba manual

1. **Aviso visual:** menú de la bandeja > **Probar alerta**.
2. **Silencio:** iniciar una transmisión (sirve una clave de prueba o `onlyWhileStreaming: false`), mutear o bajar las fuentes de audio y esperar 15 s. Al volver el sonido aparece "Resuelto" en verde.
3. **Caída:** con la transmisión en vivo, desconectar internet: aparece "STREAM RECONECTANDO" y, si OBS no logra reconectar, "STREAM CAÍDO". Detener la transmisión con el botón de OBS **no** genera alerta.
4. **OBS cerrado:** cerrar OBS con la app abierta.
5. **Acomple:** con la app abierta, acercar un micrófono a un parlante hasta que acople. Tiene que aparecer **ACOMPLE** con la frecuencia. Al cortarlo, el aviso pasa a "Resuelto".
6. **Saturación:** subir la ganancia hasta que el audio llegue al tope.
7. **Volumen bajo:** dejar una señal floja, por encima del silencio, durante unos 8 s.
8. **Zumbido:** si hay zumbido de red, tiene que decir 50 Hz o 60 Hz.

## Agregar nuevas alertas

Cada archivo en `src/rules/` es una regla y se carga sola. Una regla exporta una función que recibe `{ obs, alerts, config }` y devuelve `{ name, start(), stop() }`. Para avisar se usa `alerts.raise(id, { level, title, detail })` y para cerrar el aviso `alerts.resolve(id)`. Ver `src/rules/silence.js` como ejemplo.
