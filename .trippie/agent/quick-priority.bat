@echo off
REM Quick script to set feature 2.1 to Critical priority

cd /d "%~dp0"

echo Setting Predictive Road Hazard Alerts (2.1) to Priority 1 (Critical)...
echo.

npx tsx manage-tasks.ts prioritize 2.1 -p 1

echo.
echo Done! Feature 2.1 is now Critical priority.
echo.
echo To verify, run: npx tsx manage-tasks.ts list
pause
