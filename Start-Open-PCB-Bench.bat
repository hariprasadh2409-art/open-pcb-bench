@echo off
title Open PCB Bench - HP Industries
cd /d "%~dp0"
start "" "http://localhost:4173/"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serve.ps1" -Port 4173
