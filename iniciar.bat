@echo off
cd /d "%~dp0"

if exist "%~dp0Alertas stream.exe" (
  start "" "%~dp0Alertas stream.exe"
  exit /b 0
)

if exist "%~dp0dist\win-unpacked\Alertas stream.exe" (
  start "" "%~dp0dist\win-unpacked\Alertas stream.exe"
  exit /b 0
)

if exist "%~dp0node_modules\electron\dist\electron.exe" (
  start "" "%~dp0node_modules\electron\dist\electron.exe" .
  exit /b 0
)

echo No se encontro Alertas stream.exe.
echo Copia la carpeta completa de la app (no hace falta instalar Node).
pause
exit /b 1
