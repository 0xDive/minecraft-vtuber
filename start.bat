@echo off
cd /d "%~dp0"
rem Installs or updates libraries (quick when nothing changed).
call bun install --frozen-lockfile
if errorlevel 1 (
  echo.
  echo bun install failed. Is Bun installed? https://bun.sh/
  pause
  exit /b 1
)

rem Open the control page in its own browser window (normal tabs) that keeps running at full speed
rem when it's covered, e.g. by a fullscreen game. Normally Windows tells the browser the
rem window is hidden and the browser throttles or pauses it. These flags only take effect
rem in a separate browser profile (data\browser), so it gets its own window and process.
if not defined PORT set "PORT=8417"
set "URL=http://localhost:%PORT%"
set "BROWSER="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"

if defined BROWSER (
  start "" "%BROWSER%" %URL% --user-data-dir="%~dp0data\browser" --no-first-run --no-default-browser-check ^
    --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows ^
    --disable-renderer-backgrounding --disable-background-timer-throttling ^
    --autoplay-policy=no-user-gesture-required
) else (
  start "" %URL%
)
bun start
pause
