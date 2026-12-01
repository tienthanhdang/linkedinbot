@echo off
REM Cai dat + tao lich chay tu dong tren Windows
cd /d "%~dp0"

python -m venv .venv || (echo Can cai Python 3.10+ truoc: https://www.python.org/downloads/ & pause & exit /b 1)
call .venv\Scripts\pip install -r requirements.txt

if not exist .env (
  copy .env.example .env
  echo.
  echo === Mo file .env, dien LINKEDIN_CLIENT_ID, LINKEDIN_CLIENT_SECRET, ANTHROPIC_API_KEY roi chay lai file nay ===
  notepad .env
  pause
  exit /b 0
)

call .venv\Scripts\python linkedin_bot.py auth

REM Thu 2, 4, 6 luc 08:45 sang
schtasks /Create /F /TN "LinkedInBot" /SC WEEKLY /D MON,WED,FRI /ST 08:45 ^
  /TR "\"%~dp0.venv\Scripts\python.exe\" \"%~dp0linkedin_bot.py\" run"

echo.
echo Xong! Lich "LinkedInBot" chay Thu 2/4/6 luc 08:45. Xem log trong bot.log
call .venv\Scripts\python linkedin_bot.py status
pause
