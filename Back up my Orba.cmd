@echo off
setlocal
rem Back up my Orba: copies the files on the Orba 2 to this PC (read only; nothing on the Orba changes).
rem My sounds needs one complete backup before it sends, loads or removes a sound.
rem Runs "Orba 2 Studio.exe" (the download) or, in a copy of the source, node_modules\.bin\electron.cmd.
cd /d "%~dp0"
title Back up my Orba
echo.
echo   Back up my Orba
echo   ---------------
echo   This copies the files on your Orba 2 to this PC. It only reads the Orba.
echo   Nothing on the Orba changes. It takes about a minute.
echo.
echo   Before you start:
echo     - Close Orba 2 Studio.
echo     - Plug the Orba into this PC with USB and switch it on.
echo.
pause
echo.
echo   Backing up. Please wait and keep the Orba plugged in...
set "LOG=%TEMP%\orba2-studio-backup.txt"
if exist "%~dp0Orba 2 Studio.exe" (
  "%~dp0Orba 2 Studio.exe" --selftest=files-backup %* > "%LOG%" 2>&1
) else if exist "%~dp0node_modules\.bin\electron.cmd" (
  call "%~dp0node_modules\.bin\electron.cmd" "%~dp0." --selftest=files-backup %* > "%LOG%" 2>&1
) else (
  echo.
  echo   Orba 2 Studio was not found next to this file.
  echo   Keep this file in the Orba 2 Studio folder and try again.
  goto end
)
findstr /C:": COMPLETE;" "%LOG%" > nul
if errorlevel 1 goto failed
echo.
echo   Done. Your Orba backup is on this PC.
echo   You can open Orba 2 Studio now.
goto end
:failed
echo.
echo   The backup did not finish.
findstr /C:"is running" "%LOG%" > nul
if not errorlevel 1 echo   Orba 2 Studio or Artiphon Connect is still open. Close it and try again.
echo   Check that the Orba is on and plugged in, then try again.
echo   The details are in %LOG%
:end
echo.
pause
