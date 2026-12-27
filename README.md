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
| NO ESTÁ TRANSMITIENDO EN YOUTUBE | A los 5 min del culto YouTube todavía no está en vivo |
| NO SE PUDO PROGRAMAR YOUTUBE | Falló crear o vincular la transmisión del día |
| Falta conectar YouTube | No hay login de la cuenta del canal |

El audio en vivo se vigila siempre que la app esté abierta, también en el ensayo. Escucha la misma entrada que OBS usa como micrófono (`Mic/Aux`). No analiza el audio del escritorio.

## Instalación en la PC de la iglesia (sin Node)

1. Copiá **toda** la carpeta `Alertas stream` (la de `dist\win-unpacked`, o el zip) a la PC. Tiene que quedar el archivo `Alertas stream.exe` junto a sus DLL; no copies solo el `.exe`.
2. Doble clic en `Alertas stream.exe` o en `iniciar.bat`.
3. En OBS: **Herramientas > Ajustes del servidor WebSocket**
   - Marcar **Habilitar servidor WebSocket** (puerto 4455).
   - Si dejás **Habilitar autenticación**, copiá la contraseña (botón "Mostrar información de conexión") en `config.json` > `obs.password`.
4. En Windows: **Configuración > Privacidad > Micrófono**, y permitir que las apps de escritorio usen el micrófono. La app lo necesita para medir frecuencia; no lo reproduce ni lo manda al stream.
5. Si Windows no deja listar los micrófonos, la app usa **ffmpeg** si está instalado (`ffmpeg` en el PATH) para escuchar la misma entrada.
6. YouTube (una sola vez, hace falta para avisar si el culto no está en vivo y para programar la transmisión):
   1. Entrá a [Google Cloud Console](https://console.cloud.google.com/) con la cuenta del canal.
   2. Creá un proyecto (por ejemplo `alertas-stream`).
   3. Activá **YouTube Data API v3**.
   4. En **Pantalla de consentimiento de OAuth**: tipo Externo, nombre `Alertas stream`, y el mail del canal.
   5. Pasá la pantalla de consentimiento a **En producción**. Si queda en **Prueba**, Google corta el permiso a los 7 días.
   6. Creá credenciales **ID de cliente de OAuth** > tipo **App de escritorio**.
   7. Copiá el Client ID y el Client Secret en `config.json` > `youtube.clientId` y `youtube.clientSecret`.
   8. Abrí la app, menú de la bandeja > **Conectar YouTube**, e iniciá sesión con la cuenta del canal `asambleacristianadevoto`. Si Google avisa que la app no está verificada, tocá **Continuar**.

Para armar esa carpeta en una PC que sí tiene Node: `npm install` y `npm run pack`. Queda en `dist\win-unpacked`.

## Desarrollo (solo si hay Node)

1. Instalar [Node.js](https://nodejs.org) (LTS).
2. En esta carpeta: `npm install`. Si npm avisa que no corrió el script de Electron, ejecutar `node node_modules/electron/install.js`.

## Uso

- En la PC de la iglesia: doble clic en `Alertas stream.exe` o `iniciar.bat`.
- En desarrollo: `npm start`.
- Aparece un círculo en la bandeja del sistema (al lado del reloj): verde = todo bien, amarillo = aviso, rojo = alerta o sin conexión con OBS. Clic para ver el menú (**Probar alerta**, **Conectar YouTube**, **Salir**).
- La ventana de aviso se puede arrastrar desde la barra "Alertas stream". **Silenciar sonido** corta el beep de las alertas actuales (vuelve a sonar si aparece una nueva). **Descartar** cierra el aviso de stream caído si el corte fue a propósito.
- Para que arranque con Windows: `Win + R` > `shell:startup` > crear ahí un acceso directo a `Alertas stream.exe` o a `iniciar.bat`.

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
- `youtube.clientId` y `youtube.clientSecret`: credenciales de Google Cloud. Sin eso no se puede consultar ni crear transmisiones.
- `youtube.services`: cultos a vigilar. Por defecto miércoles 20:00, sábado 20:00 y domingo 10:00 (hora de Argentina).
- `youtube.prepareMinutesBefore`: minutos antes del culto para revisar si ya está programado (por defecto `10`). Si no hay transmisión de ese día, crea una copiando la del mismo día de la semana anterior. El título queda `Transmision {día} {dd/mm/aaaa} - Asamblea Cristiana`.
- `youtube.checkMinutesAfter`: minutos después del inicio para avisar si YouTube todavía no está en vivo (por defecto `5`).
- `youtube.serviceWindowMinutes`: hasta cuándo sigue vigilando el vivo (por defecto `180`).

El token de YouTube queda en `youtube-token.json` (no se sube a git). Si vence o se desconecta, usá otra vez **Conectar YouTube**.

## Prueba manual

1. **Aviso visual:** menú de la bandeja > **Probar alerta**.
2. **Silencio:** iniciar una transmisión (sirve una clave de prueba o `onlyWhileStreaming: false`), mutear o bajar las fuentes de audio y esperar 15 s. Al volver el sonido aparece "Resuelto" en verde.
3. **Caída:** con la transmisión en vivo, desconectar internet: aparece "STREAM RECONECTANDO" y, si OBS no logra reconectar, "STREAM CAÍDO". Detener la transmisión con el botón de OBS **no** genera alerta.
4. **OBS cerrado:** cerrar OBS con la app abierta.
5. **Acomple:** con la app abierta, acercar un micrófono a un parlante hasta que acople. Tiene que aparecer **ACOMPLE** con la frecuencia. Al cortarlo, el aviso pasa a "Resuelto".
6. **Saturación:** subir la ganancia hasta que el audio llegue al tope.
7. **Volumen bajo:** dejar una señal floja, por encima del silencio, durante unos 8 s.
8. **Zumbido:** si hay zumbido de red, tiene que decir 50 Hz o 60 Hz.
9. **YouTube:** menú de la bandeja > **Conectar YouTube**. Tiene que pasar a "YouTube conectado". En un día de culto, 10 min antes tiene que dejar programada la transmisión si faltaba; 5 min después del inicio, si YouTube no está en vivo, aparece **NO ESTÁ TRANSMITIENDO EN YOUTUBE**.

## Agregar nuevas alertas

Cada archivo en `src/rules/` es una regla y se carga sola. Una regla exporta una función que recibe `{ obs, alerts, config }` y devuelve `{ name, start(), stop() }`. Para avisar se usa `alerts.raise(id, { level, title, detail })` y para cerrar el aviso `alerts.resolve(id)`. Ver `src/rules/silence.js` como ejemplo.
