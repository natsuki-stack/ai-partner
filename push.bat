@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo GitHub に変更を送ります...
git add .
git commit -m "update"
git push
echo.
echo 終わりました。数分後に https://natsuki-stack.github.io/ai-partner/ に反映されます。
pause
