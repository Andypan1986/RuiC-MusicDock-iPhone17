@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0.."
set "PORT=%MUSICDOCK_PORT%"
if "%PORT%"=="" set "PORT=8765"

if exist "%ROOT%\.venv\Scripts\python.exe" (
  set "PY=%ROOT%\.venv\Scripts\python.exe"
) else (
  set "PY=python"
)

for /f "delims=" %%i in ('"%PY%" -c "import socket; s=socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('8.8.8.8',80)); print(s.getsockname()[0]); s.close()" 2^>nul') do set "LAN_IP=%%i"
if "%LAN_IP%"=="" set "LAN_IP=127.0.0.1"

echo ============================================================
echo   MusicDock · Apple 风格 iPhone 17 局域网 Dashboard
echo ============================================================
echo   本机地址:    http://127.0.0.1:%PORT%
echo   iPhone 地址: http://%LAN_IP%:%PORT%
echo.
echo   在 iPhone 17 的 Safari 中打开上述地址，
echo   点底部「分享」-^>「添加到主屏幕」即可安装到主屏幕。
echo ============================================================

cd /d "%ROOT%"
"%PY%" -m musicdock serve --host 0.0.0.0 --port %PORT% %*
